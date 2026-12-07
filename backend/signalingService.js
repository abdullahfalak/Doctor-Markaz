/**
 * Authenticated Socket.IO WebRTC Signaling Service for Doctor Markaz.
 *
 * Runs over persistent Node HTTP/WebSocket transport (local development & testing,
 * or dedicated persistent Node hosting — NOT supported on Vercel serverless).
 * Enforces JWT authentication + PostgreSQL appointment ownership, status, and PKT window
 * before relaying SDP offers/answers or ICE candidates between doctor and patient.
 */

const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const {
  isVideoFeatureEnabled,
  loadVideoAppointmentForActor,
  validateEligibleVideoAppointment,
} = require("./videoService");

let signalingNamespaceRef = null;

function getRoomKey(appointmentId) {
  return `appt:${Number(appointmentId)}`;
}

function attachVideoSignaling(httpServer, { pool, jwtSecret, isOriginAllowed }) {
  const io = new Server(httpServer, {
    path: "/socket.io",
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

  // Authenticate every signaling socket via the same JWT secret used by Express REST
  nsp.use((socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token;
      if (!authToken || typeof authToken !== "string") {
        return next(new Error("Authentication required"));
      }
      const decoded = jwt.verify(authToken, jwtSecret);
      if (decoded.role !== "patient" && decoded.role !== "doctor") {
        return next(new Error("Only patients and doctors can access video signaling"));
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
    socket.on("consultation:join", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      try {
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

        const loaded = await loadVideoAppointmentForActor(pool, appointmentId, socket.data.user);
        if (!loaded.ok) {
          return reply({ ok: false, message: loaded.message });
        }

        const eligible = validateEligibleVideoAppointment(loaded.appointment);
        if (!eligible.ok) {
          return reply({
            ok: false,
            code: eligible.code,
            message: eligible.message,
          });
        }

        // Leave any previous room held by this socket
        if (socket.data.activeAppointmentId && socket.data.activeAppointmentId !== appointmentId) {
          leaveCurrentRoom(socket, "switched");
        }

        const roomKey = getRoomKey(appointmentId);
        const existingSockets = await nsp.in(roomKey).fetchSockets();

        // Replace any stale socket from the same user/role (e.g., page refresh or duplicate tab)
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
          name:
            socket.data.user.role === "doctor"
              ? loaded.appointment.doctor_name
              : loaded.appointment.patient_name,
        });

        return reply({
          ok: true,
          appointmentId,
          role: socket.data.user.role,
          peerPresent,
          peerRole,
        });
      } catch (err) {
        console.error("Signaling join error:", err.message);
        return reply({ ok: false, message: "Unable to join video signaling room." });
      }
    });

    socket.on("webrtc:signal", (payload) => {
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
      }
      if (candidate && typeof candidate !== "object") {
        return;
      }

      // Guard against oversized payloads
      const approxBytes = JSON.stringify({ description, candidate }).length;
      if (approxBytes > 64 * 1024) return;

      const roomKey = getRoomKey(appointmentId);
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
  emitConsultationEnded,
};
