const crypto = require("crypto");
const defaultDb = require("../config/db");
const { isProductionEnv, isVercelRuntime } = require("../config/env");
const appointmentModel = require("../models/appointmentModel");
const {
  notifyDoctorVideoPatientWaiting,
  notifyPatientVideoStarted,
  notifyPatientVideoEnded,
  notifyVideoConnectionFailed,
} = require("./notificationService");
const { AppError } = require("../utils/responseUtils");

const CONSULTATION_MODES = {
  IN_PERSON: "in_person",
  ONLINE_VIDEO: "online_video",
};

const VIDEO_CALL_STATUSES = {
  NOT_STARTED: "not_started",
  SCHEDULED: "scheduled",
  WAITING: "waiting",
  CONNECTING: "connecting",
  IN_CONSULTATION: "in_consultation",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  ENDED: "ended",
  CANCELLED: "cancelled",
  CONNECTION_FAILED: "connection_failed",
};

const DEFAULT_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
];

const STUN_ONLY_NOTICE =
  "Native WebRTC P2P mode (public STUN only): TURN relay credentials are not configured in this environment. Calls on strict symmetric NATs, hospital firewalls, or carrier CGNAT may fail to connect without an external TURN server.";

const TURN_ENABLED_NOTICE =
  "Native WebRTC P2P mode with configured STUN/TURN relays. Calls are end-to-end encrypted by WebRTC DTLS-SRTP and are never recorded, though extreme firewall policies or device permissions may still affect connectivity.";

function isVideoFeatureEnabled() {
  const raw = process.env.VIDEO_CONSULTATION_ENABLED;
  if (raw !== undefined && String(raw).trim() !== "") {
    return String(raw).trim().toLowerCase() === "true";
  }
  // Enable consistently for local development startup when unset; production/Vercel still requires explicit opt-in
  return !isProductionEnv() && !isVercelRuntime();
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function isValidIceUri(rawUri, allowedSchemes) {
  if (typeof rawUri !== "string") return false;
  const trimmed = rawUri.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes("@") || trimmed.includes("#")) {
    return false;
  }

  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0) return false;
  const scheme = `${trimmed.slice(0, colonIdx).toLowerCase()}:`;
  if (!allowedSchemes.includes(scheme)) return false;

  const rest = trimmed.slice(colonIdx + 1);
  if (!rest || rest.startsWith("//")) return false;

  const [hostPort, query = "", extra] = rest.split("?");
  if (extra !== undefined || !hostPort) return false;

  // Validate host[:port] (IPv4/hostname or bracketed IPv6)
  if (hostPort.startsWith("[")) {
    const closeIdx = hostPort.indexOf("]");
    if (closeIdx <= 1) return false;
    const afterBracket = hostPort.slice(closeIdx + 1);
    if (afterBracket) {
      if (!/^:\d{1,5}$/.test(afterBracket)) return false;
      const port = Number(afterBracket.slice(1));
      if (port < 1 || port > 65535) return false;
    }
  } else {
    const colonCount = (hostPort.match(/:/g) || []).length;
    if (colonCount > 1) return false;
    const [host, portStr] = hostPort.split(":");
    if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) return false;
    if (portStr !== undefined) {
      if (!/^\d{1,5}$/.test(portStr)) return false;
      const port = Number(portStr);
      if (port < 1 || port > 65535) return false;
    }
  }

  if (query) {
    if (scheme === "stun:") return false;
    const match = query.match(/^transport=(udp|tcp)$/i);
    if (!match) return false;
    if (scheme === "turns:" && match[1].toLowerCase() !== "tcp") {
      return false;
    }
  }

  return true;
}

function parseIceUrlList(raw, prefixes) {
  if (!raw || !String(raw).trim()) {
    return { valid: [], invalidCount: 0 };
  }
  const valid = [];
  let invalidCount = 0;
  for (const part of String(raw).split(",")) {
    const item = part.trim();
    if (!item) continue;
    if (isValidIceUri(item, prefixes)) {
      valid.push(item);
    } else {
      invalidCount += 1;
    }
  }
  return { valid, invalidCount };
}

