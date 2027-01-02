"use client";

import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  API_URL,
  formatCurrencyPkr,
  formatDate,
  formatPaymentMethodLabel,
  formatTime,
  getPaymentStatusBadge,
  getStatusClass,
  getStatusMessage,
  getQueueStatusBadge,
  getTodayString,
  mergePaginatedById,
  resolveHasMore,
} from "@/lib/api";
import { EmergencySosModal, IconSiren } from "@/components/EmergencySosModal";
import { AccessibleNotificationRegion } from "@/components/AccessibleNotification";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { NotificationBell, type NotificationItem } from "@/components/NotificationBell";
import { RescheduleModal } from "@/components/RescheduleModal";
import { PatientProfileSection, PatientProfileUser } from "@/components/PatientProfileSection";
import PatientPaymentsSection from "@/components/PatientPaymentsSection";
import { PatientMedicalRecordsSection } from "@/components/PatientMedicalRecordsSection";
import { PatientFamilyMembersSection } from "@/components/PatientFamilyMembersSection";
import { PatientPrescriptionsSection } from "@/components/PatientPrescriptionsSection";
import {
  PatientMarketplaceSection,
  type PatientMarketplaceTab,
} from "@/components/PatientMarketplaceSection";
import { listPatientFamilyMembers, type FamilyMember } from "@/lib/clinicalApi";
import { useAccessibleNotifications } from "@/lib/notifications";
import { createAdaptivePoller, type PollTickOutcome } from "@/lib/polling";
import { useNotifications } from "@/lib/useNotifications";

type User = {
  id: number;
  name: string;
  email?: string | null;
  phone: string;
  role: string;
};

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
  appointment_date: string;
  is_today?: boolean;
  appointment_time: string;
  status: string;
  queue_status?: string;
  token_number?: string | number;
  check_in_time?: string | null;
  reason: string | null;
  created_at: string;
  doctor_id: number;
  family_member_id?: number | null;
  doctor_name: string;
  specialization: string;
  area: string;
  clinic_name: string;
  address: string;
  profile_image: string | null;
  consultation_fee: number;
  is_clinic_open?: boolean;
  current_serving_token?: string | number | null;
  patients_ahead?: number;
  avg_consultation_minutes?: number;
  estimated_wait_minutes?: number;
  consultation_mode?: string;
  video_provider?: string;
  video_call_status?: string;
  consultation_lifecycle?: string | null;
  video_started_at?: string | null;
  video_ended_at?: string | null;
  video_patient_waiting_at?: string | null;
  video_doctor_ready_at?: string | null;
  video_join_eligibility?: VideoJoinEligibility;
  payment_method?: string;
  payment_status?: string;
  payment_reference?: string | null;
};

function getPatientVideoDisplay(
  appointment: Appointment,
  videoFeatureEnabled: boolean
) {
  const isOnlineVideo = appointment.consultation_mode === "online_video";
  const videoStatus = appointment.video_call_status || "not_started";
  const lifecycle = appointment.consultation_lifecycle || "";
  const eligibility = appointment.video_join_eligibility;

  if (!isOnlineVideo) {
    return {
      isOnlineVideo: false,
      canJoin: false,
      statusLabel: "In-Person Visit",
      badgeClass: "bg-slate-100 border-slate-200 text-slate-700",
      reasonText:
        "Booked as an In-Person clinic visit. Video consultation is available only for Online Video appointments.",
    };
  }

  let statusLabel = "Scheduled";
  let badgeClass = "bg-indigo-50 border-indigo-200 text-indigo-700";

  if (appointment.status === "cancelled") {
    statusLabel = "Cancelled";
    badgeClass = "bg-rose-50 border-rose-200 text-rose-700";
  } else if (
    appointment.status === "completed" ||
    videoStatus === "ended" ||
    videoStatus === "completed" ||
    lifecycle === "completed"
  ) {
    statusLabel = "Completed";
    badgeClass = "bg-emerald-50 border-emerald-200 text-emerald-700";
  } else if (appointment.status === "pending") {
    statusLabel = "Pending Confirmation";
    badgeClass = "bg-amber-50 border-amber-200 text-amber-800";
  } else if (
    videoStatus === "in_progress" ||
    videoStatus === "in_consultation" ||
    lifecycle === "in_consultation"
  ) {
    statusLabel = "In Consultation";
    badgeClass = "bg-emerald-100 border-emerald-300 text-emerald-800 animate-pulse";
  } else if (
    Boolean(appointment.video_doctor_ready_at) ||
    videoStatus === "connecting" ||
    lifecycle === "connecting"
  ) {
    statusLabel = "Doctor Ready";
    badgeClass = "bg-emerald-50 border-emerald-200 text-emerald-700";
  } else if (
    Boolean(appointment.video_patient_waiting_at) ||
    videoStatus === "waiting" ||
    lifecycle === "waiting"
  ) {
    statusLabel = "Waiting for Doctor";
    badgeClass = "bg-amber-50 border-amber-200 text-amber-800";
  } else if (
    videoStatus === "connection_failed" ||
    lifecycle === "connection_failed"
  ) {
    statusLabel = "Connection Failed";
    badgeClass = "bg-rose-50 border-rose-200 text-rose-800";
  }

  const canJoin =
    videoFeatureEnabled &&
    appointment.status === "confirmed" &&
    videoStatus !== "ended" &&
    videoStatus !== "completed" &&
    (eligibility ? eligibility.eligible : true);

  let reasonText = "";
  if (!videoFeatureEnabled) {
    reasonText =
      "Online video consultations are currently disabled in the backend configuration.";
  } else if (appointment.status === "pending") {
    reasonText =
      "Your video consultation room will unlock once the doctor confirms this appointment.";
  } else if (appointment.status === "cancelled") {
    reasonText =
      "This appointment was cancelled, so the video consultation room is closed.";
  } else if (
    appointment.status === "completed" ||
    videoStatus === "ended" ||
    videoStatus === "completed"
  ) {
    reasonText = "This video consultation has been completed.";
  } else if (eligibility && !eligibility.eligible) {
    reasonText = eligibility.message;
  } else if (statusLabel === "In Consultation" || statusLabel === "Doctor Ready") {
    reasonText = `${appointment.doctor_name} is ready in the encrypted room. Click Join Video Consultation to connect.`;
  } else if (statusLabel === "Waiting for Doctor") {
    reasonText =
      "You are checked into the online waiting room. Your doctor has been notified.";
  } else {
    reasonText = `Confirmed for ${formatDate(appointment.appointment_date)} at ${formatTime(
      appointment.appointment_time
    )} PKT. Click Join Video Consultation to enter the waiting room.`;
  }

  return {
    isOnlineVideo: true,
    canJoin,
    statusLabel,
    badgeClass,
    reasonText,
  };
}

type Review = {
  id: number;
  rating: number;
  comment: string | null;
  created_at: string;
};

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

