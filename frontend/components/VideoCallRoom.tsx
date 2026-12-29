"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { API_URL } from "@/lib/api";
import {
  classifySignalingJoinFailure,
  computeRoomDisplayState,
  ConnectionPhase,
  hasLiveMediaTracks,
  ICE_RESTART_DELAY_MS,
  isAuthHandshakeErrorMessage,
  isExplicitPeerLeaveReason,
  isReusablePeerConnection,
  isWebRtcMediaConnected,
  MAX_SIGNALING_RECONNECT_ATTEMPTS,
  PEER_DEPARTURE_GRACE_MS,
  PEER_SYNC_OFFER_COOLDOWN_MS,
  resolveSignalingSocketOptions,
  SIGNALING_JOIN_ACK_TIMEOUT_MS,
  SIGNALING_UNAVAILABLE_RETRY_DELAYS_MS,
  SignalingConnectionStatus,
  SignalingJoinAck,
} from "@/lib/videoCallResilience";

export type VideoSessionConfig = {
  provider: string;
  roomName: string;
  signalingNamespace: string;
  iceServers: RTCIceServer[];
  hasTurn?: boolean;
  displayName: string;
  participantRole: "patient" | "doctor" | string;
  politePeer: boolean;
  isPrototype: boolean;
  notice: string | null;
};

export type VideoLiveStatusUpdate = {
  phase?: ConnectionPhase;
  peerPresent?: boolean;
  peerRole?: string | null;
  doctorReady?: boolean;
  patientWaiting?: boolean;
  lifecycle?:
    | "scheduled"
    | "waiting"
    | "connecting"
    | "in_consultation"
    | "completed"
    | "cancelled"
    | "connection_failed";
};

type VideoCallRoomProps = {
  appointmentId: number;
  session: VideoSessionConfig;
  onLeave: () => void;
  onDoctorComplete?: () => Promise<void>;
  onStatusSync?: (update: VideoLiveStatusUpdate) => void;
  completing?: boolean;
};

