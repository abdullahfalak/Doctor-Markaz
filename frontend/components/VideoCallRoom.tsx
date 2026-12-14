"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { API_URL } from "@/lib/api";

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

type ConnectionPhase =
  | "initializing"
  | "waiting_for_peer"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "failed"
  | "ended";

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
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const [peerConnected, setPeerConnected] = useState(false);
  const [hasLocalMedia, setHasLocalMedia] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [confirmEndMode, setConfirmEndMode] = useState<null | "leave" | "complete">(null);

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

  const closePeerConnectionOnly = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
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
  }, []);

  const cleanupCallResources = useCallback(() => {
    closePeerConnectionOnly();

    if (socketRef.current) {
      try {
        socketRef.current.emit("consultation:leave", { appointmentId });
        socketRef.current.removeAllListeners();
        socketRef.current.disconnect();
      } catch {
        // Ignore teardown errors
      }
      socketRef.current = null;
    }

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
  }, [appointmentId, closePeerConnectionOnly]);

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

    function ensurePeerConnection(socket: Socket, initiateOffer: boolean): RTCPeerConnection {
      if (pcRef.current) {
        return pcRef.current;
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
        if (cancelled) return;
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
        if (cancelled || !candidate) return;
        socket.emit("webrtc:signal", {
          appointmentId,
          candidate: candidate.toJSON(),
        });
      };

      pc.onnegotiationneeded = async () => {
        if (cancelled || !socket.connected || session.politePeer) return;
        try {
          makingOfferRef.current = true;
          await pc.setLocalDescription();
          socket.emit("webrtc:signal", {
            appointmentId,
            description: pc.localDescription,
          });
        } catch {
          // Handled by connection recovery
        } finally {
          makingOfferRef.current = false;
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (cancelled) return;
        const state = pc.iceConnectionState;

        if (state === "checking") {
          setPhase("connecting");
          setConnectionWarning("");
          void reportServerConnectionState("connecting");
          onStatusSyncRef.current?.({
            phase: "connecting",
            lifecycle: "connecting",
          });
        } else if (state === "connected" || state === "completed") {
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          setPhase("connected");
          setPeerConnected(true);
          setConnectionWarning("");
          void reportServerConnectionState("in_consultation");
          onStatusSyncRef.current?.({
            phase: "connected",
            peerPresent: true,
            doctorReady: true,
            lifecycle: "in_consultation",
          });
        } else if (state === "disconnected") {
          setPhase("reconnecting");
          setConnectionWarning("Network interruption detected — attempting to reconnect video call...");
          onStatusSyncRef.current?.({
            phase: "reconnecting",
            lifecycle: "connecting",
          });
          if (!reconnectTimerRef.current && !session.politePeer) {
            reconnectTimerRef.current = setTimeout(() => {
              reconnectTimerRef.current = null;
              if (!cancelled && pc.iceConnectionState === "disconnected") {
                try {
                  pc.restartIce();
                } catch {
                  // Ignore if already closed
                }
              }
            }, 3500);
          }
        } else if (state === "failed") {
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
        } else if (state === "closed") {
          setPhase("ended");
        }
      };

      pc.onconnectionstatechange = () => {
        if (cancelled) return;
        if (pc.connectionState === "connected") {
          setPhase("connected");
          setPeerConnected(true);
          setConnectionWarning("");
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
        queueMicrotask(async () => {
          if (
            cancelled ||
            !socket.connected ||
            pc.signalingState !== "stable" ||
            makingOfferRef.current
          ) {
            return;
          }
          try {
            makingOfferRef.current = true;
            await pc.setLocalDescription();
            socket.emit("webrtc:signal", {
              appointmentId,
              description: pc.localDescription,
            });
          } catch {
            // Ignored; negotiationneeded/retry handles recovery
          } finally {
            makingOfferRef.current = false;
          }
        });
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
      cleanupCallResources();
      reportedStateRef.current = "";
      setPhase("initializing");
      setPeerConnected(false);
      setConnectionWarning("");

      const token = localStorage.getItem("doctorMarkazToken");
      if (!token) {
        setConnectionWarning("Your session expired. Please sign in again.");
        setPhase("failed");
        return;
      }

      const stream = await acquireLocalMedia();
      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (stream) {
        localStreamRef.current = stream;
        setHasLocalMedia(true);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }
      }

      const namespacePath = session.signalingNamespace || "/video-signaling";
      const socket = io(`${API_URL}${namespacePath}`, {
        path: "/socket.io",
        auth: { token },
        transports: ["websocket", "polling"],
        reconnection: true,
        reconnectionAttempts: 5,
      });
      socketRef.current = socket;

      const joinRoom = () => {
        socket.emit(
          "consultation:join",
          { appointmentId },
          (ack?: {
            ok?: boolean;
            peerPresent?: boolean;
            peerRole?: string | null;
            doctorReady?: boolean;
            patientWaiting?: boolean;
            message?: string;
          }) => {
            if (cancelled) return;
            if (!ack?.ok) {
              setConnectionWarning(ack?.message || "Unable to connect to video consultation room.");
              setPhase("failed");
              onStatusSyncRef.current?.({
                phase: "failed",
                lifecycle: "connection_failed",
              });
              return;
            }
            const nextDoctorReady = Boolean(ack.doctorReady) || (Boolean(ack.peerPresent) && ack.peerRole === "doctor");
            const nextPatientWaiting =
              Boolean(ack.patientWaiting) || (Boolean(ack.peerPresent) && ack.peerRole === "patient");

            if (ack.peerPresent) {
              setPeerConnected(true);
              setPhase("connecting");
              onStatusSyncRef.current?.({
                phase: "connecting",
                peerPresent: true,
                peerRole: ack.peerRole || null,
                doctorReady: nextDoctorReady,
                patientWaiting: nextPatientWaiting,
                lifecycle: "connecting",
              });
              closePeerConnectionOnly();
              ensurePeerConnection(socket, !session.politePeer);
            } else {
              setPeerConnected(false);
              setPhase("waiting_for_peer");
              onStatusSyncRef.current?.({
                phase: "waiting_for_peer",
                peerPresent: false,
                doctorReady: nextDoctorReady,
                patientWaiting: nextPatientWaiting,
                lifecycle: nextDoctorReady ? "in_consultation" : "waiting",
              });
            }
          }
        );
      };

      socket.on("connect", () => {
        if (!cancelled) {
          setConnectionWarning("");
          joinRoom();
        }
      });

      socket.on("connect_error", () => {
        if (!cancelled) {
          setConnectionWarning(
            "Unable to reach the live signaling service. Please ensure the consultation server supports WebSocket connections."
          );
          setPhase("failed");
          onStatusSyncRef.current?.({
            phase: "failed",
            lifecycle: "connection_failed",
          });
        }
      });

      socket.on("consultation:doctor_ready", () => {
        if (cancelled) return;
        onStatusSyncRef.current?.({
          doctorReady: true,
          lifecycle: "in_consultation",
        });
      });

      socket.on("consultation:patient_waiting", () => {
        if (cancelled) return;
        onStatusSyncRef.current?.({
          patientWaiting: true,
          lifecycle: "waiting",
        });
      });

      socket.on("peer:joined", (payload?: { role?: string }) => {
        if (cancelled) return;
        setPeerConnected(true);
        setConnectionWarning("");
        setPhase("connecting");
        onStatusSyncRef.current?.({
          phase: "connecting",
          peerPresent: true,
          peerRole: payload?.role || null,
          ...(payload?.role === "doctor" ? { doctorReady: true } : {}),
          ...(payload?.role === "patient" ? { patientWaiting: true } : {}),
          lifecycle: "connecting",
        });
        closePeerConnectionOnly();
        ensurePeerConnection(socket, !session.politePeer);
      });

      socket.on("peer:left", (payload?: { role?: string }) => {
        if (cancelled) return;
        setPeerConnected(false);
        setPhase("waiting_for_peer");
        setConnectionWarning(
          "The other participant disconnected temporarily. Waiting for them to rejoin..."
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
        if (cancelled) return;
        const pc = ensurePeerConnection(socket, false);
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
              socket.emit("webrtc:signal", {
                appointmentId,
                description: pc.localDescription,
              });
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
          // Ignore transient negotiation race
        }
      });

      socket.on("consultation:superseded", (data?: { message?: string }) => {
        if (cancelled) return;
        setConnectionWarning(data?.message || "Video session was opened in another browser tab.");
        setPhase("ended");
        onStatusSyncRef.current?.({ phase: "ended", peerPresent: false });
        cleanupCallResources();
      });

      socket.on("consultation:ended", () => {
        if (cancelled) return;
        setPhase("ended");
        onStatusSyncRef.current?.({
          phase: "ended",
          peerPresent: false,
          lifecycle: "completed",
        });
        cleanupCallResources();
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
      cleanupCallResources();
    };
  }, [
    appointmentId,
    session.hasTurn,
    stableIceServers,
    session.politePeer,
    session.signalingNamespace,
    retryNonce,
    closePeerConnectionOnly,
    cleanupCallResources,
    reportServerConnectionState,
  ]);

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

  const handleConfirmedLeave = () => {
    setConfirmEndMode(null);
    cleanupCallResources();
    onLeave();
  };

  const handleConfirmedComplete = async () => {
    setConfirmEndMode(null);
    cleanupCallResources();
    if (onDoctorComplete) {
      await onDoctorComplete();
    }
  };

  const statusLabel =
    phase === "connected"
      ? "Connected (Encrypted P2P)"
      : phase === "connecting"
      ? "Connecting..."
      : phase === "reconnecting"
      ? "Reconnecting..."
      : phase === "waiting_for_peer"
      ? session.participantRole === "doctor"
        ? "Waiting for Patient"
        : "Waiting for Doctor"
      : phase === "failed"
      ? "Connection Failed"
      : phase === "ended"
      ? "Call Ended"
      : "Preparing Camera & Mic...";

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
          {phase === "connected" && (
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
            onClick={() => setRetryNonce((n) => n + 1)}
            className="rounded-lg border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100 transition self-start sm:self-auto cursor-pointer shrink-0"
          >
            Retry Devices
          </button>
        </div>
      )}

      {/* Connection / NAT / Disconnection Banner */}
      {connectionWarning && (
        <div
          className={`border-b px-4 py-2.5 text-xs font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
            phase === "reconnecting"
              ? "bg-amber-50 border-amber-200 text-amber-900"
              : phase === "failed"
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-slate-100 border-slate-200 text-slate-800"
          }`}
        >
          <span>{connectionWarning}</span>
          {phase === "failed" && (
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="rounded-lg bg-[#0F766E] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#115E59] transition self-start sm:self-auto cursor-pointer shrink-0"
            >
              Retry Connection
            </button>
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

        {(!peerConnected || phase === "waiting_for_peer" || phase === "initializing" || phase === "reconnecting") && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 text-white p-6 text-center pointer-events-none">
            <div className="h-12 w-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-2xl mb-3">
              {phase === "reconnecting" ? "🔄" : "📹"}
            </div>
            <p className="text-sm sm:text-base font-bold">{statusLabel}</p>
            <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
              {phase === "reconnecting"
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
