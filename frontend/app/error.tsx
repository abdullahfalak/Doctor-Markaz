"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Log only a safe non-sensitive digest marker without printing tokens, user data, or stacks.
    console.error("Doctor Markaz route error boundary triggered.", error?.digest || "no-digest");
  }, [error]);

  return (
    <main className="min-h-screen bg-[#F8FAFC] text-[#1E293B] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm text-center space-y-5">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 border border-rose-200">
          <svg
            className="w-6 h-6"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"
            />
          </svg>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-wider text-[#0F766E]">
            Doctor Markaz • Peshawar
          </p>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
            Something went wrong
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            We encountered an unexpected issue while loading this page. Your account and appointment data were not modified. Please try again.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="min-h-[44px] rounded-xl bg-[#0F766E] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#115E59] transition cursor-pointer"
          >
            Try Again
          </button>
          <Link
            href="/"
            className="min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition"
          >
            Back to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