function formatDuration(secondsTotal: number): string {
  const safe = Math.max(0, Math.floor(secondsTotal));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function VideoCallRoom({
  appointmentId,
  session,
  onLeave,
  onDoctorComplete,
  onStatusSync,
  completing = false,
}: VideoCallRoomProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);

  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const isSettingRemoteAnswerPendingRef = useRef(false);
  const pendingIceCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const iceRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const needsIceRestartRef = useRef(false);
  const peerDepartureGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const joinTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalUnavailableRetryCountRef = useRef(0);
  const joinSeqRef = useRef(0);
  const terminalReasonRef = useRef<null | "ended" | "superseded" | "unauthorized" | "user_left">(
    null
  );
  const lastSyncOfferAtRef = useRef(0);
  const forceDeviceReacquireRef = useRef(false);
  const socketIoDetachRef = useRef<(() => void) | null>(null);
  const reportedStateRef = useRef<string>("");

  const onLeaveRef = useRef(onLeave);
  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  const onStatusSyncRef = useRef(onStatusSync);
  useEffect(() => {
    onStatusSyncRef.current = onStatusSync;
  }, [onStatusSync]);

  // Serialize ICE config so parent state updates do not tear down an active PeerConnection
  const iceServersKey = JSON.stringify(session.iceServers || []);
  const stableIceServers = useMemo<RTCIceServer[]>(
    () => JSON.parse(iceServersKey) as RTCIceServer[],
    [iceServersKey]
  );

  const [phase, setPhase] = useState<ConnectionPhase>("initializing");
  const [signalingStatus, setSignalingStatus] = useState<SignalingConnectionStatus>("connecting");
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [peerConnected, setPeerConnected] = useState(false);
  const [hasLocalMedia, setHasLocalMedia] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [canRetryConnection, setCanRetryConnection] = useState(true);
  const [retryNonce, setRetryNonce] = useState(0);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [confirmEndMode, setConfirmEndMode] = useState<null | "leave" | "complete">(null);

  const audioMutedRef = useRef(audioMuted);
  useEffect(() => {
    audioMutedRef.current = audioMuted;
  }, [audioMuted]);

  const videoMutedRef = useRef(videoMuted);
  useEffect(() => {
    videoMutedRef.current = videoMuted;
  }, [videoMuted]);

  const reportServerConnectionState = useCallback(
    async (state: "connecting" | "in_consultation" | "connection_failed", reason?: string) => {
      if (reportedStateRef.current === state) return;
      reportedStateRef.current = state;
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      if (!token) return;
      try {
        await fetch(`${API_URL}/api/appointments/${appointmentId}/video/connection-state`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ state, ...(reason ? { reason } : {}) }),
        });
      } catch {
        // Non-blocking telemetry
      }
    },
    [appointmentId]
  );

  // Live call duration timer while connected
  useEffect(() => {
    if (phase !== "connected") return undefined;
    const timer = setInterval(() => {
      setDurationSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  const clearResilienceTimers = useCallback(() => {
    if (iceRestartTimerRef.current) {
      clearTimeout(iceRestartTimerRef.current);
      iceRestartTimerRef.current = null;
    }
    if (peerDepartureGraceTimerRef.current) {
      clearTimeout(peerDepartureGraceTimerRef.current);
      peerDepartureGraceTimerRef.current = null;
    }
    if (joinTimeoutRef.current) {
      clearTimeout(joinTimeoutRef.current);
      joinTimeoutRef.current = null;
    }
    if (signalRetryTimerRef.current) {
      clearTimeout(signalRetryTimerRef.current);
      signalRetryTimerRef.current = null;
    }
  }, []);

  const closePeerConnectionOnly = useCallback(() => {
    if (iceRestartTimerRef.current) {
      clearTimeout(iceRestartTimerRef.current);
      iceRestartTimerRef.current = null;
    }

    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.onnegotiationneeded = null;
        pcRef.current.ontrack = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // Ignore teardown errors
      }
      pcRef.current = null;
    }

    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      });
      remoteStreamRef.current = null;
    }

    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }

    pendingIceCandidatesRef.current = [];
    makingOfferRef.current = false;
    ignoreOfferRef.current = false;
    isSettingRemoteAnswerPendingRef.current = false;
    needsIceRestartRef.current = false;
  }, []);

  const closeSocketOnly = useCallback(
    ({ emitLeave = true }: { emitLeave?: boolean } = {}) => {
      if (joinTimeoutRef.current) {
        clearTimeout(joinTimeoutRef.current);
        joinTimeoutRef.current = null;
      }
      if (signalRetryTimerRef.current) {
        clearTimeout(signalRetryTimerRef.current);
        signalRetryTimerRef.current = null;
      }

      if (socketIoDetachRef.current) {
        try {
          socketIoDetachRef.current();
        } catch {
          // Ignore listener detach errors
        }
        socketIoDetachRef.current = null;
      }

      if (socketRef.current) {
        const currentSocket = socketRef.current;
        socketRef.current = null;
        try {
          if (currentSocket.io && typeof currentSocket.io.reconnection === "function") {
            currentSocket.io.reconnection(false);
          }
          if (emitLeave && currentSocket.connected) {
            currentSocket.emit("consultation:leave", { appointmentId });
          }
          currentSocket.removeAllListeners();
          currentSocket.disconnect();
        } catch {
          // Ignore teardown errors
        }
      }
    },
    [appointmentId]
  );

  const stopLocalMediaResources = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      localStreamRef.current = null;
    }
    setHasLocalMedia(false);

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
  }, []);

  const cleanupCallResources = useCallback(
    ({
      emitLeave = true,
      stopLocalMedia = true,
    }: { emitLeave?: boolean; stopLocalMedia?: boolean } = {}) => {
      clearResilienceTimers();
      closePeerConnectionOnly();
      closeSocketOnly({ emitLeave });

      if (stopLocalMedia) {
        stopLocalMediaResources();
      }
    },
    [clearResilienceTimers, closePeerConnectionOnly, closeSocketOnly, stopLocalMediaResources]
  );

  useEffect(() => {
    let cancelled = false;

    async function acquireLocalMedia(): Promise<MediaStream | null> {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setMediaError(
          "Camera and microphone access is unavailable in this browser context. Please open Doctor Markaz over HTTPS or localhost."
        );
        return null;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: "user",
          },
        });
        setMediaError("");
        return stream;
      } catch (err) {
        const errorName = err instanceof Error ? err.name : "";
        if (errorName === "NotAllowedError" || errorName === "PermissionDeniedError") {
          setMediaError(
            "Camera or microphone permission was denied. Please enable Camera and Microphone in your browser site permissions and click Retry Devices."
          );
          return null;
        }
        if (errorName === "NotReadableError") {
          setMediaError(
            "Your camera or microphone is in use by another app. Close the other application and click Retry Devices."
          );
          return null;
        }

        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          setMediaError("Camera could not start — continuing with microphone audio only.");
          setVideoMuted(true);
          return audioOnly;
        } catch {
          setMediaError(
            "No accessible camera or microphone found. Check device permissions and hardware connections, then click Retry Devices."
          );
          return null;
        }
      }
    }

    function triggerOfferIfReady(
      pc: RTCPeerConnection,
      { forceIceRestart = false }: { forceIceRestart?: boolean } = {}
    ) {
      if (session.politePeer) return;
      queueMicrotask(async () => {
        const activeSocket = socketRef.current;
        if (
          cancelled ||
          terminalReasonRef.current ||
          pc !== pcRef.current ||
          !activeSocket ||
          !activeSocket.connected ||
          pc.signalingState !== "stable" ||
          makingOfferRef.current
        ) {
          return;
        }
        try {
          makingOfferRef.current = true;
          if (forceIceRestart && typeof pc.restartIce === "function") {
            pc.restartIce();
          }
          await pc.setLocalDescription();
          if (socketRef.current?.connected && pc === pcRef.current) {
            socketRef.current.emit("webrtc:signal", {
              appointmentId,
              description: pc.localDescription,
            });
          }
        } catch {
          // Ignored; negotiationneeded/retry handles recovery
        } finally {
          makingOfferRef.current = false;
        }
      });
    }

    function clearPeerDepartureGraceTimer() {
      if (peerDepartureGraceTimerRef.current) {
        clearTimeout(peerDepartureGraceTimerRef.current);
        peerDepartureGraceTimerRef.current = null;
      }
    }

    function startPeerDepartureGraceWait(roleLabel?: string | null) {
      clearPeerDepartureGraceTimer();
      setConnectionWarning(
        "The other participant's signaling connection was interrupted. Keeping audio & video active while waiting for them to reconnect..."
      );
      peerDepartureGraceTimerRef.current = setTimeout(() => {
        peerDepartureGraceTimerRef.current = null;
        if (cancelled || terminalReasonRef.current) return;
        const activePc = pcRef.current;
        if (isWebRtcMediaConnected(activePc)) {
          // After grace period without peer returning to signaling room, close stale P2P session safely
          closePeerConnectionOnly();
        } else {
          closePeerConnectionOnly();
        }
        setPeerConnected(false);
        setPhase("waiting_for_peer");
        setConnectionWarning(
          "The other participant disconnected temporarily. Waiting for them to rejoin..."
        );
        onStatusSyncRef.current?.({
          phase: "waiting_for_peer",
          peerPresent: false,
          ...(roleLabel === "doctor" ? { doctorReady: false } : {}),
          lifecycle: "waiting",
        });
      }, PEER_DEPARTURE_GRACE_MS);
    }

    function ensurePeerConnection(initiateOffer: boolean): RTCPeerConnection {
      if (isReusablePeerConnection(pcRef.current)) {
        const existingPc = pcRef.current as RTCPeerConnection;
        if (initiateOffer && !session.politePeer && !existingPc.localDescription) {
          triggerOfferIfReady(existingPc);
        }
        return existingPc;
      }

      if (pcRef.current) {
        closePeerConnectionOnly();
      }

      const pc = new RTCPeerConnection({
        iceServers: stableIceServers,
      });
      pcRef.current = pc;

      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = remoteStream;
      }

      const stream = localStreamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
      }

      pc.ontrack = (event) => {
        if (cancelled || pc !== pcRef.current) return;
        const incomingStreams = event.streams;
        if (incomingStreams && incomingStreams[0]) {
          if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = incomingStreams[0];
          }
          remoteStreamRef.current = incomingStreams[0];
        } else {
          remoteStream.addTrack(event.track);
          if (remoteVideoRef.current && remoteVideoRef.current.srcObject !== remoteStream) {
            remoteVideoRef.current.srcObject = remoteStream;
          }
        }
      };

      pc.onicecandidate = ({ candidate }) => {
        if (cancelled || pc !== pcRef.current || !candidate) return;
        if (!socketRef.current?.connected) return;
        socketRef.current.emit("webrtc:signal", {
          appointmentId,
          candidate: candidate.toJSON(),
        });
      };

      pc.onnegotiationneeded = async () => {
        const activeSocket = socketRef.current;
        if (
          cancelled ||
          terminalReasonRef.current ||
          pc !== pcRef.current ||
          !activeSocket ||
          !activeSocket.connected ||
          session.politePeer
        ) {
          return;
        }
        try {
          makingOfferRef.current = true;
          await pc.setLocalDescription();
          if (socketRef.current?.connected && pc === pcRef.current) {
            socketRef.current.emit("webrtc:signal", {
              appointmentId,
              description: pc.localDescription,
            });
          }
        } catch {
          // Handled by connection recovery
        } finally {
          makingOfferRef.current = false;
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (cancelled || pc !== pcRef.current) return;
        const state = pc.iceConnectionState;

        if (state === "checking") {
          if (iceRestartTimerRef.current) {
            clearTimeout(iceRestartTimerRef.current);
            iceRestartTimerRef.current = null;
          }
          setPhase("connecting");
          if (socketRef.current?.connected) {
            setConnectionWarning("");
          }
          void reportServerConnectionState("connecting");
          onStatusSyncRef.current?.({
            phase: "connecting",
            lifecycle: "connecting",
          });
        } else if (state === "connected" || state === "completed") {
          if (iceRestartTimerRef.current) {
            clearTimeout(iceRestartTimerRef.current);
            iceRestartTimerRef.current = null;
          }
          needsIceRestartRef.current = false;
          setPhase("connected");
          setPeerConnected(true);
          if (socketRef.current?.connected) {
            setConnectionWarning("");
          }
          void reportServerConnectionState("in_consultation");
          onStatusSyncRef.current?.({
            phase: "connected",
            peerPresent: true,
            doctorReady: true,
            lifecycle: "in_consultation",
          });
        } else if (state === "disconnected") {
          needsIceRestartRef.current = true;
          setPhase("reconnecting");
          setConnectionWarning("Network interruption detected — attempting to reconnect video call...");
          onStatusSyncRef.current?.({
            phase: "reconnecting",
            lifecycle: "connecting",
          });
          if (!iceRestartTimerRef.current && !session.politePeer) {
            iceRestartTimerRef.current = setTimeout(() => {
              iceRestartTimerRef.current = null;
              if (
                !cancelled &&
                !terminalReasonRef.current &&
                pc === pcRef.current &&
                pc.iceConnectionState === "disconnected" &&
                socketRef.current?.connected
              ) {
                try {
                  pc.restartIce();
                } catch {
                  // Ignore if already closed
                }
              }
            }, ICE_RESTART_DELAY_MS);
          }
        } else if (state === "failed") {
          if (iceRestartTimerRef.current) {
            clearTimeout(iceRestartTimerRef.current);
            iceRestartTimerRef.current = null;
          }
          setPhase("failed");
          setConnectionWarning(
            session.hasTurn
              ? "Video connection could not be established. Please check your internet connection and click Retry Connection."
              : "Direct video connection failed. Symmetric NAT or strict hospital/mobile firewalls may block peer-to-peer calls when a TURN relay is not configured."
          );
          void reportServerConnectionState("connection_failed", "Peer-to-peer ICE failed");
          onStatusSyncRef.current?.({
            phase: "failed",
            lifecycle: "connection_failed",
          });
        } else if (state === "closed" && terminalReasonRef.current) {
          setPhase("ended");
        }
      };

      pc.onconnectionstatechange = () => {
        if (cancelled || pc !== pcRef.current) return;
        if (pc.connectionState === "connected") {
          needsIceRestartRef.current = false;
          setPhase("connected");
          setPeerConnected(true);
          if (socketRef.current?.connected) {
            setConnectionWarning("");
          }
          void reportServerConnectionState("in_consultation");
          onStatusSyncRef.current?.({
            phase: "connected",
            peerPresent: true,
            doctorReady: true,
            lifecycle: "in_consultation",
          });
        } else if (pc.connectionState === "failed") {
          setPhase("failed");
          void reportServerConnectionState("connection_failed", "Peer connection failed");
          onStatusSyncRef.current?.({
            phase: "failed",
            lifecycle: "connection_failed",
          });
        }
      };

      if (initiateOffer && !session.politePeer) {
        triggerOfferIfReady(pc);
      }

      return pc;
    }

    async function flushIceCandidates(pc: RTCPeerConnection) {
      while (pendingIceCandidatesRef.current.length > 0) {
        const nextCandidate = pendingIceCandidatesRef.current.shift();
        if (!nextCandidate) continue;
        try {
          await pc.addIceCandidate(nextCandidate);
        } catch {
          if (!ignoreOfferRef.current) {
            // Safe ignore stale candidate
          }
        }
      }
    }

    async function startSession() {
      const preserveLocalMedia =
        !forceDeviceReacquireRef.current && hasLiveMediaTracks(localStreamRef.current);
      forceDeviceReacquireRef.current = false;

      cleanupCallResources({ emitLeave: true, stopLocalMedia: !preserveLocalMedia });
      terminalReasonRef.current = null;
      reportedStateRef.current = "";
      signalUnavailableRetryCountRef.current = 0;
      lastSyncOfferAtRef.current = 0;
      setReconnectAttempt(0);
      setCanRetryConnection(true);
      setSignalingStatus("connecting");
      setPhase("initializing");
      setPeerConnected(false);
      setConnectionWarning("");

      const token = localStorage.getItem("doctorMarkazToken");
      if (!token) {
        terminalReasonRef.current = "unauthorized";
        setCanRetryConnection(false);
        setSignalingStatus("failed");
        setConnectionWarning("Your session expired. Please sign in again.");
        setPhase("failed");
        return;
      }

      let stream: MediaStream | null = preserveLocalMedia ? localStreamRef.current : null;
      if (!stream) {
        stream = await acquireLocalMedia();
        if (cancelled) {
          stream?.getTracks().forEach((t) => t.stop());
          return;
        }
      }

      if (stream) {
        stream.getAudioTracks().forEach((track) => {
          track.enabled = !audioMutedRef.current;
        });
        stream.getVideoTracks().forEach((track) => {
          track.enabled = !videoMutedRef.current;
        });
        localStreamRef.current = stream;
        setHasLocalMedia(true);
        if (localVideoRef.current && localVideoRef.current.srcObject !== stream) {
          localVideoRef.current.srcObject = stream;
        }
      }

      const namespacePath = session.signalingNamespace || "/video-signaling";
      const socketOptions = resolveSignalingSocketOptions(API_URL);
      const socket = io(`${API_URL}${namespacePath}`, {
        ...socketOptions,
        auth: { token },
      });
      socketRef.current = socket;

      const joinRoom = () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        if (signalRetryTimerRef.current) {
          clearTimeout(signalRetryTimerRef.current);
          signalRetryTimerRef.current = null;
        }
        if (joinTimeoutRef.current) {
          clearTimeout(joinTimeoutRef.current);
          joinTimeoutRef.current = null;
        }

        const seq = ++joinSeqRef.current;
        joinTimeoutRef.current = setTimeout(() => {
          joinTimeoutRef.current = null;
          if (cancelled || socket !== socketRef.current || seq !== joinSeqRef.current || terminalReasonRef.current) {
            return;
          }
          setSignalingStatus("reconnecting");
          setConnectionWarning("Room join timed out — retrying connection...");
          if (!isWebRtcMediaConnected(pcRef.current)) {
            setPhase("reconnecting");
          }
          if (socket.connected) {
            joinRoom();
          }
        }, SIGNALING_JOIN_ACK_TIMEOUT_MS);

        socket.emit("consultation:join", { appointmentId }, (ack?: SignalingJoinAck) => {
          if (joinTimeoutRef.current) {
            clearTimeout(joinTimeoutRef.current);
            joinTimeoutRef.current = null;
          }
          if (
            cancelled ||
            socket !== socketRef.current ||
            seq !== joinSeqRef.current ||
            terminalReasonRef.current
          ) {
            return;
          }

          if (!ack?.ok) {
            const failure = classifySignalingJoinFailure(ack);
            if (failure.retryableWithBackoff) {
              const attemptIdx = signalUnavailableRetryCountRef.current;
              if (attemptIdx < SIGNALING_UNAVAILABLE_RETRY_DELAYS_MS.length) {
                signalUnavailableRetryCountRef.current = attemptIdx + 1;
                const delayMs = SIGNALING_UNAVAILABLE_RETRY_DELAYS_MS[attemptIdx];
                setSignalingStatus("reconnecting");
                setConnectionWarning(
                  "Video signaling service is temporarily busy — retrying automatically..."
                );
                if (!isWebRtcMediaConnected(pcRef.current)) {
                  setPhase("reconnecting");
                }
                signalRetryTimerRef.current = setTimeout(() => {
                  signalRetryTimerRef.current = null;
                  if (
                    !cancelled &&
                    socket === socketRef.current &&
                    socket.connected &&
                    !terminalReasonRef.current
                  ) {
                    joinRoom();
                  }
                }, delayMs);
                return;
              }
            }

            if (failure.disableReconnect) {
              terminalReasonRef.current =
                failure.kind === "ended" ? "ended" : "unauthorized";
              if (failure.kind !== "rate_limited") {
                setCanRetryConnection(false);
              }
              if (socket.io && typeof socket.io.reconnection === "function") {
                socket.io.reconnection(false);
              }
              closePeerConnectionOnly();
              closeSocketOnly({ emitLeave: false });
            } else {
              closePeerConnectionOnly();
            }

            setPeerConnected(false);
            setSignalingStatus(failure.phase === "ended" ? "ended" : "failed");
            setConnectionWarning(failure.message);
            setPhase(failure.phase === "ended" ? "ended" : "failed");
            onStatusSyncRef.current?.({
              phase: failure.phase === "ended" ? "ended" : "failed",
              peerPresent: false,
              lifecycle: failure.kind === "ended" ? "completed" : "connection_failed",
            });
            return;
          }

          signalUnavailableRetryCountRef.current = 0;
          setReconnectAttempt(0);
          setSignalingStatus("connected");

          const nextDoctorReady =
            Boolean(ack.doctorReady) || (Boolean(ack.peerPresent) && ack.peerRole === "doctor");
          const nextPatientWaiting =
            Boolean(ack.patientWaiting) || (Boolean(ack.peerPresent) && ack.peerRole === "patient");

          if (ack.peerPresent) {
            clearPeerDepartureGraceTimer();
            setPeerConnected(true);
            const existingPc = pcRef.current;

            if (isReusablePeerConnection(existingPc)) {
              const activePc = ensurePeerConnection(false);
              if (isWebRtcMediaConnected(activePc)) {
                setPhase("connected");
                setConnectionWarning("");
                onStatusSyncRef.current?.({
                  phase: "connected",
                  peerPresent: true,
                  peerRole: ack.peerRole || null,
                  doctorReady: nextDoctorReady,
                  patientWaiting: nextPatientWaiting,
                  lifecycle: "in_consultation",
                });
                if (needsIceRestartRef.current && !session.politePeer) {
                  needsIceRestartRef.current = false;
                  triggerOfferIfReady(activePc, { forceIceRestart: true });
                }
              } else {
                const nextPhase =
                  activePc.iceConnectionState === "disconnected" ? "reconnecting" : "connecting";
                setPhase(nextPhase);
                setConnectionWarning("");
                onStatusSyncRef.current?.({
                  phase: nextPhase,
                  peerPresent: true,
                  peerRole: ack.peerRole || null,
                  doctorReady: nextDoctorReady,
                  patientWaiting: nextPatientWaiting,
                  lifecycle: "connecting",
                });
                if (!session.politePeer) {
                  if (needsIceRestartRef.current || activePc.iceConnectionState === "disconnected") {
                    needsIceRestartRef.current = false;
                    triggerOfferIfReady(activePc, { forceIceRestart: true });
                  } else if (!activePc.localDescription) {
                    triggerOfferIfReady(activePc);
                  }
                }
              }
            } else {
              setPhase("connecting");
              setConnectionWarning("");
              onStatusSyncRef.current?.({
                phase: "connecting",
                peerPresent: true,
                peerRole: ack.peerRole || null,
                doctorReady: nextDoctorReady,
                patientWaiting: nextPatientWaiting,
                lifecycle: "connecting",
              });
              ensurePeerConnection(!session.politePeer);
            }
          } else {
            if (isWebRtcMediaConnected(pcRef.current)) {
              setPhase("connected");
              startPeerDepartureGraceWait(ack.peerRole);
            } else {
              closePeerConnectionOnly();
              setPeerConnected(false);
              setPhase("waiting_for_peer");
              setConnectionWarning("");
              onStatusSyncRef.current?.({
                phase: "waiting_for_peer",
                peerPresent: false,
                doctorReady: nextDoctorReady,
                patientWaiting: nextPatientWaiting,
                lifecycle: nextDoctorReady ? "in_consultation" : "waiting",
              });
            }
          }
        });
      };

      const onManagerReconnectAttempt = (attempt: number) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        setReconnectAttempt(attempt);
        setSignalingStatus("reconnecting");
        if (isWebRtcMediaConnected(pcRef.current)) {
          setConnectionWarning(
            `Signaling connection interrupted — reconnecting room link (${attempt}/${MAX_SIGNALING_RECONNECT_ATTEMPTS}) while audio & video remain active...`
          );
        } else {
          setPhase("reconnecting");
          setConnectionWarning(
            `Connection interrupted — attempting to reconnect (${attempt}/${MAX_SIGNALING_RECONNECT_ATTEMPTS})...`
          );
          onStatusSyncRef.current?.({
            phase: "reconnecting",
            lifecycle: "connecting",
          });
        }
      };

      const onManagerReconnectError = () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        setSignalingStatus("reconnecting");
        setConnectionWarning(
          isWebRtcMediaConnected(pcRef.current)
            ? "Signaling reconnect attempt failed — retrying while keeping P2P media active..."
            : "Temporary signaling reconnection issue — retrying automatically..."
        );
      };

      const onManagerReconnect = () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        setReconnectAttempt(0);
        // Socket "connect" handler emits consultation:join cleanly; ensure warning clears if already connected
        if (isWebRtcMediaConnected(pcRef.current)) {
          setConnectionWarning("");
        }
      };

      const onManagerReconnectFailed = () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        clearResilienceTimers();
        closePeerConnectionOnly();
        setPeerConnected(false);
        setSignalingStatus("failed");
        setPhase("failed");
        setConnectionWarning(
          "Unable to reconnect to the live consultation room after multiple attempts. Click Retry Connection to try again or Exit to Dashboard."
        );
        void reportServerConnectionState("connection_failed", "Signaling reconnection exhausted");
        onStatusSyncRef.current?.({
          phase: "failed",
          peerPresent: false,
          lifecycle: "connection_failed",
        });
      };

      if (socket.io && typeof socket.io.on === "function") {
        socket.io.on("reconnect_attempt", onManagerReconnectAttempt);
        socket.io.on("reconnect_error", onManagerReconnectError);
        socket.io.on("reconnect", onManagerReconnect);
        socket.io.on("reconnect_failed", onManagerReconnectFailed);
        socketIoDetachRef.current = () => {
          socket.io.off?.("reconnect_attempt", onManagerReconnectAttempt);
          socket.io.off?.("reconnect_error", onManagerReconnectError);
          socket.io.off?.("reconnect", onManagerReconnect);
          socket.io.off?.("reconnect_failed", onManagerReconnectFailed);
        };
      }

      socket.on("connect", () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        setReconnectAttempt(0);
        joinRoom();
      });

      socket.on("disconnect", (reason?: string) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        if (joinTimeoutRef.current) {
          clearTimeout(joinTimeoutRef.current);
          joinTimeoutRef.current = null;
        }
        if (signalRetryTimerRef.current) {
          clearTimeout(signalRetryTimerRef.current);
          signalRetryTimerRef.current = null;
        }

        if (reason === "io server disconnect") {
          setSignalingStatus("failed");
          setPhase("failed");
          setPeerConnected(false);
          closePeerConnectionOnly();
          setConnectionWarning(
            "Your signaling connection was closed by the server. Click Retry Connection to rejoin or Exit to Dashboard."
          );
          onStatusSyncRef.current?.({
            phase: "failed",
            peerPresent: false,
            lifecycle: "connection_failed",
          });
          return;
        }

        if (reason === "io client disconnect") {
          return;
        }

        // Recoverable transport close (including 300s Vercel WebSocket rollover): preserve PC & MediaStreams!
        setSignalingStatus("reconnecting");
        if (isWebRtcMediaConnected(pcRef.current)) {
          setConnectionWarning(
            "Signaling connection interrupted — reconnecting room link automatically (audio & video remain active)..."
          );
        } else {
          setPhase("reconnecting");
          setConnectionWarning(
            "Signaling connection interrupted — reconnecting to consultation room..."
          );
          onStatusSyncRef.current?.({
            phase: "reconnecting",
            lifecycle: "connecting",
          });
        }
      });

      socket.on("connect_error", (err?: { message?: string }) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        const msg = err?.message || "";
        const authRejected = isAuthHandshakeErrorMessage(msg);
        const socketWillRetry = !authRejected && socket.active !== false;

        if (authRejected) {
          terminalReasonRef.current = "unauthorized";
          setCanRetryConnection(false);
          if (socket.io && typeof socket.io.reconnection === "function") {
            socket.io.reconnection(false);
          }
          closePeerConnectionOnly();
          setPeerConnected(false);
          setSignalingStatus("failed");
          setPhase("failed");
          setConnectionWarning(
            "Consultation authentication failed or your session expired. Please return to the dashboard and sign in again."
          );
          onStatusSyncRef.current?.({
            phase: "failed",
            peerPresent: false,
            lifecycle: "connection_failed",
          });
          return;
        }

        if (socketWillRetry) {
          setSignalingStatus("reconnecting");
          if (isWebRtcMediaConnected(pcRef.current)) {
            setConnectionWarning(
              "Temporary signaling error — retrying room connection while keeping media active..."
            );
          } else {
            setPhase("reconnecting");
            setConnectionWarning("Reconnecting to live signaling service...");
          }
          return;
        }

        setSignalingStatus("failed");
        setPeerConnected(false);
        closePeerConnectionOnly();
        setConnectionWarning(
          "Unable to reach the live signaling service. Please ensure the consultation server supports WebSocket connections."
        );
        setPhase("failed");
        onStatusSyncRef.current?.({
          phase: "failed",
          peerPresent: false,
          lifecycle: "connection_failed",
        });
      });

      socket.on("consultation:doctor_ready", () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        onStatusSyncRef.current?.({
          doctorReady: true,
          lifecycle: "in_consultation",
        });
      });

      socket.on("consultation:patient_waiting", () => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        onStatusSyncRef.current?.({
          patientWaiting: true,
          lifecycle: "waiting",
        });
      });

      socket.on("peer:joined", (payload?: { role?: string }) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        clearPeerDepartureGraceTimer();
        setPeerConnected(true);
        setConnectionWarning("");

        const existingPc = pcRef.current;
        if (isReusablePeerConnection(existingPc)) {
          const activePc = ensurePeerConnection(false);
          if (isWebRtcMediaConnected(activePc)) {
            setPhase("connected");
            onStatusSyncRef.current?.({
              phase: "connected",
              peerPresent: true,
              peerRole: payload?.role || null,
              ...(payload?.role === "doctor" ? { doctorReady: true } : {}),
              ...(payload?.role === "patient" ? { patientWaiting: true } : {}),
              lifecycle: "in_consultation",
            });
            // Send a gentle, debounced sync offer if we are the impolite peer in case the peer reloaded their tab
            const now = Date.now();
            if (
              !session.politePeer &&
              activePc.signalingState === "stable" &&
              !makingOfferRef.current &&
              now - lastSyncOfferAtRef.current >= PEER_SYNC_OFFER_COOLDOWN_MS
            ) {
              lastSyncOfferAtRef.current = now;
              triggerOfferIfReady(activePc);
            }
          } else {
            const nextPhase =
              activePc.iceConnectionState === "disconnected" ? "reconnecting" : "connecting";
            setPhase(nextPhase);
            onStatusSyncRef.current?.({
              phase: nextPhase,
              peerPresent: true,
              peerRole: payload?.role || null,
              ...(payload?.role === "doctor" ? { doctorReady: true } : {}),
              ...(payload?.role === "patient" ? { patientWaiting: true } : {}),
              lifecycle: "connecting",
            });
            if (!session.politePeer) {
              if (needsIceRestartRef.current || activePc.iceConnectionState === "disconnected") {
                needsIceRestartRef.current = false;
                triggerOfferIfReady(activePc, { forceIceRestart: true });
              } else {
                const now = Date.now();
                if (now - lastSyncOfferAtRef.current >= PEER_SYNC_OFFER_COOLDOWN_MS) {
                  lastSyncOfferAtRef.current = now;
                  triggerOfferIfReady(activePc);
                }
              }
            }
          }
          return;
        }

        setPhase("connecting");
        onStatusSyncRef.current?.({
          phase: "connecting",
          peerPresent: true,
          peerRole: payload?.role || null,
          ...(payload?.role === "doctor" ? { doctorReady: true } : {}),
          ...(payload?.role === "patient" ? { patientWaiting: true } : {}),
          lifecycle: "connecting",
        });
        ensurePeerConnection(!session.politePeer);
      });

      socket.on("peer:left", (payload?: { role?: string; reason?: string }) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        const explicitLeave = isExplicitPeerLeaveReason(payload?.reason);

        if (!explicitLeave && isWebRtcMediaConnected(pcRef.current)) {
          startPeerDepartureGraceWait(payload?.role);
          return;
        }

        clearPeerDepartureGraceTimer();
        setPeerConnected(false);
        setPhase("waiting_for_peer");
        setConnectionWarning(
          explicitLeave
            ? "The other participant left the consultation room. Waiting for them to rejoin..."
            : "The other participant disconnected temporarily. Waiting for them to rejoin..."
        );
        onStatusSyncRef.current?.({
          phase: "waiting_for_peer",
          peerPresent: false,
          ...(payload?.role === "doctor" ? { doctorReady: false } : {}),
          lifecycle: "waiting",
        });
        closePeerConnectionOnly();
      });

      socket.on("webrtc:signal", async ({ description, candidate }) => {
        if (cancelled || socket !== socketRef.current || terminalReasonRef.current) return;
        let pc = ensurePeerConnection(false);
        try {
          if (description) {
            const readyForOffer =
              !makingOfferRef.current &&
              (pc.signalingState === "stable" || isSettingRemoteAnswerPendingRef.current);
            const offerCollision = description.type === "offer" && !readyForOffer;

            ignoreOfferRef.current = !session.politePeer && offerCollision;
            if (ignoreOfferRef.current) {
              return;
            }

            isSettingRemoteAnswerPendingRef.current = description.type === "answer";
            await pc.setRemoteDescription(description);
            isSettingRemoteAnswerPendingRef.current = false;

            await flushIceCandidates(pc);

            if (description.type === "offer") {
              await pc.setLocalDescription();
              if (socketRef.current?.connected && pc === pcRef.current) {
                socketRef.current.emit("webrtc:signal", {
                  appointmentId,
                  description: pc.localDescription,
                });
              }
            }
          } else if (candidate) {
            if (!pc.remoteDescription) {
              pendingIceCandidatesRef.current.push(candidate);
            } else {
              try {
                await pc.addIceCandidate(candidate);
              } catch {
                // Ignore stale ICE candidate
              }
            }
          }
        } catch {
          isSettingRemoteAnswerPendingRef.current = false;
          // If an incoming offer/answer fails against a stale DTLS/peer state (e.g., remote reload),
          // rebuild only the PeerConnection cleanly while preserving local camera/mic streams.
          if (description && !cancelled && !terminalReasonRef.current && socket === socketRef.current) {
            closePeerConnectionOnly();
            pc = ensurePeerConnection(!session.politePeer);
          }
        }
      });

      socket.on("consultation:superseded", (data?: { message?: string }) => {
        if (cancelled || socket !== socketRef.current) return;
        terminalReasonRef.current = "superseded";
        setSignalingStatus("ended");
        setPeerConnected(false);
        setConnectionWarning(data?.message || "Video session was opened in another browser tab.");
        setPhase("ended");
        onStatusSyncRef.current?.({ phase: "ended", peerPresent: false });
        cleanupCallResources({ emitLeave: false, stopLocalMedia: true });
      });

      socket.on("consultation:ended", () => {
        if (cancelled || socket !== socketRef.current) return;
        terminalReasonRef.current = "ended";
        setSignalingStatus("ended");
        setPeerConnected(false);
        setConnectionWarning("");
        setPhase("ended");
        onStatusSyncRef.current?.({
          phase: "ended",
          peerPresent: false,
          lifecycle: "completed",
        });
        cleanupCallResources({ emitLeave: false, stopLocalMedia: true });
        onLeaveRef.current();
      });
    }

    void Promise.resolve().then(() => {
      if (!cancelled) {
        return startSession();
      }
      return undefined;
    });

    return () => {
      cancelled = true;
      terminalReasonRef.current = terminalReasonRef.current || "user_left";
      cleanupCallResources({ emitLeave: true, stopLocalMedia: false });
    };
  }, [
    appointmentId,
    session.hasTurn,
    stableIceServers,
    session.politePeer,
    session.signalingNamespace,
    retryNonce,
    clearResilienceTimers,
    closePeerConnectionOnly,
    closeSocketOnly,
    cleanupCallResources,
    reportServerConnectionState,
  ]);

  // Stop local camera & microphone tracks only when VideoCallRoom unmounts (preserved across Retry Connection)
  useEffect(() => {
    return () => {
      stopLocalMediaResources();
    };
  }, [stopLocalMediaResources]);

  const handleToggleAudio = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const nextMuted = !audioMuted;
    stream.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setAudioMuted(nextMuted);
  };

  const handleToggleVideo = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) return;
    const nextMuted = !videoMuted;
    videoTracks.forEach((track) => {
      track.enabled = !nextMuted;
    });
    setVideoMuted(nextMuted);
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && wrapperRef.current) {
        await wrapperRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleRetryConnection = () => {
    forceDeviceReacquireRef.current = false;
    setRetryNonce((n) => n + 1);
  };

  const handleRetryDevices = () => {
    forceDeviceReacquireRef.current = true;
    setRetryNonce((n) => n + 1);
  };

  const handleConfirmedLeave = () => {
    terminalReasonRef.current = "user_left";
    setConfirmEndMode(null);
    cleanupCallResources({ emitLeave: true, stopLocalMedia: true });
    onLeave();
  };

  const handleConfirmedComplete = async () => {
    terminalReasonRef.current = "ended";
    setConfirmEndMode(null);
    cleanupCallResources({ emitLeave: true, stopLocalMedia: true });
    if (onDoctorComplete) {
      await onDoctorComplete();
    }
  };

  const displayState = computeRoomDisplayState({
    phase,
    signalingStatus,
    peerConnected,
    participantRole: session.participantRole,
    reconnectAttempt,
    maxReconnectAttempts: MAX_SIGNALING_RECONNECT_ATTEMPTS,
  });
  const statusLabel = displayState.statusLabel;

  return (
    <div
      ref={wrapperRef}
      className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white shadow-sm overflow-hidden"
    >
      {/* Privacy & Connection Header Banner */}
      <div
        className={`border-b px-4 py-2.5 text-[11px] sm:text-xs font-medium flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 ${
          session.hasTurn
            ? "bg-emerald-50 border-emerald-200 text-emerald-900"
            : "bg-amber-50 border-amber-200 text-amber-900"
        }`}
      >
        <span>
          {session.notice ||
            (session.hasTurn
              ? "Native WebRTC P2P mode with configured STUN/TURN relays. Calls are end-to-end encrypted by WebRTC DTLS-SRTP and are never recorded, though extreme firewall policies or device permissions may still affect connectivity."
              : "Native WebRTC P2P mode (public STUN only): TURN relay credentials are not configured in this environment. Calls on strict symmetric NATs, hospital firewalls, or carrier CGNAT may fail to connect without an external TURN server.")}
        </span>
        <div className="flex items-center gap-3 shrink-0 font-bold">
          {displayState.showConnectedTimer && (
            <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-mono text-white">
              {formatDuration(durationSeconds)}
            </span>
          )}
          <span data-testid="webrtc-status-label">{statusLabel}</span>
        </div>
      </div>

      {/* Media Permissions / Device Banner */}
      {mediaError && (
        <div className="bg-rose-50 border-b border-rose-200 px-4 py-3 text-xs font-semibold text-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <p className="font-bold">Camera / Microphone Permission Issue</p>
            <p className="mt-0.5 font-normal">{mediaError}</p>
          </div>
          <button
            type="button"
            onClick={handleRetryDevices}
            className="rounded-lg border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 transition self-start sm:self-auto cursor-pointer shrink-0"
          >
            Retry Devices
          </button>
        </div>
      )}

      {/* Connection / NAT / Disconnection Banner */}
      {(connectionWarning || phase === "failed") && (
        <div
          className={`border-b px-4 py-2.5 text-xs font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
            phase === "reconnecting" || signalingStatus === "reconnecting"
              ? "bg-amber-50 border-amber-200 text-amber-900"
              : phase === "failed" || signalingStatus === "failed"
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-slate-100 border-slate-200 text-slate-800"
          }`}
        >
          <span>{connectionWarning || "Unable to connect to the consultation room."}</span>
          {(phase === "failed" || phase === "ended") && (
            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto shrink-0">
              {phase === "failed" && canRetryConnection && (
                <button
                  type="button"
                  onClick={handleRetryConnection}
                  className="rounded-lg bg-[#0F766E] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#115E59] transition cursor-pointer"
                >
                  Retry Connection
                </button>
              )}
              <button
                type="button"
                onClick={handleConfirmedLeave}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                Exit to Dashboard
              </button>
            </div>
          )}
        </div>
      )}

      {/* Video Stage */}
      <div className="relative bg-slate-950 w-full h-[360px] sm:h-[500px] lg:h-[540px] overflow-hidden">
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          data-testid="remote-video"
          className="w-full h-full object-cover"
        />

        {displayState.showStageOverlay && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 text-white p-6 text-center pointer-events-none">
            <div className="h-12 w-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-2xl mb-3">
              {phase === "reconnecting" || signalingStatus === "reconnecting"
                ? "🔄"
                : phase === "failed" || phase === "ended"
                ? "⚠️"
                : "📹"}
            </div>
            <p className="text-sm sm:text-base font-bold">{statusLabel}</p>
            <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
              {phase === "failed"
                ? connectionWarning ||
                  "The video consultation connection could not be restored."
                : phase === "ended"
                ? connectionWarning || "This video consultation session has ended."
                : phase === "reconnecting" || signalingStatus === "reconnecting"
                ? "Trying to restore your audio & video connection automatically..."
                : session.participantRole === "doctor"
                ? "Your camera and microphone are ready. Video will start automatically when the patient joins the room."
                : "Your camera and microphone are ready. Waiting for the doctor to join or admit you into the live consultation."}
            </p>
          </div>
        )}

        <div className="absolute bottom-3 right-3 sm:bottom-4 sm:right-4 w-28 h-20 sm:w-44 sm:h-32 rounded-xl overflow-hidden border-2 border-white/30 bg-slate-900 shadow-lg">
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            data-testid="local-video"
            className="w-full h-full object-cover"
          />
          <span className="absolute bottom-1 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-bold text-white capitalize">
            You ({session.participantRole})
          </span>
        </div>
      </div>

      {/* End / Complete Confirmation Strip */}
      {confirmEndMode && (
        <div className="bg-amber-50 border-t border-amber-200 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs sm:text-sm font-bold text-amber-900">
            {confirmEndMode === "complete"
              ? "Confirm finishing and marking this consultation as Completed?"
              : "Leave the video call? Leaving does not cancel or complete the appointment."}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmEndMode(null)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
            >
              Stay in Call
            </button>
            <button
              type="button"
              onClick={() =>
                confirmEndMode === "complete"
                  ? void handleConfirmedComplete()
                  : handleConfirmedLeave()
              }
              className={`rounded-lg px-4 py-1.5 text-xs font-bold text-white cursor-pointer ${
                confirmEndMode === "complete"
                  ? "bg-[#0F766E] hover:bg-[#115E59]"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              {confirmEndMode === "complete" ? "Yes, Complete Consultation" : "Yes, Leave Call"}
            </button>
          </div>
        </div>
      )}

      {/* Controls Bar */}
      <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleAudio}
            disabled={!hasLocalMedia}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-bold transition cursor-pointer disabled:opacity-50 ${
              audioMuted
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-slate-200 bg-white text-slate-700 hover:border-[#0F766E]"
            }`}
          >
            <span>{audioMuted ? "🔇 Unmute Mic" : "🎙️ Mute Mic"}</span>
          </button>

          <button
            type="button"
            onClick={handleToggleVideo}
            disabled={!hasLocalMedia}
            className={`min-h-[44px] inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-bold transition cursor-pointer disabled:opacity-50 ${
              videoMuted
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-slate-200 bg-white text-slate-700 hover:border-[#0F766E]"
            }`}
          >
            <span>{videoMuted ? "📷 Turn Camera On" : "📹 Turn Camera Off"}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer"
          >
            <span>{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
          <button
            type="button"
            onClick={() => setConfirmEndMode("leave")}
            className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs sm:text-sm font-bold text-rose-700 transition cursor-pointer"
          >
            <span>End / Leave Call</span>
          </button>

          {session.participantRole === "doctor" && onDoctorComplete && (
            <button
              type="button"
              onClick={() => setConfirmEndMode("complete")}
              disabled={completing}
              className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
            >
              <span>{completing ? "Completing..." : "✓ Complete Consultation"}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
