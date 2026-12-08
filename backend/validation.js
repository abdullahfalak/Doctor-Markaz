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

/**
 * Normalize and validate a PMDC registration number (e.g. 12345-P, 54321-A, DMC-2019-1024).
 */
function normalizePmdcNumber(rawPmdc) {
  if (typeof rawPmdc !== "string" || rawPmdc.trim().length === 0) {
    return { ok: false, message: "PMDC registration number is required." };
  }

  const normalized = rawPmdc.trim().replace(/\s+/g, "").toUpperCase();
  if (normalized.length < 4 || normalized.length > 32 || !/^[A-Z0-9][A-Z0-9\-\/]{2,30}[A-Z0-9]$/.test(normalized)) {
    return {
      ok: false,
      message: "Please enter a valid PMDC registration number (4–32 letters, digits, hyphens, or slashes).",
    };
  }

  return { ok: true, pmdc_number: normalized };
}

/**
 * Validate an optional YYYY-MM-DD calendar date string with configurable bounds.
 */
function validateCalendarDate(
  rawDate,
  { label = "Date", minYear = 1950, maxYear = 2100, allowFuture = true, allowPast = true, todayDateStr = getTodayPktDateString() } = {}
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
    return { ok: false, message: `Please enter a valid ${label.toLowerCase()} between ${minYear} and ${maxYear}.` };
  }

  if (!allowFuture && trimmed > todayDateStr) {
    return { ok: false, message: `${label} cannot be in the future.` };
  }

  if (!allowPast && trimmed < todayDateStr) {
    return { ok: false, message: `${label} cannot be in the past.` };
  }

  return { ok: true, provided: true, value: trimmed };
}

/**
 * Shared validation for doctor practice fields used by both registration and verification updates.
 */
function validateDoctorVerificationCoreFields(
  {
    pmdc_number,
    pmdc_issue_date,
    pmdc_expiry_date,
    specialization_id,
    area_id,
    qualification,
    experience,
    consultation_fee,
    clinic_name,
    address,
    bio,
  },
  options = {}
) {
  const todayDateStr = options.todayDateStr || getTodayPktDateString();

  const pmdcRes = normalizePmdcNumber(pmdc_number);
  if (!pmdcRes.ok) return pmdcRes;

  const issueRes = validateCalendarDate(pmdc_issue_date, {
    label: "PMDC issue date",
    minYear: 1950,
    maxYear: 2100,
    allowFuture: false,
    todayDateStr,
  });
  if (!issueRes.ok) return issueRes;

  const expiryRes = validateCalendarDate(pmdc_expiry_date, {
    label: "PMDC expiry date",
    minYear: 1950,
    maxYear: 2100,
    allowFuture: true,
    allowPast: options.allowExpiredDate === true,
    todayDateStr,
  });
  if (!expiryRes.ok) {
    if (!options.allowExpiredDate && expiryRes.message.includes("cannot be in the past")) {
      return { ok: false, message: "PMDC registration expiry date is already in the past. Please provide a valid active expiry date." };
    }
    return expiryRes;
  }

  if (issueRes.value && expiryRes.value && expiryRes.value < issueRes.value) {
    return { ok: false, message: "PMDC expiry date must be on or after the issue date." };
  }

  const parsedSpecId = Number(specialization_id);
  if (!Number.isInteger(parsedSpecId) || parsedSpecId <= 0) {
    return { ok: false, message: "Please select a valid medical specialization." };
  }

  const parsedAreaId = Number(area_id);
  if (!Number.isInteger(parsedAreaId) || parsedAreaId <= 0) {
    return { ok: false, message: "Please select a valid service area." };
  }

  if (typeof qualification !== "string" || qualification.trim().length < 2 || qualification.trim().length > 200) {
    return { ok: false, message: "Medical qualification is required (2–200 characters, e.g. MBBS, FCPS)." };
  }

  const parsedExperience =
    experience === undefined || experience === null || experience === ""
      ? 0
      : Number(experience);
  if (!Number.isInteger(parsedExperience) || parsedExperience < 0 || parsedExperience > 80) {
    return { ok: false, message: "Years of experience must be a whole number between 0 and 80." };
  }

  const parsedFee =
    consultation_fee === undefined || consultation_fee === null || consultation_fee === ""
      ? 0
      : Number(consultation_fee);
  if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
    return { ok: false, message: "Consultation fee must be a valid non-negative amount." };
  }

  if (typeof clinic_name !== "string" || clinic_name.trim().length < 2 || clinic_name.trim().length > 200) {
    return { ok: false, message: "Clinic or hospital name is required (2–200 characters)." };
  }

  if (typeof address !== "string" || address.trim().length < 5 || address.trim().length > 1000) {
    return { ok: false, message: "Clinic address is required (5–1000 characters)." };
  }

  let cleanBio = null;
  if (bio !== undefined && bio !== null && String(bio).trim() !== "") {
    cleanBio = String(bio).trim();
    if (cleanBio.length > 2000) {
      return { ok: false, message: "Professional bio must be 2000 characters or fewer." };
    }
  }

  return {
    ok: true,
    data: {
      pmdc_number: pmdcRes.pmdc_number,
      has_issue_date: issueRes.provided,
      pmdc_issue_date: issueRes.value,
      has_expiry_date: expiryRes.provided,
      pmdc_expiry_date: expiryRes.value,
      specialization_id: parsedSpecId,
      area_id: parsedAreaId,
      qualification: qualification.trim(),
      experience: parsedExperience,
      consultation_fee: parsedFee,
      clinic_name: clinic_name.trim(),
      address: address.trim(),
      bio: cleanBio,
    },
  };
}

/**
 * Validate public self-service doctor registration input.
 * Ignores any role, is_verified, or verification_status fields from callers.
 */
function validateDoctorRegistrationInput(payload = {}, options = {}) {
  const accountResult = validateRegistrationInput({
    name: payload.name,
    email: payload.email,
    phone: payload.phone,
    password: payload.password,
  });
  if (!accountResult.ok) return accountResult;

  const coreResult = validateDoctorVerificationCoreFields(payload, {
    ...options,
    allowExpiredDate: false,
  });
  if (!coreResult.ok) return coreResult;

  return {
    ok: true,
    name: accountResult.name,
    phone: accountResult.phone,
    phoneCandidates: accountResult.phoneCandidates,
    email: accountResult.email,
    password: accountResult.password,
    ...coreResult.data,
  };
}

/**
 * Validate doctor verification details update / resubmission payload.
 */
function validateDoctorVerificationUpdateInput(payload = {}, options = {}) {
  if (payload.name !== undefined) {
    if (typeof payload.name !== "string" || payload.name.trim().length < 2 || payload.name.trim().length > 100) {
      return { ok: false, message: "Full name must be between 2 and 100 characters." };
    }
  }

  const coreResult = validateDoctorVerificationCoreFields(payload, {
    ...options,
    allowExpiredDate: false,
  });
  if (!coreResult.ok) return coreResult;

  return {
    ok: true,
    ...(payload.name !== undefined ? { name: payload.name.trim() } : {}),
    ...coreResult.data,
    resubmit: Boolean(payload.resubmit),
  };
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
  normalizePmdcNumber,
  validateCalendarDate,
  validateDoctorRegistrationInput,
  validateDoctorVerificationUpdateInput,
};
