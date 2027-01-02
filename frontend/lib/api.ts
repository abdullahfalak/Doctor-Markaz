/**
 * Shared API utility for Doctor Markaz frontend.
 * All API calls go through this file — no hardcoded URLs elsewhere.
 */

const rawApiUrl = process.env.NEXT_PUBLIC_API_URL || "https://doctor-markaz.vercel.app";
export const API_URL = rawApiUrl.replace(/\/+$/, "");

/**
 * Build a full image URL from a relative server path, CDN URL, or preview URI.
 * Returns null if no image is stored, or if a local /uploads/ path is referenced in a remote production deployment.
 */
export function getImageUrl(profileImage: string | null | undefined): string | null {
  if (!profileImage || typeof profileImage !== "string" || profileImage.trim() === "") {
    return null;
  }

  const trimmed = profileImage.trim();

  // Preserve data URLs and blob URLs (used for client-side upload previews)
  if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return trimmed;
  }

  // Preserve valid absolute HTTP/HTTPS URLs (e.g. Cloudinary or external CDNs)
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }

  // Handle local disk uploads paths
  if (trimmed.startsWith("/uploads/") || trimmed.startsWith("uploads/")) {
    // If the frontend connects to a remote backend (production), local disk uploads are not served
    const isRemoteBackend =
      Boolean(API_URL) &&
      !API_URL.includes("localhost") &&
      !API_URL.includes("127.0.0.1");

    if (isRemoteBackend) {
      return null;
    }

    const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    return `${API_URL || ""}${cleanPath}`;
  }

  const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${API_URL || ""}${cleanPath}`;
}

/**
 * Parse a YYYY-MM-DD date string safely without UTC offset shifting.
 * Using new Date("2026-01-15") can shift to Jan 14 in Pakistan timezone.
 */
export function parseLocalDate(dateString: string): Date {
  const clean = dateString.split("T")[0];
  const [year, month, day] = clean.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/**
 * Format a date string (YYYY-MM-DD or ISO) for display.
 * Safe against timezone shifts.
 */
export function formatDate(dateString: string): string {
  if (!dateString) return "N/A";
  try {
    const date = parseLocalDate(dateString);
    return date.toLocaleDateString("en-PK", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return dateString;
  }
}

/**
 * Format a time string (HH:MM:SS or HH:MM) to 12-hour display.
 */
export function formatTime(timeString: string): string {
  if (!timeString) return "N/A";
  const parts = timeString.split(":");
  if (parts.length < 2) return timeString;

  let hour = Number(parts[0]);
  const minute = parts[1];

  if (Number.isNaN(hour)) return timeString;

  const period = hour >= 12 ? "PM" : "AM";
  hour = hour % 12;
  if (hour === 0) hour = 12;

  return `${hour}:${minute} ${period}`;
}

/**
 * Get today's date as YYYY-MM-DD string in Pakistan Standard Time (Asia/Karachi).
 * Avoids UTC date shifts from toISOString().split("T")[0].
 */
export function getTodayString(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Get current HH:MM time in Pakistan Standard Time (Asia/Karachi).
 */
export function getCurrentPktHHMM(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = parts.find((p) => p.type === "hour")?.value || "00";
  const minute = parts.find((p) => p.type === "minute")?.value || "00";
  return `${hour === "24" ? "00" : hour}:${minute}`;
}

/**
 * Validate YYYY-MM-DD string as a real calendar date that is today or in the future (PKT).
 */
export function isValidFutureOrTodayPktDate(dateStr: string | null | undefined): boolean {
  if (!dateStr || typeof dateStr !== "string") return false;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const isReal =
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day;
  if (!isReal) return false;
  return trimmed >= getTodayString();
}

/**
 * Get weekday index (0 = Sunday .. 6 = Saturday) from a valid YYYY-MM-DD date string
 * using UTC calendar arithmetic so client timezone cannot shift the day.
 */
export function getCalendarDayOfWeek(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return utc.getUTCDay();
}

/**
 * Format an ISO timestamp string into PKT (Asia/Karachi) 12-hour clock time.
 */
export function formatPktTimestampTime(timestamp: string | null | undefined): string {
  if (!timestamp) return "N/A";
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    const rawTime = timestamp.includes("T") ? timestamp.split("T")[1]?.slice(0, 5) : "";
    return rawTime ? formatTime(rawTime) : "N/A";
  }
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Karachi",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(parsed);
  } catch {
    return formatTime(timestamp.split("T")[1]?.slice(0, 5) || "");
  }
}

/**
 * Appointment status color classes for Tailwind.
 */
export function getStatusClass(status: string): string {
  switch (status?.toLowerCase()) {
    case "confirmed":
      return "bg-green-100 text-green-700";
    case "cancelled":
      return "bg-red-100 text-red-700";
    case "completed":
      return "bg-blue-100 text-blue-700";
    default:
      return "bg-yellow-100 text-yellow-700";
  }
}

/**
 * Appointment status human-readable message.
 */
export function getStatusMessage(status: string): string {
  switch (status?.toLowerCase()) {
    case "confirmed":
      return "Your appointment has been confirmed by the doctor.";
    case "cancelled":
      return "Your appointment has been cancelled.";
    case "completed":
      return "Your appointment has been completed.";
    default:
      return "Your appointment is waiting for doctor confirmation.";
  }
}

/**
 * Render a 1–5 star rating as filled/empty star characters.
 * e.g. renderStars(4) → "★★★★☆"
 */
export function renderStars(rating: number): string {
  const clamped = Math.max(1, Math.min(5, Math.round(rating)));
  return "★".repeat(clamped) + "☆".repeat(5 - clamped);
}

/**
 * Queue status badge styling for Tailwind.
 */
export function getQueueStatusBadge(queueStatus: string | null | undefined): {
  label: string;
  badgeClass: string;
} {
  switch (queueStatus?.toLowerCase()) {
    case "in_consultation":
      return {
        label: "In Consultation",
        badgeClass: "bg-purple-100 text-purple-800 border-purple-200",
      };
    case "waiting":
      return {
        label: "Waiting (Checked In)",
        badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
      };
    case "completed":
      return {
        label: "Completed",
        badgeClass: "bg-blue-100 text-blue-800 border-blue-200",
      };
    case "skipped":
      return {
        label: "Skipped / No-show",
        badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
      };
    case "cancelled":
      return {
        label: "Cancelled",
        badgeClass: "bg-red-100 text-red-800 border-red-200",
      };
    case "booked":
    default:
      return {
        label: "Booked (Not Arrived)",
        badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
      };
  }
}

export function formatCurrencyPkr(amount: number | string | null | undefined): string {
  const numeric = Number(amount ?? 0);
  if (!Number.isFinite(numeric) || numeric < 0) {
    return "Rs. 0";
  }
  const hasCents = Math.abs(numeric - Math.round(numeric)) > 0.001;
  return `Rs. ${numeric.toLocaleString("en-PK", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })}`;
}

export function formatPaymentMethodLabel(method: string | null | undefined): string {
  switch (String(method || "cash").toLowerCase()) {
    case "cash":
      return "Cash at Clinic";
    case "online":
      return "Online Payment";
    case "easypaisa":
      return "Easypaisa";
    case "jazzcash":
      return "JazzCash";
    case "bank_transfer":
      return "Bank Transfer";
    default:
      return String(method || "Cash at Clinic");
  }
}

export function getPaymentStatusBadge(status: string | null | undefined): {
  label: string;
  badgeClass: string;
} {
  switch (String(status || "pending").toLowerCase()) {
    case "paid":
      return {
        label: "Paid",
        badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
      };
    case "submitted":
      return {
        label: "Submitted",
        badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
      };
    case "failed":
      return {
        label: "Failed",
        badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
      };
    case "refunded":
      return {
        label: "Refunded",
        badgeClass: "bg-purple-100 text-purple-800 border-purple-200",
      };
    case "cancelled":
    case "rejected":
      return {
        label: status === "rejected" ? "Rejected" : "Cancelled",
        badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
      };
    case "pending":
    default:
      return {
        label: "Pending",
        badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
      };
  }
}

const SAFE_REDIRECT_SENTINEL = "https://doctor-markaz.invalid";

/**
 * Validate post-login redirect targets so only safe, internal relative application
 * paths are permitted. Blocks external URLs, protocol-relative URLs (`//...`),
 * dangerous schemes, backslashes, control characters, malformed percent-encoding,
 * and login-loop destinations without double-decoding.
 */