function buildEphemeralTurnCredentials({ sharedSecret, actorRole = "participant", appointmentId = "session" }) {
  const ttlRaw = parsePositiveInt(process.env.WEBRTC_TURN_TTL_SECONDS, 3600);
  const ttlSeconds = Math.max(60, Math.min(86400, ttlRaw));
  const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
  const safeRole = String(actorRole || "participant")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 16) || "participant";
  const safeAppt = Number.isInteger(Number(appointmentId)) ? Number(appointmentId) : "session";
  const username = `${expiry}:${safeRole}-${safeAppt}`;
  const credential = crypto.createHmac("sha1", sharedSecret).update(username).digest("base64");
  return { username, credential };
}

function getIceServersConfig({ actorRole, appointmentId } = {}) {
  const stunParsed = parseIceUrlList(process.env.WEBRTC_STUN_URLS, ["stun:"]);
  const stunUrls = stunParsed.valid.length > 0 ? stunParsed.valid : DEFAULT_STUN_URLS;

  const rawTurnUrls = String(process.env.WEBRTC_TURN_URLS || "").trim();
  const turnParsed = parseIceUrlList(rawTurnUrls, ["turn:", "turns:"]);
  const turnSharedSecret = String(process.env.WEBRTC_TURN_SHARED_SECRET || "").trim();
  const turnUsername = String(process.env.WEBRTC_TURN_USERNAME || "").trim();
  const turnCredential = String(process.env.WEBRTC_TURN_CREDENTIAL || "").trim();

  const anyTurnConfigPresent = Boolean(
    rawTurnUrls || turnSharedSecret || turnUsername || turnCredential
  );

  const iceServers = stunUrls.map((urls) => ({ urls }));
  let hasTurn = false;
  let turnStatus = "not_configured";

  if (anyTurnConfigPresent) {
    const urlsValid = turnParsed.valid.length > 0 && turnParsed.invalidCount === 0;
    const hasEphemeralSecret = Boolean(turnSharedSecret);
    const hasStaticPair = Boolean(turnUsername && turnCredential);
    const hasPartialStatic = Boolean(turnUsername) !== Boolean(turnCredential);

    if (urlsValid && hasEphemeralSecret && !hasPartialStatic) {
      const ephemeral = buildEphemeralTurnCredentials({
        sharedSecret: turnSharedSecret,
        actorRole,
        appointmentId,
      });
      iceServers.push({
        urls: turnParsed.valid,
        username: ephemeral.username,
        credential: ephemeral.credential,
      });
      hasTurn = true;
      turnStatus = "configured_ephemeral";
    } else if (urlsValid && hasStaticPair && !hasEphemeralSecret) {
      iceServers.push({
        urls: turnParsed.valid,
        username: turnUsername,
        credential: turnCredential,
      });
      hasTurn = true;
      turnStatus = "configured_static";
    } else {
      turnStatus = "invalid_configuration";
    }
  }

  return {
    stunUrls,
    hasTurn,
    turnStatus,
    iceServers,
  };
}

function getVideoProviderConfig() {
  const provider = String(process.env.VIDEO_PROVIDER || "webrtc_p2p").trim() || "webrtc_p2p";
  const { stunUrls, hasTurn, turnStatus } = getIceServersConfig();

  return {
    enabled: isVideoFeatureEnabled(),
    provider,
    signalingNamespace: "/video-signaling",
    stunUrls,
    hasTurn,
    turnStatus,
    earlyJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_EARLY_MINUTES, 30),
    lateJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_LATE_MINUTES, 180),
    isPrototype: !hasTurn,
    notice: hasTurn ? TURN_ENABLED_NOTICE : STUN_ONLY_NOTICE,
  };
}

function generateVideoRoomName(appointmentId) {
  const randomPart = crypto.randomBytes(12).toString("hex");
  const safeId = Number.isInteger(Number(appointmentId)) ? Number(appointmentId) : "appt";
  return `dm-vc-${safeId}-${randomPart}`;
}

