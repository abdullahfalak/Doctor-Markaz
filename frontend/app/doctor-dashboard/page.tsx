"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  API_URL,
  formatDate,
  formatDoctorDisplayName,
  formatPktTimestampTime,
  formatTime,
  getQueueStatusBadge,
  getStatusClass,
  getTodayString,
  mergePaginatedById,
  resolveHasMore,
} from "@/lib/api";
import { NotificationBell, type NotificationItem } from "@/components/NotificationBell";
import { AccessibleNotificationRegion } from "@/components/AccessibleNotification";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RescheduleModal } from "@/components/RescheduleModal";
import { DoctorProfileSection } from "@/components/DoctorProfileSection";
import { DoctorVerificationSection, type VerificationStatusSummary } from "@/components/DoctorVerificationSection";
import DoctorPaymentsSection from "@/components/DoctorPaymentsSection";
import {
  DoctorClinicalDrawer,
  type ClinicalDrawerTarget,
} from "@/components/DoctorClinicalDrawer";
import { useAccessibleNotifications } from "@/lib/notifications";
import { createAdaptivePoller, type PollTickOutcome } from "@/lib/polling";
import { useNotifications } from "@/lib/useNotifications";

type VideoJoinEligibility = {
  eligible: boolean;
  code: string;
  message: string;
  joinWindow?: {
    windowStartPkt?: string;
    windowEndPkt?: string;
    minutesUntilOpen?: number;
  } | null;
};

type Appointment = {
  id: number;
  doctor_id?: number;
  family_member_id?: number | null;
  family_member_name?: string | null;
  family_member_relationship?: string | null;
  appointment_date: string;
  appointment_time: string;
  status: string;
  queue_status?: string;
  token_number?: string | number;
  check_in_time?: string | null;
  reason: string | null;
  patient_name: string;
  patient_phone: string;
  is_today?: boolean;
  is_future?: boolean;
  consultation_mode?: string;
  video_call_status?: string;
  consultation_lifecycle?: string | null;
  video_started_at?: string | null;
  video_ended_at?: string | null;
  video_patient_waiting_at?: string | null;
  video_doctor_ready_at?: string | null;
  video_join_eligibility?: VideoJoinEligibility;
};

function getDoctorVideoActionState(
  appointment: Appointment,
  videoFeatureEnabled: boolean
) {
  const isOnlineVideo = appointment.consultation_mode === "online_video";
  if (!isOnlineVideo) {
    return {
      isOnlineVideo: false,
      canJoin: false,
      buttonLabel: "",
      reasonText: "",
    };
  }

  const videoStatus = appointment.video_call_status || "not_started";
  const lifecycle = appointment.consultation_lifecycle || "";
  const eligibility = appointment.video_join_eligibility;

  const canJoin =
    videoFeatureEnabled &&
    appointment.status === "confirmed" &&
    videoStatus !== "ended" &&
    videoStatus !== "completed" &&
    (eligibility ? eligibility.eligible : true);

  let buttonLabel = "Join Video Consultation";
  if (
    Boolean(appointment.video_patient_waiting_at) &&
    videoStatus !== "in_progress" &&
    lifecycle !== "in_consultation"
  ) {
    buttonLabel = "Admit Waiting Patient";
  }

  let reasonText = "";
  if (!canJoin) {
    if (!videoFeatureEnabled) {
      reasonText = "Video disabled in backend config";
    } else if (appointment.status === "pending") {
      reasonText = "Confirm appointment to unlock video call";
    } else if (appointment.status === "cancelled") {
      reasonText = "Appointment cancelled — video closed";
    } else if (
      appointment.status === "completed" ||
      videoStatus === "ended" ||
      videoStatus === "completed"
    ) {
      reasonText = "Video consultation ended";
    } else if (eligibility && !eligibility.eligible) {
      reasonText = eligibility.message;
    } else {
      reasonText = "Video room currently unavailable";
    }
  }

  return {
    isOnlineVideo: true,
    canJoin,
    buttonLabel,
    reasonText,
  };
}

type QueueSession = {
  id?: number;
  doctor_id?: number;
  queue_date?: string;
  is_clinic_open: boolean;
  current_serving_token?: string | number | null;
  current_appointment_id?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
};

type Availability = {
  id?: number;
  doctor_id?: number;
  day_of_week: number;
  start_time: string;
  end_time: string;
  is_available: boolean;
};

const days = [
  { value: 1, name: "Monday" },
  { value: 2, name: "Tuesday" },
  { value: 3, name: "Wednesday" },
  { value: 4, name: "Thursday" },
  { value: 5, name: "Friday" },
  { value: 6, name: "Saturday" },
  { value: 0, name: "Sunday" },
];

// ==========================================
// Professional SVG Icons (Lucide-Style)
// ==========================================

function IconCrossMed({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
    </svg>
  );
}

function IconCalendar({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" />
    </svg>
  );
}

