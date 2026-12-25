"use client";

import {
  getNotificationLiveAttributes,
  type AccessibleNoticeItem,
  type NotificationVariant,
} from "@/lib/notifications";

const VARIANT_CONFIG: Record<
  NotificationVariant,
  {
    badge: string;
    containerClass: string;
    iconClass: string;
    badgeClass: string;
    dismissClass: string;
  }
> = {
  success: {
    badge: "Success",
    containerClass: "border-emerald-200 bg-emerald-50 text-emerald-950",
    iconClass: "bg-emerald-100 text-emerald-700",
    badgeClass: "text-emerald-800",
    dismissClass: "text-emerald-700 hover:bg-emerald-100 focus-visible:ring-emerald-600",
  },
  error: {
    badge: "Error",
    containerClass: "border-rose-200 bg-rose-50 text-rose-950",
    iconClass: "bg-rose-100 text-rose-700",
    badgeClass: "text-rose-800",
    dismissClass: "text-rose-700 hover:bg-rose-100 focus-visible:ring-rose-600",
  },
  warning: {
    badge: "Warning",
    containerClass: "border-amber-200 bg-amber-50 text-amber-950",
    iconClass: "bg-amber-100 text-amber-800",
    badgeClass: "text-amber-900",
    dismissClass: "text-amber-800 hover:bg-amber-100 focus-visible:ring-amber-600",
  },
  info: {
    badge: "Info",
    containerClass: "border-sky-200 bg-sky-50 text-sky-950",
    iconClass: "bg-sky-100 text-sky-700",
    badgeClass: "text-sky-800",
    dismissClass: "text-sky-700 hover:bg-sky-100 focus-visible:ring-sky-600",
  },
};

function VariantIcon({ variant }: { variant: NotificationVariant }) {
  if (variant === "success") {
    return (
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
      </svg>
    );
  }
  if (variant === "error") {
    return (
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m0 3.75h.008v.008H12V16.5zm9.303-3.376c.866 1.5-.217 3.374-1.948 3.374H4.645c-1.73 0-2.813-1.874-1.948-3.374l7.355-12.75c.866-1.5 3.03-1.5 3.896 0l7.355 12.75z" />
      </svg>
    );
  }
  if (variant === "warning") {
    return (
      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9.303 3.376a12 12 0 11-18.606 0 12 12 0 0118.606 0zM12 15.75h.008v.008H12v-.008z" />
      </svg>
    );
  }
  return (
    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
    </svg>
  );
}

export function AccessibleNotificationRegion({
  notices,
  onDismiss,
}: {
  notices: AccessibleNoticeItem[];
  onDismiss: (id: string) => void;
}) {
  if (notices.length === 0) return null;

  return (
    <section
      aria-label="Notifications"
      className="fixed top-4 right-4 z-[60] flex w-full max-w-md flex-col gap-2.5 px-4 sm:px-0 pointer-events-none"
    >
      {notices.map((notice) => {
        const cfg = VARIANT_CONFIG[notice.variant];
        const liveAttrs = getNotificationLiveAttributes(notice.variant);

        return (
          <div
            key={notice.id}
            {...liveAttrs}
            className={`pointer-events-auto flex items-start gap-3 rounded-2xl border p-3.5 shadow-lg ${cfg.containerClass}`}
          >
            <span
              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl ${cfg.iconClass}`}
              aria-hidden="true"
            >
              <VariantIcon variant={notice.variant} />
            </span>

            <div className="min-w-0 flex-1">
              <p className={`text-[11px] font-extrabold uppercase tracking-wider ${cfg.badgeClass}`}>
                {notice.title || cfg.badge}
              </p>
              <p className="mt-0.5 text-xs sm:text-sm font-medium leading-snug break-words">
                {notice.message}
              </p>
            </div>

            <button
              type="button"
              onClick={() => onDismiss(notice.id)}
              aria-label={`Dismiss ${cfg.badge} notification: ${notice.title || notice.message}`}
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-base font-bold transition cursor-pointer focus:outline-none focus-visible:ring-2 ${cfg.dismissClass}`}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        );
      })}
    </section>
  );
}
