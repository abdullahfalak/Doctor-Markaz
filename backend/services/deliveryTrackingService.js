const defaultDb = require("../config/db");
const { verifyAuthToken } = require("../utils/jwtUtils");
const { verifyActiveSession } = require("../middleware/authMiddleware");

let trackingNamespaceRef = null;
let ensureTrackingReadyRef = null;

function getAssignmentRoomKey(assignmentId) {
  return `assignment:${Number(assignmentId)}`;
}

function getTrackingUserRoomKey(userId) {
  return `user:${Number(userId)}`;
}

async function ensureTrackingAdapterReady(timeoutMs = 1500) {
  if (typeof ensureTrackingReadyRef !== "function") {
    return true;
  }
  try {
    return Boolean(await ensureTrackingReadyRef(timeoutMs));
  } catch {
    return false;
  }
}

async function authorizeTrackingJoin(assignmentId, user) {
  const parsedId = Number(assignmentId);
  if (!Number.isInteger(parsedId) || parsedId <= 0 || !user?.id) {
    return { ok: false, message: "Invalid assignment reference." };
  }

  const res = await defaultDb.query(
    `SELECT da.id, da.status, da.patient_location_shared,
            pt.user_id AS patient_user_id,
            r.user_id AS rider_user_id,
            r.verification_status AS rider_verification_status
     FROM public.delivery_assignments da
     INNER JOIN public.patients pt ON pt.id = da.patient_id
     INNER JOIN public.delivery_riders r ON r.id = da.rider_id
     WHERE da.id = $1
     LIMIT 1`,
    [parsedId]
  );

  const row = res.rows[0];
  if (!row) {
    return { ok: false, message: "Assignment not found." };
  }

  if (row.status === "completed" || row.status === "cancelled") {
    return {
      ok: false,
      message: "Live tracking is closed because this assignment is completed or cancelled.",
    };
  }

  const isAssignedRider =
    user.role === "rider" &&
    Number(row.rider_user_id) === Number(user.id) &&
    row.rider_verification_status === "approved";
  const isOwningPatient =
    user.role === "patient" && Number(row.patient_user_id) === Number(user.id);

  if (!isAssignedRider && !isOwningPatient) {
    return { ok: false, message: "Not authorized to track this assignment." };
  }

  return { ok: true, assignmentId: row.id };
}

function attachDeliveryTrackingNamespace(io, options = {}) {
  if (!io || typeof io.of !== "function") {
    return null;
  }

  const nsp = io.of("/delivery-tracking");
  trackingNamespaceRef = nsp;
  ensureTrackingReadyRef =
    typeof options.ensureRedisReady === "function"
      ? options.ensureRedisReady
      : typeof io.ensureRedisAdapterReady === "function"
        ? io.ensureRedisAdapterReady
        : null;

  nsp.use(async (socket, next) => {
    try {
      const authToken =
        socket.handshake?.auth?.token ||
        (typeof socket.handshake?.headers?.authorization === "string"
          ? socket.handshake.headers.authorization.split(" ")[1]
          : null);
      if (!authToken) {
        return next(new Error("Authentication required."));
      }
      const decoded = verifyAuthToken(authToken);
      const session = await verifyActiveSession(decoded);
      if (!session.ok) {
        return next(new Error(session.message || "Unauthorized."));
      }
      socket.data.user = { id: decoded.id, role: session.sessionUser.role };
      return next();
    } catch {
      return next(new Error("Invalid or expired authentication token."));
    }
  });

  nsp.on("connection", (socket) => {
    const connectedUserId = Number(socket.data?.user?.id);
    const connectedRole = socket.data?.user?.role;
    if (
      Number.isInteger(connectedUserId) &&
      connectedUserId > 0 &&
      (connectedRole === "patient" || connectedRole === "rider")
    ) {
      void ensureTrackingAdapterReady(1500).then((ready) => {
        if (ready && socket.connected) {
          socket.join(getTrackingUserRoomKey(connectedUserId));
        }
      });
    }

    socket.on("tracking:join", async (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};
      try {
        const ready = await ensureTrackingAdapterReady(1500);
        if (!ready) {
          return reply({
            ok: false,
            code: "TRACKING_UNAVAILABLE",
            message: "Live delivery tracking channel is temporarily unavailable. Using periodic updates.",
          });
        }
        const auth = await authorizeTrackingJoin(payload?.assignmentId, socket.data.user);
        if (!auth.ok) {
          return reply({ ok: false, message: auth.message });
        }
        const roomKey = getAssignmentRoomKey(auth.assignmentId);
        socket.join(roomKey);
        return reply({ ok: true, assignmentId: auth.assignmentId });
      } catch {
        return reply({ ok: false, message: "Unable to join delivery tracking room." });
      }
    });

    socket.on("tracking:leave", (payload) => {
      const id = Number(payload?.assignmentId);
      if (Number.isInteger(id) && id > 0) {
        socket.leave(getAssignmentRoomKey(id));
      }
    });
  });

  return nsp;
}

