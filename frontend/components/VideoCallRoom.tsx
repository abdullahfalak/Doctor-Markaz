"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import { API_URL } from "@/lib/api";

export type VideoSessionConfig = {
  provider: string;
  roomName: string;
  signalingNamespace: string;
  iceServers: RTCIceServer[];
  displayName: string;
  participantRole: "patient" | "doctor" | string;
  politePeer: boolean;
  isPrototype: boolean;
  notice: string | null;
};

type VideoCallRoomProps = {
  appointmentId: number;
  session: VideoSessionConfig;
  onLeave: () => void;
  onDoctorComplete?: () => Promise<void>;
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

export function VideoCallRoom({
  appointmentId,
  session,
  onLeave,
  onDoctorComplete,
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

  const onLeaveRef = useRef(onLeave);
  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  const [phase, setPhase] = useState<ConnectionPhase>("initializing");
  const [peerConnected, setPeerConnected] = useState(false);
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);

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

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
  }, [appointmentId, closePeerConnectionOnly]);

  useEffect(() => {
    let cancelled = false;

    async function acquireLocalMedia(): Promise<MediaStream | null> {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setMediaError(
          "Camera and microphone APIs are unavailable. Use HTTPS or localhost in a modern browser."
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
            "Camera or microphone permission was denied. Allow media permissions in browser site settings and click Retry Devices."
          );
          return null;
        }
        if (errorName === "NotReadableError") {
          setMediaError(
            "Camera or microphone is already in use by another application. Close the other app and click Retry Devices."
          );
          return null;
        }

        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          setMediaError("Camera unavailable; connected with microphone audio only.");
          setVideoMuted(true);
          return audioOnly;
        } catch {
          setMediaError(
            "No usable camera or microphone detected. Check device connections and permissions, then retry."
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
        iceServers: session.iceServers,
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
        // Only the designated offerer (doctor = impolite peer) initiates initial offers cleanly
        if (cancelled || !socket.connected || session.politePeer) return;
        try {
          makingOfferRef.current = true;
          await pc.setLocalDescription();
          socket.emit("webrtc:signal", {
            appointmentId,
            description: pc.localDescription,
          });
        } catch (err) {
          console.error("WebRTC negotiation error:", err);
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
        } else if (state === "connected" || state === "completed") {
          if (reconnectTimerRef.current) {
            clearTimeout(reconnectTimerRef.current);
            reconnectTimerRef.current = null;
          }
          setPhase("connected");
          setConnectionWarning("");
        } else if (state === "disconnected") {
          setPhase("reconnecting");
          setConnectionWarning("Temporary network interruption — attempting ICE reconnect...");
          if (!reconnectTimerRef.current && !session.politePeer) {
            reconnectTimerRef.current = setTimeout(() => {
              reconnectTimerRef.current = null;
              if (!cancelled && pc.iceConnectionState === "disconnected") {
                try {
                  pc.restartIce();
                } catch {
                  // Ignore if peer already closed
                }
              }
            }, 3500);
          }
        } else if (state === "failed") {
          setPhase("failed");
          setConnectionWarning(
            "Direct P2P WebRTC connection failed. Without a TURN relay, strict NAT/mobile carrier CGNAT or UDP firewalls block peer-to-peer media."
          );
        } else if (state === "closed") {
          setPhase("ended");
        }
      };

      pc.onconnectionstatechange = () => {
        if (cancelled) return;
        if (pc.connectionState === "connected") {
          setPhase("connected");
          setConnectionWarning("");
        } else if (pc.connectionState === "failed") {
          setPhase("failed");
        }
      };

      if (initiateOffer && !session.politePeer) {
        queueMicrotask(async () => {
          if (cancelled || !socket.connected || pc.signalingState !== "stable" || makingOfferRef.current) {
            return;
          }
          try {
            makingOfferRef.current = true;
            await pc.setLocalDescription();
            socket.emit("webrtc:signal", {
              appointmentId,
              description: pc.localDescription,
            });
          } catch (err) {
            console.error("Explicit offer error:", err);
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
        } catch (err) {
          if (!ignoreOfferRef.current) {
            console.warn("ICE candidate warning:", err);
          }
        }
      }
    }

    async function startSession() {
      cleanupCallResources();
      setPhase("initializing");
      setPeerConnected(false);
      setConnectionWarning("");

      const token = localStorage.getItem("doctorMarkazToken");
      if (!token) {
        setConnectionWarning("Missing authentication session. Please log in again.");
        setPhase("failed");
        return;
      }

      const stream = await acquireLocalMedia();
      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      const signalingBase = (API_URL || "").replace(/\/+$/, "");
      const namespacePath = session.signalingNamespace.startsWith("/")
        ? session.signalingNamespace
        : `/${session.signalingNamespace}`;

      const socket = io(`${signalingBase}${namespacePath}`, {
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
          (ack?: { ok?: boolean; peerPresent?: boolean; message?: string }) => {
            if (cancelled) return;
            if (!ack?.ok) {
              setConnectionWarning(ack?.message || "Unable to authorize video signaling room.");
              setPhase("failed");
              return;
            }
            if (ack.peerPresent) {
              setPeerConnected(true);
              setPhase("connecting");
              closePeerConnectionOnly();
              ensurePeerConnection(socket, !session.politePeer);
            } else {
              setPeerConnected(false);
              setPhase("waiting_for_peer");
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

      socket.on("connect_error", (err) => {
        if (!cancelled) {
          setConnectionWarning(
            `Signaling connection error (${err.message}). Socket.IO signaling requires a persistent local or WebSocket Node server (unsupported on Vercel serverless).`
          );
          setPhase("failed");
        }
      });

      socket.on("peer:joined", () => {
        if (cancelled) return;
        setPeerConnected(true);
        setConnectionWarning("");
        setPhase("connecting");
        closePeerConnectionOnly();
        ensurePeerConnection(socket, !session.politePeer);
      });

      socket.on("peer:left", () => {
        if (cancelled) return;
        setPeerConnected(false);
        setPhase("waiting_for_peer");
        setConnectionWarning("Other participant disconnected — waiting for them to rejoin.");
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
              } catch (err) {
                if (!ignoreOfferRef.current) {
                  throw err;
                }
              }
            }
          }
        } catch (err) {
          console.error("Signaling processing error:", err);
        }
      });

      socket.on("consultation:superseded", (data?: { message?: string }) => {
        if (cancelled) return;
        setConnectionWarning(data?.message || "Video session was opened in another tab.");
        setPhase("ended");
        cleanupCallResources();
      });

      socket.on("consultation:ended", () => {
        if (cancelled) return;
        setPhase("ended");
        cleanupCallResources();
        onLeaveRef.current();
      });
    }

    startSession();

    return () => {
      cancelled = true;
      cleanupCallResources();
    };
  }, [
    appointmentId,
    session.iceServers,
    session.politePeer,
    session.signalingNamespace,
    retryNonce,
    closePeerConnectionOnly,
    cleanupCallResources,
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

  const handleLeaveCall = () => {
    cleanupCallResources();
    onLeave();
  };

  const statusLabel =
    phase === "connected"
      ? "Connected (Direct P2P)"
      : phase === "connecting"
      ? "Negotiating P2P ICE..."
      : phase === "reconnecting"
      ? "Reconnecting..."
      : phase === "waiting_for_peer"
      ? "Waiting for Other Participant"
      : phase === "failed"
      ? "Connection Failed"
      : phase === "ended"
      ? "Call Ended"
      : "Starting Media...";

  return (
    <div
      ref={wrapperRef}
      className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white shadow-sm overflow-hidden"
    >
      {/* Prototype Safety & STUN Limitation Banner */}
      <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-[11px] sm:text-xs font-medium text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
        <span>
          <strong>Native P2P WebRTC Prototype (Public STUN Only):</strong> Local signaling testing only. No TURN relay is configured — symmetric NATs or strict firewalls may block calls, and public STUN exposes peer public IPs.
        </span>
        <span className="shrink-0 font-bold text-amber-800" data-testid="webrtc-status-label">
          Status: {statusLabel}
        </span>
      </div>

      {/* Media Permissions / Device Banner */}
      {mediaError && (
        <div className="bg-rose-50 border-b border-rose-200 px-4 py-2.5 text-xs font-semibold text-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>⚠️ {mediaError}</span>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100 transition self-start sm:self-auto cursor-pointer"
          >
            Retry Devices
          </button>
        </div>
      )}

      {/* Connection / NAT / Disconnection Banner */}
      {connectionWarning && (
        <div className="bg-slate-100 border-b border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>ℹ️ {connectionWarning}</span>
          {phase === "failed" && (
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="rounded-lg bg-[#0F766E] px-3 py-1 text-xs font-bold text-white hover:bg-[#115E59] transition self-start sm:self-auto cursor-pointer"
            >
              Retry Connection
            </button>
          )}
        </div>
      )}

      {/* Video Stage */}
      <div className="relative bg-slate-950 w-full h-[360px] sm:h-[500px] lg:h-[560px] overflow-hidden">
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          data-testid="remote-video"
          className="w-full h-full object-cover"
        />

        {(!peerConnected || phase === "waiting_for_peer" || phase === "initializing") && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 text-white p-6 text-center pointer-events-none">
            <div className="h-12 w-12 rounded-2xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-2xl mb-3">
              📹
            </div>
            <p className="text-sm sm:text-base font-bold">{statusLabel}</p>
            <p className="text-xs text-slate-300 mt-1.5 max-w-md leading-relaxed">
              {session.participantRole === "doctor"
                ? "Your camera and mic are ready. Media will stream directly peer-to-peer once the patient joins."
                : "Your camera and mic are ready. Waiting for the doctor to join or negotiate peer-to-peer media."}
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
          <span className="absolute bottom-1 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-bold text-white">
            You ({session.participantRole})
          </span>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleAudio}
            disabled={!localStreamRef.current}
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
            disabled={!localStreamRef.current}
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
            onClick={handleToggleFullscreen}
            className="min-h-[44px] inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer"
          >
            <span>{isFullscreen ? "🗗 Exit Fullscreen" : "⛶ Fullscreen"}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
          <button
            type="button"
            onClick={handleLeaveCall}
            className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs sm:text-sm font-bold text-rose-700 transition cursor-pointer"
          >
            <span>Leave Call</span>
          </button>

          {session.participantRole === "doctor" && onDoctorComplete && (
            <button
              type="button"
              onClick={() => {
                cleanupCallResources();
                onDoctorComplete();
              }}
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