export function sanitizeInternalRedirect(
  rawRedirect: string | null | undefined,
  fallback = "/dashboard"
): string {
  if (typeof rawRedirect !== "string") {
    return fallback;
  }

  const trimmed = rawRedirect.trim();
  if (!trimmed) {
    return fallback;
  }

  // Reject ASCII control characters (CR, LF, tabs, NUL, etc.) and backslashes
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return fallback;
  }

  // Must start with a single forward slash (reject `//`, `http://`, `javascript:`, `data:`, etc.)
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return fallback;
  }

  // Guard against malformed percent-encoding (without overwriting `trimmed` / double-decoding)
  try {
    decodeURIComponent(trimmed);
  } catch {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, SAFE_REDIRECT_SENTINEL);
    if (parsed.origin !== SAFE_REDIRECT_SENTINEL) {
      return fallback;
    }
    if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
      return fallback;
    }
    if (parsed.pathname === "/login" || parsed.pathname.startsWith("/login/")) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function mergePaginatedById<T extends Record<string, unknown>>(
  existing: T[],
  incoming: T[],
  idKey: keyof T = "id"
): T[] {
  const seen = new Set<unknown>();
  const merged: T[] = [];
  for (const item of existing) {
    const key = item?.[idKey];
    if (key !== undefined && key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    merged.push(item);
  }
  for (const item of incoming) {
    const key = item?.[idKey];
    if (key !== undefined && key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    merged.push(item);
  }
  return merged;
}

export function resolveHasMore(
  payload: { has_more?: unknown; total?: unknown } | null | undefined,
  loadedCount: number
): boolean {
  if (typeof payload?.has_more === "boolean") {
    return payload.has_more;
  }
  const total = Number(payload?.total);
  return Number.isFinite(total) && total > loadedCount;
}

/**
 * Format a doctor's display name with a single normalized "Dr. " prefix
 * without mutating the stored name value.
 */
export function formatDoctorDisplayName(
  name: string | null | undefined,
  fallback = "Doctor"
): string {
  const trimmed = String(name || "").trim();
  if (!trimmed) return fallback;
  const stripped = trimmed.replace(/^(?:dr(?:\.\s*|\s+|$))+/i, "").trim();
  if (!stripped) return fallback;
  return `Dr. ${stripped}`;
}

/**
 * Format a Peshawar locality without repeating ", Peshawar" when the area is already Peshawar.
 */
export function formatPeshawarLocality(area: string | null | undefined): string {
  const clean = String(area || "").trim();
  if (!clean) return "Peshawar";
  return /peshawar/i.test(clean) ? clean : `${clean}, Peshawar`;
}
