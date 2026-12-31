/**
 * Authenticated Socket.IO WebRTC Signaling Service for Doctor Markaz.
 *
 * Enforces JWT authentication + PostgreSQL appointment ownership, PMDC verification,
 * status eligibility, and PKT schedule window before relaying SDP offers/answers or ICE
 * candidates strictly between the assigned doctor and patient.
 */

const { Server } = require("socket.io");
const { createAdapter } = require("@socket.io/redis-adapter");
const Redis = require("ioredis");
const jwt = require("jsonwebtoken");
const { isDeployedEnvironment, isVercelRuntime } = require("../config/env");
const { verifyAuthToken } = require("../utils/jwtUtils");
const { verifyActiveSession } = require("../middleware/authMiddleware");
const {
  isVideoFeatureEnabled,
  loadVideoAppointmentForActor,
  validateEligibleVideoAppointment,
} = require("./videoService");
const { attachDeliveryTrackingNamespace } = require("./deliveryTrackingService");

let signalingNamespaceRef = null;
let ensureSignalingReadyRef = null;
const MAX_SIGNALING_REDIS_WAIT_MS = 3000;

function parseRedisUrl(rawUrl, { requireTls = isDeployedEnvironment() } = {}) {
  const trimmed =
    typeof rawUrl === "string" ? rawUrl.trim().replace(/^["']|["']$/g, "") : "";
  if (!trimmed) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Redis configuration error: Invalid REDIS_URL format.");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "rediss:" && protocol !== "redis:") {
    throw new Error("Redis configuration error: REDIS_URL must use rediss:// or redis://.");
  }

  if (requireTls && protocol !== "rediss:") {
    throw new Error(
      "Redis configuration error: REDIS_URL must use rediss:// (TLS) in deployed environments."
    );
  }

  return trimmed;
}

function isRedisSignalingRequired() {
  return (
    process.env.REQUIRE_REDIS_SIGNALING === "true" ||
    process.env.REQUIRE_SHARED_REDIS === "true" ||
    (isVercelRuntime() && isVideoFeatureEnabled())
  );
}

function defaultCreateRedisClient(redisUrl) {
  const useTls = redisUrl.toLowerCase().startsWith("rediss://");
  return new Redis(redisUrl, {
    ...(useTls ? { tls: { rejectUnauthorized: true } } : {}),
    enableReadyCheck: true,
    enableOfflineQueue: true,
    connectTimeout: 2500,
    commandTimeout: 2500,
    maxRetriesPerRequest: 2,
    retryStrategy: (times) => (times <= 3 ? Math.min(times * 100, 300) : 2000),
  });
}

function trackSubscriberSubscriptions(subClient) {
  const subscriptionPromises = [];
  if (!subClient) {
    return subscriptionPromises;
  }

  const wrapMethod = (methodName) => {
    if (typeof subClient[methodName] !== "function") return;
    const origMethod = subClient[methodName].bind(subClient);
    subClient[methodName] = (...args) => {
      const result = origMethod(...args);
      const tracked = Promise.resolve(result);
      tracked.catch(() => {});
      subscriptionPromises.push(tracked);
      return result;
    };
  };

  wrapMethod("subscribe");
  wrapMethod("psubscribe");
  wrapMethod("pSubscribe");
  return subscriptionPromises;
}

function waitForRedisClientReady(client, deadlineMs) {
  if (!client) {
    return Promise.reject(new Error("Redis client not initialized."));
  }
  if (client.status === "end") {
    return Promise.reject(new Error("Redis client connection ended."));
  }
  if (client.status === "ready" || client.status === undefined) {
    return Promise.resolve();
  }

  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    return Promise.reject(new Error("Timed out waiting for Redis client readiness."));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof client.off === "function") {
        client.off("ready", onReady);
        client.off("end", onEnd);
      } else if (typeof client.removeListener === "function") {
        client.removeListener("ready", onReady);
        client.removeListener("end", onEnd);
      }
    };

    const onReady = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Redis client closed before becoming ready."));
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Timed out waiting for Redis client readiness."));
    }, remainingMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }

    if (typeof client.on === "function") {
      client.on("ready", onReady);
      client.on("end", onEnd);
    }

    // Re-check synchronously in case state transitioned before listener attachment
    if (client.status === "ready") {
      onReady();
    } else if (client.status === "end") {
      onEnd();
    }
  });
}

