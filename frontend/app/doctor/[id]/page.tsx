"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  API_URL,
  getImageUrl,
  formatTime,
  formatDate,
  formatPeshawarLocality,
  mergePaginatedById,
  resolveHasMore,
} from "@/lib/api";
import { createAdaptivePoller, type PollTickOutcome } from "@/lib/polling";

type Doctor = {
  id: number;
  name: string;
  specialization: string;
  area: string;
  qualification: string;
  experience: number;
  consultation_fee: string;
  clinic_name: string;
  address: string;
  bio: string;
  profile_image: string | null;
  is_verified: boolean;
  verification_status?: string;
  verified_at?: string | null;
  supports_video?: boolean;
  can_book_video?: boolean;
};

type Review = {
  id: number;
  rating: number;
  comment: string | null;
  created_at: string;
  patient_first_name: string;
};

type LiveQueueData = {
  is_clinic_open: boolean;
  accepting_appointments?: boolean;
  avg_consultation_minutes?: number;
  current_serving_token?: string | number | null;
  waiting_count: number;
  in_consultation_count?: number;
  estimated_wait_minutes?: number;
  total_booked: number;
  total_completed: number;
  today_schedule: {
    start_time: string;
    end_time: string;
    is_available: boolean;
  } | null;
  next_available_slot: {
    date: string;
    time: string;
    day_of_week: number;
  } | null;
};

// ==========================================
// Professional SVG Icons (Lucide-Style)
// ==========================================

