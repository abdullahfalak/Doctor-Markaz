"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

function getDashboardRouteForRole(role: string | undefined): string {
  const normalized = String(role || "").toLowerCase();
  if (normalized === "admin") return "/admin-dashboard";
  if (normalized === "doctor") return "/doctor-dashboard";
  if (normalized === "pharmacy") return "/pharmacy-dashboard";
  if (normalized === "laboratory") return "/laboratory-dashboard";
  if (normalized === "rider") return "/rider-dashboard";
  return "/dashboard";
}

function readStoredUser(): { name?: string; role?: string } | null {
  if (typeof window === "undefined") return null;
  const token = localStorage.getItem("doctorMarkazToken");
  const raw = localStorage.getItem("doctorMarkazUser");
  if (!token || !raw) return null;
  try {
    return JSON.parse(raw) as { name?: string; role?: string };
  } catch {
    return null;
  }
}

export function MarketplaceNavbar() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<{ name?: string; role?: string } | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    void Promise.resolve().then(() => setUser(readStoredUser()));
  }, []);

  const handleLogout = () => {
    localStorage.removeItem("doctorMarkazToken");
    localStorage.removeItem("doctorMarkazUser");
    setUser(null);
    router.push("/login");
    router.refresh();
  };

  const isRider = String(user?.role || "").toLowerCase() === "rider";
  const navItems = [
    { href: "/", label: "Find Doctors" },
    { href: "/pharmacies", label: "Pharmacies" },
    { href: "/laboratories", label: "Laboratories" },
    { href: isRider ? "/rider-dashboard" : "/rider/register", label: "Delivery Partner" },
  ];

  const dashboardHref = getDashboardRouteForRole(user?.role);

  return (
    <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 sm:h-20 gap-2 sm:gap-3">
          <Link href="/" className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 sm:flex-initial group">
            <div className="h-9 w-9 sm:h-10 sm:w-10 shrink-0 rounded-xl bg-gradient-to-tr from-[#0F766E] to-[#14B8A6] flex items-center justify-center text-white shadow-sm group-hover:scale-105 transition-transform">
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M10.5 3.75a1.5 1.5 0 013 0v4.5h4.5a1.5 1.5 0 010 3h-4.5v4.5a1.5 1.5 0 01-3 0v-4.5h-4.5a1.5 1.5 0 010-3h4.5v-4.5z" />
              </svg>
            </div>
            <div className="min-w-0">
              <span className="text-base sm:text-xl font-extrabold text-[#1E293B] tracking-tight block leading-none whitespace-nowrap truncate">
                Doctor <span className="text-[#0F766E]">Markaz</span>
              </span>
              <span className="hidden min-[360px]:block text-[9px] sm:text-[10px] font-semibold text-slate-400 uppercase tracking-widest mt-0.5 truncate">
                Peshawar Healthcare Network
              </span>
            </div>
          </Link>

          <nav className="hidden lg:flex items-center gap-6" aria-label="Marketplace navigation">
            {navItems.map((item) => {
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`text-sm font-semibold transition-colors ${
                    active ? "text-[#0F766E]" : "text-slate-600 hover:text-[#0F766E]"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="shrink-0 flex items-center gap-1.5 sm:gap-3">
            {user ? (
              <>
                <Link
                  href={dashboardHref}
                  className="hidden sm:inline-flex items-center gap-2 rounded-xl bg-teal-50 border border-teal-200/80 px-3.5 py-2 text-xs sm:text-sm font-bold text-[#0F766E] hover:bg-teal-100 transition"
                >
                  <span>My Dashboard</span>
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="hidden sm:inline-flex rounded-xl border border-rose-200 bg-white hover:bg-rose-50 px-3.5 py-2 text-xs sm:text-sm font-semibold text-rose-600 transition cursor-pointer"
                >
                  Logout
                </button>
              </>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center justify-center whitespace-nowrap shrink-0 rounded-xl bg-[#0F766E] hover:bg-[#115E59] px-3 sm:px-4 py-2 text-xs sm:text-sm font-bold text-white shadow-xs transition"
              >
                Sign In
              </Link>
            )}

            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-expanded={mobileOpen}
              aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
              className="lg:hidden inline-flex items-center justify-center p-2 rounded-xl text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              {mobileOpen ? (
                <svg className="w-6 h-6 text-[#0F766E]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              ) : (
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>

      {mobileOpen && (
        <div className="lg:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-2">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className="block rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-teal-50 hover:text-[#0F766E]"
            >
              {item.label}
            </Link>
          ))}
          {user && (
            <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
              <Link
                href={dashboardHref}
                onClick={() => setMobileOpen(false)}
                className="flex-1 text-center rounded-xl bg-[#0F766E] px-4 py-2.5 text-xs font-bold text-white"
              >
                My Dashboard
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-xl border border-rose-200 px-4 py-2.5 text-xs font-bold text-rose-600 cursor-pointer"
              >
                Logout
              </button>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