async function supersedeLocalSocket(nsp, socketId, { roomKey, appointmentId, message }) {
  const localTarget = nsp.sockets.get(socketId);
  if (!localTarget) {
    return false;
  }

  localTarget.emit("consultation:superseded", {
    appointmentId,
    message,
  });
  if (localTarget.data) {
    localTarget.data.activeAppointmentId = null;
  }
  if (roomKey && typeof localTarget.leave === "function") {
    localTarget.leave(roomKey);
  }
  // Allow current-tick WebSocket frame write to flush before closing transport
  await new Promise((resolve) => setImmediate(resolve));
  if (typeof localTarget.disconnect === "function") {
    localTarget.disconnect(true);
  }
  return true;
}

async function closeRedisClientSafely(client) {
  if (!client) return;
  try {
    if (typeof client.quit === "function" && client.status !== "end") {
      await client.quit();
      return;
    }
  } catch {
    // Fall back to hard disconnect if graceful QUIT fails
  }
  try {
    if (typeof client.disconnect === "function") {
      client.disconnect();
    }
  } catch {
    // Ignore disconnect errors on shutdown
  }
}

const SIGNALING_MAX_HTTP_BUFFER_BYTES = 128 * 1024;
const SIGNALING_MAX_PAYLOAD_BYTES = 64 * 1024;
const JOIN_RATE_LIMIT = { windowMs: 60 * 1000, maxEvents: 15 };
const USER_JOIN_RATE_LIMIT = { windowMs: 60 * 1000, maxEvents: 30 };
const ADMIT_RATE_LIMIT = { windowMs: 60 * 1000, maxEvents: 15 };
const SIGNAL_RATE_LIMIT = { windowMs: 60 * 1000, maxEvents: 120 };

function createSlidingWindowCounter({ windowMs, maxEvents }) {
  const timestamps = [];
  return function consume() {
    const now = Date.now();
    const cutoff = now - windowMs;
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= maxEvents) {
      return false;
    }
    timestamps.push(now);
    return true;
  };
}

function createKeyedJoinLimiter({ windowMs, maxEvents }) {
  const buckets = new Map();
  return function consume(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let timestamps = buckets.get(key);
    if (!timestamps) {
      timestamps = [];
      buckets.set(key, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= maxEvents) {
      return false;
    }
    timestamps.push(now);
    if (buckets.size > 5000) {
      for (const [k, list] of buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          buckets.delete(k);
        }
      }
    }
    return true;
  };
}

function getRoomKey(appointmentId) {
  return `appt:${Number(appointmentId)}`;
}