function IconLocation({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function IconHospital({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 21h16.5M4.5 3h15M5.25 3v18m13.5-18v18M9 6.75h1.5m-1.5 3h1.5m-1.5 3h1.5m3-6H15m-1.5 3H15m-1.5 3H15M9 21v-3.375c0-.621.504-1.125 1.125-1.125h3.75c.621 0 1.125.504 1.125 1.125V21" />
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

function IconSearch({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
    </svg>
  );
}

function IconShieldCheck({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
    </svg>
  );
}

function IconStar({ className = "w-4 h-4", filled = false }: { className?: string; filled?: boolean }) {
  return (
    <svg
      className={`${className} ${filled ? "text-amber-400 fill-amber-400" : "text-slate-200 fill-slate-200"}`}
      viewBox="0 0 20 20"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
    </svg>
  );
}

export default function DashboardPage() {
  const router = useRouter();

  const [user, setUser] = useState<User | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [queueRefreshError, setQueueRefreshError] = useState("");
  const latestAppointmentsReqRef = useRef(0);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<number | null>(null);
  const [confirmCancelError, setConfirmCancelError] = useState("");
  const [checkingInId, setCheckingInId] = useState<number | null>(null);
  const { notices, notifySuccess, notifyError, dismissNotice } = useAccessibleNotifications();
  const [reviews, setReviews] = useState<Record<number, Review | null>>({});
  const [videoFeatureEnabled, setVideoFeatureEnabled] = useState(false);
  const [appointmentsTotal, setAppointmentsTotal] = useState(0);
  const [appointmentsHasMore, setAppointmentsHasMore] = useState(false);
  const [loadingMoreAppointments, setLoadingMoreAppointments] = useState(false);

  // Tab filter
  const [activeTab, setActiveTab] = useState<
    | "upcoming"
    | "pending"
    | "completed"
    | "cancelled"
    | "all"
    | "medical-records"
    | "family"
    | "prescriptions"
    | "payments"
    | "profile"
    | PatientMarketplaceTab
  >("upcoming");
  const [paymentsRefreshKey, setPaymentsRefreshKey] = useState(0);
  const [familyMembers, setFamilyMembers] = useState<FamilyMember[]>([]);
  const [familyLoading, setFamilyLoading] = useState(false);
  const [familyError, setFamilyError] = useState("");
  const [includeInactiveFamily, setIncludeInactiveFamily] = useState(false);

  const handleProfileUpdated = useCallback((updatedUser: PatientProfileUser, newToken?: string) => {
    setUser(updatedUser);
    localStorage.setItem("doctorMarkazUser", JSON.stringify(updatedUser));
    if (newToken) {
      localStorage.setItem("doctorMarkazToken", newToken);
    }
  }, []);

  const handleProfileUnauthorized = useCallback(
    (reason?: string) => {
      localStorage.removeItem("doctorMarkazToken");
      localStorage.removeItem("doctorMarkazUser");
      setFamilyMembers([]);
      setAppointments([]);
      router.push(reason ? `/login?reason=${encodeURIComponent(reason)}` : "/login");
    },
    [router]
  );

  const loadFamilyMembers = useCallback(
    async (withInactive = includeInactiveFamily) => {
      setFamilyLoading(true);
      setFamilyError("");
      const res = await listPatientFamilyMembers({ includeInactive: withInactive });
      setFamilyLoading(false);
      if (!res.ok) {
        if (res.unauthorized) {
          handleProfileUnauthorized(res.message);
          return;
        }
        setFamilyError(res.message);
        return;
      }
      setFamilyMembers(res.data.members || []);
    },
    [includeInactiveFamily, handleProfileUnauthorized]
  );

  // Shared Emergency SOS confirmation modal state
  const [isSosModalOpen, setIsSosModalOpen] = useState(false);

  // Reschedule modal state
  const [rescheduleTarget, setRescheduleTarget] = useState<Appointment | null>(null);

  // Role-scoped Patient Notifications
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
  } = useNotifications(Boolean(user), { onUnauthorized: handleProfileUnauthorized });

  const focusAppointmentById = useCallback(
    (targetId: number, targetTab: "upcoming" | "all" = "all") => {
      setActiveTab(targetTab);
      setHighlightedAppointmentId(targetId);
      setTimeout(() => {
        document
          .getElementById(`appointment-${targetId}`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 120);
      setTimeout(() => {
        setHighlightedAppointmentId((prev) => (prev === targetId ? null : prev));
      }, 3200);
    },
    []
  );

  const handleNotificationClick = useCallback(
    (item: NotificationItem) => {
      if (!item.appointment_id) return;
      focusAppointmentById(item.appointment_id, "all");
    },
    [focusAppointmentById]
  );

  const fetchReviewsForCompleted = useCallback(
    async (token: string, appts: Appointment[], signal?: AbortSignal) => {
      const completed = appts.filter((a) => a.status === "completed");
      if (completed.length === 0) return;

      const results: Record<number, Review | null> = {};
      await Promise.all(
        completed.map(async (appt) => {
          try {
            const res = await fetch(
              `${API_URL}/api/appointments/${appt.id}/review`,
              {
                headers: { Authorization: `Bearer ${token}` },
                signal,
              }
            );
            if (res.ok) {
              const data = await res.json();
              if (data.success && data.reviewed && data.review) {
                results[appt.id] = data.review;
              } else {
                results[appt.id] = null;
              }
            } else {
              results[appt.id] = null;
            }
          } catch {
            results[appt.id] = null;
          }
        })
      );

      if (!signal?.aborted) {
        setReviews(results);
      }
    },
    []
  );

  const fetchAppointments = useCallback(
    async (
      token: string,
      options: { silent?: boolean; signal?: AbortSignal; offset?: number; append?: boolean } = {}
    ): Promise<PollTickOutcome> => {
      const requestId = ++latestAppointmentsReqRef.current;
      const offset = Math.max(0, options.offset ?? 0);
      const append = Boolean(options.append);
      if (append) {
        setLoadingMoreAppointments(true);
      }
      try {
        const query = offset > 0 ? `?offset=${offset}` : "";
        const response = await fetch(`${API_URL}/api/appointments/my${query}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: options.signal,
        });

        if (response.status === 401) {
          handleProfileUnauthorized("Your session has expired. Please log in again.");
          return { status: "stop" };
        }

        if (response.status === 429) {
          setQueueRefreshError("Live queue updates paused briefly due to high request volume.");
          return {
            status: "rate_limited",
            retryAfterHeader: response.headers.get("Retry-After"),
          };
        }

        const data = await response.json().catch(() => ({}));
        if (options.signal?.aborted || (!append && requestId !== latestAppointmentsReqRef.current)) {
          return { status: "ok" };
        }

        if (response.status === 403) {
          setQueueRefreshError(data.message || "Unable to access appointment updates.");
          return { status: "stop" };
        }

        if (response.ok && data.success) {
          const appts: Appointment[] = data.appointments || [];
          let nextLoadedCount = appts.length;
          setAppointments((prev) => {
            const next = append
              ? mergePaginatedById(prev, appts)
              : options.silent && prev.length > appts.length
              ? mergePaginatedById(appts, prev)
              : appts;
            nextLoadedCount = next.length;
            return next;
          });
          setAppointmentsTotal(
            typeof data.total === "number" ? data.total : nextLoadedCount
          );
          if (append) {
            setAppointmentsHasMore(resolveHasMore(data, offset + appts.length));
          } else if (!options.silent || typeof data.total !== "number") {
            setAppointmentsHasMore(resolveHasMore(data, appts.length));
          } else {
            setAppointmentsHasMore(data.total > nextLoadedCount);
          }
          setVideoFeatureEnabled(Boolean(data.video_feature_enabled));
          setQueueRefreshError("");
          if (!options.silent) {
            void fetchReviewsForCompleted(token, appts, options.signal);
          }
          return { status: "ok" };
        } else {
          setQueueRefreshError(data.message || "Unable to refresh appointment status.");
          return { status: "error", retryable: response.status >= 500 };
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return { status: "ok" };
        console.error("Failed to load appointments:", err);
        if (requestId === latestAppointmentsReqRef.current) {
          setQueueRefreshError("Unable to refresh live queue updates right now.");
        }
        return { status: "error", retryable: true };
      } finally {
        if (append) {
          setLoadingMoreAppointments(false);
        } else if (!options.silent && !options.signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [fetchReviewsForCompleted, handleProfileUnauthorized]
  );

  const handleLoadMoreAppointments = useCallback(() => {
    const token =
      typeof window !== "undefined" ? localStorage.getItem("doctorMarkazToken") : null;
    if (!token || loadingMoreAppointments || !appointmentsHasMore) return;
    void fetchAppointments(token, { offset: appointments.length, append: true });
  }, [appointments.length, appointmentsHasMore, fetchAppointments, loadingMoreAppointments]);

  useEffect(() => {
    const storedUser = localStorage.getItem("doctorMarkazUser");
    const token = localStorage.getItem("doctorMarkazToken");

    if (!storedUser || !token) {
      router.push("/login");
      return;
    }

    let cancelled = false;
    try {
      const parsedUser = JSON.parse(storedUser);

      if (parsedUser.role !== "patient") {
        if (parsedUser.role === "doctor") {
          router.push("/doctor-dashboard");
        } else if (parsedUser.role === "admin") {
          router.push("/admin-dashboard");
        } else if (parsedUser.role === "pharmacy") {
          router.push("/pharmacy-dashboard");
        } else if (parsedUser.role === "laboratory") {
          router.push("/laboratory-dashboard");
        } else if (parsedUser.role === "rider") {
          router.push("/rider-dashboard");
        } else {
          router.push("/login");
        }
        return;
      }

      void Promise.resolve().then(async () => {
        if (cancelled) return;
        setUser(parsedUser);
        void fetchAppointments(token);
        const famRes = await listPatientFamilyMembers({ includeInactive: false });
        if (!cancelled && famRes.ok) {
          setFamilyMembers(famRes.data.members || []);
        }
      });
    } catch (err) {
      console.error(err);
      router.push("/login");
    }

    return () => {
      cancelled = true;
    };
  }, [router, fetchAppointments]);

  const handleCheckIn = async (appointmentId: number) => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      router.push("/login");
      return;
    }

    try {
      setCheckingInId(appointmentId);
      const res = await fetch(`${API_URL}/api/appointments/${appointmentId}/check-in`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        notifyError(data.message || "Failed to check in.");
        return;
      }
      notifySuccess("Checked into the live clinic queue.");
      await fetchAppointments(token);
    } catch (err) {
      console.error("Check in error:", err);
      notifyError("Unable to connect to server.");
    } finally {
      setCheckingInId(null);
    }
  };

  // Smart polling for live queue updates every 12s with 429/401/403 backoff and cleanup
  useEffect(() => {
    if (!user) return;
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) return;

    const poller = createAdaptivePoller({
      intervalMs: 12000,
      baseBackoffMs: 12000,
      runImmediately: false,
      onPoll: (signal) => fetchAppointments(token, { silent: true, signal }),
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
  }, [user, fetchAppointments]);

  const handleReviewSubmit = async (
    appointmentId: number,
    rating: number,
    comment: string
  ): Promise<{ success: boolean; message?: string }> => {
    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      router.push("/login");
      return { success: false, message: "Please log in to submit a review." };
    }

    try {
      const response = await fetch(
        `${API_URL}/api/appointments/${appointmentId}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            rating,
            comment: comment.trim() || undefined,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        return {
          success: false,
          message: data.message || "Failed to submit review.",
        };
      }

      if (data.review) {
        setReviews((prev) => ({
          ...prev,
          [appointmentId]: data.review,
        }));
      }

      return {
        success: true,
        message: data.message || "Review submitted successfully!",
      };
    } catch (error) {
      console.error("Review submit error:", error);
      return {
        success: false,
        message: "Unable to connect to server. Please try again.",
      };
    }
  };

  const handleCancel = (appointmentId: number) => {
    setConfirmCancelError("");
    setConfirmCancelId(appointmentId);
  };

  const executeCancelAppointment = async () => {
    if (!confirmCancelId) return;
    const appointmentId = confirmCancelId;

    const token = localStorage.getItem("doctorMarkazToken");
    if (!token) {
      setConfirmCancelId(null);
      router.push("/login");
      return;
    }

    setCancellingId(appointmentId);
    setConfirmCancelError("");

    try {
      const response = await fetch(
        `${API_URL}/api/appointments/${appointmentId}/cancel`,
        {
          method: "PATCH",
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (response.status === 401) {
        setConfirmCancelId(null);
        localStorage.removeItem("doctorMarkazToken");
        localStorage.removeItem("doctorMarkazUser");
        router.push("/login");
        return;
      }

      const data = await response.json();

      if (!response.ok) {
        const errMsg = data.message || "Could not cancel appointment.";
        setConfirmCancelError(errMsg);
        notifyError(errMsg);
        return;
      }

      setConfirmCancelId(null);
      notifySuccess("Appointment cancelled.");
      await fetchAppointments(token);
    } catch (error) {
      console.error("Cancel error:", error);
      const errMsg = "Unable to connect to server.";
      setConfirmCancelError(errMsg);
      notifyError(errMsg);
    } finally {
      setCancellingId(null);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem("doctorMarkazToken");
    localStorage.removeItem("doctorMarkazUser");
    setFamilyMembers([]);
    setAppointments([]);
    setUser(null);
    router.push("/login");
  };

  // Safe date helper (Asia/Karachi alignment)
  const todayDateStr = getTodayString();

  // ==========================================
  // Categorized Appointments
  // ==========================================

  const upcomingAppointments = useMemo(
    () =>
      appointments.filter(
        (a) =>
          Boolean(a.appointment_date) &&
          a.appointment_date.split("T")[0] >= todayDateStr &&
          a.status !== "cancelled" &&
          a.status !== "completed"
      ),
    [appointments, todayDateStr]
  );

  const pendingAppointments = useMemo(
    () => appointments.filter((a) => a.status === "pending"),
    [appointments]
  );

  const confirmedAppointments = useMemo(
    () => appointments.filter((a) => a.status === "confirmed"),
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

  // Next upcoming imminent appointment
  const nextUpcomingAppointment = useMemo(() => {
    if (upcomingAppointments.length === 0) return null;
    const sorted = [...upcomingAppointments].sort((a, b) => {
      const dateA = `${a.appointment_date.split("T")[0]}T${a.appointment_time || "00:00"}`;
      const dateB = `${b.appointment_date.split("T")[0]}T${b.appointment_time || "00:00"}`;
      return dateA.localeCompare(dateB);
    });
    return sorted[0];
  }, [upcomingAppointments]);

  const isAppointmentTab =
    activeTab === "upcoming" ||
    activeTab === "pending" ||
    activeTab === "completed" ||
    activeTab === "cancelled" ||
    activeTab === "all";

  const familyMemberById = useMemo(() => {
    const map = new Map<number, FamilyMember>();
    for (const member of familyMembers) {
      map.set(Number(member.id), member);
    }
    return map;
  }, [familyMembers]);

  // Tab-filtered appointments list
  const displayAppointments = useMemo(() => {
    switch (activeTab) {
      case "upcoming":
        return upcomingAppointments;
      case "pending":
        return pendingAppointments;
      case "completed":
        return completedAppointments;
      case "cancelled":
        return cancelledAppointments;
      default:
        return appointments;
    }
  }, [activeTab, appointments, upcomingAppointments, pendingAppointments, completedAppointments, cancelledAppointments]);

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased pb-16">

      {/* ======================================
          Header
      ======================================= */}
      <header className="border-b border-slate-200/80 bg-white/95 backdrop-blur-md sticky top-0 z-40">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 sm:px-6 py-3 sm:py-4">
          
          <Link href="/" className="flex items-center gap-2 sm:gap-2.5 group min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <IconCrossMed className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <span className="text-sm sm:text-xl font-extrabold text-[#1E293B] tracking-tight block leading-none truncate">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </span>
              <span className="text-[9px] sm:text-[10px] font-bold text-teal-700 uppercase tracking-widest block mt-0.5 truncate">
                Patient Portal
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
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

            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition shadow-2xs min-h-[40px]"
            >
              <IconSearch className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#0F766E]" />
              <span className="hidden sm:inline">Find Doctors</span>
            </Link>

            <button
              onClick={handleLogout}
              className="rounded-xl border border-rose-200 bg-white px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-semibold text-rose-600 hover:bg-rose-50 transition cursor-pointer min-h-[40px]"
            >
              Sign Out
            </button>
          </div>

        </div>
      </header>

      {/* ======================================
          Main Content Container
      ======================================= */}
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-8 space-y-6 sm:space-y-8">

        {/* Patient Welcome Banner */}
        <div className="rounded-2xl sm:rounded-3xl bg-gradient-to-r from-[#0F766E] via-[#115E59] to-[#1E293B] p-5 sm:p-8 text-white shadow-md relative overflow-hidden">
          <div className="absolute top-0 right-0 w-80 h-80 bg-white/5 rounded-full blur-2xl pointer-events-none -mr-20 -mt-20" />

          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5 sm:gap-6 relative z-10">
            <div>
              <div className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full bg-white/10 px-2.5 sm:px-3 py-1 text-[11px] sm:text-xs font-semibold text-teal-100 backdrop-blur-xs mb-2 sm:mb-3">
                <IconShieldCheck className="w-3.5 h-3.5 text-teal-300" />
                <span>Verified Outpatient Appointments</span>
              </div>
              <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight break-words">
                Welcome back, {user?.name || "Patient"}
              </h1>
              <p className="mt-1 text-xs sm:text-sm text-teal-100/90 max-w-2xl leading-relaxed">
                Track your active clinic tokens, manage scheduled consultations, and view accredited healthcare records.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto shrink-0">
              <button
                type="button"
                onClick={() => setIsSosModalOpen(true)}
                aria-label="Emergency SOS: Call Rescue 1122"
                aria-haspopup="dialog"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 border border-red-400/50 text-white px-5 py-3 text-xs sm:text-sm font-extrabold shadow-lg shadow-red-950/30 transition active:scale-95 min-h-[44px] cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F766E]"
              >
                <IconSiren className="w-4 h-4 sm:w-5 sm:h-5 shrink-0 animate-pulse" />
                <span>Emergency SOS</span>
                <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-black tracking-wide">
                  1122
                </span>
              </button>

              <Link
                href="/"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-white text-[#0F766E] hover:bg-teal-50 px-5 py-3 text-xs sm:text-sm font-bold shadow-md transition active:scale-95 min-h-[44px]"
              >
                <IconSearch className="w-4 h-4" />
                <span>Book New Consultation</span>
              </Link>
            </div>
          </div>
        </div>

        {/* Non-fatal live refresh alert */}
        {queueRefreshError && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs font-medium text-amber-800 flex items-center justify-between gap-3">
            <span>{queueRefreshError}</span>
            <button
              type="button"
              onClick={() => setQueueRefreshError("")}
              className="text-amber-700 hover:text-amber-900 font-bold shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ======================================
            KPI Appointment Summary Cards (4 Cards)
        ======================================= */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
          
          {/* Upcoming Visits */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Upcoming Visits</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center shrink-0">
                <IconCalendar className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-[#1E293B]">
                {upcomingAppointments.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Scheduled ahead
              </p>
            </div>
          </div>

          {/* Pending Confirmations */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Pending</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <IconClock className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-amber-600">
                {pendingAppointments.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Awaiting doctor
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
                Confirmed by clinic
              </p>
            </div>
          </div>

          {/* Completed History */}
          <div className="rounded-xl sm:rounded-2xl bg-white border border-slate-200/80 p-3.5 sm:p-5 shadow-2xs flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2 sm:mb-3">
              <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wider text-slate-500 truncate">Completed</span>
              <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <IconShieldCheck className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
            </div>
            <div>
              <p className="text-xl sm:text-3xl font-black text-[#1E293B]">
                {completedAppointments.length}
              </p>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5 truncate">
                Past consultations
              </p>
            </div>
          </div>

        </div>

        {/* ======================================
            Next Upcoming Appointment Spotlight
        ======================================= */}
        {nextUpcomingAppointment && (
          <div className="rounded-2xl sm:rounded-3xl border border-teal-200/80 bg-gradient-to-r from-teal-50/70 via-white to-teal-50/40 p-4 sm:p-8 shadow-sm">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5 sm:gap-6">
              
              <div className="flex items-start gap-3.5 sm:gap-5 min-w-0">
                <div className="h-14 w-14 sm:h-20 sm:w-20 rounded-2xl bg-gradient-to-br from-teal-50 to-teal-100 border border-teal-200/80 text-[#0F766E] flex items-center justify-center font-black text-lg sm:text-2xl shrink-0 shadow-2xs">
                  {nextUpcomingAppointment.doctor_name?.replace(/^Dr\.?\s*/i, "").slice(0, 2).toUpperCase() || "DR"}
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 mb-1">
                    <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-0.5 sm:py-1 rounded-full text-[11px] sm:text-xs font-bold bg-[#0F766E] text-white">
                      <span className="h-1.5 w-1.5 sm:h-2 sm:w-2 rounded-full bg-white animate-pulse" />
                      Next Consultation
                    </span>
                    {Boolean(nextUpcomingAppointment.is_today || nextUpcomingAppointment.appointment_date.split("T")[0] === todayDateStr) && (
                      <span className="inline-flex items-center px-2 sm:px-2.5 py-0.5 rounded-full text-[11px] sm:text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                        Today
                      </span>
                    )}
                  </div>

                  <h3 className="text-lg sm:text-2xl font-extrabold text-[#1E293B] break-words">
                    {nextUpcomingAppointment.doctor_name}
                  </h3>
                  <p className="text-xs sm:text-sm font-semibold text-[#0F766E] truncate">
                    {nextUpcomingAppointment.specialization} • {nextUpcomingAppointment.clinic_name}
                  </p>

                  <div className="flex flex-wrap items-center gap-y-1 gap-x-3 sm:gap-x-4 text-xs text-slate-600 mt-2 font-medium">
                    <span className="flex items-center gap-1.5 font-bold text-slate-800">
                      <IconCalendar className="w-3.5 h-3.5 text-[#0F766E]" />
                      {formatDate(nextUpcomingAppointment.appointment_date)}
                    </span>
                    <span className="flex items-center gap-1.5 font-bold text-slate-800">
                      <IconClock className="w-3.5 h-3.5 text-[#0F766E]" />
                      {formatTime(nextUpcomingAppointment.appointment_time)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <IconLocation className="w-3.5 h-3.5 text-slate-400" />
                      {nextUpcomingAppointment.area}
                    </span>
                  </div>
                </div>
              </div>

              {/* Spotlight Actions & Token Preview */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 shrink-0 pt-2 lg:pt-0">
                {nextUpcomingAppointment.token_number && (
                  <div className="px-4 py-2 sm:py-2.5 rounded-xl bg-white border border-teal-200 text-center sm:text-left shadow-2xs">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Token Number</span>
                    <span className="text-lg sm:text-xl font-black text-[#0F766E]">#{nextUpcomingAppointment.token_number}</span>
                  </div>
                )}

                {nextUpcomingAppointment.consultation_mode === "online_video" &&
                  getPatientVideoDisplay(nextUpcomingAppointment, videoFeatureEnabled)
                    .canJoin && (
                    <Link
                      href={`/consultation/${nextUpcomingAppointment.id}`}
                      data-testid="spotlight-join-video-btn"
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 sm:py-3 text-xs sm:text-sm font-bold text-white shadow-sm transition active:scale-95 min-h-[44px]"
                    >
                      <span>📹</span>
                      <span>Join Video Consultation</span>
                    </Link>
                  )}

                <Link
                  href={`/doctor/${nextUpcomingAppointment.doctor_id}`}
                  className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 sm:py-3 text-xs sm:text-sm font-bold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition shadow-2xs min-h-[44px]"
                >
                  Doctor Profile
                </Link>

                <button
                  type="button"
                  onClick={() => focusAppointmentById(nextUpcomingAppointment.id, "upcoming")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 sm:py-3 text-xs sm:text-sm font-bold text-white shadow-sm transition active:scale-95 min-h-[44px] cursor-pointer"
                >
                  <IconCalendar className="w-4 h-4" />
                  <span>View Details</span>
                </button>
              </div>

            </div>
          </div>
        )}

        {/* ======================================
            Tab Navigation Filter
        ======================================= */}
        <div className="border-b border-slate-200 -mx-4 px-4 sm:mx-0 sm:px-0">
          <nav className="flex space-x-2 sm:space-x-4 overflow-x-auto pb-px no-scrollbar">
            
            <button
              type="button"
              onClick={() => setActiveTab("upcoming")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "upcoming"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconCalendar className="w-4 h-4" />
              <span>Upcoming Visits</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${activeTab === "upcoming" ? "bg-teal-50 text-[#0F766E]" : "bg-slate-100 text-slate-600"}`}>
                {upcomingAppointments.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("pending")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "pending"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconClock className="w-4 h-4" />
              <span>Pending Requests</span>
              {pendingAppointments.length > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800">
                  {pendingAppointments.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("completed")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "completed"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconShieldCheck className="w-4 h-4" />
              <span>Consultation History</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${activeTab === "completed" ? "bg-teal-50 text-[#0F766E]" : "bg-slate-100 text-slate-600"}`}>
                {completedAppointments.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("cancelled")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "cancelled"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <IconXCircle className="w-4 h-4" />
              <span>Cancelled</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${activeTab === "cancelled" ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>
                {cancelledAppointments.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("all")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "all"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>All ({appointments.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("medical-records")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "medical-records"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Medical History</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab("family");
                void loadFamilyMembers(includeInactiveFamily);
              }}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "family"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Family Members</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("prescriptions")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "prescriptions"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>My Prescriptions</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("my-medicines")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "my-medicines"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>My Medicines</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("my-lab-tests")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "my-lab-tests"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>My Laboratory Tests</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("my-orders")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "my-orders"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>My Orders</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("sample-collection")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "sample-collection"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Home Sample Collection</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("delivery-tracking")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "delivery-tracking"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Delivery Tracking</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("lab-reports")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "lab-reports"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Laboratory Reports</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab("payments");
                setPaymentsRefreshKey((k) => k + 1);
              }}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "payments"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>Payments</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("profile")}
              className={`pb-3.5 px-3 sm:px-4 text-xs sm:text-sm font-bold border-b-2 whitespace-nowrap transition flex items-center gap-2 cursor-pointer ${
                activeTab === "profile"
                  ? "border-[#0F766E] text-[#0F766E]"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              <span>My Profile</span>
            </button>

          </nav>
        </div>

        {/* Medical Records Section */}
        {activeTab === "medical-records" && (
          <PatientMedicalRecordsSection
            familyMembers={familyMembers}
            onUnauthorized={handleProfileUnauthorized}
          />
        )}

        {/* Family Members Section */}
        {activeTab === "family" && (
          <PatientFamilyMembersSection
            members={familyMembers}
            loading={familyLoading}
            error={familyError}
            includeInactive={includeInactiveFamily}
            onToggleIncludeInactive={(nextVal) => {
              setIncludeInactiveFamily(nextVal);
              void loadFamilyMembers(nextVal);
            }}
            onReload={() => loadFamilyMembers(includeInactiveFamily)}
            onUnauthorized={handleProfileUnauthorized}
          />
        )}

        {/* Prescriptions Section */}
        {activeTab === "prescriptions" && (
          <PatientPrescriptionsSection
            familyMembers={familyMembers}
            onUnauthorized={handleProfileUnauthorized}
          />
        )}

        {/* Unified Patient Marketplace & Tracking Sections */}
        {(activeTab === "my-medicines" ||
          activeTab === "my-lab-tests" ||
          activeTab === "my-orders" ||
          activeTab === "sample-collection" ||
          activeTab === "delivery-tracking" ||
          activeTab === "lab-reports") && (
          <PatientMarketplaceSection
            tab={activeTab}
            onUnauthorized={handleProfileUnauthorized}
          />
        )}

        {/* Payments & Receipts Section */}
        {activeTab === "payments" && (
          <PatientPaymentsSection
            onUnauthorized={handleProfileUnauthorized}
            refreshTrigger={paymentsRefreshKey}
          />
        )}

        {/* My Profile Section */}
        {activeTab === "profile" && (
          <PatientProfileSection
            initialUser={user}
            onProfileUpdated={handleProfileUpdated}
            onUnauthorized={handleProfileUnauthorized}
          />
        )}

        {/* Loading State */}
        {isAppointmentTab && loading && (
          <div className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center shadow-sm">
            <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-teal-100 border-t-[#0F766E]" />
            <p className="text-sm font-semibold text-slate-600">Retrieving your appointment records...</p>
          </div>
        )}

        {/* Empty States */}
        {isAppointmentTab && !loading && displayAppointments.length === 0 && (
          <div className="rounded-3xl border border-slate-200/80 bg-white p-12 text-center shadow-sm max-w-xl mx-auto">
            <div className="h-16 w-16 mx-auto rounded-2xl bg-teal-50 text-[#0F766E] flex items-center justify-center mb-4">
              <IconCalendar className="w-8 h-8" />
            </div>
            
            <h3 className="text-lg font-bold text-[#1E293B]">
              {activeTab === "upcoming"
                ? "No upcoming appointments scheduled"
                : activeTab === "pending"
                ? "No pending appointment requests"
                : activeTab === "completed"
                ? "No consultation history recorded yet"
                : activeTab === "cancelled"
                ? "No cancelled appointments"
                : "No appointments found"}
            </h3>

            <p className="mx-auto mt-2 text-xs sm:text-sm text-slate-500 leading-relaxed">
              {activeTab === "upcoming"
                ? "You do not have any upcoming doctor appointments. Search PMDC-verified specialists across Peshawar and reserve your clinic token online."
                : "All your booked consultations and medical reviews will appear here."}
            </p>

            <Link
              href="/"
              className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3 text-xs sm:text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-95 cursor-pointer"
            >
              <IconSearch className="w-4 h-4" />
              <span>Find a Doctor Near You</span>
            </Link>
          </div>
        )}

        {/* Appointments List */}
        {isAppointmentTab && !loading && displayAppointments.length > 0 && (
          <div className="space-y-5">
            {displayAppointments.map((appointment) => (
              <AppointmentCard
                key={appointment.id}
                appointment={appointment}
                familyMember={
                  appointment.family_member_id
                    ? familyMemberById.get(Number(appointment.family_member_id)) || null
                    : null
                }
                cancellingId={cancellingId}
                onCancel={handleCancel}
                review={reviews[appointment.id]}
                onReviewSubmit={handleReviewSubmit}
                checkingInId={checkingInId}
                onCheckIn={handleCheckIn}
                onReschedule={(appt) => setRescheduleTarget(appt)}
                videoFeatureEnabled={videoFeatureEnabled}
                highlighted={highlightedAppointmentId === appointment.id}
              />
            ))}
          </div>
        )}

        {isAppointmentTab && !loading && appointmentsHasMore && (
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

        {/* ======================================
            Bottom Emergency SOS Section
        ======================================= */}
        <section
          aria-labelledby="bottom-emergency-title"
          className="rounded-2xl sm:rounded-3xl border border-red-200/80 bg-gradient-to-r from-red-50/90 via-white to-rose-50/70 p-5 sm:p-7 shadow-2xs"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 sm:gap-6">
            <div className="flex items-start gap-3.5 sm:gap-4 min-w-0">
              <div className="h-11 w-11 sm:h-12 sm:w-12 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center shrink-0 border border-red-200/70">
                <IconSiren className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>

              <div className="min-w-0">
                <span className="inline-flex items-center rounded-full bg-red-100/80 px-2.5 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-red-700">
                  Emergency Care Notice
                </span>
                <h2
                  id="bottom-emergency-title"
                  className="mt-1 text-base sm:text-lg font-extrabold text-[#1E293B] break-words"
                >
                  Need Urgent Medical Help? Call Rescue 1122
                </h2>
                <p className="mt-1 text-xs sm:text-sm text-slate-600 leading-relaxed max-w-2xl">
                  Doctor Markaz facilitates scheduled outpatient appointments only. For acute medical emergencies in Peshawar, contact Rescue 1122 immediately.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setIsSosModalOpen(true)}
              aria-label="Emergency SOS: Call Rescue 1122 (Bottom)"
              aria-haspopup="dialog"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 border border-red-500 text-white px-5 py-3 text-xs sm:text-sm font-extrabold shadow-md shadow-red-600/20 transition active:scale-95 min-h-[44px] shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2"
            >
              <IconSiren className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
              <span>Emergency SOS</span>
              <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-black tracking-wide">
                1122
              </span>
            </button>
          </div>
        </section>

      </div>

      {/* Shared Emergency SOS Confirmation Modal */}
      <EmergencySosModal
        isOpen={isSosModalOpen}
        onClose={() => setIsSosModalOpen(false)}
      />

      {/* Shared Appointment Reschedule Modal */}
      <RescheduleModal
        isOpen={Boolean(rescheduleTarget)}
        onClose={() => setRescheduleTarget(null)}
        appointment={rescheduleTarget}
        role="patient"
        onRescheduled={async () => {
          const token = localStorage.getItem("doctorMarkazToken");
          if (token) {
            await fetchAppointments(token);
            await fetchNotifications();
          }
        }}
      />

      <ConfirmDialog
        isOpen={confirmCancelId !== null}
        title="Cancel Appointment"
        message="Are you sure you want to cancel this appointment? Your slot will be released for other patients."
        confirmLabel="Yes, Cancel Appointment"
        cancelLabel="Keep Appointment"
        loadingLabel="Cancelling..."
        variant="destructive"
        loading={cancellingId !== null}
        error={confirmCancelError}
        onConfirm={executeCancelAppointment}
        onCancel={() => {
          if (cancellingId === null) {
            setConfirmCancelError("");
            setConfirmCancelId(null);
          }
        }}
      />

      <AccessibleNotificationRegion notices={notices} onDismiss={dismissNotice} />

    </main>
  );
}

// ==========================================
// Reusable Appointment Card Component
// ==========================================

function AppointmentCard({
  appointment,
  familyMember,
  cancellingId,
  onCancel,
  review,
  onReviewSubmit,
  checkingInId,
  onCheckIn,
  onReschedule,
  videoFeatureEnabled,
  highlighted = false,
}: {
  appointment: Appointment;
  familyMember?: FamilyMember | null;
  cancellingId: number | null;
  onCancel: (id: number) => void;
  review: Review | null | undefined;
  onReviewSubmit: (
    appointmentId: number,
    rating: number,
    comment: string
  ) => Promise<{ success: boolean; message?: string }>;
  checkingInId: number | null;
  onCheckIn: (id: number) => void;
  onReschedule: (appt: Appointment) => void;
  videoFeatureEnabled: boolean;
  highlighted?: boolean;
}) {
  const canCancel =
    (appointment.status === "pending" || appointment.status === "confirmed") &&
    appointment.queue_status !== "in_consultation" &&
    appointment.queue_status !== "completed";
  const canReschedule = canCancel;
  const isToday = Boolean(
    appointment.is_today ||
      appointment.appointment_date.split("T")[0] === getTodayString()
  );
  const isOnlineVideo = appointment.consultation_mode === "online_video";
  const videoDisplay = getPatientVideoDisplay(appointment, videoFeatureEnabled);
  const canJoinVideo = videoDisplay.canJoin;
  const queueBadge = getQueueStatusBadge(appointment.queue_status);

  return (
    <div
      id={`appointment-${appointment.id}`}
      className={`rounded-2xl sm:rounded-3xl border bg-white p-5 sm:p-7 shadow-2xs hover:shadow-sm transition ${
        highlighted
          ? "border-[#0F766E] ring-2 ring-[#0F766E]/35 bg-teal-50/20"
          : "border-slate-200/80"
      }`}
    >
      
      {/* Top Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        
        <div className="flex items-start gap-4">
          <div className="h-12 w-12 sm:h-14 sm:w-14 rounded-2xl bg-teal-50 border border-teal-200/70 text-[#0F766E] flex items-center justify-center font-black text-lg sm:text-xl shrink-0 shadow-2xs">
            {appointment.doctor_name?.replace(/^Dr\.?\s*/i, "").slice(0, 2).toUpperCase() || "DR"}
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                {appointment.doctor_name}
              </h3>
              <span className="rounded-lg bg-teal-50 border border-teal-200/60 px-2.5 py-0.5 text-xs font-bold text-[#0F766E]">
                {appointment.specialization}
              </span>
              {isOnlineVideo ? (
                <span className="rounded-lg bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-xs font-bold text-indigo-700">
                  📹 Online Video
                </span>
              ) : (
                <span className="rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-xs font-bold text-slate-700">
                  🏥 In-Person Visit
                </span>
              )}
              <span className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                {appointment.family_member_id
                  ? familyMember
                    ? `Patient: ${familyMember.full_name} (${familyMember.relationship})`
                    : `Family Member #${appointment.family_member_id}`
                  : "Patient: Myself"}
              </span>
            </div>

            <p className="mt-1 flex items-center gap-1.5 text-xs sm:text-sm text-slate-500">
              <IconHospital className="w-4 h-4 text-slate-400" />
              <span>{appointment.clinic_name} • {appointment.area}</span>
            </p>
          </div>
        </div>

        {/* Status Pill */}
        <div className="self-start sm:self-auto text-left sm:text-right">
          <span
            className={`inline-block rounded-full px-3 py-1 text-xs font-bold capitalize ${getStatusClass(
              appointment.status
            )}`}
          >
            {appointment.status}
          </span>
          <p className="mt-1 text-xs text-slate-500 max-w-xs">
            {getStatusMessage(appointment.status)}
          </p>
        </div>

      </div>

      {/* Appointment Consultation Details Grid */}
      <div className="mt-6 grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-slate-100 pt-5 text-xs">
        <div>
          <span className="font-bold uppercase tracking-wider text-slate-400 block">
            Consultation Date
          </span>
          <p className="mt-1 font-bold text-slate-800 text-sm flex items-center gap-1.5">
            <IconCalendar className="w-3.5 h-3.5 text-[#0F766E]" />
            {formatDate(appointment.appointment_date)}
          </p>
        </div>

        <div>
          <span className="font-bold uppercase tracking-wider text-slate-400 block">
            Time Slot
          </span>
          <p className="mt-1 font-bold text-slate-800 text-sm flex items-center gap-1.5">
            <IconClock className="w-3.5 h-3.5 text-[#0F766E]" />
            {formatTime(appointment.appointment_time)}
          </p>
        </div>

        <div>
          <span className="font-bold uppercase tracking-wider text-slate-400 block">
            Consultation Fee
          </span>
          <p className="mt-1 font-bold text-slate-800 text-sm">
            {formatCurrencyPkr(appointment.consultation_fee)}
          </p>
          {appointment.payment_status && (
            <span
              className={`mt-1 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                getPaymentStatusBadge(appointment.payment_status).badgeClass
              }`}
            >
              {formatPaymentMethodLabel(appointment.payment_method)} •{" "}
              {getPaymentStatusBadge(appointment.payment_status).label}
            </span>
          )}
        </div>

        <div>
          <span className="font-bold uppercase tracking-wider text-slate-400 block">
            Booking ID
          </span>
          <p className="mt-1 font-mono font-bold text-slate-800 text-sm">
            #{appointment.id}
          </p>
        </div>
      </div>

      {/* ── Online Video Consultation Status Card (or clear In-Person / Ineligible explanation) ── */}
      {isOnlineVideo ? (
        <div
          data-testid={`patient-video-card-${appointment.id}`}
          className="mt-5 rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/70 via-slate-50 to-teal-50/40 p-4 sm:p-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-slate-900">
                  📹 Secure Video Consultation
                </span>
                <span
                  data-testid={`patient-video-status-${appointment.id}`}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${videoDisplay.badgeClass}`}
                >
                  {videoDisplay.statusLabel}
                </span>
              </div>

              <p
                data-testid={!canJoinVideo ? `video-ineligible-reason-${appointment.id}` : undefined}
                className="text-xs text-slate-600 mt-1.5 leading-relaxed"
              >
                {videoDisplay.reasonText}
              </p>
            </div>

            {canJoinVideo ? (
              <Link
                href={`/consultation/${appointment.id}`}
                data-testid={`patient-join-video-${appointment.id}`}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-xs transition active:scale-95 shrink-0 min-h-[44px]"
              >
                <span>📹</span>
                <span>Join Video Consultation</span>
              </Link>
            ) : (
              <span className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] font-bold text-slate-600 shrink-0 self-start sm:self-center">
                Video Unavailable
              </span>
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid={`video-ineligible-reason-${appointment.id}`}
          className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs text-slate-600"
        >
          {videoDisplay.reasonText}
        </div>
      )}

      {/* ── Live Queue & Token Section (In-Person Clinic Visits) ── */}
      {!isOnlineVideo && appointment.token_number && appointment.status !== "cancelled" && (
        <div className="mt-5 rounded-2xl border border-teal-200/80 bg-gradient-to-r from-teal-50/70 via-slate-50 to-teal-50/40 p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-teal-100">
            <div className="flex items-center gap-2">
              <IconClock className="w-4 h-4 text-[#0F766E]" />
              <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                Clinic Queue & Token Tracker
              </h4>
            </div>

            <div className="flex items-center gap-2">
              <span className={`rounded-full border px-3 py-0.5 text-xs font-bold ${queueBadge.badgeClass}`}>
                {queueBadge.label}
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center sm:text-left">
            {/* Your Token */}
            <div className="rounded-xl bg-white p-3 border border-slate-200/70 shadow-2xs">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                Your Token
              </span>
              <p className="mt-1 font-mono text-xl font-black text-[#0F766E]">
                #{appointment.token_number}
              </p>
            </div>

            {/* Now Serving */}
            <div className="rounded-xl bg-white p-3 border border-slate-200/70 shadow-2xs">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                Now Serving
              </span>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900">
                {appointment.is_clinic_open && appointment.current_serving_token
                  ? `#${appointment.current_serving_token}`
                  : "—"}
              </p>
            </div>

            {/* Patients Waiting Ahead */}
            <div className="rounded-xl bg-white p-3 border border-slate-200/70 shadow-2xs">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                Patients Ahead
              </span>
              <p className="mt-1 font-mono text-xl font-bold text-slate-900">
                {appointment.queue_status === "waiting"
                  ? appointment.patients_ahead ?? 0
                  : "—"}
              </p>
            </div>

            {/* Est. Wait */}
            <div className="rounded-xl bg-white p-3 border border-slate-200/70 shadow-2xs">
              <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">
                Estimated Wait
              </span>
              <p className="mt-1 text-xs font-bold text-slate-800">
                {appointment.queue_status === "in_consultation"
                  ? "In Consultation Room"
                  : appointment.queue_status === "waiting"
                  ? (appointment.estimated_wait_minutes ?? 0) > 0
                    ? `~${appointment.estimated_wait_minutes} mins`
                    : (appointment.patients_ahead ?? 0) === 0
                    ? "You’re Next!"
                    : "~0 mins"
                  : appointment.is_clinic_open &&
                    appointment.queue_status === "booked" &&
                    isToday &&
                    (appointment.estimated_wait_minutes ?? 0) > 0
                  ? `~${appointment.estimated_wait_minutes} mins`
                  : "Waiting on Clinic Session"}
              </p>
            </div>
          </div>

          {/* Action / Context Notice */}
          <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-3 border-t border-teal-100">
            {isToday ? (
              appointment.queue_status === "booked" ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
                  <p className="text-xs text-slate-600">
                    📍 Arrived at the clinic? Please check in to notify the reception desk.
                  </p>
                  <button
                    type="button"
                    onClick={() => onCheckIn(appointment.id)}
                    disabled={checkingInId === appointment.id}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-xs font-bold shadow-xs transition cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {checkingInId === appointment.id ? "Checking In..." : "📍 I Have Arrived — Check In"}
                  </button>
                </div>
              ) : appointment.queue_status === "waiting" ? (
                <p className="text-xs text-emerald-800 font-bold">
                  ✓ Checked in. Please take a seat in the clinic waiting area until your token is called.
                </p>
              ) : appointment.queue_status === "in_consultation" ? (
                <p className="text-xs text-purple-800 font-extrabold animate-pulse">
                  🔔 Doctor is examining you now. Please proceed into the consultation room!
                </p>
              ) : (
                <p className="text-xs text-slate-600">
                  {appointment.queue_status === "completed"
                    ? "✓ Consultation completed."
                    : appointment.queue_status === "skipped"
                    ? "⚠️ Consultation was skipped (no-show)."
                    : "Queue status: " + appointment.queue_status}
                </p>
              )
            ) : (
              <p className="text-xs text-slate-500">
                Clinic arrival check-in opens on the scheduled consultation date ({formatDate(appointment.appointment_date)}).
              </p>
            )}
          </div>
        </div>
      )}

      {/* Reason for Visit */}
      {appointment.reason && (
        <div className="mt-4 rounded-xl bg-slate-50 p-3.5 border border-slate-100 text-xs">
          <span className="font-bold text-slate-700">Reason for Consultation: </span>
          <span className="text-slate-600">{appointment.reason}</span>
        </div>
      )}

      {/* Review Section — Only for completed appointments */}
      {appointment.status === "completed" && (
        <ReviewSection
          appointment={appointment}
          review={review}
          onReviewSubmit={onReviewSubmit}
        />
      )}

      {/* Card Action Controls */}
      <div className="mt-5 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-3">
        <Link
          href={`/doctor/${appointment.doctor_id}`}
          className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs sm:text-sm font-bold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition shadow-2xs"
        >
          View Doctor Profile
        </Link>

        {/* Reschedule Button */}
        {canReschedule && (
          <button
            type="button"
            onClick={() => onReschedule(appointment)}
            className="inline-flex items-center justify-center rounded-xl border border-teal-200 bg-teal-50/70 hover:bg-teal-100 px-4 py-2 text-xs sm:text-sm font-bold text-[#0F766E] transition cursor-pointer"
          >
            Reschedule
          </button>
        )}

        {/* Cancel Button */}
        {canCancel && (
          <button
            onClick={() => onCancel(appointment.id)}
            disabled={cancellingId === appointment.id}
            className="inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-4 py-2 text-xs sm:text-sm font-bold text-rose-700 transition cursor-pointer disabled:opacity-50"
          >
            {cancellingId === appointment.id ? "Cancelling..." : "Cancel Appointment"}
          </button>
        )}

        {/* Book Again */}
        {(appointment.status === "cancelled" || appointment.status === "completed") && (
          <Link
            href={`/doctor/${appointment.doctor_id}/book`}
            className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-2xs transition active:scale-95"
          >
            Book Again
          </Link>
        )}
      </div>

    </div>
  );
}

// ==========================================
// Reusable Review Section Component
// ==========================================

function ReviewSection({
  appointment,
  review,
  onReviewSubmit,
}: {
  appointment: Appointment;
  review: Review | null | undefined;
  onReviewSubmit: (
    appointmentId: number,
    rating: number,
    comment: string
  ) => Promise<{ success: boolean; message?: string }>;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [rating, setRating] = useState<number>(0);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const ratingLabels: Record<number, string> = {
    1: "Poor",
    2: "Fair",
    3: "Good",
    4: "Very Good",
    5: "Excellent",
  };

  // If already reviewed, display the review
  if (review) {
    return (
      <div className="mt-4 rounded-2xl border border-teal-100 bg-teal-50/40 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-800">Your Consultation Feedback</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
              ✓ Reviewed
            </span>
          </div>
          <span className="text-xs text-slate-400">
            {formatDate(review.created_at)}
          </span>
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <div className="flex items-center gap-0.5">
            {[1, 2, 3, 4, 5].map((s) => (
              <IconStar
                key={s}
                className="w-4 h-4"
                filled={s <= review.rating}
              />
            ))}
          </div>
          <span className="text-xs font-bold text-slate-800">
            {review.rating} / 5 ({ratingLabels[review.rating] || "Rated"})
          </span>
        </div>

        {review.comment && (
          <p className="mt-2.5 rounded-xl border border-teal-100/60 bg-white p-3 text-xs sm:text-sm text-slate-700 leading-relaxed">
            “{review.comment}”
          </p>
        )}
      </div>
    );
  }

  // Loading indicator for review
  if (review === undefined) {
    return <div className="mt-4 h-10 animate-pulse rounded-xl bg-slate-100" />;
  }

  // Collapsed write review CTA
  if (!isOpen) {
    return (
      <div className="mt-4">
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="inline-flex items-center gap-2 rounded-xl border border-[#0F766E] bg-teal-50/70 px-4 py-2 text-xs font-bold text-[#0F766E] hover:bg-teal-100 transition cursor-pointer"
        >
          <IconStar className="w-3.5 h-3.5 text-amber-500 fill-amber-500" filled={true} />
          <span>Write Consultation Feedback</span>
        </button>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (!rating || rating < 1 || rating > 5) {
      setError("Please select a star rating between 1 and 5.");
      return;
    }

    if (comment.trim().length > 1000) {
      setError("Comment must be 1000 characters or fewer.");
      return;
    }

    setSubmitting(true);
    const result = await onReviewSubmit(appointment.id, rating, comment);
    setSubmitting(false);

    if (result.success) {
      setSuccess(result.message || "Thank you for sharing your feedback!");
    } else {
      setError(result.message || "Failed to submit review.");
    }
  };

  return (
    <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h4 className="font-bold text-slate-900 text-sm">
            Rate your consultation with {appointment.doctor_name}
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">
            Your review helps other patients in Peshawar choose the right specialist.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setIsOpen(false);
            setError("");
            setSuccess("");
          }}
          className="text-xs text-slate-400 hover:text-slate-600 font-bold px-2 py-1"
        >
          ✕ Close
        </button>
      </div>

      {error && (
        <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
          ⚠️ {error}
        </div>
      )}

      {success && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
          ✓ {success}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
            Select Rating <span className="text-rose-500">*</span>
          </label>
          <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
            {[1, 2, 3, 4, 5].map((star) => {
              const active = (hoverRating || rating) >= star;
              return (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRating(star)}
                  onMouseEnter={() => setHoverRating(star)}
                  onMouseLeave={() => setHoverRating(0)}
                  className="w-10 h-10 flex items-center justify-center text-2xl transition-transform hover:scale-110 active:scale-95 focus:outline-none cursor-pointer"
                  aria-label={`Rate ${star} star`}
                >
                  <span className={active ? "text-amber-400" : "text-slate-200"}>
                    ★
                  </span>
                </button>
              );
            })}
            <span className="ml-1 sm:ml-2 text-xs font-bold text-slate-700">
              {ratingLabels[hoverRating || rating] || (
                <span className="text-slate-400 font-normal">Choose star rating</span>
              )}
            </span>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Comments / Patient Experience <span className="text-slate-400 font-normal lowercase">(optional)</span>
            </label>
            <span className="text-[10px] text-slate-400">{comment.length} / 1000</span>
          </div>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={1000}
            rows={3}
            placeholder="Describe your consultation experience, waiting time, or doctor's care..."
            className="w-full rounded-xl border border-slate-200 bg-white p-3 text-base sm:text-xs text-slate-800 placeholder-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-teal-100 resize-none"
          />
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={submitting || rating === 0}
            className="w-full sm:w-auto min-h-[44px] rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs font-bold text-white shadow-2xs transition disabled:opacity-50 cursor-pointer flex items-center justify-center"
          >
            {submitting ? "Submitting..." : "Submit Review"}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              setError("");
              setSuccess("");
            }}
            disabled={submitting}
            className="w-full sm:w-auto min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 flex items-center justify-center"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
