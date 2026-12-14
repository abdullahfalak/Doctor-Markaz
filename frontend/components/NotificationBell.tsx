"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type NotificationItem = {
  id: number;
  user_id: number;
  type: string;
  title: string;
  message: string;
  appointment_id: number | null;
  is_read: boolean;
  created_at: string;
};

type NotificationBellProps = {
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  error: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onRefresh: () => void | Promise<void>;
  onLoadMore?: () => void | Promise<void>;
  onMarkRead: (id: number) => Promise<{ success: boolean; message?: string }>;
  onMarkAllRead: () => Promise<{ success: boolean; message?: string }>;
  onNotificationClick?: (item: NotificationItem) => void | Promise<void>;
};

function IconBell({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0118 9.75v-.7V9A6 6 0 006 9v.75a8.967 8.967 0 01-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0" />
    </svg>
  );
}

function IconCheck({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
    </svg>
  );
}

function IconClose({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function getTypeStyle(type: string): { label: string; pillClass: string; dotClass: string } {
  switch (type) {
    case "appointment_confirmed":
      return {
        label: "Confirmed",
        pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
        dotClass: "bg-emerald-500",
      };
    case "appointment_cancelled":
      return {
        label: "Cancelled",
        pillClass: "bg-rose-50 text-rose-700 border-rose-200",
        dotClass: "bg-rose-500",
      };
    case "appointment_rescheduled":
      return {
        label: "Rescheduled",
        pillClass: "bg-amber-50 text-amber-800 border-amber-200",
        dotClass: "bg-amber-500",
      };
    case "appointment_booked":
      return {
        label: "New Booking",
        pillClass: "bg-teal-50 text-[#0F766E] border-teal-200",
        dotClass: "bg-[#0F766E]",
      };
    case "queue_called":
      return {
        label: "Your Turn Now",
        pillClass: "bg-purple-50 text-purple-800 border-purple-200",
        dotClass: "bg-purple-600",
      };
    case "queue_turn_approaching":
      return {
        label: "Turn Approaching",
        pillClass: "bg-amber-50 text-amber-800 border-amber-200",
        dotClass: "bg-amber-500",
      };
    case "video_call_started":
      return {
        label: "Video Started",
        pillClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
        dotClass: "bg-indigo-600",
      };
    case "reminder_1h":
      return {
        label: "1h Reminder",
        pillClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
        dotClass: "bg-indigo-600",
      };
    case "reminder_24h":
      return {
        label: "24h Reminder",
        pillClass: "bg-sky-50 text-sky-700 border-sky-200",
        dotClass: "bg-sky-600",
      };
    case "doctor_verification_submitted":
      return {
        label: "Verification",
        pillClass: "bg-amber-50 text-amber-800 border-amber-200",
        dotClass: "bg-amber-500",
      };
    case "doctor_verification_under_review":
      return {
        label: "Under Review",
        pillClass: "bg-sky-50 text-sky-700 border-sky-200",
        dotClass: "bg-sky-600",
      };
    case "doctor_verification_approved":
      return {
        label: "PMDC Approved",
        pillClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
        dotClass: "bg-emerald-600",
      };
    case "doctor_verification_rejected":
    case "doctor_verification_suspended":
      return {
        label: "Verification Alert",
        pillClass: "bg-rose-50 text-rose-700 border-rose-200",
        dotClass: "bg-rose-600",
      };
    case "pmdc_expiring":
      return {
        label: "PMDC Expiring",
        pillClass: "bg-amber-50 text-amber-800 border-amber-200",
        dotClass: "bg-amber-600",
      };
    case "pmdc_expired":
      return {
        label: "PMDC Expired",
        pillClass: "bg-rose-50 text-rose-700 border-rose-200",
        dotClass: "bg-rose-600",
      };
    default:
      return {
        label: "Update",
        pillClass: "bg-slate-100 text-slate-700 border-slate-200",
        dotClass: "bg-slate-500",
      };
  }
}

function formatPktTimestamp(isoString: string): string {
  if (!isoString) return "";
  try {
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return "";
    return dt.toLocaleString("en-PK", {
      timeZone: "Asia/Karachi",
      day: "2-digit",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }) + " PKT";
  } catch {
    return "";
  }
}

export function NotificationBell({
  notifications,
  unreadCount,
  loading,
  error,
  hasMore = false,
  loadingMore = false,
  onRefresh,
  onLoadMore,
  onMarkRead,
  onMarkAllRead,
  onNotificationClick,
}: NotificationBellProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [markingId, setMarkingId] = useState<number | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    if (!actionSuccess) return;
    const t = setTimeout(() => setActionSuccess(""), 3000);
    return () => clearTimeout(t);
  }, [actionSuccess]);

  const filtered = filter === "unread" ? notifications.filter((n) => !n.is_read) : notifications;

  const handleToggle = () => {
    const next = !isOpen;
    setIsOpen(next);
    setActionError("");
    if (next) {
      onRefresh();
    }
  };

  const handleSingleRead = async (id: number) => {
    setActionError("");
    setActionSuccess("");
    setMarkingId(id);
    const res = await onMarkRead(id);
    setMarkingId(null);
    if (res.success) {
      setActionSuccess("Notification marked as read.");
    } else {
      setActionError(res.message || "Could not mark notification as read.");
    }
  };

  const handleCardActivate = async (item: NotificationItem) => {
    if (!onNotificationClick) return;
    if (!item.is_read) {
      void onMarkRead(item.id);
    }
    setIsOpen(false);
    await onNotificationClick(item);
  };

  const handleAllRead = async () => {
    setActionError("");
    setActionSuccess("");
    setMarkingAll(true);
    const res = await onMarkAllRead();
    setMarkingAll(false);
    if (res.success) {
      setActionSuccess("All notifications marked as read.");
    } else {
      setActionError(res.message || "Could not mark all notifications as read.");
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className="relative inline-flex items-center justify-center min-h-[40px] min-w-[40px] sm:min-h-[42px] sm:min-w-[42px] rounded-xl border border-slate-200 bg-white text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] transition shadow-2xs cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]"
      >
        <IconBell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span
            data-testid="unread-notification-badge"
            className="absolute -top-1.5 -right-1.5 min-w-[20px] h-[20px] px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white shadow-xs"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {isOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-xs"
            onClick={() => setIsOpen(false)}
            role="dialog"
            aria-modal="true"
            aria-labelledby="notification-center-title"
          >
            <aside
              className="w-full max-w-md bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="px-4 sm:px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-gradient-to-r from-[#0F766E] to-[#115E59] text-white">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="h-9 w-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                    <IconBell className="w-5 h-5 text-white" />
                  </div>
                  <div className="min-w-0">
                    <h2 id="notification-center-title" className="text-base font-extrabold tracking-tight truncate">
                      Notification Center
                    </h2>
                    <p className="text-[11px] text-teal-100 font-medium">
                      {unreadCount} unread {unreadCount === 1 ? "notification" : "notifications"}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    triggerRef.current?.focus();
                  }}
                  aria-label="Close Notification Center"
                  className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition cursor-pointer min-h-[40px] min-w-[40px] flex items-center justify-center"
                >
                  <IconClose className="w-5 h-5" />
                </button>
              </div>

              {/* Filter & Mark All Bar */}
              <div className="px-4 sm:px-5 py-3 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl bg-slate-200/70 p-1">
                  <button
                    type="button"
                    onClick={() => setFilter("all")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      filter === "all" ? "bg-white text-[#0F766E] shadow-2xs" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    All ({notifications.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilter("unread")}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      filter === "unread" ? "bg-white text-[#0F766E] shadow-2xs" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Unread ({unreadCount})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleAllRead}
                  disabled={unreadCount === 0 || markingAll}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200 bg-white hover:bg-teal-50 px-3 py-1.5 text-xs font-bold text-[#0F766E] transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed min-h-[36px]"
                >
                  <IconCheck className="w-3.5 h-3.5" />
                  <span>{markingAll ? "Updating..." : "Mark all read"}</span>
                </button>
              </div>

              {/* Feedback Alerts */}
              {(error || actionError) && (
                <div className="mx-4 sm:mx-5 mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700 flex items-center justify-between gap-2">
                  <span>{actionError || error}</span>
                  <button
                    type="button"
                    onClick={() => onRefresh()}
                    className="underline font-bold shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                </div>
              )}

              {actionSuccess && (
                <div className="mx-4 sm:mx-5 mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                  ✓ {actionSuccess}
                </div>
              )}

              {/* List Body */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
                {loading && notifications.length === 0 ? (
                  <div className="space-y-3">
                    {[1, 2, 3].map((s) => (
                      <div key={s} className="rounded-2xl border border-slate-200/70 p-4 animate-pulse space-y-2">
                        <div className="h-4 w-1/3 bg-slate-200 rounded" />
                        <div className="h-3 w-full bg-slate-100 rounded" />
                        <div className="h-3 w-2/3 bg-slate-100 rounded" />
                      </div>
                    ))}
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-8 text-center my-6">
                    <div className="h-12 w-12 mx-auto rounded-2xl bg-teal-50 text-[#0F766E] flex items-center justify-center mb-3">
                      <IconBell className="w-6 h-6" />
                    </div>
                    <h3 className="text-sm font-bold text-[#1E293B]">
                      {filter === "unread" ? "No unread notifications" : "No notifications yet"}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                      {filter === "unread"
                        ? "You are all caught up! Switch to All to review past updates."
                        : "Appointment confirmations, cancellations, reschedules, and reminders will appear here."}
                    </p>
                  </div>
                ) : (
                  filtered.map((item) => {
                    const style = getTypeStyle(item.type);
                    const isNavigable = Boolean(
                      onNotificationClick &&
                        (item.appointment_id ||
                          item.type.startsWith("doctor_verification") ||
                          item.type.startsWith("pmdc_") ||
                          item.type.startsWith("queue_"))
                    );
                    return (
                      <div
                        key={item.id}
                        role={isNavigable ? "button" : undefined}
                        tabIndex={isNavigable ? 0 : undefined}
                        onClick={isNavigable ? () => void handleCardActivate(item) : undefined}
                        onKeyDown={
                          isNavigable
                            ? (e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  void handleCardActivate(item);
                                }
                              }
                            : undefined
                        }
                        className={`rounded-2xl border p-4 transition ${
                          item.is_read
                            ? "border-slate-200/80 bg-white"
                            : "border-teal-200 bg-teal-50/45 shadow-2xs"
                        } ${isNavigable ? "cursor-pointer hover:border-[#0F766E] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0F766E]" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold ${style.pillClass}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${style.dotClass}`} />
                              {style.label}
                            </span>
                            {!item.is_read && (
                              <span className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-extrabold text-red-700">
                                Unread
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] font-medium text-slate-400 shrink-0">
                            {formatPktTimestamp(item.created_at)}
                          </span>
                        </div>

                        <h4 className="mt-2 text-sm font-bold text-[#1E293B] break-words">
                          {item.title}
                        </h4>
                        <p className="mt-1 text-xs text-slate-600 leading-relaxed break-words">
                          {item.message}
                        </p>

                        {(!item.is_read || isNavigable) && (
                          <div className="mt-3 pt-2.5 border-t border-teal-100/80 flex items-center justify-between gap-2">
                            {isNavigable ? (
                              <span className="text-[11px] font-bold text-[#0F766E]">
                                View details →
                              </span>
                            ) : (
                              <span />
                            )}
                            {!item.is_read && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleSingleRead(item.id);
                                }}
                                disabled={markingId === item.id}
                                className="inline-flex items-center gap-1 rounded-lg bg-[#0F766E] hover:bg-[#115E59] text-white px-3 py-1.5 text-[11px] font-bold transition cursor-pointer disabled:opacity-50 min-h-[34px]"
                              >
                                <IconCheck className="w-3.5 h-3.5" />
                                <span>{markingId === item.id ? "Marking..." : "Mark as read"}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}

                {hasMore && onLoadMore && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => void onLoadMore()}
                      disabled={loadingMore}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 transition cursor-pointer disabled:opacity-50"
                    >
                      {loadingMore ? "Loading older notifications..." : "Load older notifications"}
                    </button>
                  </div>
                )}
              </div>
            </aside>
          </div>,
          document.body
        )}
    </>
  );
}
