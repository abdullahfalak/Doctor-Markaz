/**
 * Video Consultation Provider & Policy Service for Doctor Markaz.
 *
 * Prototype uses public Jitsi Meet (`meet.jit.si`) behind a provider abstraction
 * so upgrading to 8x8 JaaS or self-hosted Jitsi with JWT room authentication later
 * does not require database schema rewrites or route changes.
 *
 * IMPORTANT SECURITY NOTE:
 * Free `meet.jit.si` rooms do NOT verify Doctor Markaz JWTs at the media server.
 * Public Jitsi prototype mode must only be enabled intentionally via
 * `VIDEO_CONSULTATION_ENABLED=true` for synthetic/prototype testing and is NOT
 * approved for real-patient production telemedicine until provider-level JWT auth is added.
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

const PROTOTYPE_NOTICE =
  "Prototype mode (free public meet.jit.si): For synthetic testing only — not approved for real patient consultations until JaaS or self-hosted Jitsi JWT room authentication is enabled.";

function isVideoFeatureEnabled() {
  return String(process.env.VIDEO_CONSULTATION_ENABLED || "").toLowerCase() === "true";
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function getVideoProviderConfig() {
  const rawDomain = process.env.JITSI_DOMAIN || "meet.jit.si";
  const jitsiDomain = String(rawDomain)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");

  const provider = String(process.env.VIDEO_PROVIDER || "jitsi_public").trim() || "jitsi_public";

  return {
    enabled: isVideoFeatureEnabled(),
    provider,
    jitsiDomain,
    earlyJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_EARLY_MINUTES, 30),
    lateJoinMinutes: parsePositiveInt(process.env.VIDEO_JOIN_LATE_MINUTES, 180),
    isPrototype: provider === "jitsi_public",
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
  // Allow an extra 60 minutes grace if the doctor already started the call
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
 * Build the Jitsi session configuration returned ONLY by authenticated,
 * ownership-verified endpoints (never by public or list endpoints).
 */
function buildVideoSessionPayload({ roomName, displayName, userRole, providerOverride = null }) {
  const config = getVideoProviderConfig();
  const activeProvider = providerOverride || config.provider;

  return {
    provider: activeProvider,
    jitsiDomain: config.jitsiDomain,
    roomName,
    jwt: null, // Reserved for future JaaS / self-hosted Jitsi RS256/HS256 token signing
    displayName: String(displayName || "Doctor Markaz User").trim().slice(0, 80),
    participantRole: userRole,
    isPrototype: activeProvider === "jitsi_public",
    notice: activeProvider === "jitsi_public" ? config.notice : null,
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
  buildVideoSessionPayload,
};
