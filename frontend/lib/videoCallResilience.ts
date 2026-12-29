export const MAX_SIGNALING_RECONNECT_ATTEMPTS = 6;
export const SIGNALING_RECONNECT_DELAY_MS = 1000;
export const SIGNALING_RECONNECT_DELAY_MAX_MS = 8000;
export const SIGNALING_JOIN_ACK_TIMEOUT_MS = 10_000;
export const SIGNALING_UNAVAILABLE_RETRY_DELAYS_MS = [1500, 3000] as const;
export const PEER_DEPARTURE_GRACE_MS = 8_000;
export const ICE_RESTART_DELAY_MS = 3_500;
export const PEER_SYNC_OFFER_COOLDOWN_MS = 500;

export type ConnectionPhase =
  | "initializing"
  | "waiting_for_peer"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "ended";

export type SignalingConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "ended";

export type SignalingJoinAck = {
  ok?: boolean;
  code?: string;
  appointmentId?: number;
  role?: string;
  peerPresent?: boolean;
  peerRole?: string | null;
  doctorReady?: boolean;
  patientWaiting?: boolean;
  message?: string;
};

export type SignalingSocketTransportOptions = {
  path: "/socket.io";
  transports: ("websocket" | "polling")[];
  upgrade?: boolean;
  reconnection: true;
  reconnectionAttempts: number;
  reconnectionDelay: number;
  reconnectionDelayMax: number;
  randomizationFactor: number;
  timeout: number;
};

const TERMINAL_APPOINTMENT_JOIN_CODES = new Set([
  "APPOINTMENT_CANCELLED",
  "APPOINTMENT_PENDING",
  "NOT_VIDEO_APPOINTMENT",
  "WINDOW_EXPIRED",
  "TOO_EARLY",
  "DOCTOR_NOT_VERIFIED",
  "UNAUTHORIZED",
  "VIDEO_FEATURE_DISABLED",
]);

/**
 * Determine whether the configured backend API URL points to a local development host.
 */
export function isLocalDevelopmentApiUrl(apiUrl: string | undefined | null): boolean {
  const trimmed = typeof apiUrl === "string" ? apiUrl.trim() : "";
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return (
      trimmed.includes("localhost") ||
      trimmed.includes("127.0.0.1") ||
      trimmed.includes("[::1]")
    );
  }
}

/**
 * Build Socket.IO client options that strictly prefer WebSocket for Vercel deployments
 * while preserving local development transport fallback behavior.
 */
export function resolveSignalingSocketOptions(
  apiUrl: string | undefined | null
): SignalingSocketTransportOptions {
  const isLocal = isLocalDevelopmentApiUrl(apiUrl);
  return {
    path: "/socket.io",
    transports: isLocal ? ["websocket", "polling"] : ["websocket"],
    ...(isLocal ? {} : { upgrade: false }),
    reconnection: true,
    reconnectionAttempts: MAX_SIGNALING_RECONNECT_ATTEMPTS,
    reconnectionDelay: SIGNALING_RECONNECT_DELAY_MS,
    reconnectionDelayMax: SIGNALING_RECONNECT_DELAY_MAX_MS,
    randomizationFactor: 0.3,
    timeout: 15_000,
  };
}

export type JoinFailureClassification = {
  kind: "ended" | "terminal" | "transient" | "rate_limited" | "failed";
  phase: "ended" | "failed" | "reconnecting";
  retryableWithBackoff: boolean;
  disableReconnect: boolean;
  message: string;
};

/**
 * Classify a rejected `consultation:join` acknowledgement so ended or unauthorized
 * appointments are never revived while transient Redis readiness errors can back off.
 */
export function classifySignalingJoinFailure(
  ack?: Pick<SignalingJoinAck, "code" | "message"> | null
): JoinFailureClassification {
  const code = String(ack?.code || "").trim().toUpperCase();
  const message =
    String(ack?.message || "").trim() || "Unable to connect to video consultation room.";
  const lower = message.toLowerCase();

  if (code === "CONSULTATION_ENDED" || lower.includes("already ended")) {
    return {
      kind: "ended",
      phase: "ended",
      retryableWithBackoff: false,
      disableReconnect: true,
      message: message || "This video consultation has already ended.",
    };
  }

  if (code === "SIGNALING_UNAVAILABLE") {
    return {
      kind: "transient",
      phase: "reconnecting",
      retryableWithBackoff: true,
      disableReconnect: false,
      message,
    };
  }

  if (code === "RATE_LIMIT_EXCEEDED") {
    return {
      kind: "rate_limited",
      phase: "failed",
      retryableWithBackoff: false,
      disableReconnect: true,
      message,
    };
  }

  if (
    TERMINAL_APPOINTMENT_JOIN_CODES.has(code) ||
    lower.includes("unauthorized") ||
    lower.includes("permission") ||
    lower.includes("cancelled") ||
    lower.includes("pmdc verification") ||
    lower.includes("join window") ||
    lower.includes("expired") ||
    lower.includes("authentication required")
  ) {
    return {
      kind: "terminal",
      phase: "failed",
      retryableWithBackoff: false,
      disableReconnect: true,
      message,
    };
  }

  return {
    kind: "failed",
    phase: "failed",
    retryableWithBackoff: false,
    disableReconnect: false,
    message,
  };
}

