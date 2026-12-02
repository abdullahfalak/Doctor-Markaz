"use client";

import { useEffect, useRef } from "react";

export function IconPhoneCall({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z" />
    </svg>
  );
}

export function IconSiren({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 18v-5a5 5 0 0110 0v5M5 18h14a1 1 0 011 1v2H4v-2a1 1 0 011-1zM12 2v2m6.364 1.636l-1.414 1.414M5.636 5.636L7.05 7.05M21 12h-2M5 12H3" />
    </svg>
  );
}

type EmergencySosModalProps = {
  isOpen: boolean;
  onClose: () => void;
};

export function EmergencySosModal({ isOpen, onClose }: EmergencySosModalProps) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (isOpen) {
      previousActiveElementRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;

      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      cancelBtnRef.current?.focus();

      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          onCloseRef.current();
        }
      };
      document.addEventListener("keydown", handleKeyDown);

      return () => {
        document.body.style.overflow = previousOverflow;
        document.removeEventListener("keydown", handleKeyDown);
        previousActiveElementRef.current?.focus();
      };
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirmEmergencyCall = () => {
    onClose();
    window.location.href = "tel:1122";
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="sos-modal-title"
      aria-describedby="sos-modal-description"
    >
      <div
        className="w-full max-w-md rounded-2xl sm:rounded-3xl bg-white p-5 sm:p-6 shadow-2xl border border-red-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3.5 sm:gap-4">
          <div className="h-12 w-12 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
            <IconSiren className="w-6 h-6" />
          </div>

          <div className="min-w-0">
            <span className="inline-flex items-center rounded-full bg-red-50 border border-red-200 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-red-700">
              Emergency SOS
            </span>
            <h2
              id="sos-modal-title"
              className="mt-1.5 text-lg sm:text-xl font-extrabold text-[#1E293B] break-words"
            >
              Are you sure you want to call Rescue 1122?
            </h2>
            <p
              id="sos-modal-description"
              className="mt-1.5 text-xs sm:text-sm text-slate-600 leading-relaxed"
            >
              Confirming will open your device phone dialer to call emergency rescue services (1122).
            </p>
          </div>
        </div>

        <div className="mt-6 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto sm:px-6 min-h-[44px] whitespace-nowrap rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleConfirmEmergencyCall}
            className="w-full sm:flex-1 min-h-[44px] whitespace-nowrap inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 hover:bg-red-700 px-5 py-2.5 text-xs sm:text-sm font-extrabold text-white shadow-md shadow-red-600/20 transition active:scale-95 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2"
          >
            <IconPhoneCall className="w-4 h-4 shrink-0" />
            <span>Confirm &amp; Call 1122</span>
          </button>
        </div>
      </div>
    </div>
  );
}
