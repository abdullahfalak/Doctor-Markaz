"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { API_URL, formatDate, formatTime } from "@/lib/api";
import { VideoCallRoom, VideoSessionConfig } from "@/components/VideoCallRoom";

type ConsultationAppointment = {
  id: number;
  doctor_id?: number;
  appointment_date: string;
  appointment_time: string;
  status: string;
  queue_status?: string;
  token_number?: number | null;
  reason?: string | null;
  consultation_mode: string;
  video_call_status: string;
  video_started_at?: string | null;
  video_ended_at?: string | null;
  doctor_name: string;
  clinic_name?: string | null;
  specialization?: string | null;
  patient_name: string;
  can_complete?: boolean;
  doctor_has_joined?: boolean;
};

type JoinWindow = {
  windowStartPkt?: string;
  windowEndPkt?: string;
  minutesUntilOpen?: number;
} | null;

export default function VideoConsultationPage() {
  const params = useParams();
  const router = useRouter();
  const appointmentId = params.appointmentId;

  const [role, setRole] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [errorCode, setErrorCode] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [joinWindow, setJoinWindow] = useState<JoinWindow>(null);
  const [appointment, setAppointment] = useState<ConsultationAppointment | null>(null);
  const [session, setSession] = useState<VideoSessionConfig | null>(null);

  const [callActive, setCallActive] = useState(false);
  const [startingCall, setStartingCall] = useState(false);
  const [completingCall, setCompletingCall] = useState(false);
  const [actionFeedback, setActionFeedback] = useState("");

  const dashboardHref = role === "doctor" ? "/doctor-dashboard" : "/dashboard";

  const fetchSession = useCallback(
    async (silent = false) => {
      const token = localStorage.getItem("doctorMarkazToken");
      const rawUser = localStorage.getItem("doctorMarkazUser");

      if (!token || !rawUser) {
        router.push(
          `/login?redirect=${encodeURIComponent(`/consultation/${appointmentId}`)}`
        );
        return;
      }

      try {
        const parsedUser = JSON.parse(rawUser);
        setRole(parsedUser.role || "");
      } catch {
        router.push("/login");
        return;
      }

      if (!silent) {
        setLoading(true);
      }

      try {
        const res = await fetch(
          `${API_URL}/api/appointments/${appointmentId}/video-session`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );

        if (res.status === 401) {
          localStorage.removeItem("doctorMarkazToken");
          localStorage.removeItem("doctorMarkazUser");
          router.push("/login");
          return;
        }

        const data = await res.json();

        if (!res.ok || !data.success) {
          setErrorCode(data.code || "");
          setErrorMessage(
            data.message || "You cannot access this video consultation right now."
          );
          setAppointment(data.appointment || null);
          setJoinWindow(data.joinWindow || null);
          setSession(null);
          return;
        }

        setErrorCode("");
        setErrorMessage("");
        setAppointment(data.appointment);
        setSession(data.session);
        setJoinWindow(data.joinWindow || null);
      } catch {
        if (!silent) {
          setErrorMessage("Unable to connect to the Doctor Markaz server.");
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [appointmentId, router]
  );

  useEffect(() => {
    if (appointmentId) {
      fetchSession(false);
    }
  }, [appointmentId, fetchSession]);

  // Poll status every 8 seconds while waiting in lobby so patient sees doctor joining immediately
  useEffect(() => {
    if (callActive) return;
    const interval = setInterval(() => {
      fetchSession(true);
    }, 8000);
    return () => clearInterval(interval);
  }, [callActive, fetchSession]);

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
        {loading ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
            <div className="h-9 w-9 mx-auto animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E] mb-3" />
            <p className="text-sm font-semibold text-slate-600">
              Verifying video consultation authorization...
            </p>
          </div>
        ) : errorMessage ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-rose-50 border border-rose-200 px-3 py-1 text-xs font-bold text-rose-700">
                {errorCode === "TOO_EARLY"
                  ? "Room Not Open Yet"
                  : errorCode === "APPOINTMENT_PENDING"
                  ? "Awaiting Confirmation"
                  : errorCode === "CONSULTATION_ENDED"
                  ? "Consultation Ended"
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
              <p className="text-sm text-slate-600 mt-2 leading-relaxed">{errorMessage}</p>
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
                    {formatDate(appointment.appointment_date)} at {formatTime(appointment.appointment_time)} PKT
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
                onClick={() => fetchSession(false)}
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
                      📹 Online Video Consultation
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                        appointment.doctor_has_joined || appointment.video_call_status === "in_progress"
                          ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                          : "bg-amber-50 border-amber-200 text-amber-800"
                      }`}
                    >
                      {appointment.doctor_has_joined || appointment.video_call_status === "in_progress"
                        ? "Doctor In Room"
                        : "Waiting for Doctor to Join"}
                    </span>
                  </div>

                  <h1 className="text-lg sm:text-2xl font-extrabold text-[#1E293B] mt-2 break-words">
                    {role === "doctor"
                      ? `Patient: ${appointment.patient_name}`
                      : `${appointment.doctor_name}${appointment.specialization ? ` (${appointment.specialization})` : ""}`}
                  </h1>

                  <p className="text-xs sm:text-sm text-slate-600 mt-1">
                    {formatDate(appointment.appointment_date)} at {formatTime(appointment.appointment_time)} PKT
                    {appointment.token_number ? ` • Token #${appointment.token_number}` : ""}
                  </p>
                </div>

                {role === "doctor" && (
                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    {!callActive && (
                      <button
                        type="button"
                        onClick={handleDoctorStartCall}
                        disabled={startingCall}
                        className="min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                      >
                        {startingCall
                          ? "Starting Video Room..."
                          : appointment.video_call_status === "in_progress"
                          ? "Rejoin Video Call"
                          : "Start Video Call"}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleDoctorCompleteCall}
                      disabled={completingCall}
                      className="min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                    >
                      {completingCall ? "Completing..." : "Complete Consultation"}
                    </button>
                  </div>
                )}
              </div>

              {appointment.reason && (
                <p className="mt-3 rounded-xl bg-slate-50 border border-slate-100 px-3.5 py-2.5 text-xs text-slate-600">
                  <strong className="text-slate-800">Consultation Reason:</strong> {appointment.reason}
                </p>
              )}

              {actionFeedback && (
                <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
                  ⚠️ {actionFeedback}
                </div>
              )}
            </div>

            {/* Active Native P2P WebRTC Call or Role Pre-Join Waiting Lobby */}
            {callActive ? (
              <VideoCallRoom
                appointmentId={appointment.id}
                session={session}
                onLeave={handleLeaveCall}
                onDoctorComplete={role === "doctor" ? handleDoctorCompleteCall : undefined}
                completing={completingCall}
              />
            ) : (
              <div className="rounded-2xl sm:rounded-3xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
                {session.isPrototype && (
                  <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 leading-relaxed">
                    <strong>Prototype Notice (Native P2P WebRTC + Public STUN Only):</strong> Local signaling testing only. Without a self-hosted TURN relay, calls across strict NAT/mobile carrier CGNAT or firewalls may fail, and public STUN exposes peer public IPs. Not enabled for production.
                  </div>
                )}

                {role === "patient" ? (
                  <div className="space-y-4">
                    <h2 className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                      {appointment.doctor_has_joined || appointment.video_call_status === "in_progress"
                        ? "Your Doctor Is Ready in the Consultation Room"
                        : "Waiting Room — Scheduled Online Video Consultation"}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      {appointment.doctor_has_joined || appointment.video_call_status === "in_progress"
                        ? `${appointment.doctor_name} has joined the video room. Click Join Video Call below to connect directly inside Doctor Markaz.`
                        : `Your appointment is confirmed for ${formatDate(appointment.appointment_date)} at ${formatTime(
                            appointment.appointment_time
                          )} PKT. ${appointment.doctor_name} has not started the call yet — you will receive a notification once they join, or you may enter the room now to wait.`}
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => setCallActive(true)}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer"
                      >
                        <span>📹</span>
                        <span>
                          {appointment.doctor_has_joined || appointment.video_call_status === "in_progress"
                            ? "Join Video Call Now"
                            : "Enter Embedded Video Room"}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => fetchSession(false)}
                        className="min-h-[44px] rounded-xl border border-slate-200 bg-white hover:border-[#0F766E] px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer"
                      >
                        Check Doctor Status
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <h2 className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                      Ready to Start Video Consultation
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      Clicking <strong>Start Video Call</strong> opens the native peer-to-peer WebRTC room inside Doctor Markaz and sends an in-app notification to {appointment.patient_name}. Leaving the room does not complete the appointment until you click <strong>Complete Consultation</strong>.
                    </p>

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        onClick={handleDoctorStartCall}
                        disabled={startingCall}
                        className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-6 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition cursor-pointer disabled:opacity-55"
                      >
                        <span>📹</span>
                        <span>{startingCall ? "Starting Room..." : "Start Embedded Video Call"}</span>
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