function attachVideoSignaling(
  httpServer,
  {
    jwtSecret,
    isOriginAllowed,
    redisUrl,
    requireRedis,
    redisReadyTimeoutMs = MAX_SIGNALING_REDIS_WAIT_MS,
    createRedisClient = defaultCreateRedisClient,
    createRedisAdapter = createAdapter,
  } = {}
) {
  const effectiveRedisUrl = parseRedisUrl(
    redisUrl !== undefined ? redisUrl : process.env.REDIS_URL,
    { requireTls: isDeployedEnvironment() }
  );
  const redisMandatory =
    typeof requireRedis === "boolean" ? requireRedis : isRedisSignalingRequired();

  if (redisMandatory && !effectiveRedisUrl) {
    throw new Error(
      "Startup aborted: REDIS_URL is required for distributed video signaling in Vercel/multi-instance deployments."
    );
  }

  const io = new Server(httpServer, {
    path: "/socket.io",
    maxHttpBufferSize: SIGNALING_MAX_HTTP_BUFFER_BYTES,
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (typeof isOriginAllowed === "function" && isOriginAllowed(origin)) {
          return callback(null, true);
        }
        return callback(new Error("CORS origin rejected for signaling"));
      },
      credentials: true,
      methods: ["GET", "POST"],
    },
  });

  let pubClient = null;
  let subClient = null;
  let adapterSubPromises = [];
  let closingIo = false;
  const redisState = {
    enabled: false,
    mandatory: redisMandatory,
    failed: false,
  };

  if (effectiveRedisUrl) {
    try {
      pubClient = createRedisClient(effectiveRedisUrl);
      subClient = typeof pubClient.duplicate === "function"
        ? pubClient.duplicate()
        : createRedisClient(effectiveRedisUrl);

      if (typeof pubClient.on === "function") {
        pubClient.on("error", (err) => {
          console.error("[Signaling] Redis pubClient error:", err?.message || "unknown error");
        });
        pubClient.on("end", () => {
          if (!closingIo) {
            redisState.failed = true;
          }
        });
        pubClient.on("ready", () => {
          redisState.failed = false;
        });
      }

      if (typeof subClient.on === "function") {
        subClient.on("error", (err) => {
          console.error("[Signaling] Redis subClient error:", err?.message || "unknown error");
        });
        subClient.on("end", () => {
          if (!closingIo) {
            redisState.failed = true;
          }
        });
        subClient.on("ready", () => {
          redisState.failed = false;
        });
      }

      adapterSubPromises = trackSubscriberSubscriptions(subClient);
      io.adapter(createRedisAdapter(pubClient, subClient));
      redisState.enabled = true;
    } catch (err) {
      Promise.allSettled([
        closeRedisClientSafely(subClient),
        closeRedisClientSafely(pubClient),
      ]).catch(() => {});
      if (redisMandatory) {
        throw new Error(
          `Startup aborted: Failed to initialize Redis signaling adapter (${err?.message || "error"}).`
        );
      }
      console.error(
        "[Signaling] Redis adapter initialization failed in non-mandatory mode:",
        err?.message || "unknown error"
      );
    }
  }

  const boundedWaitCapMs = Math.min(
    Math.max(Number(redisReadyTimeoutMs) || MAX_SIGNALING_REDIS_WAIT_MS, 1),
    MAX_SIGNALING_REDIS_WAIT_MS
  );

  async function ensureRedisAdapterReady(overrideTimeoutMs = boundedWaitCapMs) {
    if (!redisState.enabled) {
      return !redisState.mandatory;
    }
    if (
      closingIo ||
      redisState.failed ||
      pubClient?.status === "end" ||
      subClient?.status === "end"
    ) {
      return false;
    }

    const waitMs = Math.min(
      Math.max(Number(overrideTimeoutMs) || boundedWaitCapMs, 1),
      MAX_SIGNALING_REDIS_WAIT_MS
    );
    const deadlineMs = Date.now() + waitMs;

    let timer = null;
    try {
      const readinessPromise = Promise.all([
        waitForRedisClientReady(pubClient, deadlineMs),
        waitForRedisClientReady(subClient, deadlineMs),
        Promise.all(adapterSubPromises),
      ]);
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Redis signaling adapter readiness timeout."));
        }, waitMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      });

      await Promise.race([readinessPromise, timeoutPromise]);
      return (
        !closingIo &&
        !redisState.failed &&
        pubClient?.status !== "end" &&
        subClient?.status !== "end"
      );
    } catch {
      return false;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  const origClose = io.close.bind(io);
  io.close = function closeWithRedis(cb) {
    closingIo = true;
    return origClose((closeErr) => {
      Promise.allSettled([
        closeRedisClientSafely(subClient),
        closeRedisClientSafely(pubClient),
      ]).finally(() => {
        if (typeof cb === "function") {
          cb(closeErr);
        }
      });
    });
  };
  io.redisState = redisState;
  io.ensureRedisAdapterReady = ensureRedisAdapterReady;

  const nsp = io.of("/video-signaling");
  signalingNamespaceRef = nsp;
  ensureSignalingReadyRef = ensureRedisAdapterReady;
  const allowUserJoinEvent = createKeyedJoinLimiter(USER_JOIN_RATE_LIMIT);

  nsp.on("internal:supersede_socket", async (payload, cb) => {
    try {
      const found = await supersedeLocalSocket(nsp, payload?.socketId, payload || {});
      if (typeof cb === "function") {
        cb({ found });
      }
    } catch {
      if (typeof cb === "function") {
        cb({ found: false });
      }
    }
  });

  nsp.use(async (socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token;
      if (!authToken || typeof authToken !== "string") {
        return next(new Error("Authentication required"));
      }
      const decoded = jwtSecret ? jwt.verify(authToken, jwtSecret) : verifyAuthToken(authToken);
      if (decoded.role !== "patient" && decoded.role !== "doctor") {
        return next(new Error("Only patients and doctors can access video signaling"));
      }
      const sessionCheck = await verifyActiveSession(decoded);
      if (!sessionCheck.ok) {
        return next(new Error(sessionCheck.message || "Session invalid or suspended"));
      }
      socket.data.user = decoded;
      socket.data.activeAppointmentId = null;
      return next();
    } catch {
      return next(new Error("Invalid or expired authentication token"));
    }
  });

  function leaveCurrentRoom(socket, reason = "left") {
    const apptId = socket.data.activeAppointmentId;
    if (!apptId) return;
    const roomKey = getRoomKey(apptId);
    socket.leave(roomKey);
    socket.data.activeAppointmentId = null;
    socket.to(roomKey).emit("peer:left", {
      appointmentId: apptId,
      role: socket.data.user?.role,
      reason,
    });
  }

  nsp.on("connection", (socket) => {
    const allowJoinEvent = createSlidingWindowCounter(JOIN_RATE_LIMIT);
    const allowAdmitEvent = createSlidingWindowCounter(ADMIT_RATE_LIMIT);
    const allowSignalEvent = createSlidingWindowCounter(SIGNAL_RATE_LIMIT);

    socket.on("consultation:join", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      try {
        if (!socket.data.user?.id) {
          return reply({ ok: false, code: "UNAUTHORIZED", message: "Authentication required." });
        }
        if (!allowJoinEvent() || !allowUserJoinEvent(`user:${socket.data.user.id}`)) {
          return reply({
            ok: false,
            code: "RATE_LIMIT_EXCEEDED",
            message: "Too many consultation join attempts. Please wait a moment.",
          });
        }

        if (!isVideoFeatureEnabled()) {
          return reply({
            ok: false,
            code: "VIDEO_FEATURE_DISABLED",
            message: "Online video consultations are currently disabled.",
          });
        }

        const redisReady = await ensureRedisAdapterReady();
        if (!redisReady && redisState.mandatory) {
          return reply({
            ok: false,
            code: "SIGNALING_UNAVAILABLE",
            message: "Video signaling service is temporarily unavailable. Please try again shortly.",
          });
        }

        const appointmentId = Number(payload?.appointmentId);
        if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
          return reply({ ok: false, message: "Invalid appointment ID." });
        }

        let appt;
        try {
          appt = await loadVideoAppointmentForActor(appointmentId, socket.data.user);
        } catch (authErr) {
          return reply({ ok: false, message: authErr.message || "Unauthorized room access." });
        }

        if (!appt.doctor_is_verified || appt.doctor_verification_status !== "approved") {
          return reply({ ok: false, message: "Doctor PMDC verification is not active." });
        }

        const eligible = validateEligibleVideoAppointment(appt);
        if (!eligible.ok) {
          return reply({
            ok: false,
            code: eligible.code,
            message: eligible.message,
          });
        }

        if (socket.data.activeAppointmentId && socket.data.activeAppointmentId !== appointmentId) {
          leaveCurrentRoom(socket, "switched");
        }

        const roomKey = getRoomKey(appointmentId);
        const existingSockets = await nsp.in(roomKey).fetchSockets();

        let peerPresent = false;
        let peerRole = null;
        for (const existing of existingSockets) {
          if (existing.id === socket.id) continue;
          if (
            existing.data.user?.id === socket.data.user.id ||
            existing.data.user?.role === socket.data.user.role
          ) {
            const supersedePayload = {
              socketId: existing.id,
              roomKey,
              appointmentId,
              message: "Session opened in another window or refreshed.",
            };

            const handledLocally = await supersedeLocalSocket(nsp, existing.id, supersedePayload);
            if (!handledLocally) {
              let handledByOwner = false;
              if (typeof nsp.serverSideEmitWithAck === "function") {
                let ackTimer = null;
                try {
                  const responses = await Promise.race([
                    nsp.serverSideEmitWithAck("internal:supersede_socket", supersedePayload),
                    new Promise((_, reject) => {
                      ackTimer = setTimeout(
                        () => reject(new Error("Remote supersede acknowledgment timeout")),
                        2000
                      );
                      if (typeof ackTimer.unref === "function") {
                        ackTimer.unref();
                      }
                    }),
                  ]);
                  handledByOwner = Array.isArray(responses)
                    ? responses.some((res) => res?.found === true)
                    : false;
                } catch {
                  handledByOwner = false;
                } finally {
                  if (ackTimer) clearTimeout(ackTimer);
                }
              }

              if (!handledByOwner) {
                nsp.to(existing.id).emit("consultation:superseded", {
                  appointmentId,
                  message: supersedePayload.message,
                });
                if (existing.data) {
                  existing.data.activeAppointmentId = null;
                }
                if (typeof existing.leave === "function") {
                  existing.leave(roomKey);
                }
                if (typeof existing.disconnect === "function") {
                  existing.disconnect(true);
                }
              }
            }
          } else {
            peerPresent = true;
            peerRole = existing.data.user?.role || null;
          }
        }

        socket.join(roomKey);
        socket.data.activeAppointmentId = appointmentId;

        socket.to(roomKey).emit("peer:joined", {
          appointmentId,
          role: socket.data.user.role,
          name: socket.data.user.role === "doctor" ? appt.doctor_name : appt.patient_name,
        });

        return reply({
          ok: true,
          appointmentId,
          role: socket.data.user.role,
          peerPresent,
          peerRole,
          doctorReady: Boolean(
            appt.video_doctor_ready_at ||
              appt.video_call_status === "in_progress" ||
              appt.video_call_status === "in_consultation"
          ),
          patientWaiting: Boolean(appt.video_patient_waiting_at),
        });
      } catch (err) {
        console.error("Signaling join error:", err.message);
        return reply({ ok: false, message: "Unable to join video signaling room." });
      }
    });

    socket.on("consultation:admit", (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      if (!allowAdmitEvent()) {
        return reply({
          ok: false,
          code: "RATE_LIMIT_EXCEEDED",
          message: "Too many admit attempts. Please slow down.",
        });
      }
      const appointmentId = Number(payload?.appointmentId);
      if (socket.data.user?.role !== "doctor") {
        return reply({ ok: false, message: "Only the assigned doctor can admit a patient." });
      }
      if (!Number.isInteger(appointmentId) || socket.data.activeAppointmentId !== appointmentId) {
        return reply({ ok: false, message: "Join the consultation room before admitting." });
      }
      emitDoctorReady(appointmentId);
      return reply({ ok: true });
    });

    socket.on("webrtc:signal", (payload) => {
      if (!allowSignalEvent()) {
        socket.emit("webrtc:error", {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Too many signaling messages. Please slow down.",
        });
        return;
      }

      const appointmentId = Number(payload?.appointmentId);
      if (
        !Number.isInteger(appointmentId) ||
        appointmentId <= 0 ||
        socket.data.activeAppointmentId !== appointmentId
      ) {
        return;
      }

      const description = payload?.description || null;
      const candidate = payload?.candidate || null;
      if (!description && !candidate) return;

      if (description) {
        const validTypes = ["offer", "answer", "pranswer", "rollback"];
        if (typeof description !== "object" || !validTypes.includes(description.type)) {
          return;
        }
        if (description.sdp !== undefined && typeof description.sdp !== "string") {
          return;
        }
      }
      if (candidate) {
        if (typeof candidate !== "object") return;
        if (candidate.candidate !== undefined && typeof candidate.candidate !== "string") return;
      }

      const approxBytes = JSON.stringify({ description, candidate }).length;
      if (approxBytes > SIGNALING_MAX_PAYLOAD_BYTES) {
        socket.emit("webrtc:error", {
          code: "PAYLOAD_TOO_LARGE",
          message: "Signaling payload exceeds maximum allowed size.",
        });
        return;
      }

      const roomKey = getRoomKey(appointmentId);
      // Derive fromRole strictly from authenticated JWT user (cannot spoof roles)
      socket.to(roomKey).emit("webrtc:signal", {
        appointmentId,
        fromRole: socket.data.user.role,
        description,
        candidate,
      });
    });

    socket.on("consultation:leave", () => {
      leaveCurrentRoom(socket, "left");
    });

    socket.on("disconnect", (reason) => {
      leaveCurrentRoom(socket, reason || "disconnected");
    });
  });

  attachDeliveryTrackingNamespace(io, {
    ensureRedisReady: ensureRedisAdapterReady,
    redisState,
  });

  return io;
}