async function emitDeliveryTrackingEvent(assignmentId, eventName, payload) {
  if (!trackingNamespaceRef) return false;
  const ready = await ensureTrackingAdapterReady(1500);
  if (!ready) return false;
  trackingNamespaceRef
    .to(getAssignmentRoomKey(assignmentId))
    .emit(eventName, payload);
  return true;
}

async function closeDeliveryTrackingRoom(assignmentId, status) {
  if (!trackingNamespaceRef) return false;
  const ready = await ensureTrackingAdapterReady(1500);
  if (!ready) return false;
  const roomKey = getAssignmentRoomKey(assignmentId);
  trackingNamespaceRef.to(roomKey).emit("tracking:stopped", {
    assignmentId: Number(assignmentId),
    status,
  });
  if (typeof trackingNamespaceRef.in(roomKey).socketsLeave === "function") {
    trackingNamespaceRef.in(roomKey).socketsLeave(roomKey);
  }
  return true;
}

async function notifyDeliveryTrackingReassigned({
  assignmentId,
  previousRiderUserId = null,
  newRiderUserId = null,
  status = "pending_acceptance",
  patientLocationShared = false,
  destinationLatitude = null,
  destinationLongitude = null,
}) {
  if (!trackingNamespaceRef) return false;
  const ready = await ensureTrackingAdapterReady(1500);
  if (!ready) return false;

  const parsedId = Number(assignmentId);
  const roomKey = getAssignmentRoomKey(parsedId);

  if (typeof trackingNamespaceRef.in(roomKey).fetchSockets === "function") {
    const roomSockets = await trackingNamespaceRef.in(roomKey).fetchSockets().catch(() => []);
    for (const s of roomSockets) {
      if (s.data?.user?.role !== "rider") continue;
      const socketUserId = Number(s.data.user.id);
      const isPreviousRider =
        previousRiderUserId !== null
          ? socketUserId === Number(previousRiderUserId)
          : newRiderUserId !== null
            ? socketUserId !== Number(newRiderUserId)
            : true;
      if (!isPreviousRider) continue;

      trackingNamespaceRef.to(s.id).emit("tracking:stopped", {
        assignmentId: parsedId,
        status: "cancelled",
        rider_reassigned: true,
      });
      if (typeof s.leave === "function") {
        s.leave(roomKey);
      }
      if (typeof trackingNamespaceRef.in(s.id).socketsLeave === "function") {
        trackingNamespaceRef.in(s.id).socketsLeave(roomKey);
      }
    }
  }

  if (
    previousRiderUserId !== null &&
    Number(previousRiderUserId) !== Number(newRiderUserId)
  ) {
    trackingNamespaceRef
      .to(getTrackingUserRoomKey(previousRiderUserId))
      .emit("tracking:stopped", {
        assignmentId: parsedId,
        status: "cancelled",
        rider_reassigned: true,
      });
  }

  const resetPayload = {
    assignmentId: parsedId,
    status,
    rider_reassigned: true,
    rider_latitude: null,
    rider_longitude: null,
    rider_location_updated_at: null,
    patient_location_shared: Boolean(patientLocationShared),
    destination_latitude: patientLocationShared ? destinationLatitude : null,
    destination_longitude: patientLocationShared ? destinationLongitude : null,
  };

  trackingNamespaceRef.to(roomKey).emit("tracking:status", resetPayload);

  if (newRiderUserId !== null) {
    trackingNamespaceRef
      .to(getTrackingUserRoomKey(newRiderUserId))
      .emit("tracking:status", resetPayload);
  }

  return true;
}

module.exports = {
  attachDeliveryTrackingNamespace,
  emitDeliveryTrackingEvent,
  closeDeliveryTrackingRoom,
  notifyDeliveryTrackingReassigned,
};
