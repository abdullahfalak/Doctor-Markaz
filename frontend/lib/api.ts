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
 * Get today's date as YYYY-MM-DD string (local time, not UTC).
 */
export function getTodayString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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