/**
 * Return true when a Socket.IO `connect_error` message reflects an authentication or
 * authorization failure that cannot be fixed by retrying with the same token.
 */
export function isAuthHandshakeErrorMessage(message: string | undefined | null): boolean {
  const lower = String(message || "").toLowerCase();
  if (!lower) return false;
  return (
    lower.includes("authentication required") ||
    lower.includes("invalid or expired authentication token") ||
    lower.includes("session invalid") ||
    lower.includes("suspended") ||
    lower.includes("only patients and doctors") ||
    lower.includes("unauthorized") ||
    lower.includes("cors origin rejected")
  );
}

/**
 * Return true when a `peer:left` reason indicates an intentional leave, room switch,
 * or completed consultation rather than a transient WebSocket rollover/drop.
 */
export function isExplicitPeerLeaveReason(reason: string | undefined | null): boolean {
  const normalized = String(reason || "").trim().toLowerCase();
  return normalized === "left" || normalized === "switched" || normalized === "completed";
}

type PeerConnectionStateSlice = {
  iceConnectionState?: string;
  connectionState?: string;
};

/**
 * Return true when the WebRTC peer connection currently has an active connected P2P media path.
 */
export function isWebRtcMediaConnected(pc: PeerConnectionStateSlice | null | undefined): boolean {
  if (!pc) return false;
  const ice = pc.iceConnectionState;
  const conn = pc.connectionState;
  return (
    (ice === "connected" || ice === "completed") &&
    conn !== "closed" &&
    conn !== "failed"
  );
}

/**
 * Return true when an existing RTCPeerConnection is healthy enough to preserve across a
 * transient signaling reconnect instead of tearing down audio/video media.
 */
export function isReusablePeerConnection(pc: PeerConnectionStateSlice | null | undefined): boolean {
  if (!pc) return false;
  return (
    pc.iceConnectionState !== "closed" &&
    pc.iceConnectionState !== "failed" &&
    pc.connectionState !== "closed" &&
    pc.connectionState !== "failed"
  );
}

type TrackLike = { readyState?: string };
type StreamLike = { getTracks: () => TrackLike[] };

/**
 * Return true when a MediaStream still contains at least one live (non-ended) track.
 */
export function hasLiveMediaTracks(stream: StreamLike | null | undefined): boolean {
  if (!stream || typeof stream.getTracks !== "function") return false;
  try {
    return stream.getTracks().some((track) => track.readyState === "live");
  } catch {
    return false;
  }
}

export type RoomDisplayState = {
  statusLabel: string;
  showConnectedTimer: boolean;
  showStageOverlay: boolean;
};

/**
 * Compute consistent, honest connection status labels so neither doctor nor patient sees a
 * false "Connected" status when signaling has failed or ICE media is not actually connected.
 */
export function computeRoomDisplayState({
  phase,
  signalingStatus,
  peerConnected,
  participantRole,
  reconnectAttempt = 0,
  maxReconnectAttempts = MAX_SIGNALING_RECONNECT_ATTEMPTS,
}: {
  phase: ConnectionPhase;
  signalingStatus: SignalingConnectionStatus;
  peerConnected: boolean;
  participantRole: string;
  reconnectAttempt?: number;
  maxReconnectAttempts?: number;
}): RoomDisplayState {
  if (phase === "ended" || signalingStatus === "ended") {
    return {
      statusLabel: "Call Ended",
      showConnectedTimer: false,
      showStageOverlay: true,
    };
  }

  if (phase === "failed" || signalingStatus === "failed") {
    return {
      statusLabel: "Connection Failed",
      showConnectedTimer: false,
      showStageOverlay: !peerConnected,
    };
  }

  if (phase === "connected" && signalingStatus === "connected") {
    return {
      statusLabel: "Connected (Encrypted P2P)",
      showConnectedTimer: true,
      showStageOverlay: !peerConnected,
    };
  }

  if (phase === "connected" && signalingStatus === "reconnecting") {
    return {
      statusLabel:
        reconnectAttempt > 0
          ? `P2P Active (Reconnecting Room ${reconnectAttempt}/${maxReconnectAttempts}...)`
          : "P2P Active (Reconnecting Room...)",
      showConnectedTimer: true,
      showStageOverlay: false,
    };
  }

  if (phase === "reconnecting" || signalingStatus === "reconnecting") {
    return {
      statusLabel:
        reconnectAttempt > 0
          ? `Reconnecting (${reconnectAttempt}/${maxReconnectAttempts})...`
          : "Reconnecting...",
      showConnectedTimer: false,
      showStageOverlay: true,
    };
  }

  if (phase === "connecting") {
    return {
      statusLabel: "Connecting...",
      showConnectedTimer: false,
      showStageOverlay: !peerConnected,
    };
  }

  if (phase === "waiting_for_peer") {
    return {
      statusLabel: participantRole === "doctor" ? "Waiting for Patient" : "Waiting for Doctor",
      showConnectedTimer: false,
      showStageOverlay: true,
    };
  }

  return {
    statusLabel: "Preparing Camera & Mic...",
    showConnectedTimer: false,
    showStageOverlay: true,
  };
}
