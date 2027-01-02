"use client";

import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  API_URL,
  formatDate,
  formatTime,
  getImageUrl,
  mergePaginatedById,
  resolveHasMore,
} from "@/lib/api";
import { EmergencySosModal, IconSiren } from "@/components/EmergencySosModal";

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
  accepting_appointments?: boolean;
  avg_consultation_minutes?: number;
  is_clinic_open?: boolean;
  waiting_count?: number;
  in_consultation_count?: number;
  estimated_wait_minutes?: number;
  availability_status?: "available" | "busy" | "not_accepting" | "scheduled";
  next_available_slot?: {
    date: string;
    time: string;
    day_of_week: number;
  } | null;
};

type Specialization = {
  id: number;
  name: string;
};

type Area = {
  id: number;
  name: string;
};

// ==========================================
// Professional SVG Icons (No external dependencies)
// ==========================================

function IconMenu({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
    </svg>
  );
}

function IconX({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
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

function IconLocation({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

function IconStethoscope({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 4.5v6a7.5 7.5 0 0015 0v-6M9 4.5h6m-3 13.5v2.25a2.25 2.25 0 01-2.25 2.25H7.5A2.25 2.25 0 015.25 20.25V18" />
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

function IconHeartPulse({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M8.5 11.5l2 2 3-4" />
    </svg>
  );
}

function IconTooth({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5c3.5 0 6 2 6 5.5 0 3-1.5 6-2 9s-1.5 3.5-4 1.5c-2.5 2-3.5 1.5-4-1.5s-2-6-2-9c0-3.5 2.5-5.5 6-5.5z" />
    </svg>
  );
}

function IconSparkles({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z" />
    </svg>
  );
}

function IconUserGroup({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z" />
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

// Specialization icon mapper
function getSpecialtyIcon(name: string, className = "w-6 h-6") {
  const lower = name.toLowerCase();
  if (lower.includes("cardio")) return <IconHeartPulse className={className} />;
  if (lower.includes("dent")) return <IconTooth className={className} />;
  if (lower.includes("derma")) return <IconSparkles className={className} />;
  if (lower.includes("physician") || lower.includes("general")) return <IconStethoscope className={className} />;
  if (lower.includes("pedia") || lower.includes("child")) return <IconUserGroup className={className} />;
  if (lower.includes("ortho") || lower.includes("bone")) return <IconBriefcase className={className} />;
  return <IconHospital className={className} />;
}

export default function HomePage() {
  const router = useRouter();
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);
  const [specializations, setSpecializations] = useState<Specialization[]>([]);

  const [area, setArea] = useState("");
  const [doctorName, setDoctorName] = useState("");
  const [specialization, setSpecialization] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadingMoreDoctors, setLoadingMoreDoctors] = useState(false);
  const [doctorsTotal, setDoctorsTotal] = useState(0);
  const [doctorsHasMore, setDoctorsHasMore] = useState(false);
  const [error, setError] = useState("");

  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [dashboardPath, setDashboardPath] = useState("/dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isSosModalOpen, setIsSosModalOpen] = useState(false);
  const latestDoctorsReqRef = useRef(0);
  const doctorsAbortRef = useRef<AbortController | null>(null);
  const loadingMoreDoctorsRef = useRef(false);

  // ==========================================
  // Fetch Doctors with Filters
  // ==========================================

  const fetchDoctors = async (
    areaFilter = "",
    specFilter = "",
    nameFilter = "",
    offset = 0,
    append = false
  ) => {
    if (append && loadingMoreDoctorsRef.current) {
      return;
    }

    const requestId = ++latestDoctorsReqRef.current;

    if (append) {
      loadingMoreDoctorsRef.current = true;
      setLoadingMoreDoctors(true);
      setError("");
    } else {
      doctorsAbortRef.current?.abort();
      loadingMoreDoctorsRef.current = false;
      setLoadingMoreDoctors(false);
      setLoading(true);
      setError("");
    }

    const controller = new AbortController();
    doctorsAbortRef.current = controller;

    try {
      const params = new URLSearchParams();

      if (areaFilter) params.append("area", areaFilter);
      if (specFilter) params.append("specialization", specFilter);
      if (nameFilter) params.append("name", nameFilter);
      if (offset > 0) params.append("offset", String(offset));

      const url = params.toString()
        ? `${API_URL}/api/doctors/search?${params.toString()}`
        : `${API_URL}/api/doctors/search`;

      const response = await fetch(url, { signal: controller.signal });
      const data = await response.json();

      if (controller.signal.aborted || requestId !== latestDoctorsReqRef.current) {
        return;
      }

      if (!response.ok) {
        setError(data.message || "Failed to load doctors");
        return;
      }

      const incoming: Doctor[] = data.doctors || [];
      setDoctors((prev) => (append ? mergePaginatedById(prev, incoming) : incoming));
      const estimatedLoaded = (append ? offset : 0) + incoming.length;
      setDoctorsTotal(typeof data.total === "number" ? data.total : estimatedLoaded);
      setDoctorsHasMore(resolveHasMore(data, estimatedLoaded));
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") {
        return;
      }
      if (requestId !== latestDoctorsReqRef.current) {
        return;
      }
      console.error("Doctor fetch error:", err);
      setError("Unable to connect to Doctor Markaz server.");
    } finally {
      if (requestId === latestDoctorsReqRef.current) {
        if (append) {
          loadingMoreDoctorsRef.current = false;
          setLoadingMoreDoctors(false);
        } else {
          setLoading(false);
        }
      }
    }
  };

  // ==========================================
  // Load Areas, Specializations & Login Status
  // ==========================================

  useEffect(() => {
    let cancelled = false;

    const fetchFilters = async () => {
      try {
        const [areasRes, specsRes] = await Promise.all([
          fetch(`${API_URL}/api/public/areas`),
          fetch(`${API_URL}/api/public/specializations`),
        ]);

        if (cancelled) return;

        if (areasRes.ok) {
          const areasData = await areasRes.json();
          setAreas(areasData.areas || []);
        }

        if (specsRes.ok) {
          const specsData = await specsRes.json();
          setSpecializations(specsData.specializations || []);
        }
      } catch (err) {
        console.error("Filter fetch error:", err);
      }
    };

    void Promise.resolve().then(() => {
      if (cancelled) return;

      const token = localStorage.getItem("doctorMarkazToken");
      const storedUser = localStorage.getItem("doctorMarkazUser");

      if (token && storedUser) {
        try {
          const user = JSON.parse(storedUser);
          setIsLoggedIn(true);

          if (user.role === "doctor") {
            setDashboardPath("/doctor-dashboard");
          } else if (user.role === "admin") {
            setDashboardPath("/admin-dashboard");
          } else {
            setDashboardPath("/dashboard");
          }
        } catch (err) {
          console.error("Invalid saved user data:", err);
          setIsLoggedIn(false);
          setDashboardPath("/dashboard");
        }
      } else {
        setIsLoggedIn(false);
        setDashboardPath("/dashboard");
      }

      void fetchFilters();
      void fetchDoctors();
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // ==========================================
  // Search
  // ==========================================

  const handleSearch = () => {
    fetchDoctors(area, specialization, doctorName);
    const resultsEl = document.getElementById("doctors-section");
    if (resultsEl) {
      resultsEl.scrollIntoView({ behavior: "smooth" });
    }
  };

  // ==========================================
  // Clear Filters
  // ==========================================

  const clearFilters = () => {
    setArea("");
    setDoctorName("");
    setSpecialization("");
    fetchDoctors("", "", "");
  };

  // ==========================================
  // Select Specialization Card
  // ==========================================

  const handleSpecialtyClick = (specName: string) => {
    if (specialization === specName) {
      setSpecialization("");
      fetchDoctors(area, "", doctorName);
    } else {
      setSpecialization(specName);
      fetchDoctors(area, specName, doctorName);
      const resultsEl = document.getElementById("doctors-section");
      if (resultsEl) {
        resultsEl.scrollIntoView({ behavior: "smooth" });
      }
    }
  };

  // ==========================================
  // Logout
  // ==========================================

  const handleLogout = () => {
    localStorage.removeItem("doctorMarkazToken");
    localStorage.removeItem("doctorMarkazUser");

    setIsLoggedIn(false);
    setDashboardPath("/dashboard");

    router.refresh();
  };

  // Calculate doctor initials for fallback avatar
  const getInitials = (name: string) => {
    const clean = name.replace(/^Dr\.?\s*/i, "").trim();
    const parts = clean.split(" ").filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || "DR";
  };

  const hasActiveFilters = Boolean(area || specialization || doctorName);

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] antialiased">

      {/* ======================================
          Header / Navbar
      ======================================= */}
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16 sm:h-20">

            {/* Brand Logo */}
            <Link href="/" className="flex items-center gap-2.5 sm:gap-3 group shrink-0">
              <div className="h-9 w-9 sm:h-11 sm:w-11 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-md shadow-teal-700/20 group-hover:scale-105 transition-transform">
                <IconCrossMed className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div>
                <span className="text-lg sm:text-2xl font-extrabold text-[#1E293B] tracking-tight block leading-none">
                  Doctor <span className="text-[#0F766E]">Markaz</span>
                </span>
                <span className="text-[9px] sm:text-[11px] font-semibold text-slate-400 uppercase tracking-widest block mt-0.5 sm:mt-1">
                  Peshawar Healthcare Portal
                </span>
              </div>
            </Link>

            {/* Center Navigation Links (Desktop) */}
            <nav className="hidden lg:flex items-center gap-6 lg:gap-8">
              <Link
                href="#specializations-section"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                Specialties
              </Link>
              <Link
                href="#doctors-section"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                Find Doctors
              </Link>
              <Link
                href="/pharmacies"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                Pharmacies
              </Link>
              <Link
                href="/laboratories"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                Laboratories
              </Link>
              <Link
                href="#how-it-works"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                How It Works
              </Link>
              <Link
                href="#for-doctors"
                className="text-sm font-semibold text-slate-600 hover:text-[#0F766E] transition-colors"
              >
                For Doctors
              </Link>
            </nav>

            {/* Right Action Buttons */}
            <div className="flex items-center gap-2 sm:gap-3">
              {isLoggedIn ? (
                <>
                  <Link
                    href={dashboardPath}
                    className="hidden sm:inline-flex items-center gap-2 rounded-xl bg-teal-50 border border-teal-200/70 px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#0F766E] hover:bg-teal-100 transition"
                  >
                    <span>My Dashboard</span>
                    <span className="h-2 w-2 rounded-full bg-[#0F766E] animate-pulse"></span>
                  </Link>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="hidden sm:inline-flex rounded-xl border border-rose-200 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                  >
                    Logout
                  </button>
                </>
              ) : (
                <>
                  <Link
                    href="/login"
                    className="hidden lg:inline-flex text-sm font-semibold text-slate-700 hover:text-[#0F766E] px-3 py-2 transition"
                  >
                    Doctor Login
                  </Link>
                  <Link
                    href="/login"
                    className="inline-flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-3.5 py-2 sm:px-5 sm:py-2.5 text-xs sm:text-sm font-semibold text-white shadow-sm hover:shadow-md transition active:scale-95"
                  >
                    Sign In
                  </Link>
                </>
              )}

              {/* Mobile Hamburger Toggle Button */}
              <button
                type="button"
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                className="lg:hidden inline-flex items-center justify-center p-2 rounded-xl text-slate-700 hover:text-[#0F766E] hover:bg-slate-100 transition focus:outline-none focus:ring-2 focus:ring-teal-500/20 cursor-pointer"
                aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
                aria-expanded={mobileMenuOpen}
              >
                {mobileMenuOpen ? (
                  <IconX className="w-6 h-6 text-[#0F766E]" />
                ) : (
                  <IconMenu className="w-6 h-6" />
                )}
              </button>
            </div>

          </div>
        </div>

        {/* Mobile Navigation Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-b border-slate-200 bg-white/98 backdrop-blur-lg px-4 pt-3 pb-6 shadow-xl">
            <nav className="flex flex-col space-y-2 pt-1">
              <Link
                href="#specializations-section"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>Medical Specialties</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
              <Link
                href="#doctors-section"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>Find Doctors</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
              <Link
                href="/pharmacies"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>Pharmacy Marketplace</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
              <Link
                href="/laboratories"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>Laboratory Marketplace</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
              <Link
                href="#how-it-works"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>How It Works</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
              <Link
                href="#for-doctors"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-between rounded-xl px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E] transition"
              >
                <span>For Doctors & Clinics</span>
                <span className="text-xs text-slate-400">→</span>
              </Link>
            </nav>

            <div className="mt-4 pt-4 border-t border-slate-100 flex flex-col gap-2.5">
              {isLoggedIn ? (
                <>
                  <Link
                    href={dashboardPath}
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center gap-2 rounded-xl bg-teal-50 border border-teal-200 px-4 py-3 text-sm font-bold text-[#0F766E] hover:bg-teal-100 transition"
                  >
                    <span>Go to My Dashboard</span>
                    <span className="h-2 w-2 rounded-full bg-[#0F766E] animate-pulse" />
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      handleLogout();
                    }}
                    className="flex items-center justify-center rounded-xl border border-rose-200 px-4 py-3 text-sm font-bold text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                  >
                    Sign Out
                  </button>
                </>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-4 py-3 text-sm font-bold text-white shadow-sm transition"
                  >
                    Sign In / Register
                  </Link>
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition"
                  >
                    Doctor Practice Login
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      {/* ======================================
          Hero Section
      ======================================= */}
      <section className="relative overflow-hidden bg-gradient-to-b from-teal-50/50 via-[#F8FAFC] to-[#F8FAFC] pt-12 pb-20 sm:pt-16 sm:pb-24 border-b border-slate-100">
        
        {/* Subtle Decorative Ambient Background */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-96 bg-gradient-to-tr from-teal-200/20 via-transparent to-teal-100/20 blur-3xl pointer-events-none -z-10" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          
          <div className="max-w-3xl mx-auto text-center">
            
            {/* Trust Pill */}
            <div className="inline-flex items-center gap-2 rounded-full bg-white border border-teal-200/80 px-4 py-1.5 text-xs font-semibold text-[#0F766E] shadow-xs mb-6">
              <IconShieldCheck className="w-4 h-4 text-[#0F766E]" />
              <span>Verified PMDC Medical Specialists Across Peshawar</span>
            </div>

            {/* Hero Main Headline */}
            <h1 className="text-2xl sm:text-4xl md:text-5xl lg:text-6xl font-extrabold tracking-tight text-[#1E293B] leading-[1.2] sm:leading-[1.15]">
              Consult Trusted Doctors,{" "}
              <span className="text-[#0F766E] block sm:inline">Skip Clinic Queues</span>
            </h1>

            {/* Hero Subtitle */}
            <p className="mt-4 sm:mt-5 text-sm sm:text-lg text-slate-600 leading-relaxed max-w-2xl mx-auto px-1">
              Find verified doctors in Peshawar. Check live clinic availability, transparent consultation fees, and reserve your digital queue token.
            </p>

            {/* Hero Trust Proof Strip */}
            <div className="mt-6 sm:mt-7 flex flex-wrap items-center justify-center gap-y-2 gap-x-4 sm:gap-x-6 text-xs sm:text-sm font-medium text-slate-500">
              <div className="flex items-center gap-1.5">
                <span className="text-emerald-600 font-bold">✓</span>
                <span>100% PMDC-Verified Practitioners</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-emerald-600 font-bold">✓</span>
                <span>Zero Platform Booking Charges</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-emerald-600 font-bold">✓</span>
                <span>Direct Digital Queue Tokens</span>
              </div>
            </div>

          </div>

          {/* ==================================
              Elevated Doctor Search Console
          =================================== */}
          <div className="max-w-5xl mx-auto mt-8 sm:mt-10">
            <div className="bg-white rounded-2xl sm:rounded-3xl shadow-xl shadow-slate-200/60 border border-slate-200/80 p-4 sm:p-7">
              
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">

                {/* Doctor Name Field */}
                <div>
                  <label htmlFor="search-doctor-name" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5 sm:mb-2">
                    <IconSearch className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Doctor Name</span>
                  </label>
                  <input
                    id="search-doctor-name"
                    name="doctorName"
                    type="text"
                    value={doctorName}
                    onChange={(e) => setDoctorName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                    placeholder="e.g. Dr. Ahmad Khan"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 sm:px-4 py-2.5 sm:py-3 text-base sm:text-sm text-[#1E293B] placeholder:text-slate-400 outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  />
                </div>

                {/* Area Dropdown */}
                <div>
                  <label htmlFor="search-doctor-area" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5 sm:mb-2">
                    <IconLocation className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Peshawar Area / Locality</span>
                  </label>
                  <select
                    id="search-doctor-area"
                    name="area"
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 sm:px-4 py-2.5 sm:py-3 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  >
                    <option value="">All Peshawar Areas</option>
                    {areas.map((item) => (
                      <option key={item.id} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Specialization Dropdown */}
                <div>
                  <label htmlFor="search-doctor-spec" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5 sm:mb-2">
                    <IconStethoscope className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>Specialization</span>
                  </label>
                  <select
                    id="search-doctor-spec"
                    name="specialization"
                    value={specialization}
                    onChange={(e) => setSpecialization(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 sm:px-4 py-2.5 sm:py-3 text-base sm:text-sm text-[#1E293B] outline-none transition focus:border-[#0F766E] focus:bg-white focus:ring-4 focus:ring-teal-500/10"
                  >
                    <option value="">All Specializations</option>
                    {specializations.map((item) => (
                      <option key={item.id} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Search CTA Button */}
                <div className="flex items-end">
                  <button
                    onClick={handleSearch}
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-5 py-3 sm:py-3.5 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer min-h-[44px]"
                  >
                    {loading ? (
                      <>
                        <div className="h-4 w-4 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                        <span>Searching...</span>
                      </>
                    ) : (
                      <>
                        <IconSearch className="w-4 h-4" />
                        <span>Find Doctors</span>
                      </>
                    )}
                  </button>
                </div>

              </div>

              {/* Active Filter Chips Bar */}
              {hasActiveFilters && (
                <div className="mt-4 sm:mt-5 pt-3 sm:pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2 max-w-full">
                    <span className="font-semibold text-slate-400 uppercase tracking-wider text-[11px]">Active Filters:</span>
                    {doctorName && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-teal-50 text-[#0F766E] font-semibold border border-teal-100 max-w-[200px]">
                        <span className="truncate">Doctor: {doctorName}</span>
                        <button onClick={() => { setDoctorName(""); fetchDoctors(area, specialization, ""); }} className="hover:text-teal-900 font-bold ml-1 shrink-0">×</button>
                      </span>
                    )}
                    {area && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-teal-50 text-[#0F766E] font-semibold border border-teal-100">
                        Area: {area}
                        <button onClick={() => { setArea(""); fetchDoctors("", specialization, doctorName); }} className="hover:text-teal-900 font-bold ml-1 shrink-0">×</button>
                      </span>
                    )}
                    {specialization && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-teal-50 text-[#0F766E] font-semibold border border-teal-100">
                        Specialty: {specialization}
                        <button onClick={() => { setSpecialization(""); fetchDoctors(area, "", doctorName); }} className="hover:text-teal-900 font-bold ml-1 shrink-0">×</button>
                      </span>
                    )}
                  </div>
                  <button
                    onClick={clearFilters}
                    className="font-bold text-[#0F766E] hover:text-[#115E59] underline underline-offset-4 cursor-pointer text-xs self-end sm:self-auto"
                  >
                    Reset All Filters
                  </button>
                </div>
              )}

            </div>
          </div>

        </div>
      </section>

      {/* ======================================
          Specialization Cards Section
      ======================================= */}
      <section id="specializations-section" className="py-16 sm:py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        <div className="text-center max-w-2xl mx-auto mb-12">
          <p className="text-xs font-bold uppercase tracking-wider text-[#0F766E]">
            CLINICAL DEPARTMENTS
          </p>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1E293B] tracking-tight mt-1">
            Browse by Medical Specialty
          </h2>
          <p className="mt-2 text-sm sm:text-base text-slate-500">
            Select a specialty to instantly filter accredited medical practitioners.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5 sm:gap-4">
          {specializations.map((spec) => {
            const isSelected = specialization === spec.name;
            const matchingCount = doctors.filter((d) => d.specialization === spec.name).length;

            return (
              <button
                key={spec.id}
                onClick={() => handleSpecialtyClick(spec.name)}
                className={`text-left p-3 sm:p-4 rounded-xl sm:rounded-2xl border transition-all duration-200 cursor-pointer group flex flex-col justify-between ${
                  isSelected
                    ? "bg-teal-50/80 border-[#0F766E] shadow-sm ring-2 ring-[#0F766E]/20"
                    : "bg-white border-slate-200/80 hover:border-teal-300 hover:shadow-md hover:-translate-y-0.5"
                }`}
              >
                <div className="flex items-center justify-between mb-2 sm:mb-3">
                  <div className={`h-9 w-9 sm:h-11 sm:w-11 rounded-lg sm:rounded-xl flex items-center justify-center transition-colors ${
                    isSelected
                      ? "bg-[#0F766E] text-white"
                      : "bg-teal-50 text-[#0F766E] group-hover:bg-[#0F766E] group-hover:text-white"
                  }`}>
                    {getSpecialtyIcon(spec.name, "w-4 h-4 sm:w-5 sm:h-5")}
                  </div>
                  {isSelected && (
                    <span className="h-2 w-2 rounded-full bg-[#0F766E]"></span>
                  )}
                </div>

                <div>
                  <h3 className={`text-xs sm:text-sm font-bold leading-snug line-clamp-1 ${
                    isSelected ? "text-[#0F766E]" : "text-[#1E293B] group-hover:text-[#0F766E]"
                  }`}>
                    {spec.name}
                  </h3>
                  <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5 sm:mt-1 truncate">
                    {matchingCount > 0 ? `${matchingCount} verified doctor${matchingCount > 1 ? "s" : ""}` : "Verified doctors"}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

      </section>

      {/* ======================================
          Available Doctors Section
      ======================================= */}
      <section id="doctors-section" className="py-14 sm:py-20 bg-slate-50/60 border-t border-slate-200/60">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

          {/* Section Header */}
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-10 pb-6 border-b border-slate-200">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#0F766E]">
                <IconShieldCheck className="w-4 h-4 text-[#0F766E]" />
                <span>VERIFIED PRACTITIONER DIRECTORY</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1E293B] tracking-tight mt-1">
                Available Doctors & Clinic Schedules
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                Direct outpatient appointments with real-time clinic queue management.
              </p>
            </div>

            {!loading && (
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-slate-200 text-xs font-semibold text-slate-600 shadow-xs">
                <span className="h-2 w-2 rounded-full bg-emerald-500"></span>
                <span>{doctors.length} Verified Doctor{doctors.length !== 1 ? "s" : ""} Found</span>
              </div>
            )}
          </div>

          {/* Loading State */}
          {loading && (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="h-12 w-12 rounded-full border-4 border-teal-100 border-t-[#0F766E] animate-spin mb-4" />
              <h3 className="text-base font-bold text-slate-800">
                Searching Peshawar Doctor Directory...
              </h3>
              <p className="text-sm text-slate-400 mt-1">
                Retrieving verified schedules and clinic consultation details.
              </p>
            </div>
          )}

          {/* Error State */}
          {!loading && error && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-8 text-center max-w-md mx-auto">
              <div className="h-12 w-12 mx-auto rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mb-3">
                <IconShieldCheck className="w-6 h-6" />
              </div>
              <h3 className="font-bold text-rose-900 text-lg">Unable to load doctor registry</h3>
              <p className="text-rose-700 text-sm mt-1">{error}</p>
              <button
                onClick={() => fetchDoctors(area, specialization, doctorName)}
                className="mt-5 rounded-xl bg-rose-600 hover:bg-rose-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition"
              >
                Retry Search
              </button>
            </div>
          )}

          {/* Empty State */}
          {!loading && !error && doctors.length === 0 && (
            <div className="rounded-3xl bg-white border border-slate-200/80 p-12 text-center max-w-xl mx-auto shadow-sm">
              <div className="h-16 w-16 mx-auto rounded-2xl bg-teal-50 text-[#0F766E] flex items-center justify-center mb-4">
                <IconStethoscope className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-bold text-[#1E293B]">
                {area
                  ? `No verified doctors found in ${/peshawar/i.test(area) ? area : `${area}, Peshawar`}`
                  : "No doctors match your criteria"}
              </h3>
              <p className="text-slate-500 text-sm mt-2 max-w-md mx-auto">
                {area
                  ? `There are currently no PMDC-verified doctors listed in ${/peshawar/i.test(area) ? area : `${area}, Peshawar`} for your selected filters. Try clearing your filters to view all available Peshawar doctors.`
                  : "No active schedules were found for the selected Peshawar locality or specialty. Try clearing your filters to view all available verified Peshawar doctors."}
              </p>
              <button
                onClick={clearFilters}
                className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-6 py-3 text-sm font-bold text-white shadow-md shadow-teal-700/20 transition cursor-pointer"
              >
                <span>View All Verified Doctors</span>
              </button>
            </div>
          )}

          {/* Doctor Cards Grid */}
          {!loading && !error && doctors.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-7">
              {doctors.map((doctor) => {
                const imageUrl = getImageUrl(doctor.profile_image);
                const initials = getInitials(doctor.name);

                return (
                  <div
                    key={doctor.id}
                    className="bg-white rounded-2xl sm:rounded-3xl border border-slate-200/80 shadow-xs hover:shadow-xl hover:border-teal-500/40 transition-all duration-300 flex flex-col justify-between overflow-hidden group"
                  >
                    {/* Top Content */}
                    <div className="p-4 sm:p-6">

                      {/* Header: Avatar, Name & PMDC Verification */}
                      <div className="flex items-start gap-3 sm:gap-4">

                        {/* Doctor Avatar */}
                        <div className="h-16 w-16 sm:h-18 sm:w-18 shrink-0 rounded-2xl overflow-hidden bg-gradient-to-br from-teal-50 to-teal-100 border border-teal-200/60 flex items-center justify-center shadow-xs">
                          {imageUrl ? (
                            <img
                              src={imageUrl}
                              alt={doctor.name}
                              className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                            />
                          ) : (
                            <div className="text-center">
                              <span className="font-extrabold text-[#0F766E] text-base sm:text-lg block leading-none">
                                {initials}
                              </span>
                              <span className="text-[9px] sm:text-[10px] font-semibold text-teal-700/70 tracking-wider">
                                MD
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Name & Specialization */}
                        <div className="min-w-0 flex-1">
                          
                          <div className="flex items-center gap-2">
                            <h3 className="text-base sm:text-lg font-bold text-[#1E293B] truncate group-hover:text-[#0F766E] transition-colors">
                              {doctor.name}
                            </h3>
                          </div>

                          {/* Specialization Badge */}
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 border border-teal-100 px-2 py-0.5 text-xs font-semibold text-[#0F766E]">
                              {doctor.specialization}
                            </span>
                          </div>

                          {/* PMDC Verified Seal */}
                          {doctor.is_verified &&
                            (!doctor.verification_status || doctor.verification_status === "approved") && (
                              <div className="mt-1.5 flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                <IconShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                <span>PMDC Verified</span>
                              </div>
                            )}

                        </div>
                      </div>

                      {/* Key Doctor Details List */}
                      <div className="mt-4 sm:mt-5 space-y-2 sm:space-y-2.5 text-xs sm:text-sm text-slate-600 border-t border-slate-100 pt-3 sm:pt-4">

                        <div className="flex items-center gap-2.5">
                          <IconLocation className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="font-medium text-slate-700 truncate">{doctor.area}</span>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <IconHospital className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="truncate text-slate-600">{doctor.clinic_name}</span>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <IconGraduation className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="truncate text-slate-600">{doctor.qualification}</span>
                        </div>

                        <div className="flex items-center gap-2.5">
                          <IconBriefcase className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="text-slate-600">{doctor.experience} Yrs Clinical Experience</span>
                        </div>

                      </div>

                      {/* Live Availability Status Strip (from backend directory response) */}
                      <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                        {doctor.accepting_appointments === false ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                            Not Accepting Appointments
                          </span>
                        ) : (
                          <>
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                              Accepting Appointments
                            </span>

                            {doctor.availability_status === "busy" ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                                Busy
                                {typeof doctor.estimated_wait_minutes === "number" &&
                                doctor.estimated_wait_minutes > 0
                                  ? ` · ~${doctor.estimated_wait_minutes} min wait`
                                  : ""}
                              </span>
                            ) : doctor.availability_status === "available" ? (
                              <span className="inline-flex items-center rounded-full bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[11px] font-semibold text-[#0F766E]">
                                Available Now
                              </span>
                            ) : null}
                          </>
                        )}
                      </div>

                      {doctor.accepting_appointments !== false && doctor.next_available_slot && (
                        <div className="mt-2.5 rounded-lg bg-teal-50/60 border border-teal-100 px-2.5 py-1.5 text-[11px] font-semibold text-[#0F766E] flex items-center gap-1.5">
                          <IconClock className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            Next slot: {formatDate(doctor.next_available_slot.date)} at{" "}
                            {formatTime(doctor.next_available_slot.time)}
                          </span>
                        </div>
                      )}

                      {/* Consultation Fee Box */}
                      <div className="mt-3.5 sm:mt-4 rounded-xl bg-slate-50 border border-slate-100 px-3.5 sm:px-4 py-2.5 sm:py-3 flex items-center justify-between">
                        <div>
                          <span className="text-xs font-medium text-slate-500 block">
                            Consultation Fee
                          </span>
                          <span className="text-[10px] sm:text-[11px] text-emerald-600 font-semibold">
                            Pay at Clinic / Digital
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-base sm:text-lg font-extrabold text-[#1E293B]">
                            Rs. {parseFloat(doctor.consultation_fee || "0").toLocaleString()}
                          </span>
                        </div>
                      </div>

                    </div>

                    {/* Card Actions Bottom */}
                    <div className="p-3 sm:p-4 bg-slate-50/60 border-t border-slate-100 grid grid-cols-2 gap-2 sm:gap-3">
                      <Link
                        href={`/doctor/${doctor.id}`}
                        className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 sm:px-3 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition shadow-xs text-center"
                      >
                        Doctor Profile
                      </Link>

                      {doctor.accepting_appointments === false ? (
                        <button
                          type="button"
                          disabled
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-200 px-2.5 sm:px-3 py-2.5 text-xs sm:text-sm font-bold text-slate-500 cursor-not-allowed text-center"
                        >
                          Bookings Paused
                        </button>
                      ) : (
                        <Link
                          href={`/doctor/${doctor.id}/book`}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-2.5 sm:px-3 py-2.5 text-xs sm:text-sm font-bold text-white shadow-sm hover:shadow transition active:scale-[0.98] text-center"
                        >
                          <IconCalendar className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                          <span>Book Slot</span>
                        </Link>
                      )}
                    </div>

                  </div>
                );
              })}
            </div>
          )}

          {!loading && doctorsHasMore && (
            <div className="mt-8 flex flex-col items-center gap-2">
              <p className="text-xs font-medium text-slate-500">
                Showing {doctors.length} of {doctorsTotal} verified doctors
              </p>
              <button
                type="button"
                onClick={() => void fetchDoctors(area, specialization, doctorName, doctors.length, true)}
                disabled={loadingMoreDoctors}
                className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-6 py-2.5 text-sm font-bold text-[#0F766E] shadow-2xs transition disabled:opacity-60 cursor-pointer"
              >
                {loadingMoreDoctors ? "Loading more doctors..." : "Load More Doctors"}
              </button>
            </div>
          )}

        </div>
      </section>

      {/* ======================================
          How It Works Section
      ======================================= */}
      <section id="how-it-works" className="py-20 bg-white border-t border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

          <div className="text-center max-w-2xl mx-auto mb-16">
            <p className="text-xs font-bold uppercase tracking-wider text-[#0F766E]">
              PATIENT CARE JOURNEY
            </p>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1E293B] tracking-tight mt-1">
              How Doctor Markaz Works
            </h2>
            <p className="mt-2 text-sm sm:text-base text-slate-500">
              Skip crowded waiting rooms and secure direct clinical consultations in three simple steps.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 relative">

            {/* Step 1 */}
            <div className="relative rounded-3xl bg-[#F8FAFC] border border-slate-200/80 p-8 flex flex-col justify-between hover:shadow-lg transition-all duration-300">
              <div>
                <div className="flex items-center justify-between mb-6">
                  <div className="h-14 w-14 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-[#0F766E]">
                    <IconSearch className="w-6 h-6" />
                  </div>
                  <span className="text-4xl font-extrabold text-slate-200">01</span>
                </div>
                <h3 className="text-lg font-bold text-[#1E293B]">Find Verified Specialists</h3>
                <p className="text-sm text-slate-500 mt-2 leading-relaxed">
                  Search by medical specialty, Peshawar locality (e.g. Hayatabad, Saddar, University Town), or doctor name. Compare qualifications, clinic locations, and transparent consultation fees.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200/60 text-xs font-semibold text-[#0F766E]">
                PMDC Credentials Checked
              </div>
            </div>

            {/* Step 2 */}
            <div className="relative rounded-3xl bg-[#F8FAFC] border border-slate-200/80 p-8 flex flex-col justify-between hover:shadow-lg transition-all duration-300">
              <div>
                <div className="flex items-center justify-between mb-6">
                  <div className="h-14 w-14 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-[#0F766E]">
                    <IconCalendar className="w-6 h-6" />
                  </div>
                  <span className="text-4xl font-extrabold text-slate-200">02</span>
                </div>
                <h3 className="text-lg font-bold text-[#1E293B]">Select Your Date & Slot</h3>
                <p className="text-sm text-slate-500 mt-2 leading-relaxed">
                  Inspect the doctor’s real-time schedule and choose a convenient 30-minute consultation window that matches your personal schedule.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200/60 text-xs font-semibold text-[#0F766E]">
                Direct Calendar Booking
              </div>
            </div>

            {/* Step 3 */}
            <div className="relative rounded-3xl bg-[#F8FAFC] border border-slate-200/80 p-8 flex flex-col justify-between hover:shadow-lg transition-all duration-300">
              <div>
                <div className="flex items-center justify-between mb-6">
                  <div className="h-14 w-14 rounded-2xl bg-teal-50 border border-teal-100 flex items-center justify-center text-[#0F766E]">
                    <IconClock className="w-6 h-6" />
                  </div>
                  <span className="text-4xl font-extrabold text-slate-200">03</span>
                </div>
                <h3 className="text-lg font-bold text-[#1E293B]">Live Token & Consultation</h3>
                <p className="text-sm text-slate-500 mt-2 leading-relaxed">
                  Receive an instant digital queue token. Track real-time clinic queue status so you only arrive at the clinic when your turn is near.
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-slate-200/60 text-xs font-semibold text-[#0F766E]">
                Zero Waiting-Room Congestion
              </div>
            </div>

          </div>

        </div>
      </section>

      {/* ======================================
          For Doctors & Medical Practitioners
      ======================================= */}
      <section id="for-doctors" className="py-20 bg-gradient-to-br from-[#1E293B] via-[#0F172A] to-[#1E293B] text-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">

            <div>
              <div className="inline-flex items-center gap-2 rounded-full bg-teal-900/50 border border-teal-500/30 px-3.5 py-1 text-xs font-semibold text-teal-300 mb-6">
                <IconShieldCheck className="w-4 h-4 text-teal-400" />
                <span>HEALTHCARE PRACTITIONER PLATFORM</span>
              </div>

              <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight">
                Empowering Physicians & Clinics Across Peshawar
              </h2>

              <p className="mt-4 text-slate-300 text-sm sm:text-base leading-relaxed">
                Doctor Markaz gives doctors complete control over their clinic operations: automated queue pacing, verified patient referrals, and customizable weekly appointment schedules.
              </p>

              <div className="mt-8 space-y-4">
                <div className="flex items-start gap-3.5">
                  <div className="h-6 w-6 rounded-md bg-teal-500/20 text-teal-400 flex items-center justify-center shrink-0 mt-0.5">
                    ✓
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">Eliminate Waiting Room Crowds</h4>
                    <p className="text-xs text-slate-400 mt-0.5">Live queue management tracks patient check-ins and calls tokens in real-time.</p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5">
                  <div className="h-6 w-6 rounded-md bg-teal-500/20 text-teal-400 flex items-center justify-center shrink-0 mt-0.5">
                    ✓
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">Full Weekly Schedule Flexibility</h4>
                    <p className="text-xs text-slate-400 mt-0.5">Define consultation days, timings, off-days, and 30-minute slot increments.</p>
                  </div>
                </div>

                <div className="flex items-start gap-3.5">
                  <div className="h-6 w-6 rounded-md bg-teal-500/20 text-teal-400 flex items-center justify-center shrink-0 mt-0.5">
                    ✓
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white">Verified PMDC Credential Visibility</h4>
                    <p className="text-xs text-slate-400 mt-0.5">Showcase your clinical qualifications and hospital affiliations with patient trust.</p>
                  </div>
                </div>
              </div>

              <div className="mt-8 sm:mt-10 flex flex-col sm:flex-row gap-3 sm:gap-4 w-full">
                <Link
                  href="/login"
                  className="rounded-xl bg-[#0F766E] hover:bg-[#14B8A6] px-6 py-3.5 text-sm font-bold text-white shadow-lg shadow-teal-900/50 transition active:scale-95 text-center justify-center w-full sm:w-auto"
                >
                  Doctor Portal Login
                </Link>
                <Link
                  href="/doctor/register"
                  className="rounded-xl border border-slate-700 hover:border-slate-500 bg-slate-800/60 px-6 py-3.5 text-sm font-bold text-white transition text-center justify-center w-full sm:w-auto"
                >
                  Join as Medical Specialist
                </Link>
              </div>
            </div>

            {/* Practice Management Feature Preview */}
            <div className="rounded-3xl bg-slate-800/60 border border-slate-700/80 p-6 sm:p-8 backdrop-blur-xs">
              <div className="flex items-center justify-between border-b border-slate-700 pb-4 mb-6">
                <div>
                  <span className="text-xs font-bold text-teal-400 uppercase tracking-wider block">Clinical Workflow</span>
                  <span className="text-lg font-bold text-white">Live Consultation Workbench</span>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 text-xs font-semibold">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  Clinic Active
                </span>
              </div>

              <div className="space-y-4">
                <div className="rounded-2xl bg-slate-900/70 border border-slate-700/60 p-4 flex items-center justify-between">
                  <div>
                    <span className="text-xs text-slate-400">Current Calling Token</span>
                    <div className="text-2xl font-extrabold text-white">Token # 12</div>
                  </div>
                  <span className="px-3 py-1.5 rounded-lg bg-teal-500/20 text-teal-300 text-xs font-bold">
                    In Consultation
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-slate-900/50 border border-slate-700/50 p-3">
                    <span className="text-slate-400 block">Today’s Bookings</span>
                    <span className="text-lg font-bold text-white">24 Patients</span>
                  </div>
                  <div className="rounded-xl bg-slate-900/50 border border-slate-700/50 p-3">
                    <span className="text-slate-400 block">Avg. Wait Time</span>
                    <span className="text-lg font-bold text-white">12 Minutes</span>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-teal-950/40 border border-teal-800/40 text-xs text-teal-200">
                  ⚡ Designed in collaboration with practicing doctors to streamline clinic workflow and patient satisfaction across Peshawar.
                </div>
              </div>
            </div>

          </div>
        </div>
      </section>

      {/* ======================================
          Integrated Peshawar Healthcare Marketplace
      ======================================= */}
      <section className="py-14 bg-white border-t border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-[#0F766E]">
                Integrated Peshawar Care Ecosystem
              </span>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-[#1E293B] mt-1">
                Pharmacies, Diagnostic Labs &amp; Home Delivery
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-2xl">
                Connect your doctor&apos;s verified prescription to approved Peshawar pharmacies, diagnostic laboratories, and consent-based home delivery or sample collection.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-6 space-y-3">
              <h3 className="text-base font-extrabold text-slate-900">Pharmacy Marketplace</h3>
              <p className="text-xs text-slate-600">
                Compare medicine prices and stock across verified Peshawar pharmacies with home delivery or pickup.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link href="/pharmacies" className="rounded-xl bg-[#0F766E] px-3.5 py-2 text-xs font-bold text-white">
                  Browse Medicines
                </Link>
                <Link href="/pharmacy/register" className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700">
                  Register Pharmacy
                </Link>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-6 space-y-3">
              <h3 className="text-base font-extrabold text-slate-900">Laboratory Marketplace</h3>
              <p className="text-xs text-slate-600">
                Compare test fees across verified Peshawar diagnostic labs and schedule home sample collection.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link href="/laboratories" className="rounded-xl bg-[#0F766E] px-3.5 py-2 text-xs font-bold text-white">
                  Compare Lab Tests
                </Link>
                <Link href="/laboratory/register" className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700">
                  Register Laboratory
                </Link>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-[#F8FAFC] p-6 space-y-3">
              <h3 className="text-base font-extrabold text-slate-900">Delivery &amp; Sample Collection Partners</h3>
              <p className="text-xs text-slate-600">
                Join Doctor Markaz as a verified medicine delivery rider or home sample collection partner in Peshawar.
              </p>
              <div className="flex flex-wrap gap-2 pt-1">
                <Link href="/rider/register" className="rounded-xl bg-[#0F766E] px-3.5 py-2 text-xs font-bold text-white">
                  Register as Rider
                </Link>
                <Link href="/rider-dashboard" className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700">
                  Rider Dashboard
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ======================================
          Professional Healthcare Footer
      ======================================= */}
      <footer className="bg-[#0F172A] text-white border-t border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
          
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 sm:gap-10">

            {/* Column 1: Brand & Mission */}
            <div>
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-[#0F766E] flex items-center justify-center text-white">
                  <IconCrossMed className="w-5 h-5" />
                </div>
                <span className="text-xl font-bold tracking-tight">
                  Doctor <span className="text-[#14B8A6]">Markaz</span>
                </span>
              </div>

              <p className="mt-4 text-xs sm:text-sm text-slate-400 leading-relaxed">
                Peshawar’s online healthcare appointment network. Connecting patients with PMDC-verified doctors in Peshawar with transparent fees and real-time clinic queue management.
              </p>

              <div className="mt-4 flex items-center gap-2 text-xs text-emerald-400 font-semibold">
                <IconShieldCheck className="w-4 h-4" />
                <span>Accredited PMDC Doctors Registry</span>
              </div>
            </div>

            {/* Column 2: Quick Navigation */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-teal-400 mb-4">
                Patient Portal
              </h4>
              <ul className="space-y-2.5 text-xs sm:text-sm text-slate-400">
                <li>
                  <Link href="#doctors-section" className="hover:text-white transition">
                    Find Verified Doctors
                  </Link>
                </li>
                <li>
                  <Link href="#specializations-section" className="hover:text-white transition">
                    Browse Clinical Specialties
                  </Link>
                </li>
                <li>
                  <Link href="#how-it-works" className="hover:text-white transition">
                    How Appointments Work
                  </Link>
                </li>
                <li>
                  <Link href="/dashboard" className="hover:text-white transition">
                    Patient Appointment Dashboard
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 3: For Medical Practitioners */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-teal-400 mb-4">
                For Practitioners
              </h4>
              <ul className="space-y-2.5 text-xs sm:text-sm text-slate-400">
                <li>
                  <Link href="/doctor-dashboard" className="hover:text-white transition">
                    Doctor Practice Dashboard
                  </Link>
                </li>
                <li>
                  <Link href="/login" className="hover:text-white transition">
                    Practitioner Sign In
                  </Link>
                </li>
                <li>
                  <Link href="/doctor/register" className="hover:text-white transition">
                    Register Medical Practice
                  </Link>
                </li>
                <li>
                  <Link href="#for-doctors" className="hover:text-white transition">
                    Clinic Queue Solutions
                  </Link>
                </li>
              </ul>
            </div>

            {/* Column 4: Emergency Notice */}
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-rose-400 mb-4">
                Emergency Care Notice
              </h4>
              <div className="rounded-xl bg-slate-900 border border-slate-800 p-4 text-xs text-slate-400 space-y-3">
                <p>
                  Doctor Markaz facilitates scheduled outpatient clinic consultations only.
                </p>
                <p className="text-rose-300 font-semibold">
                  For acute medical emergencies, immediately contact emergency services or visit the nearest hospital:
                </p>
                <button
                  type="button"
                  onClick={() => setIsSosModalOpen(true)}
                  aria-label="Emergency SOS: Dial Rescue 1122 (Peshawar)"
                  aria-haspopup="dialog"
                  className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 border border-red-500/80 px-3.5 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-md shadow-red-950/40 transition active:scale-95 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  <IconSiren className="w-4 h-4 shrink-0" />
                  <span>Dial Rescue 1122 (Peshawar)</span>
                </button>
              </div>
            </div>

          </div>

          {/* Bottom Copyright, Legal Links & Jurisdiction */}
          <div className="mt-8 sm:mt-12 pt-6 sm:pt-8 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400 text-center sm:text-left">
            <p className="text-slate-500">
              © 2026 Doctor Markaz. Peshawar, Pakistan. All rights reserved.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-4">
              <Link href="/privacy" className="hover:text-white underline-offset-4 hover:underline transition">
                Privacy Policy
              </Link>
              <Link href="/terms" className="hover:text-white underline-offset-4 hover:underline transition">
                Terms &amp; Conditions
              </Link>
              <span className="hidden md:inline text-slate-600">•</span>
              <span className="text-slate-500">
                Peshawar Outpatient Registry • PMDC Verification
              </span>
            </div>
          </div>

        </div>
      </footer>

      {/* Shared Emergency SOS Confirmation Modal */}
      <EmergencySosModal
        isOpen={isSosModalOpen}
        onClose={() => setIsSosModalOpen(false)}
      />

    </main>
  );
}
