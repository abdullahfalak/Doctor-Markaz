"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type VideoSessionConfig = {
  provider: string;
  jitsiDomain: string;
  roomName: string;
  jwt: string | null;
  displayName: string;
  participantRole: "patient" | "doctor" | string;
  isPrototype: boolean;
  notice: string | null;
};

type JitsiApiInstance = {
  executeCommand: (command: string, ...args: unknown[]) => void;
  addListener: (event: string, listener: (payload?: Record<string, unknown>) => void) => void;
  dispose: () => void;
};

declare global {
  interface Window {
    JitsiMeetExternalAPI?: new (domain: string, options: Record<string, unknown>) => JitsiApiInstance;
  }
}

type VideoCallRoomProps = {
  session: VideoSessionConfig;
  onLeave: () => void;
  onDoctorComplete?: () => Promise<void>;
  completing?: boolean;
};

export function VideoCallRoom({
  session,
  onLeave,
  onDoctorComplete,
  completing = false,
}: VideoCallRoomProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<JitsiApiInstance | null>(null);

  const [scriptState, setScriptState] = useState<"loading" | "ready" | "error">("loading");
  const [connectionState, setConnectionState] = useState<"connecting" | "joined" | "disconnected">("connecting");
  const [audioMuted, setAudioMuted] = useState(false);
  const [videoMuted, setVideoMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [deviceWarning, setDeviceWarning] = useState("");
  const [participantCount, setParticipantCount] = useState(1);
  const [retryNonce, setRetryNonce] = useState(0);

  const onLeaveRef = useRef(onLeave);
  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  // Proactive non-blocking check for browser camera/mic permissions where supported
  useEffect(() => {
    let active = true;
    async function checkPermissions() {
      if (typeof navigator === "undefined" || !navigator.mediaDevices) {
        if (active) {
          setDeviceWarning(
            "Browser media devices API is unavailable here. Ensure HTTPS and camera/microphone access are enabled."
          );
        }
        return;
      }
      try {
        const permissionsApi = (navigator as Navigator & { permissions?: Permissions }).permissions;
        if (permissionsApi && typeof permissionsApi.query === "function") {
          const [camPerm, micPerm] = await Promise.allSettled([
            permissionsApi.query({ name: "camera" as PermissionName }),
            permissionsApi.query({ name: "microphone" as PermissionName }),
          ]);
          const camDenied = camPerm.status === "fulfilled" && camPerm.value.state === "denied";
          const micDenied = micPerm.status === "fulfilled" && micPerm.value.state === "denied";
          if (active && (camDenied || micDenied)) {
            setDeviceWarning(
              "Camera or microphone permission is blocked in your browser settings. Please allow media permissions for this site and meet.jit.si."
            );
          }
        }
      } catch {
        // Browsers like Safari/Firefox may not support permissions.query("camera"); ignore cleanly.
      }
    }
    checkPermissions();
    return () => {
      active = false;
    };
  }, [retryNonce]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  const disposeApi = useCallback(() => {
    if (apiRef.current) {
      try {
        apiRef.current.dispose();
      } catch {
        // Ignore cleanup failures during unmount
      }
      apiRef.current = null;
    }
    if (containerRef.current) {
      containerRef.current.innerHTML = "";
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const domain = session.jitsiDomain.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    const scriptUrl = `https://${domain}/external_api.js`;

    function mountJitsi() {
      if (cancelled || !containerRef.current || !window.JitsiMeetExternalAPI) return;
      disposeApi();
      setScriptState("ready");
      setConnectionState("connecting");

      try {
        const api = new window.JitsiMeetExternalAPI(domain, {
          roomName: session.roomName,
          parentNode: containerRef.current,
          width: "100%",
          height: "100%",
          ...(session.jwt ? { jwt: session.jwt } : {}),
          userInfo: {
            displayName: session.displayName,
          },
          configOverwrite: {
            prejoinPageEnabled: false,
            prejoinConfig: { enabled: false },
            disableDeepLinking: true,
            startWithAudioMuted: false,
            startWithVideoMuted: false,
            disableInviteFunctions: true,
            doNotStoreRoom: true,
            enableClosePage: false,
            disableLocalVideoFlip: false,
            fileRecordingsEnabled: false,
            liveStreamingEnabled: false,
            remoteVideoMenu: {
              disableKick: session.participantRole !== "doctor",
            },
          },
          interfaceConfigOverwrite: {
            SHOW_JITSI_WATERMARK: false,
            SHOW_WATERMARK_FOR_GUESTS: false,
            SHOW_BRAND_WATERMARK: false,
            HIDE_INVITE_MORE_HEADER: true,
            DISABLE_INVITE_MORE: true,
            MOBILE_APP_PROMO: false,
            TOOLBAR_BUTTONS: [
              "microphone",
              "camera",
              "fullscreen",
              "fodeviceselection",
              "hangup",
              "tileview",
              "settings",
            ],
          },
        });

        apiRef.current = api;

        // Ensure iframe always includes full WebRTC permissions
        const iframe = containerRef.current.querySelector("iframe");
        if (iframe) {
          iframe.setAttribute(
            "allow",
            "camera; microphone; fullscreen; display-capture; autoplay; clipboard-write"
          );
          iframe.style.width = "100%";
          iframe.style.height = "100%";
          iframe.style.border = "0";
        }

        api.addListener("videoConferenceJoined", () => {
          if (!cancelled) {
            setConnectionState("joined");
          }
        });

        api.addListener("videoConferenceLeft", () => {
          if (!cancelled) {
            setConnectionState("disconnected");
            onLeaveRef.current();
          }
        });

        api.addListener("readyToClose", () => {
          if (!cancelled) {
            setConnectionState("disconnected");
            onLeaveRef.current();
          }
        });

        api.addListener("audioMuteStatusChanged", (payload) => {
          if (!cancelled && payload && typeof payload.muted === "boolean") {
            setAudioMuted(payload.muted);
          }
        });

        api.addListener("videoMuteStatusChanged", (payload) => {
          if (!cancelled && payload && typeof payload.muted === "boolean") {
            setVideoMuted(payload.muted);
          }
        });

        api.addListener("participantJoined", () => {
          if (!cancelled) {
            setParticipantCount((c) => c + 1);
          }
        });

        api.addListener("participantLeft", () => {
          if (!cancelled) {
            setParticipantCount((c) => Math.max(1, c - 1));
          }
        });

        api.addListener("cameraError", (payload) => {
          if (!cancelled) {
            setDeviceWarning(
              `Camera issue detected (${String(payload?.message || payload?.type || "permission or hardware unavailable")}). Check your browser camera permission.`
            );
          }
        });

        api.addListener("micError", (payload) => {
          if (!cancelled) {
            setDeviceWarning(
              `Microphone issue detected (${String(payload?.message || payload?.type || "permission or hardware unavailable")}). Check your browser mic permission.`
            );
          }
        });
      } catch {
        if (!cancelled) {
          setScriptState("error");
        }
      }
    }

    if (window.JitsiMeetExternalAPI) {
      mountJitsi();
      return () => {
        cancelled = true;
        disposeApi();
      };
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[data-jitsi-external-api="${domain}"]`
    );

    if (existingScript) {
      existingScript.addEventListener("load", mountJitsi);
      const onErr = () => !cancelled && setScriptState("error");
      existingScript.addEventListener("error", onErr);
      return () => {
        cancelled = true;
        existingScript.removeEventListener("load", mountJitsi);
        existingScript.removeEventListener("error", onErr);
        disposeApi();
      };
    }

    setScriptState("loading");
    const script = document.createElement("script");
    script.src = scriptUrl;
    script.async = true;
    script.dataset.jitsiExternalApi = domain;
    script.onload = () => mountJitsi();
    script.onerror = () => {
      if (!cancelled) {
        setScriptState("error");
      }
    };
    document.head.appendChild(script);

    return () => {
      cancelled = true;
      disposeApi();
    };
  }, [session.jitsiDomain, session.roomName, session.jwt, session.displayName, session.participantRole, retryNonce, disposeApi]);

  const handleToggleAudio = () => {
    apiRef.current?.executeCommand("toggleAudio");
  };

  const handleToggleVideo = () => {
    apiRef.current?.executeCommand("toggleVideo");
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && wrapperRef.current) {
        await wrapperRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on restricted mobile browsers
    }
  };

  const handleHangup = () => {
    try {
      apiRef.current?.executeCommand("hangup");
    } catch {
      // Fallback to direct leave if Jitsi instance is disconnected
    }
    disposeApi();
    onLeave();
  };

  return (
    <div ref={wrapperRef} className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      {/* Prototype Safety Disclaimer */}
      {session.isPrototype && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-[11px] sm:text-xs font-medium text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
          <span>
            <strong>Prototype Testing Only:</strong> Powered by public Jitsi ({session.jitsiDomain}). Do not use for real patient consultations until provider-level JWT room authentication is enabled. Calls are not recorded.
          </span>
          <span className="shrink-0 font-bold text-amber-800">
            Status: {connectionState === "joined" ? "Connected" : connectionState === "connecting" ? "Connecting..." : "Disconnected"}
          </span>
        </div>
      )}

      {/* Device / Permission Warning */}
      {deviceWarning && (
        <div className="bg-rose-50 border-b border-rose-200 px-4 py-2.5 text-xs font-semibold text-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>⚠️ {deviceWarning}</span>
          <button
            type="button"
            onClick={() => {
              setDeviceWarning("");
              setRetryNonce((n) => n + 1);
            }}
            className="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-bold text-rose-700 hover:bg-rose-100 transition self-start sm:self-auto cursor-pointer"
          >
            Retry Devices
          </button>
        </div>
      )}

      {/* Embedded Video Stage */}
      <div className="relative bg-slate-950 w-full h-[360px] sm:h-[500px] lg:h-[580px]">
        {scriptState === "loading" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-white p-6 text-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-teal-400/30 border-t-teal-400 mb-3" />
            <p className="text-sm font-bold">Loading Embedded Video Room...</p>
            <p className="text-xs text-slate-300 mt-1">
              Allow camera and microphone access if your browser prompts you.
            </p>
          </div>
        )}

        {scriptState === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-white p-6 text-center">
            <p className="text-base font-bold text-rose-300">Unable to load embedded Jitsi video player</p>
            <p className="text-xs text-slate-300 mt-2 max-w-md leading-relaxed">
              Please verify your internet connection and ensure {session.jitsiDomain} is not blocked by an ad-blocker or firewall.
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs font-bold text-white cursor-pointer"
            >
              Retry Connection
            </button>
          </div>
        )}

        <div ref={containerRef} className="w-full h-full" />
      </div>

      {/* Custom In-App Consultation Controls */}
      <div className="p-3.5 sm:p-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleAudio}
            disabled={scriptState !== "ready"}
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
            disabled={scriptState !== "ready"}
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

          <span className="text-xs font-semibold text-slate-500 px-2 hidden sm:inline">
            Participants detected: {participantCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
          <button
            type="button"
            onClick={handleHangup}
            className="min-h-[44px] flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs sm:text-sm font-bold text-rose-700 transition cursor-pointer"
          >
            <span>Leave Call</span>
          </button>

          {session.participantRole === "doctor" && onDoctorComplete && (
            <button
              type="button"
              onClick={onDoctorComplete}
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