function IconClock({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function IconUser({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
    </svg>
  );
}

function IconPhone({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z" />
    </svg>
  );
}

function IconCheckCircle({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function IconXCircle({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 9.75l4.5 4.5m0-4.5l-4.5 4.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

function IconAlertTriangle({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
    </svg>
  );
}

function IconBell({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
    </svg>
  );
}

function IconUsers({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
    </svg>
  );
}

function IconClipboardList({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25zM6.75 12h.008v.008H6.75V12zm0 3h.008v.008H6.75V15zm0 3h.008v.008H6.75V18z" />
    </svg>
  );
}

function IconPlay({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.348a1.125 1.125 0 010 1.971l-11.54 6.347a1.125 1.125 0 01-1.667-.985V5.653z" />
    </svg>
  );
}

function IconSquare({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 7.5A2.25 2.25 0 017.5 5.25h9a2.25 2.25 0 012.25 2.25v9a2.25 2.25 0 01-2.25 2.25h-9a2.25 2.25 0 01-2.25-2.25v-9z" />
    </svg>
  );
}

function IconFastForward({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 8.688c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 010 1.956l-7.108 4.061A1.125 1.125 0 013 16.81V8.688zM12.75 8.688c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 010 1.956l-7.108 4.061a1.125 1.125 0 01-1.683-.977V8.688z" />
    </svg>
  );
}

export default function DoctorDashboard() {
  const router = useRouter();

  const [doctorName, setDoctorName] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [availability, setAvailability] = useState<Availability[]>([]);
  const [loadingSchedule, setLoadingSchedule] = useState(true);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleMessage, setScheduleMessage] = useState("");
  const [scheduleError, setScheduleError] = useState("");

  // Doctor Availability Controls (Accepting New Appointments + Avg Consultation Time)
  const [acceptingAppointments, setAcceptingAppointments] = useState(true);
  const [savedAcceptingAppointments, setSavedAcceptingAppointments] = useState(true);
  const [avgConsultationMinutes, setAvgConsultationMinutes] = useState("15");
  const [savedAvgConsultationMinutes, setSavedAvgConsultationMinutes] = useState(15);
  const [savingAvailabilitySettings, setSavingAvailabilitySettings] = useState(false);
  const [availabilitySettingsMessage, setAvailabilitySettingsMessage] = useState("");
  const [availabilitySettingsError, setAvailabilitySettingsError] = useState("");

  // Clinic Queue State
  const [queueSession, setQueueSession] = useState<QueueSession | null>(null);
  const [currentServing, setCurrentServing] = useState<Appointment | null>(null);
  const [todayAppts, setTodayAppts] = useState<Appointment[]>([]);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [queueActionLoading, setQueueActionLoading] = useState(false);
  const [queueMessage, setQueueMessage] = useState("");
  const [queueError, setQueueError] = useState("");

  // Navigation tab state: "queue" | "appointments" | "payments" | "schedule" | "profile" | "verification"
  const [activeTab, setActiveTab] = useState<"queue" | "appointments" | "payments" | "schedule" | "profile" | "verification">("queue");
  const [verificationSummary, setVerificationSummary] = useState<VerificationStatusSummary | null>(null);
  // Appointments filter: "all" | "pending" | "upcoming" | "completed" | "cancelled"
  const [apptFilter, setApptFilter] = useState<"all" | "pending" | "upcoming" | "completed" | "cancelled">("all");

  // Auth readiness & Reschedule modal state
  const [isDoctorAuthed, setIsDoctorAuthed] = useState(false);
  const [rescheduleTarget, setRescheduleTarget] = useState<Appointment | null>(null);
  const [videoFeatureEnabled, setVideoFeatureEnabled] = useState(false);
  const [completingVideoId, setCompletingVideoId] = useState<number | null>(null);
  const [confirmEndClinicOpen, setConfirmEndClinicOpen] = useState(false);
  const [confirmEndClinicError, setConfirmEndClinicError] = useState("");
  const { notices, notifySuccess, notifyError, dismissNotice } = useAccessibleNotifications();
  const [appointmentsTotal, setAppointmentsTotal] = useState(0);
  const [appointmentsHasMore, setAppointmentsHasMore] = useState(false);
  const [loadingMoreAppointments, setLoadingMoreAppointments] = useState(false);
  const [clinicalDrawerTarget, setClinicalDrawerTarget] =
    useState<ClinicalDrawerTarget | null>(null);

  // ==========================================
  // Authentication & Initial Data Loaders
  // ==========================================

  const handleUnauthorized = useCallback(
    (reason?: string) => {
      localStorage.removeItem("doctorMarkazToken");
      localStorage.removeItem("doctorMarkazUser");
      setIsDoctorAuthed(false);
      setClinicalDrawerTarget(null);
      setAppointments([]);
      router.push(reason ? `/login?reason=${encodeURIComponent(reason)}` : "/login");
    },
    [router]
  );

  // Role-scoped Doctor Notifications
  const [highlightedAppointmentId, setHighlightedAppointmentId] = useState<number | null>(null);
  const {
    notifications,
    unreadCount,
    hasMore: notificationsHasMore,
    loading: notificationsLoading,
    loadingMore: notificationsLoadingMore,
    error: notificationsError,
    fetchNotifications,
    loadMoreNotifications,
    markAsRead,
    markAllAsRead,
  } = useNotifications(isDoctorAuthed, { onUnauthorized: handleUnauthorized });

  const handleNotificationClick = useCallback((item: NotificationItem) => {
    if (
      item.type.startsWith("doctor_verification") ||
      item.type.startsWith("pmdc_")
    ) {
      setActiveTab("verification");
      return;
    }
    if (item.type.startsWith("queue_")) {
      setActiveTab("queue");
      return;
    }
    if (item.appointment_id) {
      const targetId = item.appointment_id;
      setActiveTab("appointments");
      setApptFilter("all");
      setHighlightedAppointmentId(targetId);
      setTimeout(() => {
        document
          .getElementById(`doctor-appointment-${targetId}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
      setTimeout(() => {
        setHighlightedAppointmentId((prev) => (prev === targetId ? null : prev));
      }, 3200);
    }
  }, []);

  const fetchVerificationSummary = useCallback(
    async (token: string) => {
      try {
        const res = await fetch(`${API_URL}/api/doctor/verification`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (res.ok) {
          const data = await res.json();
          setVerificationSummary(data.verification || null);
        }
      } catch (err) {
        console.error("Verification summary fetch error:", err);
      }
    },
    [handleUnauthorized]
  );

  const fetchTodayQueue = useCallback(
    async (
      token: string,
      options: { signal?: AbortSignal } = {}
    ): Promise<PollTickOutcome> => {
      try {
        setLoadingQueue(true);
        const res = await fetch(`${API_URL}/api/doctor/queue/today`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: options.signal,
        });
        if (options.signal?.aborted) {
          return { status: "ok" };
        }
        if (res.status === 401) {
          handleUnauthorized("Your session has expired. Please log in again.");
          return { status: "stop" };
        }
        if (res.status === 429) {
          setQueueError("Live queue refresh paused briefly due to high request volume.");
          return {
            status: "rate_limited",
            retryAfterHeader: res.headers.get("Retry-After"),
          };
        }
        if (res.ok) {
          const data = await res.json();
          setQueueSession(data.queue_session || null);
          setCurrentServing(data.current_serving || null);
          setTodayAppts(data.appointments || []);
          setQueueError("");
          if (typeof data.video_feature_enabled === "boolean") {
            setVideoFeatureEnabled(data.video_feature_enabled);
          }
          return { status: "ok" };
        }
        if (res.status === 403) {
          const data = await res.json().catch(() => null);
          if (data?.message) {
            setQueueError(data.message);
          }
          return { status: "stop" };
        }
        return { status: "error", retryable: res.status >= 500 };
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          return { status: "ok" };
        }
        console.error("Queue fetch error:", err);
        return { status: "error", retryable: true };
      } finally {
        if (!options.signal?.aborted) {
          setLoadingQueue(false);
        }
      }
    },
    [handleUnauthorized]
  );

  const fetchAppointments = useCallback(
    async (token: string, options: { offset?: number; append?: boolean } = {}) => {
      const offset = Math.max(0, options.offset ?? 0);
      const append = Boolean(options.append);
      try {
        if (append) {
          setLoadingMoreAppointments(true);
        } else {
          setLoading(true);
        }
        setError("");

        const query = offset > 0 ? `?offset=${offset}` : "";
        const response = await fetch(`${API_URL}/api/doctor/appointments${query}`, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        const data = await response.json();

        if (response.status === 401) {
          handleUnauthorized();
          return;
        }

        if (!response.ok) {
          setError(data.message || "Failed to load appointments");
          return;
        }

        const incoming: Appointment[] = data.appointments || [];
        setAppointments((prev) => (append ? mergePaginatedById(prev, incoming) : incoming));
        const loadedEstimate = (append ? offset : 0) + incoming.length;
        setAppointmentsTotal(typeof data.total === "number" ? data.total : loadedEstimate);
        setAppointmentsHasMore(resolveHasMore(data, loadedEstimate));
        setVideoFeatureEnabled(Boolean(data.video_feature_enabled));
      } catch (err) {
        console.error("Fetch appointments error:", err);
        setError("Unable to connect to server.");
      } finally {
        if (append) {
          setLoadingMoreAppointments(false);
        } else {
          setLoading(false);
        }
      }
    },
    [handleUnauthorized]
  );

  const handleLoadMoreAppointments = useCallback(() => {
    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token || loadingMoreAppointments || !appointmentsHasMore) return;
    void fetchAppointments(token, { offset: appointments.length, append: true });
  }, [appointments.length, appointmentsHasMore, fetchAppointments, loadingMoreAppointments]);

  const fetchAvailability = useCallback(
    async (token: string) => {
      try {
        setLoadingSchedule(true);
        setScheduleError("");

        const response = await fetch(`${API_URL}/api/doctor/availability`, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        const data = await response.json();

        if (response.status === 401) {
          handleUnauthorized();
          return;
        }

        if (!response.ok) {
          setScheduleError(data.message || "Failed to load schedule");
          return;
        }

        const savedAvailability: Availability[] = data.availability || [];

        const completeSchedule: Availability[] = days.map((day) => {
          const existing = savedAvailability.find(
            (item) => item.day_of_week === day.value
          );

          if (existing) {
            return {
              ...existing,
              day_of_week: day.value,
              start_time: existing.start_time
                ? existing.start_time.slice(0, 5)
                : "09:00",
              end_time: existing.end_time
                ? existing.end_time.slice(0, 5)
                : "17:00",
              is_available: existing.is_available,
            };
          }

          return {
            day_of_week: day.value,
            start_time: "09:00",
            end_time: "17:00",
            is_available: false,
          };
        });

        setAvailability(completeSchedule);

        if (data.settings) {
          const isAccepting = Boolean(data.settings.accepting_appointments);
          const avgMins = Number(data.settings.avg_consultation_minutes) || 15;
          setAcceptingAppointments(isAccepting);
          setSavedAcceptingAppointments(isAccepting);
          setAvgConsultationMinutes(String(avgMins));
          setSavedAvgConsultationMinutes(avgMins);
        }
      } catch (err) {
        console.error("Fetch availability error:", err);
        setScheduleError("Unable to connect to server.");
      } finally {
        setLoadingSchedule(false);
      }
    },
    [handleUnauthorized]
  );

  useEffect(() => {
    const token = localStorage.getItem("doctorMarkazToken");
    const userData = localStorage.getItem("doctorMarkazUser");

    if (!token || !userData) {
      router.push("/login");
      return;
    }

    try {
      const user = JSON.parse(userData);

      if (user.role !== "doctor") {
        router.push("/dashboard");
        return;
      }

      const requestedTab =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("tab")
          : null;

      void Promise.resolve().then(() => {
        if (user.name) {
          setDoctorName(user.name);
        }
        if (requestedTab === "verification") {
          setActiveTab("verification");
        }
        setIsDoctorAuthed(true);
        void fetchAppointments(token);
        void fetchAvailability(token);
        void fetchTodayQueue(token);
        void fetchVerificationSummary(token);
      });
    } catch (err) {
      console.error(err);

      localStorage.removeItem("doctorMarkazToken");
      localStorage.removeItem("doctorMarkazUser");

      router.push("/login");
    }
  }, [router, fetchAppointments, fetchAvailability, fetchTodayQueue, fetchVerificationSummary]);

  useEffect(() => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return;

    const poller = createAdaptivePoller({
      intervalMs: 12000,
      baseBackoffMs: 12000,
      runImmediately: false,
      onPoll: (signal) => fetchTodayQueue(token, { signal }),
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
  }, [fetchTodayQueue]);

  // ==========================================
  // Clinic Queue Actions
  // ==========================================

  const handleStartClinic = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return router.push("/login");
    try {
      setQueueActionLoading(true);
      setQueueError("");
      setQueueMessage("");
      const res = await fetch(`${API_URL}/api/doctor/queue/start`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setQueueError(data.message || "Failed to start clinic session.");
        return;
      }
      setQueueMessage("Clinic session started successfully.");
      await fetchTodayQueue(token);
    } catch {
      setQueueError("Unable to connect to server.");
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleEndClinic = () => {
    setConfirmEndClinicError("");
    setConfirmEndClinicOpen(true);
  };

  const executeEndClinic = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      setConfirmEndClinicOpen(false);
      return router.push("/login");
    }
    try {
      setQueueActionLoading(true);
      setQueueError("");
      setQueueMessage("");
      setConfirmEndClinicError("");
      const res = await fetch(`${API_URL}/api/doctor/queue/end`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        const errMsg = data.message || "Failed to end clinic session.";
        setQueueError(errMsg);
        setConfirmEndClinicError(errMsg);
        notifyError(errMsg);
        return;
      }
      setConfirmEndClinicOpen(false);
      setQueueMessage("Clinic session ended.");
      notifySuccess("Today's clinic session has ended.");
      await fetchTodayQueue(token);
    } catch {
      const errMsg = "Unable to connect to server.";
      setQueueError(errMsg);
      setConfirmEndClinicError(errMsg);
      notifyError(errMsg);
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleCallNext = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return router.push("/login");
    try {
      setQueueActionLoading(true);
      setQueueError("");
      setQueueMessage("");
      const res = await fetch(`${API_URL}/api/doctor/queue/call-next`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setQueueError(data.message || "Failed to call next patient.");
        return;
      }
      setQueueMessage(data.message || "Next patient called.");
      await fetchTodayQueue(token);
      await fetchAppointments(token);
    } catch {
      setQueueError("Unable to connect to server.");
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleCompleteConsultation = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return router.push("/login");
    try {
      setQueueActionLoading(true);
      setQueueError("");
      setQueueMessage("");
      const res = await fetch(`${API_URL}/api/doctor/queue/complete-current`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setQueueError(data.message || "Failed to complete consultation.");
        return;
      }
      setQueueMessage("Consultation completed.");
      await fetchTodayQueue(token);
      await fetchAppointments(token);
    } catch {
      setQueueError("Unable to connect to server.");
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleSkipPatient = async () => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return router.push("/login");
    try {
      setQueueActionLoading(true);
      setQueueError("");
      setQueueMessage("");
      const res = await fetch(`${API_URL}/api/doctor/queue/skip-current`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setQueueError(data.message || "Failed to skip patient.");
        return;
      }
      setQueueMessage("Patient marked as skipped.");
      await fetchTodayQueue(token);
      await fetchAppointments(token);
    } catch {
      setQueueError("Unable to connect to server.");
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleManualCheckIn = async (appointmentId: number) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return router.push("/login");
    try {
      setQueueActionLoading(true);
      setQueueError("");
      const res = await fetch(`${API_URL}/api/doctor/appointments/${appointmentId}/check-in`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setQueueError(data.message || "Failed to check in patient.");
        return;
      }
      setQueueMessage(data.message || "Patient checked in.");
      await fetchTodayQueue(token);
      await fetchAppointments(token);
    } catch {
      setQueueError("Unable to connect to server.");
    } finally {
      setQueueActionLoading(false);
    }
  };

  // ==========================================
  // Logout / Session Expired
  // ==========================================

  const logout = () => {
    localStorage.removeItem("doctorMarkazToken");
    localStorage.removeItem("doctorMarkazUser");
    setClinicalDrawerTarget(null);
    setAppointments([]);
    router.push("/login");
  };

  const handleDoctorProfileUpdated = useCallback((updatedName: string, newToken?: string) => {
    if (updatedName) {
      setDoctorName(updatedName);
    }
    try {
      const rawUser = localStorage.getItem("doctorMarkazUser");
      if (rawUser) {
        const parsed = JSON.parse(rawUser);
        localStorage.setItem("doctorMarkazUser", JSON.stringify({ ...parsed, name: updatedName || parsed.name }));
      }
    } catch {}
    if (newToken) {
      localStorage.setItem("doctorMarkazToken", newToken);
    }
  }, []);

  // ==========================================
  // Check if Appointment is in Future (Asia/Karachi)
  // ==========================================

  const isAppointmentInFuture = (appt: Appointment): boolean => {
    if (typeof appt.is_future === "boolean") {
      return appt.is_future;
    }
    if (!appt.appointment_date) return false;
    const cleanDate = appt.appointment_date.split("T")[0];
    return cleanDate > getTodayString();
  };

  // Check if appointment is scheduled for today (Asia/Karachi)
  const isTodayAppt = (appt: Appointment): boolean => {
    if (typeof appt.is_today === "boolean") return appt.is_today;
    if (!appt.appointment_date) return false;
    const cleanDate = appt.appointment_date.split("T")[0];
    return cleanDate === getTodayString();
  };

  // ==========================================
  // Update Appointment Status
  // ==========================================

  const updateAppointmentStatus = async (
    appointmentId: number,
    status: string
  ) => {
    const token = localStorage.getItem("doctorMarkazToken");

    if (!token) {
      router.push("/login");
      return;
    }

    try {
      const response = await fetch(
        `${API_URL}/api/doctor/appointments/${appointmentId}/status`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            status,
          }),
        }
      );

      const data = await response.json();

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        notifyError(data.message || "Failed to update appointment.");
        return;
      }

      notifySuccess("Appointment status updated.");
      await fetchAppointments(token);
      await fetchTodayQueue(token);
    } catch (err) {
      console.error("Update appointment error:", err);
      notifyError("Unable to connect to server.");
    }
  };

  const completeVideoConsultation = async (appointmentId: number) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      handleUnauthorized();
      return;
    }

    try {
      setCompletingVideoId(appointmentId);
      const response = await fetch(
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

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      const data = await response.json();
      if (!response.ok || !data.success) {
        notifyError(data.message || "Failed to complete video consultation.");
        return;
      }

      notifySuccess("Video consultation marked completed.");
      await fetchAppointments(token);
      await fetchTodayQueue(token);
    } catch (err) {
      console.error("Complete video consultation error:", err);
      notifyError("Unable to connect to server.");
    } finally {
      setCompletingVideoId(null);
    }
  };

  // ==========================================
  // Update Schedule Day
  // ==========================================

  const updateScheduleDay = (
    dayOfWeek: number,
    field: keyof Availability,
    value: string | boolean
  ) => {
    setAvailability((previous) =>
      previous.map((item) =>
        item.day_of_week === dayOfWeek
          ? {
              ...item,
              [field]: value,
            }
          : item
      )
    );

    setScheduleMessage("");
    setScheduleError("");
  };

  // ==========================================
  // Save Doctor Schedule
  // ==========================================

  const saveAvailability = async () => {
    const token = localStorage.getItem("doctorMarkazToken");

    if (!token) {
      router.push("/login");
      return;
    }

    setScheduleMessage("");
    setScheduleError("");

    const enabledDays = availability.filter((item) => item.is_available);

    // Validate time
    for (const item of enabledDays) {
      if (!item.start_time || !item.end_time) {
        const dayName =
          days.find((day) => day.value === item.day_of_week)?.name || "selected day";

        setScheduleError(`Please select start and end time for ${dayName}.`);
        return;
      }

      if (item.start_time >= item.end_time) {
        const dayName =
          days.find((day) => day.value === item.day_of_week)?.name || "selected day";

        setScheduleError(`End time must be later than start time for ${dayName}.`);
        return;
      }
    }

    try {
      setSavingSchedule(true);

      const response = await fetch(
        `${API_URL}/api/doctor/availability`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            availability: enabledDays.map((item) => ({
              day_of_week: item.day_of_week,
              start_time: item.start_time,
              end_time: item.end_time,
              is_available: true,
            })),
          }),
        }
      );

      const data = await response.json();

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        setScheduleError(data.message || "Failed to save schedule.");
        return;
      }

      setScheduleMessage("Your practice schedule has been saved successfully.");
      await fetchAvailability(token);
    } catch (err) {
      console.error("Save availability error:", err);
      setScheduleError("Unable to connect to server.");
    } finally {
      setSavingSchedule(false);
    }
  };

  const saveAvailabilitySettings = async () => {
    const token = localStorage.getItem("doctorMarkazToken");

    if (!token) {
      router.push("/login");
      return;
    }

    setAvailabilitySettingsMessage("");
    setAvailabilitySettingsError("");

    const parsedMinutes = Number(avgConsultationMinutes);
    if (!Number.isInteger(parsedMinutes) || parsedMinutes < 5 || parsedMinutes > 120) {
      setAvailabilitySettingsError(
        "Average Consultation Time must be a whole number between 5 and 120 minutes."
      );
      return;
    }

    try {
      setSavingAvailabilitySettings(true);

      const response = await fetch(`${API_URL}/api/doctor/availability/settings`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          accepting_appointments: acceptingAppointments,
          avg_consultation_minutes: parsedMinutes,
        }),
      });

      const data = await response.json();

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!response.ok) {
        setAvailabilitySettingsError(data.message || "Failed to save availability settings.");
        return;
      }

      const nextAccepting = Boolean(data.settings?.accepting_appointments ?? acceptingAppointments);
      const nextMinutes = Number(data.settings?.avg_consultation_minutes ?? parsedMinutes);
      setAcceptingAppointments(nextAccepting);
      setSavedAcceptingAppointments(nextAccepting);
      setAvgConsultationMinutes(String(nextMinutes));
      setSavedAvgConsultationMinutes(nextMinutes);
      setAvailabilitySettingsMessage("Availability settings saved successfully.");
      await fetchAvailability(token);
    } catch (err) {
      console.error("Save availability settings error:", err);
      setAvailabilitySettingsError("Unable to connect to server.");
    } finally {
      setSavingAvailabilitySettings(false);
    }
  };

  // ==========================================
  // Categorized Statistics & Filtered Lists
  // ==========================================

  const pendingAppointments = useMemo(
    () => appointments.filter((a) => a.status === "pending"),
    [appointments]
  );

  const confirmedAppointments = useMemo(
    () => appointments.filter((a) => a.status === "confirmed"),
    [appointments]
  );

  const upcomingAppointments = useMemo(
    () => appointments.filter((a) => isAppointmentInFuture(a) && a.status === "confirmed"),
    [appointments]
  );

  const completedAppointments = useMemo(
    () => appointments.filter((a) => a.status === "completed"),
    [appointments]
  );

  const cancelledAppointments = useMemo(
    () => appointments.filter((a) => a.status === "cancelled"),
    [appointments]
  );

  // Next patient in line from today's queue
  const nextWaitingPatient = useMemo(() => {
    return (
      todayAppts.find((a) => a.queue_status === "waiting" && a.id !== currentServing?.id) ||
      todayAppts.find((a) => a.status === "confirmed" && a.queue_status !== "completed" && a.id !== currentServing?.id)
    );
  }, [todayAppts, currentServing]);

  // Filtered appointment list for the Appointments Tab
  const filteredAppointments = useMemo(() => {
    switch (apptFilter) {
      case "pending":
        return pendingAppointments;
      case "upcoming":
        return upcomingAppointments;
      case "completed":
        return completedAppointments;
      case "cancelled":
        return cancelledAppointments;
      default:
        return appointments;
    }
  }, [apptFilter, appointments, pendingAppointments, upcomingAppointments, completedAppointments, cancelledAppointments]);

  // ==========================================
  // Loading State
  // ==========================================

  if (loading && appointments.length === 0) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#F8FAFC]">
        <div className="text-center p-6">
          <div className="h-12 w-12 mx-auto rounded-full border-4 border-teal-100 border-t-[#0F766E] animate-spin mb-4" />
          <h2 className="text-base font-bold text-[#1E293B]">Loading Clinical Workbench...</h2>
          <p className="text-sm text-slate-500 mt-1">Retrieving patient appointments and live clinic session.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased pb-16">

      {/* ======================================
          Header
      ======================================= */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-40">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 sm:px-6 py-3 sm:py-4">

          {/* Logo & Platform Label */}
          <Link href="/" className="flex items-center gap-2 sm:gap-2.5 group min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <IconCrossMed className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <span className="text-base sm:text-xl font-extrabold text-[#1E293B] tracking-tight block leading-none truncate">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </span>
              <span className="text-[9px] sm:text-[10px] font-bold text-teal-700 uppercase tracking-widest block mt-0.5">
                Clinical Workbench
              </span>
            </div>
          </Link>

          {/* Right Header Navigation */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <NotificationBell
              notifications={notifications}
              unreadCount={unreadCount}
              loading={notificationsLoading}
              error={notificationsError}
              hasMore={notificationsHasMore}
              loadingMore={notificationsLoadingMore}
              onRefresh={fetchNotifications}
              onLoadMore={loadMoreNotifications}
              onMarkRead={markAsRead}
              onMarkAllRead={markAllAsRead}
              onNotificationClick={handleNotificationClick}
            />

            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-teal-50 border border-teal-200/60 text-xs font-semibold text-[#0F766E]">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>{formatDoctorDisplayName(doctorName)}</span>
            </div>

            <button
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50 transition cursor-pointer min-h-[40px]"
            >
              <span>Sign Out</span>
            </button>
          </div>

        </div>
      </header>

      {/* ======================================
          Workbench Main Content
      ======================================= */}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">

        {/* Doctor Welcome Banner */}
        <div className="rounded-2xl sm:rounded-3xl bg-gradient-to-r from-[#0F766E] via-[#115E59] to-[#1E293B] p-5 sm:p-8 text-white shadow-md relative overflow-hidden">
          <div className="absolute top-0 right-0 w-80 h-80 bg-white/5 rounded-full blur-2xl pointer-events-none -mr-20 -mt-20" />
          
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5 sm:gap-6 relative z-10">
            <div>
              <div className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full bg-white/10 px-2.5 sm:px-3 py-1 text-[11px] sm:text-xs font-semibold text-teal-100 backdrop-blur-xs mb-2 sm:mb-3">
                <IconCrossMed className="w-3.5 h-3.5 text-teal-300" />
                <span>
                  {verificationSummary?.verification_status === "approved"
                    ? "PMDC Verified Outpatient Medical Practice"
                    : verificationSummary?.verification_status === "under_review"
                    ? "PMDC Verification Under Review"
                    : verificationSummary?.verification_status === "rejected"
                    ? "PMDC Verification Needs Corrections"
                    : verificationSummary?.verification_status === "suspended"
                    ? "Practice Suspended — Verification Required"
                    : verificationSummary
                    ? "PMDC Verification Pending"
                    : "Outpatient Medical Practice"}
                </span>
              </div>
              <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight break-words">
                Welcome, {formatDoctorDisplayName(doctorName)}
              </h1>
              <p className="mt-1 text-xs sm:text-sm text-teal-100/90 max-w-2xl leading-relaxed">
                Manage your real-time outpatient queue, review patient consultation requests, and calibrate your weekly clinic hours.
              </p>
            </div>

            {/* Session Indicator Badge */}
            <div className="self-start sm:self-auto shrink-0 bg-white/10 border border-white/20 rounded-2xl p-3.5 sm:p-4 backdrop-blur-xs text-left sm:text-right">
              <span className="text-[10px] sm:text-[11px] font-semibold text-teal-200 uppercase tracking-wider block">
                Today’s Session Status
              </span>
              <div className="mt-1 flex items-center gap-2 justify-start sm:justify-end">
                <span className={`h-2.5 w-2.5 rounded-full ${queueSession?.is_clinic_open ? "bg-emerald-400 animate-pulse" : "bg-slate-300"}`} />
                <span className="text-xs sm:text-sm font-extrabold text-white">
                  {queueSession?.is_clinic_open ? "Clinic In Session" : "Session Closed"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* PMDC Verification Status Alert Banner */}
        {verificationSummary && verificationSummary.verification_status !== "approved" && (
          <div
            className={`rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-2xs ${
              verificationSummary.verification_status === "rejected" ||
              verificationSummary.verification_status === "suspended"
                ? "border-rose-200 bg-rose-50 text-rose-900"
                : verificationSummary.verification_status === "resubmission_required"
                ? "border-orange-200 bg-orange-50 text-orange-900"
                : verificationSummary.verification_status === "under_review"
                ? "border-sky-200 bg-sky-50 text-sky-900"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            <div className="space-y-1 min-w-0">
              <p className="text-sm font-extrabold">
                {verificationSummary.verification_status === "rejected"
                  ? "PMDC Verification Rejected — Action Required"
                  : verificationSummary.verification_status === "resubmission_required"
                  ? "Additional Verification Documents Requested"
                  : verificationSummary.verification_status === "suspended"
                  ? "Doctor Profile Suspended — Public Booking Paused"
                  : verificationSummary.verification_status === "under_review"
                  ? "Your PMDC Verification Is Under Admin Review"
                  : verificationSummary.verification_status === "not_submitted"
                  ? "Submit PMDC Verification to Activate Your Practice"
                  : "Complete PMDC Verification to Appear in Patient Search"}
              </p>
              <p className="text-xs leading-relaxed opacity-90">
                {verificationSummary.verification_status === "rejected" ||
                verificationSummary.verification_status === "resubmission_required" ||
                verificationSummary.verification_status === "suspended"
                  ? verificationSummary.rejection_reason ||
                    verificationSummary.correction_notes ||
                    "Your profile is currently hidden from patients. Please review your PMDC registration details and upload required verification documents."
                  : "Until admin approval is granted, your profile cannot receive new patient bookings or start live clinic sessions."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab("verification")}
              className="shrink-0 min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2.5 text-xs font-bold text-white shadow-2xs transition cursor-pointer"
            >
              {verificationSummary.verification_status === "rejected" ||
              verificationSummary.verification_status === "resubmission_required" ||
              verificationSummary.verification_status === "suspended"
                ? "Fix & Resubmit Verification"
                : "Open PMDC Verification"}
            </button>
          </div>
        )}

        {verificationSummary &&
          verificationSummary.verification_status === "approved" &&
          (verificationSummary.expiry_alert_level === "critical_7d" || verificationSummary.expiry_alert_level === "warning_30d") && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 text-amber-900 shadow-2xs">
              <div className="space-y-1">
                <p className="text-sm font-extrabold">
                  {verificationSummary.expiry_alert_level === "critical_7d"
                    ? `Urgent: PMDC License Expires in ${verificationSummary.days_until_expiry ?? 0} Day(s)`
                    : `PMDC License Expiring in ${verificationSummary.days_until_expiry ?? 0} Days`}
                </p>
                <p className="text-xs leading-relaxed opacity-90">
                  Expiry date: {verificationSummary.pmdc_expiry_date ? formatDate(verificationSummary.pmdc_expiry_date) : "N/A"}. Update your renewed PMDC certificate and expiry date before it lapses to avoid automatic suspension.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab("verification")}
                className="shrink-0 min-h-[44px] rounded-xl bg-amber-700 hover:bg-amber-800 px-4 py-2.5 text-xs font-bold text-white shadow-2xs transition cursor-pointer"
              >
                Renew PMDC Details
              </button>
            </div>
          )}

        {/* ======================================
            Appointment KPI Statistics Cards
        ======================================= */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
          
          {/* Today's Queue */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Today’s Queue</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center shrink-0">
                <IconUsers className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-[#1E293B]">
                {todayAppts.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Patients today
              </p>
            </div>
          </div>

          {/* Pending Confirmations */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Pending</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <IconAlertTriangle className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <div className="flex items-baseline gap-1.5 sm:gap-2">
                <p className="text-xl sm:text-3xl font-black text-amber-600">
                  {pendingAppointments.length}
                </p>
                {pendingAppointments.length > 0 && (
                  <span className="text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
                    Action
                  </span>
                )}
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Awaiting review
              </p>
            </div>
          </div>

          {/* Confirmed Appointments */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Confirmed</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <IconCheckCircle className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-emerald-700">
                {confirmedAppointments.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                {upcomingAppointments.length} upcoming
              </p>
            </div>
          </div>

          {/* Total Appointments Roster */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Total</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <IconClipboardList className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-[#1E293B]">
                {appointments.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                {completedAppointments.length} completed
              </p>
            </div>
          </div>

        </div>

        {/* ======================================
            Navigation Tabs
        ======================================= */}
        <div className="border-b border-slate-200 -mx-4 px-4 sm:mx-0 sm:px-0">
          <nav className="flex space-x-2 sm:space-x-4 overflow-x-auto pb-px no-scrollbar whitespace-nowrap">
            
            <button
              type="button"
              onClick={() => setActiveTab("queue")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "queue"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconClock className="w-4 h-4 shrink-0" />
              <span>Today’s Clinic Queue</span>
              {todayAppts.length > 0 && (
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${activeTab === "queue" ? "bg-teal-50 text-[#0F766E]" : "bg-slate-100 text-slate-600"}`}>
                  {todayAppts.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("appointments")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "appointments"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconCalendar className="w-4 h-4 shrink-0" />
              <span>Patient Appointments</span>
              {pendingAppointments.length > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800">
                  {pendingAppointments.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("payments")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "payments"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Payments & Earnings</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("schedule")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "schedule"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconClipboardList className="w-4 h-4 shrink-0" />
              <span>Weekly Practice Schedule</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("profile")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "profile"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconUser className="w-4 h-4 shrink-0" />
              <span>My Profile</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("verification")}
              className={`pb-3 sm:pb-4 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 transition flex items-center gap-1.5 sm:gap-2 cursor-pointer ${
                activeTab === "verification"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
              <span>PMDC Verification</span>
              {verificationSummary && verificationSummary.verification_status !== "approved" && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800">
                  {verificationSummary.verification_status === "under_review"
                    ? "Review"
                    : verificationSummary.verification_status === "resubmission_required"
                    ? "Docs Req."
                    : verificationSummary.verification_status === "rejected"
                    ? "Action"
                    : verificationSummary.verification_status === "not_submitted"
                    ? "Setup"
                    : verificationSummary.verification_status === "suspended"
                    ? "Suspended"
                    : "Pending"}
                </span>
              )}
            </button>

          </nav>
        </div>

        {/* ======================================
            TAB 1: TODAY'S CLINIC QUEUE (LIVE WORKBENCH)
        ======================================= */}
        {activeTab === "queue" && (
          <div className="space-y-6">
            
            {/* Session Controller & Feedback Alerts */}
            <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconClock className="w-4 h-4" />
                    </div>
                    <h2 className="text-xl font-bold text-[#1E293B]">
                      Today’s Live Clinic Session
                    </h2>
                    {queueSession?.is_clinic_open ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-3 py-0.5 text-xs font-bold text-emerald-800">
                        <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                        Live Pacing Active
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 border border-slate-200 px-3 py-0.5 text-xs font-medium text-slate-600">
                        Session Closed
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Control live consultation calling, patient arrival pacing, and consultation completions.
                  </p>
                </div>

                {/* Session Start / End Buttons */}
                <div className="flex items-center gap-3">
                  {!queueSession?.is_clinic_open ? (
                    <button
                      type="button"
                      onClick={handleStartClinic}
                      disabled={queueActionLoading}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 text-xs sm:text-sm font-bold shadow-sm transition cursor-pointer disabled:opacity-50"
                    >
                      <IconPlay className="w-4 h-4" />
                      <span>Start Clinic Session</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleEndClinic}
                      disabled={queueActionLoading}
                      className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 px-4 py-2.5 text-xs sm:text-sm font-bold transition cursor-pointer disabled:opacity-50"
                    >
                      <IconSquare className="w-4 h-4" />
                      <span>End Today’s Session</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Action Feedback Messages */}
              {queueMessage && (
                <div className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs font-semibold text-emerald-800 flex items-center justify-between">
                  <span>✓ {queueMessage}</span>
                  <button
                    type="button"
                    onClick={() => setQueueMessage("")}
                    className="text-emerald-700 hover:text-emerald-900 font-bold ml-2"
                  >
                    ✕
                  </button>
                </div>
              )}
              {queueError && (
                <div className="mt-4 rounded-xl bg-rose-50 border border-rose-200 p-3.5 text-xs font-semibold text-rose-800 flex items-center justify-between">
                  <span>⚠️ {queueError}</span>
                  <button
                    type="button"
                    onClick={() => setQueueError("")}
                    className="text-rose-700 hover:text-rose-900 font-bold ml-2"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Active Consultation Spotlight */}
              {queueSession?.is_clinic_open ? (
                <div className="mt-6 rounded-2xl bg-gradient-to-r from-teal-50/70 via-slate-50 to-teal-50/50 border border-teal-200/80 p-5 sm:p-6">
                  <div className="flex items-center justify-between mb-4">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#0F766E] flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                      Active Patient in Consultation Room
                    </span>
                    {currentServing && (
                      <span className="text-xs font-semibold text-slate-500">
                        Scheduled: {formatTime(currentServing.appointment_time)}
                      </span>
                    )}
                  </div>

                  {currentServing ? (
                    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
                      <div className="flex items-start gap-4">
                        <div className="h-14 w-14 rounded-2xl bg-[#0F766E] text-white flex flex-col items-center justify-center shrink-0 shadow-xs">
                          <span className="text-[10px] font-semibold uppercase opacity-80">Token</span>
                          <span className="text-xl font-black">#{currentServing.token_number}</span>
                        </div>

                        <div>
                          <h3 className="text-lg font-extrabold text-[#1E293B]">
                            {currentServing.patient_name}
                          </h3>
                          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 mt-1">
                            <span className="flex items-center gap-1">
                              <IconPhone className="w-3.5 h-3.5 text-slate-400" />
                              {currentServing.patient_phone}
                            </span>
                            {currentServing.check_in_time && (
                              <span className="text-emerald-700 font-medium">
                                Checked in at {formatTime(currentServing.check_in_time.split("T")[1]?.slice(0, 5) || "")}
                              </span>
                            )}
                          </div>
                          {currentServing.reason && (
                            <p className="mt-2 text-xs text-slate-600 bg-white/80 rounded-lg p-2.5 border border-teal-100 max-w-xl">
                              <span className="font-bold text-slate-700">Consultation Reason: </span>
                              {currentServing.reason}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Consultation Actions */}
                      <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-auto">
                        {verificationSummary?.verification_status === "approved" && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setClinicalDrawerTarget({
                                  appointmentId: currentServing.id,
                                  initialTab: "history",
                                  patientName: currentServing.patient_name,
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-white hover:bg-teal-50 text-[#0F766E] px-3.5 py-2.5 text-xs font-bold shadow-xs transition cursor-pointer"
                            >
                              <span>View Medical History</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setClinicalDrawerTarget({
                                  appointmentId: currentServing.id,
                                  initialTab: "prescription",
                                  patientName: currentServing.patient_name,
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white px-3.5 py-2.5 text-xs font-bold shadow-xs transition cursor-pointer"
                            >
                              <span>Prescription</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={handleCompleteConsultation}
                          disabled={queueActionLoading}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                        >
                          <IconCheckCircle className="w-4 h-4" />
                          <span>Mark Completed</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleSkipPatient}
                          disabled={queueActionLoading}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 px-3.5 py-2.5 text-xs sm:text-sm font-bold transition cursor-pointer disabled:opacity-50"
                        >
                          <IconFastForward className="w-4 h-4" />
                          <span>Skip (No-Show)</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleCallNext}
                          disabled={queueActionLoading || Boolean(currentServing)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white px-4 py-2.5 text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <IconBell className="w-4 h-4" />
                          <span>Call Next</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 py-2">
                      <p className="text-sm font-medium text-slate-600">
                        No patient is currently inside the consultation room.
                      </p>
                      <button
                        type="button"
                        onClick={handleCallNext}
                        disabled={queueActionLoading}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white px-5 py-2.5 text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                      >
                        <IconBell className="w-4 h-4" />
                        <span>Call Next Waiting Patient</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-6 rounded-2xl bg-[#F8FAFC] border border-slate-200 p-6 text-center">
                  <div className="h-10 w-10 mx-auto rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center mb-2">
                    <IconClock className="w-5 h-5" />
                  </div>
                  <h4 className="text-base font-bold text-[#1E293B]">Clinic session is currently closed</h4>
                  <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                    When you are ready to begin calling checked-in patients for consultations, click &ldquo;Start Clinic Session&rdquo; above.
                  </p>
                </div>
              )}

              {/* Up Next in Waiting Room */}
              {queueSession?.is_clinic_open && nextWaitingPatient && (
                <div className="mt-4 rounded-xl bg-slate-50 border border-slate-200/80 p-4 flex items-center justify-between gap-4 text-xs">
                  <div className="flex items-center gap-3">
                    <span className="font-bold uppercase tracking-wider text-slate-400">Up Next in Line:</span>
                    <span className="font-bold text-slate-900">
                      Token #{nextWaitingPatient.token_number || "—"} ({nextWaitingPatient.patient_name})
                    </span>
                    <span className="text-slate-500 hidden sm:inline">
                      • Scheduled: {formatTime(nextWaitingPatient.appointment_time)}
                    </span>
                  </div>
                  <span className="text-emerald-700 font-semibold shrink-0">
                    {nextWaitingPatient.queue_status === "waiting" ? "Checked In at Clinic" : "Confirmed"}
                  </span>
                </div>
              )}

            </div>

            {/* Today's Queue Roster List */}
            <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-bold text-[#1E293B]">
                  Today’s Appointment Queue ({todayAppts.length})
                </h3>
                <span className="text-xs text-slate-500">
                  {todayAppts.filter((a) => a.queue_status === "waiting").length} Checked in & waiting
                </span>
              </div>

              {loadingQueue ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Refreshing live queue...
                </div>
              ) : todayAppts.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-400">
                  No appointments scheduled for today.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80 overflow-hidden">
                  {todayAppts.map((appt) => {
                    const badge = getQueueStatusBadge(appt.queue_status);
                    const isCheckedIn = appt.queue_status === "waiting";
                    const isInConsultation = appt.queue_status === "in_consultation";
                    const isSkipped = appt.queue_status === "skipped";
                    const isBooked = !appt.queue_status || appt.queue_status === "booked";
                    const canManualCheckIn =
                      (isBooked || isSkipped) &&
                      appt.status !== "cancelled" &&
                      appt.status !== "completed";
                    const queueVideo = getDoctorVideoActionState(appt, videoFeatureEnabled);

                    return (
                      <div
                        key={appt.id}
                        className={`p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 transition ${
                          isInConsultation
                            ? "bg-purple-50/70"
                            : isCheckedIn
                            ? "bg-emerald-50/40"
                            : "bg-white hover:bg-slate-50/80"
                        }`}
                      >
                        <div className="flex items-center gap-3.5">
                          <span className="h-10 w-10 rounded-xl bg-slate-100 flex items-center justify-center font-mono font-bold text-slate-800 text-sm border border-slate-200 shrink-0">
                            #{appt.token_number || "—"}
                          </span>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-slate-900 text-sm">
                                {appt.family_member_id && appt.family_member_name
                                  ? appt.family_member_name
                                  : appt.patient_name}
                              </span>
                              {appt.family_member_id ? (
                                <span className="rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-[#0F766E] capitalize">
                                  Family{appt.family_member_relationship ? ` (${appt.family_member_relationship})` : " Dependent"}
                                </span>
                              ) : (
                                <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                                  Self
                                </span>
                              )}
                              <span className={`rounded-md border px-2 py-0.5 text-xs font-bold ${badge.badgeClass}`}>
                                {badge.label}
                              </span>
                              {appt.consultation_mode === "online_video" ? (
                                <span className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700">
                                  📹 Video
                                </span>
                              ) : (
                                <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                                  🏥 Clinic
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                              {appt.family_member_id && (
                                <>
                                  <span className="text-slate-600 font-medium">
                                    Account Holder: {appt.patient_name}
                                  </span>
                                  <span>•</span>
                                </>
                              )}
                              <span>🕒 {formatTime(appt.appointment_time)}</span>
                              <span>•</span>
                              <span>📞 {appt.patient_phone}</span>
                              {appt.check_in_time && (
                                <>
                                  <span>•</span>
                                  <span className="text-emerald-700 font-semibold">
                                    Arrived: {formatPktTimestampTime(appt.check_in_time)}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Row Action: Clinical / Video Call / Manual Check-In */}
                        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                          {verificationSummary?.verification_status === "approved" &&
                            (appt.status === "confirmed" || appt.status === "completed") && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setClinicalDrawerTarget({
                                      appointmentId: appt.id,
                                      initialTab: "history",
                                      patientName: appt.patient_name,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-white hover:bg-teal-50 text-[#0F766E] px-2.5 py-1.5 text-xs font-bold shadow-2xs transition cursor-pointer"
                                >
                                  View Medical History
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setClinicalDrawerTarget({
                                      appointmentId: appt.id,
                                      initialTab: "prescription",
                                      patientName: appt.patient_name,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white px-2.5 py-1.5 text-xs font-bold shadow-2xs transition cursor-pointer"
                                >
                                  Prescription
                                </button>
                              </>
                            )}
                          {queueVideo.isOnlineVideo &&
                            (queueVideo.canJoin ? (
                              <Link
                                href={`/consultation/${appt.id}`}
                                data-testid={`queue-video-action-${appt.id}`}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 text-xs font-bold shadow-2xs transition cursor-pointer"
                              >
                                <span>📹</span>
                                <span>{queueVideo.buttonLabel}</span>
                              </Link>
                            ) : (
                              <span
                                data-testid={`queue-video-reason-${appt.id}`}
                                className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-600"
                              >
                                {queueVideo.reasonText}
                              </span>
                            ))}

                          {canManualCheckIn && (
                            <button
                              type="button"
                              onClick={() => handleManualCheckIn(appt.id)}
                              disabled={queueActionLoading}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                                isSkipped
                                  ? "border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800"
                                  : "border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800"
                              }`}
                            >
                              <span>{isSkipped ? "↺ Re-Check In" : "✓ Check In Patient"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

          </div>
        )}

        {/* ======================================
            TAB 2: PATIENT APPOINTMENTS ROSTER
        ======================================= */}
        {activeTab === "appointments" && (
          <div className="space-y-6">

            {/* Filter Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setApptFilter("all")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  apptFilter === "all"
                    ? "bg-[#0F766E] text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                All ({appointments.length})
              </button>
              <button
                type="button"
                onClick={() => setApptFilter("pending")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  apptFilter === "pending"
                    ? "bg-amber-500 text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                Pending Review ({pendingAppointments.length})
              </button>
              <button
                type="button"
                onClick={() => setApptFilter("upcoming")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  apptFilter === "upcoming"
                    ? "bg-teal-700 text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                Upcoming Confirmed ({upcomingAppointments.length})
              </button>
              <button
                type="button"
                onClick={() => setApptFilter("completed")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  apptFilter === "completed"
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                Completed ({completedAppointments.length})
              </button>
              <button
                type="button"
                onClick={() => setApptFilter("cancelled")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  apptFilter === "cancelled"
                    ? "bg-rose-600 text-white shadow-xs"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                Cancelled ({cancelledAppointments.length})
              </button>
            </div>

            {/* Error Banner */}
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700">
                {error}
              </div>
            )}

            {/* Empty State */}
            {!error && filteredAppointments.length === 0 && (
              <div className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center shadow-sm">
                <div className="h-14 w-14 mx-auto rounded-2xl bg-teal-50 text-[#0F766E] flex items-center justify-center mb-3">
                  <IconCalendar className="w-6 h-6" />
                </div>
                <h3 className="text-base font-bold text-[#1E293B]">No appointments found</h3>
                <p className="text-xs text-slate-500 mt-1">
                  There are no appointments matching the selected filter.
                </p>
              </div>
            )}

            {/* Appointments Card Grid */}
            <div className="space-y-4">
              {filteredAppointments.map((appointment) => {
                const isFuture = isAppointmentInFuture(appointment);
                const isToday = isTodayAppt(appointment);

                return (
                  <div
                    id={`doctor-appointment-${appointment.id}`}
                    key={appointment.id}
                    className={`rounded-2xl border bg-white p-5 sm:p-6 shadow-2xs hover:shadow-sm transition ${
                      highlightedAppointmentId === appointment.id
                        ? "border-[#0F766E] ring-2 ring-[#0F766E]/35 bg-teal-50/20"
                        : "border-slate-200/80"
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                      
                      {/* Patient & Booking Details */}
                      <div className="flex items-start gap-4 min-w-0">
                        <div className="h-12 w-12 rounded-2xl bg-teal-50 border border-teal-200/70 text-[#0F766E] flex items-center justify-center font-bold text-base shrink-0">
                          {appointment.patient_name?.charAt(0)?.toUpperCase() || "P"}
                        </div>

                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-base font-bold text-[#1E293B] break-words">
                              {appointment.family_member_id && appointment.family_member_name
                                ? appointment.family_member_name
                                : appointment.patient_name}
                            </h4>
                            {appointment.family_member_id ? (
                              <span className="rounded-full bg-teal-50 text-[#0F766E] border border-teal-200 px-2.5 py-0.5 text-[11px] font-bold capitalize">
                                Family{appointment.family_member_relationship ? ` (${appointment.family_member_relationship})` : " Dependent"}
                              </span>
                            ) : (
                              <span className="rounded-full bg-slate-100 text-slate-600 border border-slate-200 px-2.5 py-0.5 text-[11px] font-semibold">
                                Self Booking
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold capitalize ${getStatusClass(
                                appointment.status
                              )}`}
                            >
                              {appointment.status}
                            </span>
                            {isToday && (
                              <span className="rounded-full bg-teal-50 text-[#0F766E] border border-teal-200 px-2.5 py-0.5 text-[11px] font-bold">
                                Scheduled Today
                              </span>
                            )}
                            {appointment.consultation_mode === "online_video" ? (
                              <span className="rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-bold">
                                📹 Online Video
                              </span>
                            ) : (
                              <span className="rounded-full bg-slate-100 text-slate-700 border border-slate-200 px-2.5 py-0.5 text-[11px] font-bold">
                                🏥 In-Person Visit
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-y-1 gap-x-4 text-xs text-slate-500 mt-1.5">
                            {appointment.family_member_id && (
                              <span className="text-slate-600 font-medium">
                                Account Holder: {appointment.patient_name}
                              </span>
                            )}
                            <span className="flex items-center gap-1 font-medium text-slate-700">
                              <IconCalendar className="w-3.5 h-3.5 text-slate-400" />
                              {formatDate(appointment.appointment_date)}
                            </span>
                            <span className="flex items-center gap-1 font-medium text-slate-700">
                              <IconClock className="w-3.5 h-3.5 text-slate-400" />
                              {formatTime(appointment.appointment_time)}
                            </span>
                            <span className="flex items-center gap-1">
                              <IconPhone className="w-3.5 h-3.5 text-slate-400" />
                              {appointment.patient_phone}
                            </span>
                          </div>

                          {appointment.reason && (
                            <p className="mt-2 text-xs text-slate-600 bg-slate-50 rounded-lg p-2.5 border border-slate-100 max-w-xl">
                              <span className="font-semibold text-slate-700">Reason: </span>
                              {appointment.reason}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Action Controls */}
                      <div className="flex flex-wrap items-center gap-2.5 self-start lg:self-auto pt-2 lg:pt-0">
                        
                        {/* Pending Actions */}
                        {appointment.status === "pending" && (
                          <>
                            <button
                              onClick={() => updateAppointmentStatus(appointment.id, "confirmed")}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-xs font-bold shadow-2xs transition cursor-pointer"
                            >
                              <IconCheckCircle className="w-4 h-4" />
                              <span>Confirm</span>
                            </button>
                            <button
                              onClick={() => updateAppointmentStatus(appointment.id, "cancelled")}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 px-3.5 py-2 text-xs font-bold transition cursor-pointer"
                            >
                              <IconXCircle className="w-4 h-4" />
                              <span>Decline</span>
                            </button>
                          </>
                        )}

                        {/* Reschedule Button for Active Non-Completed Appointments */}
                        {(appointment.status === "pending" || appointment.status === "confirmed") &&
                          appointment.queue_status !== "in_consultation" &&
                          appointment.queue_status !== "completed" && (
                            <button
                              type="button"
                              onClick={() => setRescheduleTarget(appointment)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50/70 hover:bg-teal-100 text-[#0F766E] px-3.5 py-2 text-xs font-bold transition cursor-pointer"
                            >
                              <IconCalendar className="w-3.5 h-3.5" />
                              <span>Reschedule</span>
                            </button>
                          )}

                        {/* Video Consultation Eligibility / Action */}
                        {appointment.consultation_mode === "online_video" &&
                          (() => {
                            const docVideo = getDoctorVideoActionState(
                              appointment,
                              videoFeatureEnabled
                            );
                            if (docVideo.canJoin) {
                              return (
                                <Link
                                  href={`/consultation/${appointment.id}`}
                                  data-testid={`doctor-video-action-${appointment.id}`}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 text-xs font-bold shadow-2xs transition cursor-pointer"
                                >
                                  <span>📹</span>
                                  <span>{docVideo.buttonLabel}</span>
                                </Link>
                              );
                            }
                            return (
                              <span
                                data-testid={`doctor-video-reason-${appointment.id}`}
                                className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-600"
                              >
                                📹 {docVideo.reasonText}
                              </span>
                            );
                          })()}

                        {/* Clinical Workspace (Confirmed or Completed Appointments for Approved Doctors) */}
                        {(appointment.status === "confirmed" ||
                          appointment.status === "completed") &&
                          verificationSummary?.verification_status === "approved" && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setClinicalDrawerTarget({
                                    appointmentId: appointment.id,
                                    initialTab: "history",
                                    patientName: appointment.patient_name,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50/70 hover:bg-teal-100 text-[#0F766E] px-3.5 py-2 text-xs font-bold shadow-2xs transition cursor-pointer"
                              >
                                <span>View Medical History</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setClinicalDrawerTarget({
                                    appointmentId: appointment.id,
                                    initialTab: "prescription",
                                    patientName: appointment.patient_name,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white px-3.5 py-2 text-xs font-bold shadow-2xs transition cursor-pointer"
                              >
                                <span>Prescription</span>
                              </button>
                            </>
                          )}

                        {/* Confirmed Actions */}
                        {appointment.status === "confirmed" && (
                          <>
                            {isFuture ? (
                              <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-bold text-emerald-800">
                                ✓ Confirmed for {formatDate(appointment.appointment_date)}
                              </div>
                            ) : appointment.consultation_mode === "online_video" ? (
                              <button
                                type="button"
                                onClick={() => completeVideoConsultation(appointment.id)}
                                disabled={completingVideoId === appointment.id}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white px-4 py-2 text-xs font-bold shadow-2xs transition cursor-pointer disabled:opacity-55"
                              >
                                <IconCheckCircle className="w-4 h-4" />
                                <span>
                                  {completingVideoId === appointment.id
                                    ? "Completing..."
                                    : "Complete Video Consultation"}
                                </span>
                              </button>
                            ) : (
                              <button
                                onClick={() => updateAppointmentStatus(appointment.id, "completed")}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white px-4 py-2 text-xs font-bold shadow-2xs transition cursor-pointer"
                              >
                                <IconCheckCircle className="w-4 h-4" />
                                <span>Mark as Completed</span>
                              </button>
                            )}
                          </>
                        )}

                        {/* Completed Pill */}
                        {appointment.status === "completed" && (
                          <span className="inline-flex items-center gap-1.5 rounded-xl bg-teal-50 border border-teal-200/80 px-3.5 py-2 text-xs font-bold text-[#0F766E]">
                            <IconCheckCircle className="w-4 h-4" />
                            <span>Consultation Completed</span>
                          </span>
                        )}

                        {/* Cancelled Pill */}
                        {appointment.status === "cancelled" && (
                          <span className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs font-bold text-rose-700">
                            <IconXCircle className="w-4 h-4" />
                            <span>Appointment Cancelled</span>
                          </span>
                        )}

                      </div>

                    </div>
                  </div>
                );
              })}

              {appointmentsHasMore && (
                <div className="pt-2 flex flex-col items-center gap-2">
                  <p className="text-xs font-medium text-slate-500">
                    Loaded {appointments.length} of {appointmentsTotal} appointments
                  </p>
                  <button
                    type="button"
                    onClick={handleLoadMoreAppointments}
                    disabled={loadingMoreAppointments}
                    className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-5 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] shadow-2xs transition disabled:opacity-60 cursor-pointer"
                  >
                    {loadingMoreAppointments ? "Loading more appointments..." : "Load More Appointments"}
                  </button>
                </div>
              )}
            </div>

          </div>
        )}

        {/* ======================================
            TAB 3: WEEKLY PRACTICE SCHEDULE
        ======================================= */}
        {activeTab === "schedule" && (
          <div className="space-y-6">
            <section className="rounded-3xl border border-slate-200/80 bg-white p-6 sm:p-8 shadow-sm">
              <div className="mb-6 pb-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconClock className="w-4 h-4" />
                    </div>
                    <h2 className="text-xl font-bold text-[#1E293B]">
                      Availability &amp; Queue Pace Controls
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Pause or resume new patient bookings and set your typical consultation duration for live queue wait estimates.
                  </p>
                </div>

                {!loadingSchedule && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${
                        savedAcceptingAppointments
                          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                          : "bg-amber-50 border-amber-200 text-amber-800"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          savedAcceptingAppointments ? "bg-emerald-500" : "bg-amber-500"
                        }`}
                      />
                      Saved: {savedAcceptingAppointments ? "ON" : "OFF"}
                    </span>
                    <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700">
                      Saved Pace: {savedAvgConsultationMinutes} mins
                    </span>
                  </div>
                )}
              </div>

              {availabilitySettingsError && (
                <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700">
                  ⚠️ {availabilitySettingsError}
                </div>
              )}
              {availabilitySettingsMessage && (
                <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800">
                  ✓ {availabilitySettingsMessage}
                </div>
              )}

              {loadingSchedule ? (
                <div className="rounded-2xl bg-slate-50 p-8 text-center">
                  <div className="h-7 w-7 mx-auto animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E] mb-2" />
                  <p className="text-xs font-semibold text-slate-500">
                    Loading availability settings...
                  </p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {/* Accepting New Appointments Toggle */}
                    <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 sm:p-5 flex items-center justify-between gap-4">
                      <div>
                        <label
                          htmlFor="accepting-appointments-toggle"
                          className="block text-sm font-bold text-slate-900"
                        >
                          Accepting New Appointments
                        </label>
                        <p className="text-xs text-slate-500 mt-1">
                          {acceptingAppointments
                            ? "ON — New patients can book open appointment slots."
                            : "OFF — New bookings are paused. Existing appointments stay intact."}
                        </p>
                      </div>

                      <button
                        id="accepting-appointments-toggle"
                        type="button"
                        role="switch"
                        aria-checked={acceptingAppointments}
                        disabled={savingAvailabilitySettings}
                        onClick={() => {
                          setAcceptingAppointments((prev) => !prev);
                          setAvailabilitySettingsMessage("");
                          setAvailabilitySettingsError("");
                        }}
                        className={`relative inline-flex h-8 w-14 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-[#0F766E] focus:ring-offset-2 disabled:opacity-50 ${
                          acceptingAppointments ? "bg-[#0F766E]" : "bg-slate-300"
                        }`}
                      >
                        <span className="sr-only">Toggle Accepting New Appointments</span>
                        <span
                          className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition ${
                            acceptingAppointments ? "translate-x-6" : "translate-x-1"
                          }`}
                        />
                      </button>
                    </div>

                    {/* Average Consultation Time */}
                    <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 sm:p-5">
                      <label
                        htmlFor="avg-consultation-minutes"
                        className="block text-sm font-bold text-slate-900"
                      >
                        Average Consultation Time
                      </label>
                      <p className="text-xs text-slate-500 mt-1 mb-3">
                        Enter a value between 5 and 120 minutes.
                      </p>
                      <div className="flex items-center gap-3">
                        <input
                          id="avg-consultation-minutes"
                          type="number"
                          min={5}
                          max={120}
                          step={1}
                          value={avgConsultationMinutes}
                          disabled={savingAvailabilitySettings}
                          onChange={(e) => {
                            setAvgConsultationMinutes(e.target.value);
                            setAvailabilitySettingsMessage("");
                            setAvailabilitySettingsError("");
                          }}
                          className="w-32 min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base sm:text-sm font-semibold text-slate-900 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100"
                        />
                        <span className="text-xs font-semibold text-slate-600">minutes</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <p className="text-xs text-slate-500">
                      Saved settings apply immediately to new appointment bookings and queue wait estimates.
                    </p>
                    <button
                      type="button"
                      onClick={saveAvailabilitySettings}
                      disabled={savingAvailabilitySettings}
                      className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition cursor-pointer disabled:opacity-50"
                    >
                      {savingAvailabilitySettings ? (
                        <>
                          <div className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                          <span>Saving Settings...</span>
                        </>
                      ) : (
                        <span>Save Availability Controls</span>
                      )}
                    </button>
                  </div>
                </>
              )}
            </section>

            <section className="rounded-3xl border border-slate-200/80 bg-white p-6 sm:p-8 shadow-sm">
            <div className="mb-6 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                  <IconCalendar className="w-4 h-4" />
                </div>
                <h2 className="text-xl font-bold text-[#1E293B]">
                  Weekly Clinic Consultation Hours
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Define the days and timings when patients can schedule 30-minute appointments at your clinic.
              </p>
            </div>

            {/* Schedule Alerts */}
            {scheduleError && (
              <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700">
                ⚠️ {scheduleError}
              </div>
            )}
            {scheduleMessage && (
              <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800">
                ✓ {scheduleMessage}
              </div>
            )}

            {/* Schedule Rows */}
            {loadingSchedule ? (
              <div className="rounded-2xl bg-slate-50 p-10 text-center">
                <div className="h-8 w-8 mx-auto animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E] mb-3" />
                <p className="text-xs font-semibold text-slate-500">Loading your practice hours...</p>
              </div>
            ) : (
              <div className="space-y-3">
                {availability.map((item) => {
                  const day = days.find((d) => d.value === item.day_of_week);

                  return (
                    <div
                      key={item.day_of_week}
                      className={`rounded-2xl border p-4 sm:p-5 transition ${
                        item.is_available
                          ? "border-teal-200 bg-teal-50/30"
                          : "border-slate-200/80 bg-slate-50/50"
                      }`}
                    >
                      <div className="grid gap-4 md:grid-cols-[200px_1fr_1fr] md:items-center">
                        
                        {/* Day Toggle */}
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={item.is_available}
                            onChange={(e) =>
                              updateScheduleDay(item.day_of_week, "is_available", e.target.checked)
                            }
                            className="h-5 w-5 cursor-pointer rounded-md border-slate-300 text-[#0F766E] focus:ring-teal-500 accent-[#0F766E]"
                          />
                          <div>
                            <p className="font-bold text-slate-900 text-sm">
                              {day?.name}
                            </p>
                            <span className={`text-[11px] font-semibold ${item.is_available ? "text-[#0F766E]" : "text-slate-400"}`}>
                              {item.is_available ? "Active Clinic Day" : "Off Day (Closed)"}
                            </span>
                          </div>
                        </div>

                        {/* Start Time */}
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                            Start Consultation Time
                          </label>
                          <input
                            type="time"
                            value={item.start_time}
                            disabled={!item.is_available}
                            onChange={(e) =>
                              updateScheduleDay(item.day_of_week, "start_time", e.target.value)
                            }
                            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-base sm:text-sm text-slate-800 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                          />
                        </div>

                        {/* End Time */}
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                            End Consultation Time
                          </label>
                          <input
                            type="time"
                            value={item.end_time}
                            disabled={!item.is_available}
                            onChange={(e) =>
                              updateScheduleDay(item.day_of_week, "end_time", e.target.value)
                            }
                            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-base sm:text-sm text-slate-800 focus:outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                          />
                        </div>

                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Save Button */}
            {!loadingSchedule && (
              <div className="mt-8 pt-6 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <p className="text-xs text-slate-500">
                  Patients will only be able to book slots on active clinic days within the designated consultation windows.
                </p>

                <button
                  type="button"
                  onClick={saveAvailability}
                  disabled={savingSchedule}
                  className="w-full sm:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition cursor-pointer disabled:opacity-50"
                >
                  {savingSchedule ? (
                    <>
                      <div className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                      <span>Saving Practice Hours...</span>
                    </>
                  ) : (
                    <span>Save Practice Schedule</span>
                  )}
                </button>
              </div>
            )}
            </section>
          </div>
        )}

        {/* ======================================
            TAB 4: MY PROFILE & CREDENTIALS
        ======================================= */}
        {activeTab === "profile" && (
          <DoctorProfileSection
            onProfileUpdated={handleDoctorProfileUpdated}
            onUnauthorized={handleUnauthorized}
            onGoToSchedule={() => setActiveTab("schedule")}
          />
        )}

        {/* ======================================
            TAB 5: PMDC VERIFICATION CENTER
        ======================================= */}
        {activeTab === "verification" && (
          <DoctorVerificationSection
            onUnauthorized={handleUnauthorized}
            onStatusChanged={() => {
              const token = localStorage.getItem("doctorMarkazToken");
              if (token) {
                fetchVerificationSummary(token);
                fetchNotifications();
              }
            }}
          />
        )}

        {/* ======================================
            TAB 6: PAYMENTS & EARNINGS
        ======================================= */}
        {activeTab === "payments" && (
          <DoctorPaymentsSection
            onUnauthorized={handleUnauthorized}
            onPaymentUpdated={() => {
              const token = localStorage.getItem("doctorMarkazToken");
              if (token) {
                void fetchAppointments(token);
                void fetchNotifications();
              }
            }}
          />
        )}

      </div>

      {/* Shared Appointment Reschedule Modal */}
      <RescheduleModal
        isOpen={Boolean(rescheduleTarget)}
        onClose={() => setRescheduleTarget(null)}
        appointment={rescheduleTarget}
        role="doctor"
        onRescheduled={async () => {
          const token = localStorage.getItem("doctorMarkazToken");
          if (token) {
            await fetchAppointments(token);
            await fetchTodayQueue(token);
            await fetchNotifications();
          }
        }}
      />

      {/* Clinical Context, Medical History, Prescription Composer & Version History Drawer */}
      <DoctorClinicalDrawer
        target={clinicalDrawerTarget}
        isDoctorApproved={verificationSummary?.verification_status === "approved"}
        onClose={() => setClinicalDrawerTarget(null)}
        onUnauthorized={handleUnauthorized}
        onPrescriptionSaved={() => {
          const token = localStorage.getItem("doctorMarkazToken");
          if (token) {
            void fetchAppointments(token);
          }
        }}
      />

      <ConfirmDialog
        isOpen={confirmEndClinicOpen}
        title="End Clinic Session"
        message="Are you sure you want to end today's clinic session? Waiting queue intake will close for today."
        confirmLabel="End Clinic Session"
        cancelLabel="Cancel"
        loadingLabel="Ending Session..."
        variant="warning"
        loading={queueActionLoading}
        error={confirmEndClinicError}
        onConfirm={executeEndClinic}
        onCancel={() => {
          if (!queueActionLoading) {
            setConfirmEndClinicError("");
            setConfirmEndClinicOpen(false);
          }
        }}
      />

      <AccessibleNotificationRegion notices={notices} onDismiss={dismissNotice} />

    </main>
  );
}
