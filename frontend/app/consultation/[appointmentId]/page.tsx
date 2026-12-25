"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { API_URL, formatDate, formatTime } from "@/lib/api";
import { createAdaptivePoller, type PollTickOutcome } from "@/lib/polling";
import {
  VideoCallRoom,
  VideoLiveStatusUpdate,
  VideoSessionConfig,
} from "@/components/VideoCallRoom";

type ConsultationAppointment = {
  id: number;
  doctor_id?: number;
  appointment_date: string;
  appointment_time: string;
  status: string;
  queue_status?: string;
  token_number?: number | string | null;
  reason?: string | null;
  consultation_mode: string;
  video_call_status: string;
  consultation_lifecycle?: string;
  video_started_at?: string | null;
  video_ended_at?: string | null;
  video_patient_waiting_at?: string | null;
  video_doctor_ready_at?: string | null;
  doctor_name: string;
  clinic_name?: string | null;
  specialization?: string | null;
  patient_name: string;
  can_complete?: boolean;
  doctor_has_joined?: boolean;
  patient_waiting?: boolean;
};

type JoinWindow = {
  windowStartPkt?: string;
  windowEndPkt?: string;
  minutesUntilOpen?: number;
} | null;

const LIFECYCLE_BADGE: Record<string, { label: string; badgeClass: string }> = {
  scheduled: {
    label: "Scheduled",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
  },
  waiting: {
    label: "Patient Waiting",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  connecting: {
    label: "Connecting",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  in_consultation: {
    label: "In Consultation",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  completed: {
    label: "Completed",
    badgeClass: "bg-teal-50 text-[#0F766E] border-teal-200",
  },
  cancelled: {
    label: "Cancelled",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
  },
  connection_failed: {
    label: "Connection Failed",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
};

export default function VideoConsultationPage() {
  const params = useParams();
  const router = useRouter();
  const appointmentId = Number(params.appointmentId);
  const isValidAppointmentId = Number.isInteger(appointmentId) && appointmentId > 0;

  const [role, setRole] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [errorCode, setErrorCode] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [joinWindow, setJoinWindow] = useState<JoinWindow>(null);
  const [appointment, setAppointment] = useState<ConsultationAppointment | null>(null);
  const [session, setSession] = useState<VideoSessionConfig | null>(null);

  const [callActive, setCallActive] = useState(false);
  const [startingCall, setStartingCall] = useState(false);
  const [enteringWaiting, setEnteringWaiting] = useState(false);
  const [completingCall, setCompletingCall] = useState(false);
  const [confirmCompleteLobby, setConfirmCompleteLobby] = useState(false);
  const [actionFeedback, setActionFeedback] = useState("");

  const dashboardHref = role === "doctor" ? "/doctor-dashboard" : "/dashboard";
  const latestSessionReqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  const fetchSession = useCallback(
    async (silent = false, externalSignal?: AbortSignal): Promise<PollTickOutcome> => {
      const token =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
      const rawUser =
        typeof window !== "undefined" ? localStorage.getItem("doctorMarkazUser") : null;

      if (!token || !rawUser) {
        router.push(
          `/login?redirect=${encodeURIComponent(`/consultation/${appointmentId}`)}`
        );
        return { status: "stop" };
      }

      try {
        const parsedUser = JSON.parse(rawUser);
        setRole(parsedUser.role || "");
      } catch {
        router.push("/login");
        return { status: "stop" };
      }

      if (!silent) {
        setLoading(true);
      }

      const reqId = ++latestSessionReqRef.current;
      activeAbortRef.current?.abort();
      const controller = new AbortController();
      activeAbortRef.current = controller;

      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
          return { status: "ok" };
        }
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }

      try {
        const res = await fetch(
          `${API_URL}/api/appointments/${appointmentId}/video-session`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: controller.signal,
          }
        );

        if (controller.signal.aborted || reqId !== latestSessionReqRef.current) {
          return { status: "ok" };
        }

        if (res.status === 401) {
          localStorage.removeItem("doctorMarkazToken");
          localStorage.removeItem("doctorMarkazUser");
          router.push("/login");
          return { status: "stop" };
        }

        if (res.status === 429) {
          const retryAfterHeader = res.headers.get("Retry-After");
          if (silent) {
            setActionFeedback("Live lobby refresh paused briefly due to high request volume.");
          } else {
            setErrorMessage("Too many requests. Please wait a moment and try again.");
          }
          return { status: "rate_limited", retryAfterHeader };
        }

        const data = await res.json().catch(() => ({}));
        if (controller.signal.aborted || reqId !== latestSessionReqRef.current) {
          return { status: "ok" };
        }

        if (!res.ok || !data.success) {
          setErrorCode(data.code || "");
          setErrorMessage(
            data.message || "You cannot access this video consultation right now."
          );
          setAppointment(data.appointment || null);
          setJoinWindow(data.joinWindow || null);
          setSession(null);

          const isWaitingForWindow = data.code === "TOO_EARLY";
          const isTerminalStatus =
            !isWaitingForWindow && res.status >= 400 && res.status < 500;
          return isTerminalStatus
            ? { status: "stop" }
            : { status: "error", retryable: true };
        }

        setErrorCode("");
        setErrorMessage("");
        setAppointment(data.appointment);
        setSession(data.session);
        setJoinWindow(data.joinWindow || null);
        return { status: "ok" };
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          return { status: "ok" };
        }
        if (!silent && reqId === latestSessionReqRef.current) {
          setErrorMessage("Unable to connect to the Doctor Markaz server.");
        }
        return { status: "error", retryable: true };
      } finally {
        externalSignal?.removeEventListener("abort", onExternalAbort);
        if (!silent && !controller.signal.aborted && reqId === latestSessionReqRef.current) {
          setLoading(false);
        }
      }
    },
    [appointmentId, router]
  );

  useEffect(() => {
    if (!isValidAppointmentId) {
      return undefined;
    }
    void Promise.resolve().then(() => fetchSession(false));
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [isValidAppointmentId, fetchSession]);

  // Poll lobby status with 429/401/terminal guards while page is visible and socket is not mounted
  useEffect(() => {
    if (callActive || !isValidAppointmentId) return undefined;

    const poller = createAdaptivePoller({
      intervalMs: 6000,
      baseBackoffMs: 6000,
      runImmediately: false,
      onPoll: (signal) => fetchSession(true, signal),
    });
    poller.start();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        poller.triggerNow();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      poller.stop();
    };
  }, [callActive, isValidAppointmentId, fetchSession]);

  const handleLiveStatusSync = useCallback((update: VideoLiveStatusUpdate) => {
    setAppointment((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        ...(update.doctorReady !== undefined ? { doctor_has_joined: update.doctorReady } : {}),
        ...(update.patientWaiting !== undefined
          ? { patient_waiting: update.patientWaiting }
          : {}),
        ...(update.lifecycle ? { consultation_lifecycle: update.lifecycle } : {}),
      };
    });
  }, []);

  const handlePatientEnterWaitingAndJoin = async (joinCallImmediately = false) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      router.push("/login");
      return;
    }

    setActionFeedback("");
    try {
      setEnteringWaiting(true);
      const res = await fetch(
        `${API_URL}/api/appointments/${appointmentId}/video/waiting`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      const data = await res.json();
      if (!res.ok || !data.success) {
        setActionFeedback(data.message || "Unable to enter video waiting room.");
        return;
      }

      if (data.session) setSession(data.session);
      if (data.appointment) setAppointment(data.appointment);

      if (joinCallImmediately) {
        setCallActive(true);
      }
    } catch {
      setActionFeedback("Unable to update waiting room status right now.");
    } finally {
      setEnteringWaiting(false);
    }
  };

  const handleDoctorStartCall = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      router.push("/login");
      return;
    }

    setActionFeedback("");
    try {
      setStartingCall(true);
      const res = await fetch(
        `${API_URL}/api/doctor/appointments/${appointmentId}/video/start`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const data = await res.json();
      if (!res.ok || !data.success) {
        setActionFeedback(data.message || "Unable to start video call.");
        return;
      }

      if (data.session) {
        setSession(data.session);
      }
      setAppointment((prev) =>
        prev
          ? {
              ...prev,
              video_call_status: "in_progress",
              consultation_lifecycle: "in_consultation",
              doctor_has_joined: true,
            }
          : prev
      );
      setCallActive(true);
    } catch {
      setActionFeedback("Network error while starting video consultation.");
    } finally {
      setStartingCall(false);
    }
  };

  const handleDoctorCompleteCall = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      router.push("/login");
      return;
    }

    setConfirmCompleteLobby(false);
    setActionFeedback("");
    try {
      setCompletingCall(true);
      const res = await fetch(
        `${API_URL}/api/doctor/appointments/${appointmentId}/video/end`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ complete: true }),
        }
      );

      const data = await res.json();
      if (!res.ok || !data.success) {
        setActionFeedback(data.message || "Failed to complete consultation.");
        return;
      }

      setCallActive(false);
      router.push("/doctor-dashboard");
    } catch {
      setActionFeedback("Unable to complete consultation right now.");
    } finally {
      setCompletingCall(false);
    }
  };

  const handleLeaveCall = () => {
    setCallActive(false);
    router.push(dashboardHref);
  };

  const lifecycleKey = appointment?.consultation_lifecycle || "scheduled";
  const lifecycleBadge = LIFECYCLE_BADGE[lifecycleKey] || LIFECYCLE_BADGE.scheduled;
  const effectiveLoading = isValidAppointmentId && loading;
  const effectiveErrorCode = isValidAppointmentId ? errorCode : "INVALID_APPOINTMENT_ID";
  const effectiveErrorMessage = isValidAppointmentId
    ? errorMessage
    : "Invalid video consultation link. Please open your consultation from the dashboard.";

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">
      {/* Header */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between gap-3">
          <Link href="/" className="flex items-center gap-2 min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <svg className="w-4 h-4 sm:w-5 sm:h-5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
              </svg>
            </div>
            <span className="text-base sm:text-xl font-extrabold text-[#1E293B] tracking-tight truncate">
              Doctor <span className="text-[#0F766E]">Markaz</span>
            </span>
          </Link>

          <Link
            href={dashboardHref}
            className="min-h-[40px] inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] px-3.5 py-2 text-xs sm:text-sm font-bold text-slate-700 hover:text-[#0F766E] transition shrink-0"
          >
            ← Back to Dashboard
          </Link>
        </div>
      </header>

      <section className="max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-5">
        {effectiveLoading ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
            <div className="h-9 w-9 mx-auto animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E] mb-3" />
            <p className="text-sm font-semibold text-slate-600">
              Verifying video consultation authorization...
            </p>
          </div>
        ) : effectiveErrorMessage ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-rose-50 border border-rose-200 px-3 py-1 text-xs font-bold text-rose-700">
                {effectiveErrorCode === "TOO_EARLY"
                  ? "Room Not Open Yet"
                  : effectiveErrorCode === "APPOINTMENT_PENDING"
                  ? "Awaiting Confirmation"
                  : effectiveErrorCode === "CONSULTATION_ENDED"
                  ? "Consultation Ended"
                  : effectiveErrorCode === "INVALID_APPOINTMENT_ID"
                  ? "Invalid Link"
                  : "Video Room Unavailable"}
              </span>
              {appointment && (
                <span className="rounded-full bg-slate-100 border border-slate-200 px-3 py-1 text-xs font-bold text-slate-700 capitalize">
                  Status: {appointment.status}
                </span>
              )}
            </div>

            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-[#1E293B]">
                Cannot Enter Video Consultation
              </h1>
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">{effectiveErrorMessage}</p>
            </div>

            {appointment && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-2xl bg-slate-50 border border-slate-200 p-4 text-xs">
                <div>
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">
                    Doctor / Patient
                  </span>
                  <p className="mt-1 font-bold text-slate-800">
                    {appointment.doctor_name} • {appointment.patient_name}
                  </p>
                </div>
                <div>
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">
                    Scheduled Date &amp; Time
                  </span>
                  <p className="mt-1 font-bold text-slate-800">
                    {formatDate(appointment.appointment_date)} at{" "}
                    {formatTime(appointment.appointment_time)} PKT
                  </p>
                </div>
                <div>
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">
                    Allowed PKT Window
                  </span>
                  <p className="mt-1 font-bold text-slate-800">
                    {joinWindow?.windowStartPkt
                      ? `${joinWindow.windowStartPkt} → ${joinWindow.windowEndPkt}`
                      : "Confirmed Online Video Slot Window"}
                  </p>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void fetchSession(false)}
                className="min-h-[44px] rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 px-4 py-2 text-xs sm:text-sm font-bold text-[#0F766E] transition cursor-pointer"
              >
                Refresh Status
              </button>
              <Link
                href={dashboardHref}
                className="min-h-[44px] inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2 text-xs sm:text-sm font-bold text-white transition"
              >
                Return to Dashboard
              </Link>
            </div>
          </div>
        ) : appointment && session ? (
          <>
            {/* Appointment Context Header Card */}
            <div className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                      Secure Video Consultation
                    </span>
                    <span
                      data-testid="lobby-lifecycle-badge"
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${lifecycleBadge.badgeClass}`}
                    >
                      {lifecycleBadge.label}
                    </span>
                    {role === "doctor" && appointment.patient_waiting && (
                      <span
                        data-testid="lobby-patient-waiting-badge"
                        className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-800"
                      >
                        Patient In Waiting Room
                      </span>
                    )}
                    {role === "patient" && (
                      <span
                        data-testid="lobby-doctor-status"
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                          appointment.doctor_has_joined
                            ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                            : "bg-slate-100 border-slate-200 text-slate-600"
                        }`}
                      >
                        {appointment.doctor_has_joined
                          ? "Doctor Ready"
                          : "Doctor Not Yet Joined"}
                      </span>
                    )}
                  </div>

                  <h1 className="text-lg sm:text-2xl font-extrabold text-[#1E293B] mt-2 break-words">
                    {role === "doctor"
                      ? `Patient: ${appointment.patient_name}`
                      : `${appointment.doctor_name}${
                          appointment.specialization ? ` (${appointment.specialization})` : ""
                        }`}
                  </h1>

                  <p className="text-xs sm:text-sm text-slate-600 mt-1">
                    {formatDate(appointment.appointment_date)} at{" "}
                    {formatTime(appointment.appointment_time)} PKT
                    {appointment.token_number ? ` • Token #${appointment.token_number}` : ""}
                  </p>
                </div>

                {role === "doctor" && (
                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    {!callActive && (
                      <button
                        type="button"
                        onClick={() => void handleDoctorStartCall()}
                        disabled={startingCall}
                        className="min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                      >
                        {startingCall
                          ? "Opening Room..."
                          : appointment.doctor_has_joined
                          ? "Rejoin Video Call"
                          : appointment.patient_waiting
                          ? "Admit Patient & Start Call"
                          : "Start Video Consultation"}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setConfirmCompleteLobby(true)}
                      disabled={completingCall}
                      className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                    >
                      {completingCall ? "Completing..." : "Complete Consultation"}
                    </button>
                  </div>
                )}
              </div>

              {confirmCompleteLobby && (
                <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs sm:text-sm font-bold text-amber-900">
                    Mark this video consultation as Completed? This ends the room for both participants.
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmCompleteLobby(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDoctorCompleteCall()}
                      disabled={completingCall}
                      className="rounded-lg bg-[#0F766E] px-4 py-1.5 text-xs font-bold text-white cursor-pointer"
                    >
                      Confirm Complete
                    </button>
                  </div>
                </div>
              )}

              {appointment.reason && (
                <p className="mt-3 rounded-xl bg-slate-50 border border-slate-100 px-3.5 py-2.5 text-xs text-slate-600">
                  <strong className="text-slate-800">Consultation Reason:</strong> {appointment.reason}
                </p>
              )}

              {actionFeedback && (
                <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                  {actionFeedback}
                </div>
              )}
            </div>

            {/* Active WebRTC P2P Video Room or Waiting Lobby */}
            {callActive ? (
              <VideoCallRoom
                appointmentId={appointment.id}
                session={session}
                onLeave={handleLeaveCall}
                onDoctorComplete={role === "doctor" ? handleDoctorCompleteCall : undefined}
                onStatusSync={handleLiveStatusSync}
                completing={completingCall}
              />
            ) : (
              <div className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
                {session.notice && (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 leading-relaxed">
                    {session.notice}
                  </div>
                )}

                {role === "patient" ? (
                  <div className="space-y-4">
                    <h2 className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                      {appointment.doctor_has_joined
                        ? "Your Doctor Is Ready in the Consultation Room"
                        : appointment.patient_waiting
                        ? "Waiting Room — Your Doctor Has Been Notified"
                        : "Enter Waiting Room for Your Video Consultation"}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      {appointment.doctor_has_joined
                        ? `${appointment.doctor_name} has joined and started the room. Allow camera & microphone access to join your secure call.`
                        : `Your consultation is scheduled for ${formatDate(
                            appointment.appointment_date
                          )} at ${formatTime(
                            appointment.appointment_time
                          )} PKT. Click below to notify your doctor that you are ready in the waiting room, or enter the video room to connect as soon as the doctor joins.`}
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        disabled={enteringWaiting}
                        onClick={() => void handlePatientEnterWaitingAndJoin(true)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                      >
                        <span>📹</span>
                        <span>
                          {enteringWaiting
                            ? "Entering Room..."
                            : appointment.doctor_has_joined
                            ? "Join Video Call Now"
                            : "Join Waiting Room & Connect Devices"}
                        </span>
                      </button>

                      {!appointment.patient_waiting && (
                        <button
                          type="button"
                          disabled={enteringWaiting}
                          onClick={() => void handlePatientEnterWaitingAndJoin(false)}
                          className="min-h-[44px] rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 px-4 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] transition cursor-pointer"
                        >
                          Notify Doctor I Am Waiting
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void fetchSession(false)}
                        className="min-h-[44px] rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer"
                      >
                        Check Doctor Status
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <h2 className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                      {appointment.patient_waiting
                        ? `${appointment.patient_name} Is Waiting to Connect`
                        : "Start Doctor Video Room"}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      Clicking{" "}
                      <strong>
                        {appointment.patient_waiting
                          ? "Admit Patient & Start Video Call"
                          : "Start Secure Video Call"}
                      </strong>{" "}
                      opens the encrypted P2P consultation room and notifies{" "}
                      {appointment.patient_name}. Closing a browser tab never marks the appointment completed until you click <strong>Complete Consultation</strong>.
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleDoctorStartCall()}
                        disabled={startingCall}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                      >
                        <span>📹</span>
                        <span>
                          {startingCall
                            ? "Starting Room..."
                            : appointment.patient_waiting
                            ? "Admit Patient & Start Video Call"
                            : "Start Secure Video Call"}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        ) : null}
      </section>
    </main>
  );
}