function formatPktTimestamp(ms) {
  const pktDate = new Date(ms + 5 * 60 * 60 * 1000);
  const yyyy = pktDate.getUTCFullYear();
  const mm = String(pktDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(pktDate.getUTCDate()).padStart(2, "0");
  const hh = String(pktDate.getUTCHours()).padStart(2, "0");
  const min = String(pktDate.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min} PKT`;
}

function resolveConsultationLifecycle(appt) {
  if (!appt) return VIDEO_CALL_STATUSES.SCHEDULED;
  if (appt.status === "cancelled") {
    return VIDEO_CALL_STATUSES.CANCELLED;
  }
  if (
    appt.status === "completed" ||
    appt.video_call_status === VIDEO_CALL_STATUSES.ENDED ||
    appt.video_call_status === VIDEO_CALL_STATUSES.COMPLETED
  ) {
    return VIDEO_CALL_STATUSES.COMPLETED;
  }
  if (
    appt.video_call_status === VIDEO_CALL_STATUSES.IN_PROGRESS ||
    appt.video_call_status === VIDEO_CALL_STATUSES.IN_CONSULTATION
  ) {
    return VIDEO_CALL_STATUSES.IN_CONSULTATION;
  }
  if (appt.video_call_status === VIDEO_CALL_STATUSES.CONNECTING) {
    return VIDEO_CALL_STATUSES.CONNECTING;
  }
  if (appt.video_call_status === VIDEO_CALL_STATUSES.CONNECTION_FAILED) {
    return VIDEO_CALL_STATUSES.CONNECTION_FAILED;
  }
  if (appt.video_call_status === VIDEO_CALL_STATUSES.WAITING || Boolean(appt.video_patient_waiting_at)) {
    return VIDEO_CALL_STATUSES.WAITING;
  }
  return VIDEO_CALL_STATUSES.SCHEDULED;
}

function evaluatePktJoinWindow(
  appointmentDate,
  appointmentTime,
  { now = new Date(), videoCallStatus = VIDEO_CALL_STATUSES.NOT_STARTED } = {}
) {
  const dateStr = String(appointmentDate || "").split("T")[0];
  const timeMatch = String(appointmentTime || "").match(/^([01]\d|2[0-3]):([0-5]\d)/);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !timeMatch) {
    return {
      allowed: false,
      code: "INVALID_SCHEDULE",
      message: "Appointment schedule is invalid.",
    };
  }

  const hhmm = `${timeMatch[1]}:${timeMatch[2]}`;
  const scheduledStartMs = Date.parse(`${dateStr}T${hhmm}:00+05:00`);
  if (!Number.isFinite(scheduledStartMs)) {
    return {
      allowed: false,
      code: "INVALID_SCHEDULE",
      message: "Unable to evaluate appointment join window.",
    };
  }

  const config = getVideoProviderConfig();
  const windowStartMs = scheduledStartMs - config.earlyJoinMinutes * 60 * 1000;
  const graceMinutes =
    videoCallStatus === VIDEO_CALL_STATUSES.IN_PROGRESS ||
    videoCallStatus === VIDEO_CALL_STATUSES.IN_CONSULTATION
      ? 60
      : 0;
  const windowEndMs = scheduledStartMs + (config.lateJoinMinutes + graceMinutes) * 60 * 1000;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);

  if (nowMs < windowStartMs) {
    const minutesUntilOpen = Math.ceil((windowStartMs - nowMs) / 60000);
    return {
      allowed: false,
      code: "TOO_EARLY",
      minutesUntilOpen,
      windowStartPkt: formatPktTimestamp(windowStartMs),
      windowEndPkt: formatPktTimestamp(windowEndMs),
      message: `Video room opens ${config.earlyJoinMinutes} minutes before your scheduled PKT slot (${formatPktTimestamp(
        windowStartMs
      )}).`,
    };
  }

  if (nowMs > windowEndMs) {
    return {
      allowed: false,
      code: "WINDOW_EXPIRED",
      minutesUntilOpen: 0,
      windowStartPkt: formatPktTimestamp(windowStartMs),
      windowEndPkt: formatPktTimestamp(windowEndMs),
      message: `The video consultation join window closed at ${formatPktTimestamp(windowEndMs)}.`,
    };
  }

  return {
    allowed: true,
    code: "OK",
    minutesUntilOpen: 0,
    windowStartPkt: formatPktTimestamp(windowStartMs),
    windowEndPkt: formatPktTimestamp(windowEndMs),
    message: "Within active consultation join window.",
  };
}

function buildVideoSessionPayload({ roomName, displayName, userRole, appointmentId }) {
  const config = getVideoProviderConfig();
  const { iceServers, hasTurn, turnStatus } = getIceServersConfig({
    actorRole: userRole,
    appointmentId,
  });

  return {
    provider: "webrtc_p2p",
    roomName,
    signalingNamespace: config.signalingNamespace,
    iceServers,
    hasTurn,
    turnStatus,
    displayName: String(displayName || "Doctor Markaz User").trim().slice(0, 80),
    participantRole: userRole,
    politePeer: userRole === "patient",
    isPrototype: !hasTurn,
    notice: config.notice,
  };
}

async function loadVideoAppointmentForActor(appointmentId, user) {
  const appt = await appointmentModel.findVideoAppointmentContext(appointmentId);
  if (!appt) {
    throw new AppError(404, "Appointment not found.");
  }

  const isOwner =
    (user.role === "patient" && appt.patient_id !== null && appt.patient_user_id === user.id) ||
    (user.role === "doctor" && appt.doctor_user_id === user.id);

  if (!isOwner) {
    throw new AppError(403, "You do not have permission to access this video consultation.");
  }

  return appt;
}

function validateEligibleVideoAppointment(appt) {
  if (appt.consultation_mode !== CONSULTATION_MODES.ONLINE_VIDEO) {
    return {
      ok: false,
      status: 400,
      code: "NOT_VIDEO_APPOINTMENT",
      message: "This appointment is an In-Person clinic visit and does not have a video room.",
    };
  }

  if (appt.status === "pending") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_PENDING",
      message: "Video consultation will unlock after the doctor confirms this appointment.",
    };
  }

  if (appt.status === "cancelled") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_CANCELLED",
      message: "Cancelled appointments cannot join a video consultation.",
    };
  }

  if (
    appt.status === "completed" ||
    appt.video_call_status === VIDEO_CALL_STATUSES.ENDED ||
    appt.video_call_status === VIDEO_CALL_STATUSES.COMPLETED
  ) {
    return {
      ok: false,
      status: 403,
      code: "CONSULTATION_ENDED",
      message: "This video consultation has already ended.",
    };
  }

  if (appt.status !== "confirmed") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_NOT_CONFIRMED",
      message: "Only confirmed Online Video appointments can join a call.",
    };
  }

  const windowCheck = evaluatePktJoinWindow(appt.appointment_date, appt.appointment_time, {
    videoCallStatus: appt.video_call_status,
  });

  if (!windowCheck.allowed) {
    return {
      ok: false,
      status: 403,
      code: windowCheck.code,
      message: windowCheck.message,
      joinWindow: {
        windowStartPkt: windowCheck.windowStartPkt,
        windowEndPkt: windowCheck.windowEndPkt,
        minutesUntilOpen: windowCheck.minutesUntilOpen || 0,
      },
    };
  }

  return {
    ok: true,
    joinWindow: {
      windowStartPkt: windowCheck.windowStartPkt,
      windowEndPkt: windowCheck.windowEndPkt,
    },
  };
}

async function ensureRoomNameForAppointment(appt) {
  if (appt.video_room_name) {
    return appt.video_room_name;
  }
  const generated = generateVideoRoomName(appt.id);
  return appointmentModel.ensureRoomName({
    appointmentId: appt.id,
    generatedRoomName: generated,
  });
}

function formatAppointmentVideoState(appt, user) {
  const lifecycle = resolveConsultationLifecycle(appt);
  const doctorReady =
    lifecycle === VIDEO_CALL_STATUSES.IN_CONSULTATION || Boolean(appt.video_doctor_ready_at);

  return {
    id: appt.id,
    doctor_id: appt.doctor_id,
    appointment_date: appt.appointment_date,
    appointment_time: appt.appointment_time,
    status: appt.status,
    queue_status: appt.queue_status,
    token_number: appt.token_number,
    reason: appt.reason,
    consultation_mode: appt.consultation_mode,
    video_call_status: appt.video_call_status,
    consultation_lifecycle: lifecycle,
    video_started_at: appt.video_started_at,
    video_ended_at: appt.video_ended_at,
    video_patient_waiting_at: appt.video_patient_waiting_at || null,
    video_doctor_ready_at: appt.video_doctor_ready_at || null,
    video_last_connection_error: appt.video_last_connection_error || null,
    doctor_name: appt.doctor_name,
    clinic_name: appt.clinic_name,
    specialization: appt.specialization,
    patient_name: appt.patient_name,
    can_complete: user.role === "doctor",
    doctor_has_joined: doctorReady,
    patient_waiting: Boolean(appt.video_patient_waiting_at) && lifecycle !== VIDEO_CALL_STATUSES.COMPLETED,
  };
}

async function getVideoSession({ appointmentId, user }) {
  if (user.role !== "patient" && user.role !== "doctor") {
    throw new AppError(403, "Only the assigned doctor or patient can access video consultation rooms.");
  }

  if (!isVideoFeatureEnabled()) {
    throw new AppError(503, "Online video consultations are currently disabled on this deployment.", {
      code: "VIDEO_FEATURE_DISABLED",
    });
  }

  const appt = await loadVideoAppointmentForActor(appointmentId, user);

  if (!appt.doctor_is_verified || appt.doctor_verification_status !== "approved") {
    throw new AppError(403, "Doctor PMDC verification is not currently active.", {
      code: "DOCTOR_NOT_VERIFIED",
    });
  }

  const eligible = validateEligibleVideoAppointment(appt);
  if (!eligible.ok) {
    throw new AppError(eligible.status, eligible.message, {
      code: eligible.code,
      extra: {
        joinWindow: eligible.joinWindow || null,
        appointment: {
          id: appt.id,
          appointment_date: appt.appointment_date,
          appointment_time: appt.appointment_time,
          status: appt.status,
          consultation_mode: appt.consultation_mode,
          video_call_status: appt.video_call_status,
          consultation_lifecycle: resolveConsultationLifecycle(appt),
          doctor_name: appt.doctor_name,
          patient_name: appt.patient_name,
          specialization: appt.specialization,
        },
      },
    });
  }

  const roomName = await ensureRoomNameForAppointment(appt);
  const displayName = user.role === "doctor" ? appt.doctor_name : appt.patient_name;

  return {
    appointment: formatAppointmentVideoState(appt, user),
    session: buildVideoSessionPayload({
      roomName,
      displayName,
      userRole: user.role,
      appointmentId: appt.id,
    }),
    joinWindow: eligible.joinWindow,
  };
}

async function enterPatientWaitingRoom({ appointmentId, user }) {
  if (user.role !== "patient") {
    throw new AppError(403, "Only the assigned patient can enter the patient waiting room.");
  }

  if (!isVideoFeatureEnabled()) {
    throw new AppError(503, "Online video consultations are currently disabled.", {
      code: "VIDEO_FEATURE_DISABLED",
    });
  }

  const appt = await loadVideoAppointmentForActor(appointmentId, user);
  if (!appt.doctor_is_verified || appt.doctor_verification_status !== "approved") {
    throw new AppError(403, "Doctor PMDC verification is not currently active.");
  }

  const eligible = validateEligibleVideoAppointment(appt);
  if (!eligible.ok) {
    throw new AppError(eligible.status, eligible.message, { code: eligible.code });
  }

  const roomName = await ensureRoomNameForAppointment(appt);
  const waitingRow = await appointmentModel.markPatientVideoWaiting({
    appointmentId: appt.id,
    patientId: appt.patient_id,
  });

  if (!waitingRow) {
    throw new AppError(409, "Unable to join video waiting room for this appointment.");
  }

  const { emitPatientWaiting } = require("./signalingService");
  emitPatientWaiting(appt.id, { patientName: appt.patient_name });

  try {
    await notifyDoctorVideoPatientWaiting(defaultDb, appt.id);
  } catch (notifErr) {
    console.error("Waiting room notification warning:", notifErr.message);
  }

  const refreshed = await loadVideoAppointmentForActor(appointmentId, user);
  return {
    message: "Entered waiting room. Your doctor has been notified.",
    appointment: formatAppointmentVideoState(refreshed, user),
    session: buildVideoSessionPayload({
      roomName,
      displayName: appt.patient_name,
      userRole: "patient",
      appointmentId: appt.id,
    }),
    joinWindow: eligible.joinWindow,
  };
}

async function startVideoConsultation({ appointmentId, user }) {
  if (user.role !== "doctor") {
    throw new AppError(403, "Only the assigned doctor can start or admit this video consultation.");
  }

  if (!isVideoFeatureEnabled()) {
    throw new AppError(503, "Online video consultations are currently disabled on this deployment.", {
      code: "VIDEO_FEATURE_DISABLED",
    });
  }

  const appt = await loadVideoAppointmentForActor(appointmentId, user);
  if (!appt.doctor_is_verified || appt.doctor_verification_status !== "approved") {
    throw new AppError(403, "Doctor PMDC verification is not currently active.", {
      code: "DOCTOR_NOT_VERIFIED",
    });
  }

  const eligible = validateEligibleVideoAppointment(appt);
  if (!eligible.ok) {
    throw new AppError(eligible.status, eligible.message, { code: eligible.code });
  }

  const alreadyActive =
    appt.video_call_status === VIDEO_CALL_STATUSES.IN_PROGRESS ||
    appt.video_call_status === VIDEO_CALL_STATUSES.IN_CONSULTATION;

  const roomName = await ensureRoomNameForAppointment(appt);
  const updated = await appointmentModel.markVideoStarted({
    appointmentId,
    doctorId: appt.doctor_id,
  });

  if (!updated) {
    throw new AppError(409, "Unable to start consultation (already ended or invalid status).");
  }

  const { emitDoctorReady } = require("./signalingService");
  emitDoctorReady(appointmentId, { doctorName: appt.doctor_name });

  try {
    await notifyPatientVideoStarted(defaultDb, appointmentId);
  } catch (notifError) {
    console.error("Video started notification error:", notifError.message);
  }

  return {
    message: alreadyActive
      ? "Rejoined active video consultation."
      : "Video consultation started and patient notified.",
    already_active: alreadyActive,
    appointment: {
      ...updated,
      consultation_lifecycle: resolveConsultationLifecycle(updated),
      doctor_has_joined: true,
    },
    session: buildVideoSessionPayload({
      roomName,
      displayName: appt.doctor_name,
      userRole: "doctor",
      appointmentId: appt.id,
    }),
  };
}

async function reportVideoConnectionState({ appointmentId, user, state, reason }) {
  if (user.role !== "patient" && user.role !== "doctor") {
    throw new AppError(403, "Unauthorized role.");
  }
  if (!isVideoFeatureEnabled()) {
    throw new AppError(503, "Online video consultations are disabled.");
  }

  const allowedStates = new Set(["connecting", "in_consultation", "connection_failed"]);
  if (!allowedStates.has(state)) {
    throw new AppError(400, "Invalid connection state.");
  }

  const appt = await loadVideoAppointmentForActor(appointmentId, user);
  const eligible = validateEligibleVideoAppointment(appt);
  if (!eligible.ok) {
    throw new AppError(eligible.status, eligible.message, { code: eligible.code });
  }

  const updated = await appointmentModel.updateVideoConnectionOutcome({
    appointmentId,
    status: state,
    errorMessage: reason ? String(reason).slice(0, 250) : null,
  });

  if (state === "connection_failed") {
    try {
      await notifyVideoConnectionFailed(defaultDb, {
        appointmentId,
        actorRole: user.role,
      });
    } catch (notifErr) {
      console.error("Video connection failed notification warning:", notifErr.message);
    }
  }

  return {
    appointment: updated || {
      id: appt.id,
      status: appt.status,
      video_call_status: state === "in_consultation" ? "in_progress" : state,
    },
    consultation_lifecycle: updated ? resolveConsultationLifecycle(updated) : state,
  };
}

async function endVideoConsultation({ appointmentId, user, shouldComplete }) {
  if (user.role !== "doctor") {
    throw new AppError(403, "Only the assigned doctor can end or complete this consultation.");
  }

  if (!isVideoFeatureEnabled()) {
    throw new AppError(503, "Online video consultations are currently disabled on this deployment.", {
      code: "VIDEO_FEATURE_DISABLED",
    });
  }

  const appt = await loadVideoAppointmentForActor(appointmentId, user);
  if (appt.consultation_mode !== CONSULTATION_MODES.ONLINE_VIDEO) {
    throw new AppError(400, "This is not an Online Video Consultation.");
  }

  if (appt.status === "cancelled") {
    throw new AppError(400, "Cancelled appointments cannot be completed.");
  }

  if (
    appt.status === "completed" ||
    appt.video_call_status === VIDEO_CALL_STATUSES.ENDED ||
    appt.video_call_status === VIDEO_CALL_STATUSES.COMPLETED
  ) {
    throw new AppError(409, "This video consultation has already ended.");
  }

  if (shouldComplete && appt.is_future) {
    throw new AppError(
      400,
      "Cannot mark a future appointment as completed before its appointment date."
    );
  }

  const updated = await appointmentModel.markVideoEnded({
    appointmentId,
    shouldComplete,
    doctorId: appt.doctor_id,
  });

  if (!updated) {
    throw new AppError(409, "This video consultation has already ended.");
  }

  if (shouldComplete) {
    await appointmentModel.clearDailyQueueCurrentReference({
      doctorId: appt.doctor_id,
      appointmentId,
    });
  }

  const { emitConsultationEnded } = require("./signalingService");
  await emitConsultationEnded(appointmentId, shouldComplete ? "completed" : "ended");

  try {
    await notifyPatientVideoEnded(defaultDb, appointmentId, { completed: Boolean(shouldComplete) });
  } catch (notifErr) {
    console.error("Video ended notification warning:", notifErr.message);
  }

  return {
    message: shouldComplete
      ? "Video consultation ended and appointment marked completed."
      : "Video call ended.",
    appointment: {
      ...updated,
      consultation_lifecycle: VIDEO_CALL_STATUSES.COMPLETED,
    },
  };
}

function getDashboardVideoEligibility(appt) {
  if (!appt || appt.consultation_mode !== CONSULTATION_MODES.ONLINE_VIDEO) {
    return {
      consultation_lifecycle: null,
      video_join_eligibility: {
        eligible: false,
        code: "NOT_VIDEO_APPOINTMENT",
        message: "In-person clinic visit.",
      },
    };
  }

  const lifecycle = resolveConsultationLifecycle(appt);
  if (!isVideoFeatureEnabled()) {
    return {
      consultation_lifecycle: lifecycle,
      video_join_eligibility: {
        eligible: false,
        code: "VIDEO_FEATURE_DISABLED",
        message: "Online video consultations are currently disabled on this deployment.",
      },
    };
  }

  if (
    appt.doctor_is_verified === false ||
    (appt.doctor_verification_status && appt.doctor_verification_status !== "approved")
  ) {
    return {
      consultation_lifecycle: lifecycle,
      video_join_eligibility: {
        eligible: false,
        code: "DOCTOR_NOT_VERIFIED",
        message: "Doctor PMDC verification is not currently active.",
      },
    };
  }

  const check = validateEligibleVideoAppointment(appt);
  if (!check.ok) {
    return {
      consultation_lifecycle: lifecycle,
      video_join_eligibility: {
        eligible: false,
        code: check.code,
        message: check.message,
        joinWindow: check.joinWindow || null,
      },
    };
  }

  return {
    consultation_lifecycle: lifecycle,
    video_join_eligibility: {
      eligible: true,
      code: "OK",
      message: "Within active PKT consultation window.",
      joinWindow: check.joinWindow || null,
    },
  };
}

module.exports = {
  CONSULTATION_MODES,
  VIDEO_CALL_STATUSES,
  STUN_ONLY_NOTICE,
  TURN_ENABLED_NOTICE,
  isVideoFeatureEnabled,
  getIceServersConfig,
  getVideoProviderConfig,
  generateVideoRoomName,
  resolveConsultationLifecycle,
  evaluatePktJoinWindow,
  loadVideoAppointmentForActor,
  validateEligibleVideoAppointment,
  ensureRoomNameForAppointment,
  buildVideoSessionPayload,
  getVideoSession,
  enterPatientWaitingRoom,
  startVideoConsultation,
  reportVideoConnectionState,
  endVideoConsultation,
  getDashboardVideoEligibility,
};
