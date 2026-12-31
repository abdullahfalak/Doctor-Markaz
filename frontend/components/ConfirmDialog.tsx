"use client";

import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useModalAccessibility } from "@/lib/useModalAccessibility";

export type ConfirmDialogVariant = "default" | "destructive" | "warning";

export type ConfirmDialogProps = {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  loadingLabel?: string;
  variant?: ConfirmDialogVariant;
  loading?: boolean;
  error?: string;
  initialFocus?: "cancel" | "confirm";
  children?: ReactNode;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
};

export function ConfirmDialog({
  isOpen,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  loadingLabel = "Processing...",
  variant = "default",
  loading = false,
  error = "",
  initialFocus,
  children,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [internalSubmitting, setInternalSubmitting] = useState(false);
  const inFlightRef = useRef(false);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const confirmButtonRef = useRef<HTMLButtonElement | null>(null);

  const isBusy = Boolean(loading || (isOpen && internalSubmitting));

  useEffect(() => {
    if (!isOpen) {
      inFlightRef.current = false;
    }
  }, [isOpen]);

  const handleSafeCancel = useCallback(() => {
    if (isBusy || inFlightRef.current) return;
    onCancel();
  }, [isBusy, onCancel]);

  const handleConfirmClick = useCallback(async () => {
    if (isBusy || inFlightRef.current) return;
    inFlightRef.current = true;
    setInternalSubmitting(true);
    try {
      await onConfirm();
    } finally {
      inFlightRef.current = false;
      setInternalSubmitting(false);
    }
  }, [isBusy, onConfirm]);

  // Default to focusing Cancel for destructive or warning confirmations to prevent accidental submission
  const resolvedInitialFocus =
    initialFocus ?? (variant === "destructive" || variant === "warning" ? "cancel" : "cancel");

  const { dialogRef, titleId, descriptionId } = useModalAccessibility({
    isOpen,
    onClose: handleSafeCancel,
    disabled: isBusy,
    initialFocusRef: resolvedInitialFocus === "confirm" ? confirmButtonRef : cancelButtonRef,
  });

  if (!isOpen) return null;

  const badgeText =
    variant === "destructive"
      ? "Permanent Action"
      : variant === "warning"
      ? "Confirmation Required"
      : "Confirm Action";

  const badgeClass =
    variant === "destructive"
      ? "bg-rose-50 border-rose-200 text-rose-800"
      : variant === "warning"
      ? "bg-amber-50 border-amber-200 text-amber-800"
      : "bg-teal-50 border-teal-200 text-[#0F766E]";

  const confirmButtonClass =
    variant === "destructive"
      ? "bg-rose-600 hover:bg-rose-700 focus-visible:ring-rose-600"
      : variant === "warning"
      ? "bg-amber-600 hover:bg-amber-700 focus-visible:ring-amber-600"
      : "bg-[#0F766E] hover:bg-[#115E59] focus-visible:ring-[#0F766E]";

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleSafeCancel();
      }}
      className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl sm:rounded-3xl bg-white p-5 sm:p-6 shadow-2xl border border-slate-200"
      >
        <div className="space-y-2">
          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${badgeClass}`}
          >
            {badgeText}
          </span>
          <h2 id={titleId} className="text-lg sm:text-xl font-extrabold text-[#1E293B] break-words">
            {title}
          </h2>
          <p id={descriptionId} className="text-xs sm:text-sm text-slate-600 leading-relaxed break-words">
            {message}
          </p>
        </div>

        {children && <div className="mt-3">{children}</div>}

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 break-words"
          >
            {error}
          </div>
        )}

        <div className="mt-6 flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={handleSafeCancel}
            disabled={isBusy}
            className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-2 text-xs sm:text-sm font-bold text-slate-700 transition cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmButtonRef}
            type="button"
            onClick={() => void handleConfirmClick()}
            disabled={isBusy}
            className={`w-full sm:w-auto min-h-[42px] rounded-xl px-5 py-2 text-xs sm:text-sm font-bold text-white shadow-sm transition cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${confirmButtonClass}`}
          >
            {isBusy ? loadingLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
