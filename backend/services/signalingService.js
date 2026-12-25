/**
 * Authenticated Socket.IO WebRTC Signaling Service for Doctor Markaz.
 *
 * Enforces JWT authentication + PostgreSQL appointment ownership, PMDC verification,
 * status eligibility, and PKT schedule window before relaying SDP offers/answers or ICE
 * candidates strictly between the assigned doctor and patient.
 */

const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const { verifyAuthToken } = require("../utils/jwtUtils");
const { verifyActiveSession } = require("../middleware/authMiddleware");
const {
  isVideoFeatureEnabled,
  loadVideoAppointmentForActor,
  validateEligibleVideoAppointment,
} = require("./videoService");

let signalingNamespaceRef = null;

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

function attachVideoSignaling(httpServer, { jwtSecret, isOriginAllowed } = {}) {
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

  const nsp = io.of("/video-signaling");
  signalingNamespaceRef = nsp;
  const allowUserJoinEvent = createKeyedJoinLimiter(USER_JOIN_RATE_LIMIT);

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
            existing.emit("consultation:superseded", {
              appointmentId,
              message: "Session opened in another window or refreshed.",
            });
            existing.data.activeAppointmentId = null;
            existing.leave(roomKey);
            existing.disconnect(true);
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
  const sockets = await signalingNamespaceRef.in(roomKey).fetchSockets().catch(() => []);
  for (const s of sockets) {
    s.data.activeAppointmentId = null;
    s.leave(roomKey);
  }
}

module.exports = {
  attachVideoSignaling,
  emitDoctorReady,
  emitPatientWaiting,
  emitConsultationEnded,
};
