/**
 * Native P2P WebRTC Video Consultation Policy, Authorization, and ICE Service.
 *
 * Strictly free development/testing architecture:
 * - Uses native browser RTCPeerConnection + Socket.IO signaling (local Node HTTP server).
 * - Configures free public STUN only for development/testing ICE discovery.
 * - Does NOT configure any public/paid TURN relay server, Jitsi, or third-party video SDK.
 *
 * IMPORTANT LIMITATION:
 * Real-world calls behind symmetric NAT, carrier CGNAT, or strict UDP-blocking firewalls
 * may fail without a self-hosted TURN server, and Vercel serverless does not host persistent
 * Socket.IO WebSockets. Keep VIDEO_CONSULTATION_ENABLED=false in Vercel production.
 */

const crypto = require("crypto");

const CONSULTATION_MODES = {
  IN_PERSON: "in_person",
  ONLINE_VIDEO: "online_video",
};

const VIDEO_CALL_STATUSES = {
  NOT_STARTED: "not_started",
  IN_PROGRESS: "in_progress",
  ENDED: "ended",
};

const DEFAULT_STUN_URLS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
];

const PROTOTYPE_NOTICE =
  "Local Prototype Mode (Native P2P WebRTC + Public STUN Only): Uses direct browser-to-browser RTCPeerConnection with free public STUN for development/testing. No TURN relay is configured, so strict symmetric NAT or hospital/mobile carrier firewalls may prevent connection, and public STUN exposes peer public IPs. Not enabled for production.";

function isVideoFeatureEnabled() {
  return String(process.env.VIDEO_CONSULTATION_ENABLED || "").toLowerCase() === "true";
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function parseStunUrls() {
  const raw = process.env.WEBRTC_STUN_URLS;
  if (!raw || !String(raw).trim()) {
    return DEFAULT_STUN_URLS;
  }
  const parsed = String(raw)
    .split(",")
    .map((u) => u.trim())
    .filter((u) => u.startsWith("stun:"));
  return parsed.length > 0 ? parsed : DEFAULT_STUN_URLS;
}

function getVideoProviderConfig() {
  const provider = String(process.env.VIDEO_PROVIDER || "webrtc_p2p").trim() || "webrtc_p2p";
  const stunUrls = parseStunUrls();

  return {
    enabled: isVideoFeatureEnabled(),
    provider,
    signalingNamespace: "/video-signaling",
    stunUrls,
    earlyJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_EARLY_MINUTES, 30),
    lateJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_LATE_MINUTES, 180),
    isPrototype: true,
    notice: PROTOTYPE_NOTICE,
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

/**
 * Evaluate whether `now` falls within the allowed Pakistan Standard Time (UTC+5) join window
 * for an appointment date (`YYYY-MM-DD`) and time (`HH:MM` or `HH:MM:SS`).
 */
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
  const graceMinutes = videoCallStatus === VIDEO_CALL_STATUSES.IN_PROGRESS ? 60 : 0;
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

/**
 * Load an appointment and enforce strict ownership:
 * only the assigned patient or assigned doctor may access.
 */
async function loadVideoAppointmentForActor(db, appointmentId, user) {
  const res = await db.query(
    `SELECT
       a.id,
       a.patient_id,
       a.doctor_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI:SS') AS appointment_time,
       (a.appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future,
       a.status,
       a.queue_status,
       a.token_number,
       a.reason,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(a.video_provider, 'webrtc_p2p') AS video_provider,
       a.video_room_name,
       COALESCE(a.video_call_status, 'not_started') AS video_call_status,
       a.video_started_at,
       a.video_ended_at,
       d.user_id AS doctor_user_id,
       du.name AS doctor_name,
       d.clinic_name,
       s.name AS specialization,
       p.user_id AS patient_user_id,
       pu.name AS patient_name
     FROM public.appointments a
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE a.id = $1
     LIMIT 1`,
    [appointmentId]
  );

  if (res.rows.length === 0) {
    return { ok: false, status: 404, message: "Appointment not found." };
  }

  const appt = res.rows[0];
  const isOwner =
    (user.role === "patient" && appt.patient_id !== null && appt.patient_user_id === user.id) ||
    (user.role === "doctor" && appt.doctor_user_id === user.id);

  if (!isOwner) {
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to access this video consultation.",
    };
  }

  return { ok: true, appointment: appt };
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

  if (appt.status === "completed" || appt.video_call_status === VIDEO_CALL_STATUSES.ENDED) {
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

async function ensureRoomNameForAppointment(db, appt) {
  if (appt.video_room_name) {
    return appt.video_room_name;
  }
  const generated = generateVideoRoomName(appt.id);
  const res = await db.query(
    `UPDATE public.appointments
     SET video_room_name = COALESCE(video_room_name, $1)
     WHERE id = $2
     RETURNING video_room_name`,
    [generated, appt.id]
  );
  return res.rows[0]?.video_room_name || generated;
}

/**
 * Build the native WebRTC P2P session configuration returned ONLY by authenticated,
 * ownership-verified endpoints (never by public or list endpoints).
 */
function buildVideoSessionPayload({ roomName, displayName, userRole }) {
  const config = getVideoProviderConfig();

  return {
    provider: "webrtc_p2p",
    roomName,
    signalingNamespace: config.signalingNamespace,
    iceServers: config.stunUrls.map((urls) => ({ urls })),
    displayName: String(displayName || "Doctor Markaz User").trim().slice(0, 80),
    participantRole: userRole,
    politePeer: userRole === "patient",
    isPrototype: true,
    notice: config.notice,
  };
}

module.exports = {
  CONSULTATION_MODES,
  VIDEO_CALL_STATUSES,
  PROTOTYPE_NOTICE,
  isVideoFeatureEnabled,
  getVideoProviderConfig,
  generateVideoRoomName,
  evaluatePktJoinWindow,
  loadVideoAppointmentForActor,
  validateEligibleVideoAppointment,
  ensureRoomNameForAppointment,
  buildVideoSessionPayload,
};