function IconShieldCheck({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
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

function IconGraduation({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4.26 10.147a60.436 60.436 0 00-.491 6.347A48.627 48.627 0 0112 20.904a48.627 48.627 0 018.232-4.41 60.46 60.46 0 00-.491-6.347m-15.482 0a50.57 50.57 0 00-2.658-.813A59.905 59.905 0 0112 3.493a59.902 59.902 0 0110.399 5.84c-.896.248-1.783.52-2.658.814m-15.482 0A50.697 50.697 0 0112 13.489a50.702 50.702 0 017.74-3.342" />
    </svg>
  );
}

function IconBriefcase({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16.5 0a2.18 2.18 0 00.75-1.661V8.706c0-1.081-.768-2.015-1.837-2.175a48.114 48.114 0 00-3.413-.387m4.5 8.006c-.194.165-.42.295-.673.38A23.978 23.978 0 0112 15.75c-2.648 0-5.195-.429-7.577-1.22a2.016 2.016 0 01-.673-.38m0 0A2.18 2.18 0 013 12.489V8.706c0-1.081.768-2.015 1.837-2.175a48.111 48.111 0 013.413-.387m7.5 0V5.25A2.25 2.25 0 0013.5 3h-3a2.25 2.25 0 00-2.25 2.25v.894m7.5 0a48.667 48.667 0 00-7.5 0" />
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

function IconCash({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18.75a60.07 60.07 0 0115.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 013 6H2.25m0 0v10.5m0-10.5h19.5m0 0v10.5m0-10.5c-.414 0-.75.336-.75.75v.75m.75 9H2.25m19.5 0a3 3 0 01-3 3H5.25a3 3 0 01-3-3m19.5 0v.75c0 .754-.726 1.294-1.453 1.096A60.114 60.114 0 0012 18.75m0-9.75a3 3 0 100 6 3 3 0 000-6z" />
    </svg>
  );
}

function IconArrowLeft({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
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

function IconCrossMed({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
    </svg>
  );
}

export default function DoctorProfilePage() {
  const params = useParams();
  const doctorId = params.id;

  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [reviews, setReviews] = useState<Review[]>([]);
  const [totalReviews, setTotalReviews] = useState(0);
  const [averageRating, setAverageRating] = useState(0);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [reviewsHasMore, setReviewsHasMore] = useState(false);
  const [loadingMoreReviews, setLoadingMoreReviews] = useState(false);

  // Live Clinic Queue & Availability state
  const [liveQueue, setLiveQueue] = useState<LiveQueueData | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [queueError, setQueueError] = useState("");

  const fetchLiveQueue = useCallback(async (signal?: AbortSignal): Promise<PollTickOutcome> => {
    if (!doctorId) return { status: "stop" };
    try {
      const response = await fetch(`${API_URL}/api/doctors/${doctorId}/live-queue`, {
        signal,
      });
      if (response.status === 429) {
        if (!signal?.aborted) {
          setQueueError("Live queue refresh paused briefly due to high request rate.");
        }
        return {
          status: "rate_limited",
          retryAfterHeader: response.headers.get("Retry-After"),
        };
      }
      if (response.status === 404 || response.status === 400) {
        if (!signal?.aborted) {
          setQueueError("Live queue status unavailable.");
        }
        return { status: "stop" };
      }
      if (response.ok) {
        const data = await response.json();
        if (data.success && !signal?.aborted) {
          setLiveQueue(data);
          setQueueError("");
        }
        return { status: "ok" };
      } else if (!signal?.aborted) {
        setQueueError("Live queue status temporarily unavailable.");
        return { status: "error", retryable: response.status >= 500 };
      }
      return { status: "ok" };
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return { status: "ok" };
      console.error("Live queue fetch error:", err);
      if (!signal?.aborted) {
        setQueueError("Unable to refresh live queue right now.");
      }
      return { status: "error", retryable: true };
    } finally {
      if (!signal?.aborted) {
        setLoadingQueue(false);
      }
    }
  }, [doctorId]);

  // Polling for live queue: every 12 seconds with 429 backoff and visibility throttling
  useEffect(() => {
    const poller = createAdaptivePoller({
      intervalMs: 12000,
      baseBackoffMs: 12000,
      runImmediately: true,
      onPoll: (signal) => fetchLiveQueue(signal),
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
  }, [fetchLiveQueue]);

  // Fetch doctor profile
  useEffect(() => {
    if (!doctorId) return;

    const fetchDoctor = async () => {
      try {
        const response = await fetch(`${API_URL}/api/doctors/${doctorId}`);
        const data = await response.json();

        if (!response.ok) {
          setError(data.message || "Doctor not found");
          return;
        }

        setDoctor(data.doctor);
      } catch {
        setError("Unable to connect to Doctor Markaz server.");
      } finally {
        setLoading(false);
      }
    };

    fetchDoctor();
  }, [doctorId]);

  const fetchReviews = useCallback(
    async (offset = 0, append = false) => {
      if (!doctorId) return;
      if (append) {
        setLoadingMoreReviews(true);
      }
      try {
        const query = offset > 0 ? `?offset=${offset}` : "";
        const response = await fetch(
          `${API_URL}/api/doctors/${doctorId}/reviews${query}`
        );
        const data = await response.json();

        if (response.ok) {
          const incoming: Review[] = data.reviews || [];
          setReviews((prev) => (append ? mergePaginatedById(prev, incoming) : incoming));
          setTotalReviews(data.total_reviews || 0);
          setAverageRating(data.average_rating || 0);
          setReviewsHasMore(resolveHasMore(data, (append ? offset : 0) + incoming.length));
        }
      } catch {
        // Reviews failing silently — profile still loads
      } finally {
        if (append) {
          setLoadingMoreReviews(false);
        } else {
          setLoadingReviews(false);
        }
      }
    },
    [doctorId]
  );

  // Fetch reviews
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        void fetchReviews(0, false);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchReviews]);

  // Initials generator
  const getInitials = (name: string) => {
    const clean = name.replace(/^Dr\.?\s*/i, "").trim();
    const parts = clean.split(" ").filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || "DR";
  };

  if (loading) {
    return (
      <main className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-4">
        <div className="h-12 w-12 rounded-full border-4 border-teal-100 border-t-[#0F766E] animate-spin mb-4" />
        <h2 className="text-base font-bold text-[#1E293B]">Loading Doctor Profile...</h2>
        <p className="text-sm text-slate-500 mt-1">Fetching verified credentials and clinic schedule.</p>
      </main>
    );
  }

  if (error || !doctor) {
    return (
      <main className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200/80 p-8 text-center shadow-lg shadow-slate-200/50">
          <div className="h-14 w-14 mx-auto rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mb-4">
            <IconShieldCheck className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-extrabold text-[#1E293B]">Doctor Not Found</h1>
          <p className="text-slate-500 text-sm mt-2 leading-relaxed">
            {error || "This doctor profile is currently unavailable or may have been unlisted."}
          </p>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 mt-6 w-full rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3.5 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-[0.99]"
          >
            <IconArrowLeft className="w-4 h-4" />
            <span>Return to Doctor Directory</span>
          </Link>
        </div>
      </main>
    );
  }

  const imageUrl = getImageUrl(doctor.profile_image);
  const initials = getInitials(doctor.name);

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased pb-20 sm:pb-12">

      {/* ======================================
          Header
      ======================================= */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 sm:py-4 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2 sm:gap-2.5 group min-w-0">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-xs shrink-0">
              <IconCrossMed className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <span className="text-lg sm:text-xl font-extrabold text-[#1E293B] tracking-tight truncate">
              Doctor <span className="text-[#0F766E]">Markaz</span>
            </span>
          </Link>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <Link
              href="/dashboard"
              className="text-xs sm:text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition px-2 py-1"
            >
              Patient Dashboard
            </Link>
            <Link
              href={`/doctor/${doctor.id}/book`}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-xs transition"
            >
              <IconCalendar className="w-4 h-4" />
              <span>Book Appointment</span>
            </Link>
          </div>
        </div>
      </header>

      {/* ======================================
          Navigation Breadcrumb
      ======================================= */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-4 sm:pt-6">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-semibold text-[#0F766E] hover:text-[#115E59] transition"
        >
          <IconArrowLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
          <span>Back to Verified Doctors Directory</span>
        </Link>
      </div>

      {/* ======================================
          Doctor Profile Main Container
      ======================================= */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 py-4 sm:py-6">
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">

          {/* Top Profile Banner */}
          <div className="p-4 sm:p-8 lg:p-10 border-b border-slate-100 bg-gradient-to-b from-teal-50/30 to-white">
            <div className="flex flex-col sm:flex-row gap-5 sm:gap-6 lg:gap-8 items-start justify-between">
              
              <div className="flex flex-col sm:flex-row gap-4 sm:gap-5 lg:gap-6 items-start w-full sm:w-auto">
                
                {/* Doctor Avatar */}
                <div className="w-20 h-20 sm:w-28 sm:h-28 lg:w-32 lg:h-32 rounded-2xl sm:rounded-3xl overflow-hidden bg-gradient-to-br from-teal-50 to-teal-100 border border-teal-200/80 flex items-center justify-center shrink-0 shadow-xs">
                  {imageUrl ? (
                    <img
                      src={imageUrl}
                      alt={doctor.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="text-center">
                      <span className="font-extrabold text-[#0F766E] text-xl sm:text-3xl block leading-none">
                        {initials}
                      </span>
                      <span className="text-[10px] sm:text-[11px] font-bold text-teal-700/80 tracking-wider">
                        MD
                      </span>
                    </div>
                  )}
                </div>

                {/* Doctor Details */}
                <div className="flex-1 min-w-0 w-full sm:w-auto">
                  
                  {/* Verified Badge and Name */}
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold text-[#1E293B] tracking-tight break-words">
                      {doctor.name}
                    </h1>

                    {/* PMDC Verification — ONLY shown when actual approved verified status is active */}
                    {doctor.is_verified &&
                      (!doctor.verification_status || doctor.verification_status === "approved") && (
                        <span className="inline-flex items-center gap-1 sm:gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 sm:px-3 py-0.5 sm:py-1 text-[11px] sm:text-xs font-bold text-emerald-700 shadow-2xs">
                          <IconShieldCheck className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-emerald-600" />
                          <span>PMDC Verified</span>
                        </span>
                      )}

                    {doctor.can_book_video && (
                      <span className="inline-flex items-center gap-1 sm:gap-1.5 rounded-full bg-indigo-50 border border-indigo-200 px-2.5 sm:px-3 py-0.5 sm:py-1 text-[11px] sm:text-xs font-bold text-indigo-700 shadow-2xs">
                        <span>📹 Online Video Available</span>
                      </span>
                    )}
                  </div>

                  {/* Specialization Pill */}
                  <div className="mt-2 flex flex-wrap items-center gap-2 sm:gap-2.5">
                    <span className="inline-flex items-center gap-1 rounded-lg bg-teal-50 border border-teal-200/70 px-2.5 sm:px-3 py-1 text-xs sm:text-sm font-bold text-[#0F766E]">
                      {doctor.specialization}
                    </span>
                    <span className="text-slate-300">•</span>
                    <span className="text-xs sm:text-sm font-medium text-slate-600">
                      {doctor.qualification}
                    </span>
                  </div>

                  {/* Locality & Clinic Meta */}
                  <div className="mt-3 flex flex-wrap items-center gap-y-1.5 gap-x-4 text-xs sm:text-sm text-slate-500">
                    <div className="flex items-center gap-1.5">
                      <IconLocation className="w-4 h-4 text-slate-400 shrink-0" />
                      <span>{formatPeshawarLocality(doctor.area)}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <IconHospital className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="font-medium text-slate-700">{doctor.clinic_name}</span>
                    </div>
                  </div>

                  {/* Reviews Summary */}
                  {!loadingReviews && totalReviews > 0 && (
                    <div className="flex items-center gap-2.5 mt-3 pt-3 border-t border-slate-100">
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <IconStar
                            key={s}
                            className="w-3.5 h-3.5 sm:w-4 sm:h-4"
                            filled={s <= Math.round(averageRating)}
                          />
                        ))}
                      </div>
                      <span className="font-extrabold text-[#1E293B] text-xs sm:text-sm">
                        {averageRating.toFixed(1)}
                      </span>
                      <span className="text-slate-400 text-xs">
                        ({totalReviews} review{totalReviews !== 1 ? "s" : ""})
                      </span>
                    </div>
                  )}

                </div>

              </div>

              {/* Desktop Direct Book Action */}
              <div className="hidden sm:flex flex-col items-end gap-2 shrink-0">
                <span className="text-xs text-slate-400 font-medium">Consultation Fee</span>
                <span className="text-2xl font-extrabold text-[#1E293B]">
                  Rs. {parseFloat(doctor.consultation_fee || "0").toLocaleString()}
                </span>
                {liveQueue?.accepting_appointments === false ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-200 px-6 py-3.5 text-sm font-bold text-slate-500 cursor-not-allowed mt-2"
                  >
                    <IconCalendar className="w-4 h-4" />
                    <span>Bookings Paused</span>
                  </button>
                ) : (
                  <Link
                    href={`/doctor/${doctor.id}/book`}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3.5 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-[0.99] mt-2"
                  >
                    <IconCalendar className="w-4 h-4" />
                    <span>Book Appointment</span>
                  </Link>
                )}
                <span className="text-[11px] text-emerald-600 font-semibold flex items-center gap-1 mt-1">
                  {liveQueue?.accepting_appointments === false
                    ? "Temporarily not accepting new bookings"
                    : "✓ Instant Token Confirmation"}
                </span>
              </div>

            </div>
          </div>

          {/* Body Section */}
          <div className="p-4 sm:p-8 lg:p-10 space-y-8 sm:space-y-10">
            
            {/* ── Key Practice Info Grid ── */}
            <div>
              <h2 className="text-lg font-bold text-[#1E293B] mb-4">
                Clinical Credentials & Fee Structure
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                
                {/* Consultation Fee */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-5 flex flex-col justify-between">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Consultation Fee</span>
                    <div className="h-9 w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconCash className="w-5 h-5" />
                    </div>
                  </div>
                  <div>
                    <p className="text-xl font-extrabold text-[#1E293B]">
                      Rs. {parseFloat(doctor.consultation_fee || "0").toLocaleString()}
                    </p>
                    <p className="text-xs text-emerald-700 font-semibold mt-1">
                      Pay at Clinic or Online
                    </p>
                  </div>
                </div>

                {/* Experience */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-5 flex flex-col justify-between">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Experience</span>
                    <div className="h-9 w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconBriefcase className="w-5 h-5" />
                    </div>
                  </div>
                  <div>
                    <p className="text-xl font-extrabold text-[#1E293B]">
                      {doctor.experience} Years
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Active Medical Practice
                    </p>
                  </div>
                </div>

                {/* Qualification */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-5 flex flex-col justify-between">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Qualification</span>
                    <div className="h-9 w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconGraduation className="w-5 h-5" />
                    </div>
                  </div>
                  <div>
                    <p className="text-lg font-bold text-[#1E293B] truncate">
                      {doctor.qualification || "Accredited"}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Medical Council Accredited
                    </p>
                  </div>
                </div>

                {/* Clinic Name */}
                <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-5 flex flex-col justify-between">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Primary Practice</span>
                    <div className="h-9 w-9 rounded-xl bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconHospital className="w-5 h-5" />
                    </div>
                  </div>
                  <div>
                    <p className="text-lg font-bold text-[#1E293B] truncate">
                      {doctor.clinic_name || "Private Clinic"}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      {formatPeshawarLocality(doctor.area)}
                    </p>
                  </div>
                </div>

              </div>
            </div>

            {/* ── Clinic Address & Doctor Bio ── */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              
              {/* Clinic Address Card */}
              <div className="rounded-2xl bg-white border border-slate-200/80 p-6 shadow-2xs">
                <div className="flex items-center gap-2 mb-3">
                  <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                    <IconLocation className="w-4 h-4" />
                  </div>
                  <h3 className="text-base font-bold text-[#1E293B]">
                    Clinic Location & Address
                  </h3>
                </div>
                <p className="text-sm text-slate-700 leading-relaxed">
                  {doctor.address || `${doctor.clinic_name}, ${formatPeshawarLocality(doctor.area)}`}
                </p>
                <div className="mt-4 pt-4 border-t border-slate-100 flex items-center gap-2 text-xs font-semibold text-[#0F766E]">
                  <span>Outpatient Consultation Facility</span>
                </div>
              </div>

              {/* About Doctor Bio Card */}
              <div className="rounded-2xl bg-white border border-slate-200/80 p-6 shadow-2xs">
                <div className="flex items-center gap-2 mb-3">
                  <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                    <IconShieldCheck className="w-4 h-4" />
                  </div>
                  <h3 className="text-base font-bold text-[#1E293B]">
                    About Doctor
                  </h3>
                </div>
                <p className="text-sm text-slate-600 leading-relaxed">
                  {doctor.bio || `Dr. ${doctor.name} is a verified ${doctor.specialization} serving patients in ${doctor.area} with clinical dedication.`}
                </p>
              </div>

            </div>

            {/* ── Live Availability & Clinic Queue Widget ── */}
            <div className="rounded-3xl border border-slate-200/80 bg-white shadow-sm p-6 sm:p-8">
              
              {/* Queue Widget Header */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    <div className="h-8 w-8 rounded-lg bg-teal-50 text-[#0F766E] flex items-center justify-center">
                      <IconClock className="w-4 h-4" />
                    </div>
                    <h2 className="text-lg sm:text-xl font-bold text-[#1E293B]">
                      Live Clinic Queue & Session Status
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    Real-time queue tracking synchronized directly with the clinic reception.
                  </p>
                </div>

                {/* Session & Acceptance Status Pills */}
                <div className="flex flex-wrap items-center gap-2">
                  {!loadingQueue && (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-bold ${
                        liveQueue?.accepting_appointments === false
                          ? "bg-rose-50 border-rose-200 text-rose-800"
                          : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          liveQueue?.accepting_appointments === false ? "bg-rose-500" : "bg-emerald-500"
                        }`}
                      />
                      {liveQueue?.accepting_appointments === false
                        ? "Not Accepting New Appointments"
                        : "Accepting New Appointments"}
                    </span>
                  )}
                  {loadingQueue ? (
                    <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 px-3.5 py-1 text-xs font-semibold text-slate-600">
                      <span className="h-2 w-2 rounded-full bg-slate-400 animate-pulse" />
                      Checking Session...
                    </span>
                  ) : liveQueue?.is_clinic_open ? (
                    <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 border border-emerald-200 px-4 py-1.5 text-xs font-bold text-emerald-800 shadow-2xs">
                      <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                      Clinic In Session (Open Now)
                    </span>
                  ) : liveQueue?.today_schedule?.is_available ? (
                    <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 border border-amber-200 px-4 py-1.5 text-xs font-bold text-amber-800">
                      <span className="h-2 w-2 rounded-full bg-amber-400" />
                      Scheduled Today ({formatTime(liveQueue.today_schedule.start_time)} – {formatTime(liveQueue.today_schedule.end_time)})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-2 rounded-full bg-slate-100 border border-slate-200 px-3.5 py-1 text-xs font-medium text-slate-600">
                      No Clinic Scheduled Today
                    </span>
                  )}
                </div>
              </div>

              {queueError && (
                <div className="mt-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-xs font-medium text-amber-800">
                  {queueError}
                </div>
              )}

              {liveQueue?.accepting_appointments === false && (
                <div className="mt-4 rounded-2xl bg-amber-50 border border-amber-200 p-4 text-xs sm:text-sm text-amber-900">
                  <strong>New Appointments Paused:</strong> This doctor is temporarily not accepting new appointment bookings. Existing confirmed appointments remain unchanged.
                </div>
              )}

              {/* Queue Status Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
                
                {/* Now Serving */}
                <div className="rounded-2xl bg-[#F8FAFC] p-5 border border-slate-200/70">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    Now Serving
                  </span>
                  <div className="mt-2 flex items-baseline gap-2">
                    {liveQueue?.is_clinic_open && liveQueue?.current_serving_token ? (
                      <>
                        <span className="text-2xl sm:text-3xl font-extrabold text-[#0F766E]">
                          Token #{liveQueue.current_serving_token}
                        </span>
                        <span className="text-xs text-emerald-600 font-bold">In Room</span>
                      </>
                    ) : liveQueue?.is_clinic_open ? (
                      <span className="text-sm font-semibold text-slate-700">
                        Calling first patient...
                      </span>
                    ) : (
                      <span className="text-sm font-medium text-slate-400">
                        Queue not started
                      </span>
                    )}
                  </div>
                </div>

                {/* Checked-In Waiting */}
                <div className="rounded-2xl bg-[#F8FAFC] p-5 border border-slate-200/70">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    Waiting Patients
                  </span>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl sm:text-3xl font-extrabold text-[#1E293B]">
                      {liveQueue?.waiting_count ?? 0}
                    </span>
                    <span className="text-xs text-slate-500">
                      patient{(liveQueue?.waiting_count ?? 0) !== 1 ? "s" : ""} waiting
                    </span>
                  </div>
                </div>

                {/* Estimated Wait Time */}
                <div className="rounded-2xl bg-[#F8FAFC] p-5 border border-slate-200/70">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    Estimated Wait Time
                  </span>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl sm:text-3xl font-extrabold text-[#0F766E]">
                      {typeof liveQueue?.estimated_wait_minutes === "number"
                        ? `${liveQueue.estimated_wait_minutes} min`
                        : "0 min"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Avg. {liveQueue?.avg_consultation_minutes ?? 15} mins/visit
                  </p>
                </div>

                {/* Consultations Completed Today */}
                <div className="rounded-2xl bg-[#F8FAFC] p-5 border border-slate-200/70">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                    Completed Consultations
                  </span>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="text-2xl sm:text-3xl font-extrabold text-[#1E293B]">
                      {liveQueue?.total_completed ?? 0}
                    </span>
                    <span className="text-xs text-slate-500">
                      patient{(liveQueue?.total_completed ?? 0) !== 1 ? "s" : ""} today
                    </span>
                  </div>
                </div>

              </div>

              {/* Next Available Slot Notification */}
              {liveQueue?.accepting_appointments !== false && liveQueue?.next_available_slot ? (
                <div className="mt-6 rounded-2xl bg-teal-50/70 border border-teal-200/80 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div className="h-10 w-10 rounded-xl bg-[#0F766E] text-white flex items-center justify-center shrink-0 shadow-xs">
                      <IconCalendar className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-[#0F766E]">
                        Next Available Appointment Window
                      </p>
                      <p className="text-sm sm:text-base font-extrabold text-[#1E293B] mt-0.5">
                        {formatDate(liveQueue.next_available_slot.date)} at {formatTime(liveQueue.next_available_slot.time)}
                      </p>
                    </div>
                  </div>
                  
                  <Link
                    href={`/doctor/${doctor.id}/book?date=${liveQueue.next_available_slot.date}&time=${liveQueue.next_available_slot.time}`}
                    className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm transition self-start sm:self-auto cursor-pointer"
                  >
                    <span>Book This Slot →</span>
                  </Link>
                </div>
              ) : liveQueue?.accepting_appointments === false ? null : !loadingQueue ? (
                <div className="mt-6 rounded-2xl bg-slate-50 border border-slate-200/60 p-4 text-center text-xs text-slate-500">
                  No open appointment slots found in the next 7 days.
                </div>
              ) : null}

            </div>

            {/* ── Mid-Page Booking Reassurance Card ── */}
            <div className="rounded-2xl sm:rounded-3xl bg-gradient-to-r from-teal-50 via-slate-50 to-teal-50/50 border border-teal-200/60 p-5 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5 sm:gap-6">
              <div>
                <span className="text-xs font-bold uppercase tracking-wider text-[#0F766E] block mb-1">
                  PATIENT CONSULTATION
                </span>
                <h3 className="text-lg sm:text-2xl font-extrabold text-[#1E293B]">
                  Schedule Your Visit with {doctor.name}
                </h3>
                <p className="text-slate-600 text-xs sm:text-sm mt-1 max-w-xl">
                  {liveQueue?.accepting_appointments === false
                    ? "New appointment bookings are temporarily paused by the clinic. Please check back later."
                    : "Choose your preferred date, pick a 30-minute consultation slot, and receive immediate token confirmation with real-time tracking."}
                </p>
              </div>

              {liveQueue?.accepting_appointments === false ? (
                <button
                  type="button"
                  disabled
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-slate-200 px-6 py-3.5 text-sm font-bold text-slate-500 cursor-not-allowed shrink-0"
                >
                  <IconCalendar className="w-4 h-4" />
                  <span>Bookings Paused</span>
                </button>
              ) : (
                <Link
                  href={`/doctor/${doctor.id}/book`}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3.5 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-[0.99] shrink-0"
                >
                  <IconCalendar className="w-4 h-4" />
                  <span>Book Appointment Now</span>
                </Link>
              )}
            </div>

            {/* ── Patient Reviews Section ── */}
            <div className="pt-4">
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h2 className="text-xl font-bold text-[#1E293B]">
                    Patient Feedback & Reviews
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Authentic feedback from verified patients who attended consultations.
                  </p>
                </div>

                {totalReviews > 0 && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-xs font-bold text-slate-700">
                    {totalReviews} review{totalReviews !== 1 ? "s" : ""}
                  </span>
                )}
              </div>

              {loadingReviews ? (
                <div className="rounded-2xl bg-slate-50 p-8 text-center">
                  <div className="h-6 w-6 mx-auto animate-spin rounded-full border-2 border-teal-200 border-t-[#0F766E]" />
                </div>
              ) : reviews.length === 0 ? (
                <div className="rounded-2xl bg-slate-50 border border-slate-200/60 p-8 text-center max-w-md mx-auto">
                  <p className="text-slate-400 text-sm">
                    No patient reviews recorded yet. Reviews appear after verified clinic consultations.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  
                  {/* Rating Breakdown Summary Bar */}
                  <div className="rounded-2xl bg-[#F8FAFC] border border-slate-200/80 p-5 sm:p-6 flex flex-col sm:flex-row items-center gap-6">
                    
                    <div className="text-center sm:border-r sm:border-slate-200 sm:pr-8 shrink-0">
                      <p className="text-4xl sm:text-5xl font-black text-[#1E293B]">
                        {averageRating.toFixed(1)}
                      </p>
                      <div className="flex items-center justify-center gap-1 mt-2">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <IconStar
                            key={s}
                            className="w-4 h-4"
                            filled={s <= Math.round(averageRating)}
                          />
                        ))}
                      </div>
                      <p className="text-xs font-semibold text-slate-400 mt-1">
                        Out of 5.0 Rating
                      </p>
                    </div>

                    {/* Star Distribution Rows */}
                    <div className="flex-1 w-full space-y-2">
                      {[5, 4, 3, 2, 1].map((star) => {
                        const starCount = reviews.filter((r) => r.rating === star).length;
                        const pct = totalReviews > 0 ? Math.round((starCount / totalReviews) * 100) : 0;

                        return (
                          <div key={star} className="flex items-center gap-3 text-xs">
                            <span className="w-5 text-right font-bold text-slate-600">
                              {star}
                            </span>
                            <IconStar className="w-3.5 h-3.5" filled={true} />
                            <div className="flex-1 h-2 rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className="h-full rounded-full bg-amber-400 transition-all duration-500"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-8 text-right font-semibold text-slate-400">
                              {starCount}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                  </div>

                  {/* Individual Patient Review Cards */}
                  <div className="space-y-3 pt-2">
                    {reviews.map((review) => (
                      <div
                        key={review.id}
                        className="rounded-2xl border border-slate-200/70 bg-white p-5 shadow-2xs"
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex items-center gap-3">
                            <div className="h-10 w-10 rounded-full bg-teal-50 border border-teal-200/60 flex items-center justify-center text-sm font-bold text-[#0F766E] shrink-0">
                              {review.patient_first_name?.charAt(0)?.toUpperCase() || "P"}
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <p className="font-bold text-slate-900 text-sm">
                                  {review.patient_first_name}
                                </p>
                                <span className="inline-flex items-center text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-100">
                                  Verified Visit
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                {new Date(review.created_at).toLocaleDateString("en-PK", {
                                  day: "2-digit",
                                  month: "short",
                                  year: "numeric",
                                })}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {[1, 2, 3, 4, 5].map((s) => (
                              <IconStar
                                key={s}
                                className="w-3.5 h-3.5"
                                filled={s <= review.rating}
                              />
                            ))}
                          </div>
                        </div>

                        {review.comment && (
                          <p className="mt-3.5 text-xs sm:text-sm text-slate-600 leading-relaxed bg-slate-50/60 rounded-xl p-3 border border-slate-100">
                            “{review.comment}”
                          </p>
                        )}
                      </div>
                    ))}
                  </div>

                  {reviewsHasMore && (
                    <div className="pt-2 flex flex-col items-center gap-2">
                      <p className="text-xs font-medium text-slate-500">
                        Showing {reviews.length} of {totalReviews} reviews
                      </p>
                      <button
                        type="button"
                        onClick={() => void fetchReviews(reviews.length, true)}
                        disabled={loadingMoreReviews}
                        className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-5 py-2.5 text-xs sm:text-sm font-bold text-[#0F766E] shadow-2xs transition disabled:opacity-60 cursor-pointer"
                      >
                        {loadingMoreReviews ? "Loading more reviews..." : "Load More Reviews"}
                      </button>
                    </div>
                  )}

                </div>
              )}
            </div>

          </div>

        </div>
      </section>

      {/* ======================================
          Mobile Sticky Bottom Booking Bar
      ======================================= */}
      <div className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200/90 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:hidden shadow-lg flex items-center justify-between gap-3">
        <div className="min-w-0">
          <span className="text-[10px] text-slate-400 font-medium block uppercase tracking-wider">Fee</span>
          <span className="text-sm sm:text-base font-extrabold text-[#1E293B] truncate block">
            Rs. {parseFloat(doctor.consultation_fee || "0").toLocaleString()}
          </span>
        </div>

        {liveQueue?.accepting_appointments === false ? (
          <button
            type="button"
            disabled
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-200 px-5 py-2.5 text-xs font-bold text-slate-500 cursor-not-allowed shrink-0"
          >
            <IconCalendar className="w-4 h-4" />
            <span>Bookings Paused</span>
          </button>
        ) : (
          <Link
            href={`/doctor/${doctor.id}/book`}
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-95 shrink-0"
          >
            <IconCalendar className="w-4 h-4" />
            <span>Book Appointment</span>
          </Link>
        )}
      </div>

    </main>
  );
}
