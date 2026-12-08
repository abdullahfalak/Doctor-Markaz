/**
 * Shared input validation and phone normalization helpers for authentication,
 * patient profiles, and admin area management.
 */

const VALID_GENDERS = new Set(["male", "female", "other", "prefer_not_to_say"]);

/**
 * Strip whitespace, hyphens, and parentheses from a phone input while preserving leading '+'.
 */
function stripPhoneSeparators(rawPhone) {
  if (typeof rawPhone !== "string") return "";
  return rawPhone.trim().replace(/[\s()-]+/g, "");
}

/**
 * Build candidate lookup strings so users stored in canonical 03XXXXXXXXX
 * or legacy formats can sign in without rewriting database records.
 */
function getPhoneLookupCandidates(rawPhone) {
  if (typeof rawPhone !== "string") return [];
  const trimmed = rawPhone.trim();
  if (!trimmed) return [];

  const compact = stripPhoneSeparators(trimmed);
  const candidates = new Set([trimmed]);
  if (compact) {
    candidates.add(compact);
  }

  const pkMatch = /^(?:0092|\+92|92|0)(3\d{9})$/.exec(compact);
  if (pkMatch) {
    const subscriber = pkMatch[1];
    candidates.add(`0${subscriber}`);
    candidates.add(`+92${subscriber}`);
    candidates.add(`92${subscriber}`);
    candidates.add(`0092${subscriber}`);
  }

  return Array.from(candidates);
}

/**
 * Validate and normalize Pakistani mobile numbers to canonical 03XXXXXXXXX format.
 * Accepts 03XXXXXXXXX, +923XXXXXXXXX, 923XXXXXXXXX, and 00923XXXXXXXXX
 * with optional spaces, dashes, or parentheses.
 */
function normalizePakistaniPhone(rawPhone) {
  if (typeof rawPhone !== "string" || rawPhone.trim().length === 0) {
    return {
      ok: false,
      message: "Phone number is required.",
    };
  }

  const compact = stripPhoneSeparators(rawPhone);
  const pkMatch = /^(?:0092|\+92|92|0)(3\d{9})$/.exec(compact);

  if (!pkMatch) {
    return {
      ok: false,
      message:
        "Please enter a valid Pakistani mobile number (e.g. 03001234567 or +923001234567).",
    };
  }

  return {
    ok: true,
    phone: `0${pkMatch[1]}`,
  };
}

function getTodayPktDateString() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/**
 * Validate patient registration fields cleanly without altering existing passwords/hashes elsewhere.
 */
function validateRegistrationInput({ name, email, phone, password }) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return {
      ok: false,
      message: "Full name must be between 2 and 100 characters.",
    };
  }

  const phoneResult = normalizePakistaniPhone(phone);
  if (!phoneResult.ok) {
    return phoneResult;
  }

  let cleanEmail = null;
  if (email !== undefined && email !== null && String(email).trim() !== "") {
    if (typeof email !== "string") {
      return {
        ok: false,
        message: "Please enter a valid email address.",
      };
    }
    cleanEmail = email.trim().toLowerCase();
    if (cleanEmail.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return {
        ok: false,
        message: "Please enter a valid email address.",
      };
    }
  }

  if (typeof password !== "string" || password.length === 0) {
    return {
      ok: false,
      message: "Password is required.",
    };
  }

  if (password.trim().length === 0) {
    return {
      ok: false,
      message: "Password cannot consist only of spaces.",
    };
  }

  if (password.length < 6 || password.length > 128) {
    return {
      ok: false,
      message: "Password must be between 6 and 128 characters.",
    };
  }

  return {
    ok: true,
    name: name.trim(),
    phone: phoneResult.phone,
    phoneCandidates: getPhoneLookupCandidates(phoneResult.phone),
    email: cleanEmail,
    password,
  };
}

/**
 * Validate login credentials while keeping legacy phone formats functional.
 */
function validateLoginInput({ phone, password }) {
  if (typeof phone !== "string" || phone.trim().length === 0 || typeof password !== "string" || password.length === 0) {
    return {
      ok: false,
      message: "Phone and password are required",
    };
  }

  const rawPhone = phone.trim();
  const lookupCandidates = getPhoneLookupCandidates(rawPhone);

  return {
    ok: true,
    rawPhone,
    compactPhone: stripPhoneSeparators(rawPhone),
    lookupCandidates,
    password,
  };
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
 * Distinguishes undefined (omitted) from null / "" (explicitly cleared).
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
 * Validate editable patient profile fields including DOB, gender, and address.
 * Omitted (undefined) optional fields preserve existing DB values rather than clearing them.
 */
function validatePatientProfileInput(
  { name, email, phone, date_of_birth, gender, address },
  options = {}
) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return { ok: false, message: "Full name must be between 2 and 100 characters." };
  }

  const phoneResult = normalizePakistaniPhone(phone);
  if (!phoneResult.ok) {
    return phoneResult;
  }

  let cleanEmail = null;
  if (email !== undefined && email !== null && String(email).trim() !== "") {
    if (typeof email !== "string") {
      return { ok: false, message: "Please enter a valid email address." };
    }
    cleanEmail = email.trim().toLowerCase();
    if (cleanEmail.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return {
        ok: false,
        message: "Please enter a valid email address.",
      };
    }
  }

  const dobResult = validateDateOfBirth(date_of_birth, options.todayDateStr);
  if (!dobResult.ok) {
    return dobResult;
  }

  const genderResult = validateGender(gender);
  if (!genderResult.ok) {
    return genderResult;
  }

  let hasAddress = false;
  let cleanAddress;
  if (address !== undefined) {
    hasAddress = true;
    if (address === null || (typeof address === "string" && address.trim() === "")) {
      cleanAddress = null;
    } else if (typeof address !== "string") {
      return { ok: false, message: "Please enter a valid address." };
    } else {
      cleanAddress = address.trim();
      if (cleanAddress.length > 500) {
        return {
          ok: false,
          message: "Address must be 500 characters or fewer.",
        };
      }
    }
  }

  return {
    ok: true,
    name: name.trim(),
    phone: phoneResult.phone,
    phoneCandidates: getPhoneLookupCandidates(phoneResult.phone),
    email: cleanEmail,
    hasDateOfBirth: dobResult.provided,
    date_of_birth: dobResult.date_of_birth,
    hasGender: genderResult.provided,
    gender: genderResult.gender,
    hasAddress,
    address: cleanAddress,
  };
}

/**
 * Validate admin service area name.
 */
function validateAreaName(rawName) {
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    return { ok: false, message: "Area name is required." };
  }

  const trimmed = rawName.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2 || trimmed.length > 100) {
    return {
      ok: false,
      message: "Area name must be between 2 and 100 characters.",
    };
  }

  return { ok: true, name: trimmed };
}

module.exports = {
  VALID_GENDERS,
  stripPhoneSeparators,
  getPhoneLookupCandidates,
  normalizePakistaniPhone,
  getTodayPktDateString,
  validateRegistrationInput,
  validateLoginInput,
  validateDateOfBirth,
  validateGender,
  validatePatientProfileInput,
  validateAreaName,
};
