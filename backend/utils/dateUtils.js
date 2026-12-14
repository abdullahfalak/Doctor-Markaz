/**
 * Calendar date, gender, and Asia/Karachi (PKT) display helpers.
 */

const VALID_GENDERS = new Set(["male", "female", "other", "prefer_not_to_say"]);

function getTodayPktDateString() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Validate date string in YYYY-MM-DD format and ensure it is a real non-future date.
 * Distinguishes undefined (omitted) from null / "" (explicitly cleared).
 */
function validateDateOfBirth(rawDob, todayDateStr = getTodayPktDateString()) {
  if (rawDob === undefined) {
    return { ok: true, provided: false, date_of_birth: undefined };
  }

  if (rawDob === null || (typeof rawDob === "string" && rawDob.trim() === "")) {
    return { ok: true, provided: true, date_of_birth: null };
  }

  if (typeof rawDob !== "string") {
    return {
      ok: false,
      message: "Please enter a valid date of birth (YYYY-MM-DD).",
    };
  }

  const trimmed = rawDob.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      message: "Please enter a valid date of birth (YYYY-MM-DD).",
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const isRealCalendarDate =
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day;

  if (!isRealCalendarDate || year < 1900) {
    return {
      ok: false,
      message: "Please enter a valid date of birth after 1900-01-01.",
    };
  }

  if (trimmed > todayDateStr) {
    return {
      ok: false,
      message: "Date of birth cannot be in the future.",
    };
  }

  return { ok: true, provided: true, date_of_birth: trimmed };
}

/**
 * Validate optional gender field against safe allowlist matching varchar(20).
 */
function validateGender(rawGender) {
  if (rawGender === undefined) {
    return { ok: true, provided: false, gender: undefined };
  }

  if (rawGender === null || (typeof rawGender === "string" && rawGender.trim() === "")) {
    return { ok: true, provided: true, gender: null };
  }

  if (typeof rawGender !== "string") {
    return {
      ok: false,
      message: "Gender must be Male, Female, Other, or Prefer not to say.",
    };
  }

  const normalized = rawGender.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!VALID_GENDERS.has(normalized)) {
    return {
      ok: false,
      message: "Gender must be Male, Female, Other, or Prefer not to say.",
    };
  }

  return { ok: true, provided: true, gender: normalized };
}

/**
 * Validate an optional YYYY-MM-DD calendar date string with configurable bounds.
 */
function validateCalendarDate(
  rawDate,
  {
    label = "Date",
    minYear = 1950,
    maxYear = 2100,
    allowFuture = true,
    allowPast = true,
    todayDateStr = getTodayPktDateString(),
  } = {}
) {
  if (rawDate === undefined) {
    return { ok: true, provided: false, value: undefined };
  }

  if (rawDate === null || (typeof rawDate === "string" && rawDate.trim() === "")) {
    return { ok: true, provided: true, value: null };
  }

  if (typeof rawDate !== "string") {
    return { ok: false, message: `${label} must be in YYYY-MM-DD format.` };
  }

  const trimmed = rawDate.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return { ok: false, message: `${label} must be in YYYY-MM-DD format.` };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const validCalendar =
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day;

  if (!validCalendar || year < minYear || year > maxYear) {
    return {
      ok: false,
      message: `Please enter a valid ${label.toLowerCase()} between ${minYear} and ${maxYear}.`,
    };
  }

  if (!allowFuture && trimmed > todayDateStr) {
    return { ok: false, message: `${label} cannot be in the future.` };
  }

  if (!allowPast && trimmed < todayDateStr) {
    return { ok: false, message: `${label} cannot be in the past.` };
  }

  return { ok: true, provided: true, value: trimmed };
}

function formatPktDate(dateStr) {
  if (!dateStr) return "the scheduled date";
  const clean = String(dateStr).split("T")[0];
  const [y, m, d] = clean.split("-").map(Number);
  if (!y || !m || !d) return clean;
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.toLocaleDateString("en-PK", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatPktTime(timeStr) {
  if (!timeStr) return "";
  const parts = String(timeStr).split(":");
  if (parts.length < 2) return String(timeStr);
  let hour = Number(parts[0]);
  const min = parts[1];
  if (Number.isNaN(hour)) return String(timeStr);
  const period = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return `${hour}:${min} ${period} PKT`;
}

module.exports = {
  VALID_GENDERS,
  getTodayPktDateString,
  validateDateOfBirth,
  validateGender,
  validateCalendarDate,
  formatPktDate,
  formatPktTime,
};