function emitDoctorReady(appointmentId, { doctorName = null } = {}) {
  if (!signalingNamespaceRef) return;
  const roomKey = getRoomKey(appointmentId);
  signalingNamespaceRef.to(roomKey).emit("consultation:doctor_ready", {
    appointmentId: Number(appointmentId),
    ...(doctorName ? { doctorName } : {}),
  });
}

function emitPatientWaiting(appointmentId, { patientName = null } = {}) {
  if (!signalingNamespaceRef) return;
  const roomKey = getRoomKey(appointmentId);
  signalingNamespaceRef.to(roomKey).emit("consultation:patient_waiting", {
    appointmentId: Number(appointmentId),
    ...(patientName ? { patientName } : {}),
  });
}

async function emitConsultationEnded(appointmentId, reason = "completed") {
  if (!signalingNamespaceRef) return;
  const roomKey = getRoomKey(appointmentId);
  signalingNamespaceRef.to(roomKey).emit("consultation:ended", {
    appointmentId: Number(appointmentId),
    reason,
  });
  const ready =
    typeof ensureSignalingReadyRef === "function"
      ? await ensureSignalingReadyRef(1500)
      : true;
  if (ready) {
    const sockets = await signalingNamespaceRef.in(roomKey).fetchSockets().catch(() => []);
    for (const s of sockets) {
      if (s.data) {
        s.data.activeAppointmentId = null;
      }
      if (typeof s.leave === "function") {
        s.leave(roomKey);
      }
    }
  }
  if (typeof signalingNamespaceRef.in(roomKey).socketsLeave === "function") {
    signalingNamespaceRef.in(roomKey).socketsLeave(roomKey);
  }
}

module.exports = {
  attachVideoSignaling,
  emitDoctorReady,
  emitPatientWaiting,
  emitConsultationEnded,
  parseRedisUrl,
  isRedisSignalingRequired,
};
