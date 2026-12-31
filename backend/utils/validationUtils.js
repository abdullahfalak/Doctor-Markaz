const path = require("path");
const {
  stripPhoneSeparators,
  getPhoneLookupCandidates,
  normalizePakistaniPhone,
} = require("./phoneUtils");
const {
  VALID_GENDERS,
  getTodayPktDateString,
  validateDateOfBirth,
  validateGender,
  validateCalendarDate,
} = require("./dateUtils");
const { detectMagicMime } = require("../services/privateStorage");

const MAX_CONSULTATION_FEE = 1000000;
const ALLOWED_PAYMENT_METHODS = ["cash", "online", "easypaisa", "jazzcash", "bank_transfer"];
const ALLOWED_PAYMENT_STATUSES = ["pending", "paid", "failed", "refunded", "cancelled", "submitted", "rejected"];
const MAX_PROFILE_IMAGE_BYTES = 4 * 1024 * 1024;
const PROFILE_IMAGE_EXT_TO_MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};
const PROFILE_IMAGE_MIME_TO_EXT = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function normalizeOptionalEmail(email) {
  if (email === undefined || email === null || String(email).trim() === "") {
    return { ok: true, email: null };
  }
  if (typeof email !== "string") {
    return { ok: false, message: "Please enter a valid email address." };
  }
  const cleanEmail = email.trim().toLowerCase();
  if (cleanEmail.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return { ok: false, message: "Please enter a valid email address." };
  }
  return { ok: true, email: cleanEmail };
}

function validateRegistrationInput({ name, email, phone, password }) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return { ok: false, message: "Full name must be between 2 and 100 characters." };
  }

  const phoneResult = normalizePakistaniPhone(phone);
  if (!phoneResult.ok) return phoneResult;

  const emailResult = normalizeOptionalEmail(email);
  if (!emailResult.ok) return emailResult;

  if (typeof password !== "string" || password.length === 0) {
    return { ok: false, message: "Password is required." };
  }
  if (password.trim().length === 0) {
    return { ok: false, message: "Password cannot consist only of spaces." };
  }
  if (password.length < 6 || password.length > 128) {
    return { ok: false, message: "Password must be between 6 and 128 characters." };
  }

  return {
    ok: true,
    name: name.trim(),
    phone: phoneResult.phone,
    phoneCandidates: getPhoneLookupCandidates(phoneResult.phone),
    email: emailResult.email,
    password,
  };
}

function validateLoginInput({ phone, password }) {
  if (
    typeof phone !== "string" ||
    phone.trim().length === 0 ||
    typeof password !== "string" ||
    password.length === 0
  ) {
    return { ok: false, message: "Phone and password are required" };
  }

  const rawPhone = phone.trim();
  return {
    ok: true,
    rawPhone,
    compactPhone: stripPhoneSeparators(rawPhone),
    lookupCandidates: getPhoneLookupCandidates(rawPhone),
    password,
  };
}

function validatePatientProfileInput(
  { name, email, phone, date_of_birth, gender, address },
  options = {}
) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return { ok: false, message: "Full name must be between 2 and 100 characters." };
  }

  const phoneResult = normalizePakistaniPhone(phone);
  if (!phoneResult.ok) return phoneResult;

  const emailResult = normalizeOptionalEmail(email);
  if (!emailResult.ok) return emailResult;

  const dobResult = validateDateOfBirth(date_of_birth, options.todayDateStr);
  if (!dobResult.ok) return dobResult;

  const genderResult = validateGender(gender);
  if (!genderResult.ok) return genderResult;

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
        return { ok: false, message: "Address must be 500 characters or fewer." };
      }
    }
  }

  return {
    ok: true,
    name: name.trim(),
    phone: phoneResult.phone,
    phoneCandidates: getPhoneLookupCandidates(phoneResult.phone),
    email: emailResult.email,
    hasDateOfBirth: dobResult.provided,
    date_of_birth: dobResult.date_of_birth,
    hasGender: genderResult.provided,
    gender: genderResult.gender,
    hasAddress,
    address: cleanAddress,
  };
}

function validateAreaName(rawName) {
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    return { ok: false, message: "Area name is required." };
  }
  const trimmed = rawName.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2 || trimmed.length > 100) {
    return { ok: false, message: "Area name must be between 2 and 100 characters." };
  }
  return { ok: true, name: trimmed };
}

function normalizePmdcNumber(rawPmdc) {
  if (typeof rawPmdc !== "string" || rawPmdc.trim().length === 0) {
    return { ok: false, message: "PMDC registration number is required." };
  }
  const normalized = rawPmdc.trim().replace(/\s+/g, "").toUpperCase();
  if (
    normalized.length < 4 ||
    normalized.length > 32 ||
    !/^[A-Z0-9][A-Z0-9\-\/]{2,30}[A-Z0-9]$/.test(normalized)
  ) {
    return {
      ok: false,
      message:
        "Please enter a valid PMDC registration number (4–32 letters, digits, hyphens, or slashes).",
    };
  }
  return { ok: true, pmdc_number: normalized };
}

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
      return {
        ok: false,
        message:
          "PMDC registration expiry date is already in the past. Please provide a valid active expiry date.",
      };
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

  if (
    typeof qualification !== "string" ||
    qualification.trim().length < 2 ||
    qualification.trim().length > 200
  ) {
    return {
      ok: false,
      message: "Medical qualification is required (2–200 characters, e.g. MBBS, FCPS).",
    };
  }

  const parsedExperience =
    experience === undefined || experience === null || experience === "" ? 0 : Number(experience);
  if (!Number.isInteger(parsedExperience) || parsedExperience < 0 || parsedExperience > 80) {
    return { ok: false, message: "Years of experience must be a whole number between 0 and 80." };
  }

  const feeCheck = validateConsultationFee(consultation_fee, { defaultZero: true });
  if (!feeCheck.ok) {
    return feeCheck;
  }
  const parsedFee = feeCheck.fee;

  if (
    typeof clinic_name !== "string" ||
    clinic_name.trim().length < 2 ||
    clinic_name.trim().length > 200
  ) {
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

function validateDoctorVerificationUpdateInput(payload = {}, options = {}) {
  if (payload.name !== undefined) {
    if (
      typeof payload.name !== "string" ||
      payload.name.trim().length < 2 ||
      payload.name.trim().length > 100
    ) {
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

function validateDoctorProfileInput(body = {}) {
  const {
    name,
    specialization_id,
    area_id,
    qualification,
    experience,
    consultation_fee,
    clinic_name,
    address,
    bio,
    profile_image,
    supports_video,
  } = body;

  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return { ok: false, message: "Full name must be between 2 and 100 characters." };
  }

  const parsedSpecId = Number(specialization_id);
  if (!Number.isInteger(parsedSpecId) || parsedSpecId <= 0) {
    return { ok: false, message: "Please select a valid specialization." };
  }

  const parsedAreaId = Number(area_id);
  if (!Number.isInteger(parsedAreaId) || parsedAreaId <= 0) {
    return { ok: false, message: "Please select a valid practice area." };
  }

  const cleanQualification = qualification ? String(qualification).trim() : null;
  if (cleanQualification && cleanQualification.length > 200) {
    return { ok: false, message: "Qualification must be 200 characters or fewer." };
  }

  const parsedExp =
    experience === undefined || experience === null || experience === "" ? 0 : Number(experience);
  if (!Number.isInteger(parsedExp) || parsedExp < 0 || parsedExp > 80) {
    return { ok: false, message: "Experience must be a whole number between 0 and 80 years." };
  }

  const feeCheck = validateConsultationFee(consultation_fee, { defaultZero: true });
  if (!feeCheck.ok) {
    return feeCheck;
  }
  const parsedFee = feeCheck.fee;

  const cleanClinicName = clinic_name ? String(clinic_name).trim() : null;
  if (cleanClinicName && cleanClinicName.length > 200) {
    return { ok: false, message: "Clinic name must be 200 characters or fewer." };
  }

  const cleanAddress = address ? String(address).trim() : null;
  if (cleanAddress && cleanAddress.length > 1000) {
    return { ok: false, message: "Clinic address must be 1000 characters or fewer." };
  }

  const cleanBio = bio ? String(bio).trim() : null;
  if (cleanBio && cleanBio.length > 2000) {
    return { ok: false, message: "Professional bio must be 2000 characters or fewer." };
  }

  let cleanProfileImage = null;
  if (profile_image !== undefined && profile_image !== null && String(profile_image).trim() !== "") {
    const rawImg = String(profile_image).trim();
    const isSafeUrl =
      rawImg.startsWith("/uploads/") || rawImg.startsWith("https://") || rawImg.startsWith("http://");
    if (!isSafeUrl || rawImg.length > 1000) {
      return { ok: false, message: "Invalid profile image URL." };
    }
    cleanProfileImage = rawImg;
  }

  let parsedSupportsVideo = null;
  if (supports_video !== undefined) {
    if (typeof supports_video !== "boolean") {
      return { ok: false, message: "Video availability setting must be true or false." };
    }
    parsedSupportsVideo = supports_video;
  }

  return {
    ok: true,
    data: {
      name: name.trim(),
      specialization_id: parsedSpecId,
      area_id: parsedAreaId,
      qualification: cleanQualification,
      experience: parsedExp,
      consultation_fee: parsedFee,
      clinic_name: cleanClinicName,
      address: cleanAddress,
      bio: cleanBio,
      profile_image: cleanProfileImage,
      supports_video: parsedSupportsVideo,
    },
  };
}

function validateProfileImageUpload(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size <= 0) {
    return { ok: false, status: 400, message: "Please select a valid image." };
  }

  if (file.size > MAX_PROFILE_IMAGE_BYTES) {
    return {
      ok: false,
      status: 400,
      message: "Image exceeds the 4 MB maximum file size limit.",
    };
  }

  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const expectedMime = PROFILE_IMAGE_EXT_TO_MIME[ext];
  if (!expectedMime) {
    return {
      ok: false,
      status: 400,
      message: "Only JPG, JPEG, PNG and WEBP images are allowed.",
    };
  }

  const declaredMime = String(file.mimetype || "").toLowerCase();
  if (declaredMime !== expectedMime) {
    return {
      ok: false,
      status: 400,
      message: "Image MIME type does not match its file extension.",
    };
  }

  const detectedMime = detectMagicMime(file.buffer);
  if (!detectedMime || detectedMime !== expectedMime || !PROFILE_IMAGE_MIME_TO_EXT[detectedMime]) {
    return {
      ok: false,
      status: 400,
      message: "Uploaded file content failed image signature verification.",
    };
  }

  return {
    ok: true,
    canonicalMime: detectedMime,
    canonicalExt: PROFILE_IMAGE_MIME_TO_EXT[detectedMime],
  };
}

function validateAvailabilitySettingsInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Invalid availability settings payload." };
  }

  const hasAccepting =
    Object.prototype.hasOwnProperty.call(body, "accepting_appointments") &&
    body.accepting_appointments !== undefined;
  const hasDuration =
    Object.prototype.hasOwnProperty.call(body, "avg_consultation_minutes") &&
    body.avg_consultation_minutes !== undefined;

  if (!hasAccepting && !hasDuration) {
    return {
      ok: false,
      message: "Provide accepting_appointments or avg_consultation_minutes to update.",
    };
  }

  let acceptingAppointments = null;
  if (hasAccepting) {
    if (typeof body.accepting_appointments !== "boolean") {
      return { ok: false, message: "accepting_appointments must be true or false." };
    }
    acceptingAppointments = body.accepting_appointments;
  }

  let avgConsultationMinutes = null;
  if (hasDuration) {
    const rawDuration = body.avg_consultation_minutes;
    if (typeof rawDuration !== "number" || !Number.isInteger(rawDuration)) {
      return {
        ok: false,
        message: "Average consultation time must be a whole number between 5 and 120 minutes.",
      };
    }
    if (rawDuration < 5 || rawDuration > 120) {
      return {
        ok: false,
        message: "Average consultation time must be between 5 and 120 minutes.",
      };
    }
    avgConsultationMinutes = rawDuration;
  }

  return {
    ok: true,
    data: {
      hasAccepting,
      accepting_appointments: acceptingAppointments,
      hasDuration,
      avg_consultation_minutes: avgConsultationMinutes,
    },
  };
}

function validateConsultationFee(rawFee, { defaultZero = false } = {}) {
  if (rawFee === undefined || rawFee === null || rawFee === "") {
    if (defaultZero) {
      return { ok: true, fee: 0 };
    }
    return { ok: false, message: "Consultation fee is required." };
  }

  if (typeof rawFee === "boolean") {
    return { ok: false, message: "Consultation fee must be a valid non-negative amount." };
  }

  const parsedFee = Number(rawFee);
  if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > MAX_CONSULTATION_FEE) {
    return {
      ok: false,
      message: `Consultation fee must be between 0 and ${MAX_CONSULTATION_FEE.toLocaleString()} PKR.`,
    };
  }

  const roundedMinor = Math.round(parsedFee * 100);
  if (Math.abs(parsedFee * 100 - roundedMinor) > 1e-6) {
    return {
      ok: false,
      message: "Consultation fee can have at most 2 decimal places.",
    };
  }

  return { ok: true, fee: Number((roundedMinor / 100).toFixed(2)) };
}

function validateBookingPaymentMethod(rawMethod) {
  if (rawMethod === undefined || rawMethod === null || String(rawMethod).trim() === "") {
    return { ok: true, paymentMethod: "cash" };
  }
  const normalized = String(rawMethod).trim().toLowerCase();
  if (!ALLOWED_PAYMENT_METHODS.includes(normalized)) {
    return {
      ok: false,
      message: "Invalid payment method. Choose 'cash' or a supported payment option.",
    };
  }
  return { ok: true, paymentMethod: normalized };
}

function validateCashMarkPaidInput(body) {
  const { transaction_reference, notes } = body || {};
  let cleanRef = null;
  if (
    transaction_reference !== undefined &&
    transaction_reference !== null &&
    String(transaction_reference).trim() !== ""
  ) {
    const trimmed = String(transaction_reference).trim();
    if (trimmed.length > 120) {
      return { ok: false, message: "Transaction reference cannot exceed 120 characters." };
    }
    cleanRef = trimmed;
  }

  let cleanNotes = null;
  if (notes !== undefined && notes !== null && String(notes).trim() !== "") {
    const trimmed = String(notes).trim();
    if (trimmed.length > 500) {
      return { ok: false, message: "Payment confirmation notes cannot exceed 500 characters." };
    }
    cleanNotes = trimmed;
  }

  return {
    ok: true,
    data: {
      transaction_reference: cleanRef,
      notes: cleanNotes,
    },
  };
}

const ALLOWED_FAMILY_RELATIONSHIPS = new Set([
  "spouse",
  "child",
  "parent",
  "sibling",
  "grandparent",
  "guardian",
  "other",
]);
const ALLOWED_FAMILY_GENDERS = new Set(["male", "female", "other"]);
const ALLOWED_BLOOD_GROUPS = new Set([
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
]);
const ALLOWED_MEDICAL_RECORD_TYPES = new Set([
  "lab_report",
  "imaging",
  "discharge_summary",
  "prescription_scan",
  "vaccination",
  "vital_summary",
  "other",
]);

function normalizeOptionalBoundedText(raw, fieldLabel, maxLen) {
  if (raw === undefined) {
    return { provided: false, ok: true, value: undefined };
  }
  if (raw === null) {
    return { provided: true, ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, message: `${fieldLabel} must be a valid string.` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { provided: true, ok: true, value: null };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, message: `${fieldLabel} cannot exceed ${maxLen} characters.` };
  }
  return { provided: true, ok: true, value: trimmed };
}

function parseOptionalBooleanInput(raw, fieldLabel) {
  if (raw === undefined) {
    return { provided: false, ok: true, value: undefined };
  }
  if (typeof raw === "boolean") {
    return { provided: true, ok: true, value: raw };
  }
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "true") return { provided: true, ok: true, value: true };
    if (normalized === "false") return { provided: true, ok: true, value: false };
  }
  return { ok: false, message: `${fieldLabel} must be a boolean.` };
}

function parseOptionalPositiveIdInput(
  raw,
  fieldLabel,
  { max = Number.MAX_SAFE_INTEGER } = {}
) {
  if (raw === undefined) {
    return { provided: false, ok: true, value: undefined };
  }
  if (raw === null || raw === "") {
    return { provided: true, ok: true, value: null };
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0 || raw > max) {
      return { ok: false, message: `Invalid ${fieldLabel}.` };
    }
    return { provided: true, ok: true, value: raw };
  }
  if (typeof raw !== "string") {
    return { ok: false, message: `Invalid ${fieldLabel}.` };
  }
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return { ok: false, message: `Invalid ${fieldLabel}.` };
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) {
    return { ok: false, message: `Invalid ${fieldLabel}.` };
  }
  return { provided: true, ok: true, value: n };
}

function validateFamilyMemberInput(body, { isUpdate = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a valid JSON object." };
  }
  const payload = body;
  const out = {};

  if (!isUpdate || payload.full_name !== undefined) {
    if (typeof payload.full_name !== "string") {
      return { ok: false, message: "Family member full name is required." };
    }
    const cleanName = payload.full_name.trim();
    if (cleanName.length < 2 || cleanName.length > 100) {
      return {
        ok: false,
        message: "Family member full name must be between 2 and 100 characters.",
      };
    }
    out.fullName = cleanName;
  }

  if (!isUpdate || payload.relationship !== undefined) {
    if (typeof payload.relationship !== "string") {
      return { ok: false, message: "Relationship is required." };
    }
    const rel = payload.relationship.trim().toLowerCase();
    if (!ALLOWED_FAMILY_RELATIONSHIPS.has(rel)) {
      return {
        ok: false,
        message:
          "Invalid relationship. Allowed values: spouse, child, parent, sibling, grandparent, guardian, other.",
      };
    }
    out.relationship = rel;
  }

  if (payload.date_of_birth !== undefined) {
    if (payload.date_of_birth === null || payload.date_of_birth === "") {
      out.dateOfBirth = null;
    } else {
      const dobRes = validateDateOfBirth(payload.date_of_birth, getTodayPktDateString());
      if (!dobRes.ok) return dobRes;
      out.dateOfBirth = dobRes.date_of_birth;
    }
  } else if (!isUpdate) {
    out.dateOfBirth = null;
  }

  if (payload.gender !== undefined) {
    if (payload.gender === null || payload.gender === "") {
      out.gender = null;
    } else if (typeof payload.gender !== "string") {
      return { ok: false, message: "Gender must be male, female, or other." };
    } else {
      const g = payload.gender.trim().toLowerCase();
      if (!ALLOWED_FAMILY_GENDERS.has(g)) {
        return { ok: false, message: "Gender must be male, female, or other." };
      }
      out.gender = g;
    }
  } else if (!isUpdate) {
    out.gender = null;
  }

  if (payload.blood_group !== undefined) {
    if (payload.blood_group === null || payload.blood_group === "") {
      out.bloodGroup = null;
    } else if (typeof payload.blood_group !== "string") {
      return { ok: false, message: "Invalid blood group." };
    } else {
      const bg = payload.blood_group.trim().toUpperCase();
      if (!ALLOWED_BLOOD_GROUPS.has(bg)) {
        return {
          ok: false,
          message: "Invalid blood group. Allowed values: A+, A-, B+, B-, AB+, AB-, O+, O-.",
        };
      }
      out.bloodGroup = bg;
    }
  } else if (!isUpdate) {
    out.bloodGroup = null;
  }

  if (payload.phone !== undefined) {
    if (payload.phone === null || String(payload.phone).trim() === "") {
      out.phone = null;
    } else {
      const phoneRes = normalizePakistaniPhone(payload.phone);
      if (!phoneRes.ok) return phoneRes;
      out.phone = phoneRes.phone;
    }
  } else if (!isUpdate) {
    out.phone = null;
  }

  const allergiesRes = normalizeOptionalBoundedText(
    payload.allergies_summary,
    "Allergies summary",
    1000
  );
  if (!allergiesRes.ok) return allergiesRes;
  if (allergiesRes.provided || !isUpdate) {
    out.allergiesSummary = allergiesRes.provided ? allergiesRes.value : null;
  }

  const chronicRes = normalizeOptionalBoundedText(
    payload.chronic_conditions_summary,
    "Chronic conditions summary",
    1000
  );
  if (!chronicRes.ok) return chronicRes;
  if (chronicRes.provided || !isUpdate) {
    out.chronicConditionsSummary = chronicRes.provided ? chronicRes.value : null;
  }

  const canViewRes = parseOptionalBooleanInput(payload.can_view_records, "can_view_records");
  if (!canViewRes.ok) return canViewRes;
  if (canViewRes.provided) out.canViewRecords = canViewRes.value;
  else if (!isUpdate) out.canViewRecords = true;

  const canBookRes = parseOptionalBooleanInput(
    payload.can_book_appointments,
    "can_book_appointments"
  );
  if (!canBookRes.ok) return canBookRes;
  if (canBookRes.provided) out.canBookAppointments = canBookRes.value;
  else if (!isUpdate) out.canBookAppointments = true;

  const consentRes = parseOptionalBooleanInput(payload.consent_confirmed, "consent_confirmed");
  if (!consentRes.ok) return consentRes;
  if (!isUpdate) {
    if (!consentRes.provided || consentRes.value !== true) {
      return {
        ok: false,
        message: "Consent confirmation is required before adding a family member profile.",
      };
    }
    out.consentConfirmed = true;
  } else if (consentRes.provided) {
    if (consentRes.value !== true) {
      return {
        ok: false,
        message: "Consent confirmation cannot be set to false on a family member profile.",
      };
    }
    out.consentConfirmed = true;
  }

  return { ok: true, data: out };
}

function validateMedicalRecordInput(body, { isPatch = false, hasFile = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a valid JSON object." };
  }
  const payload = body;
  const out = {};

  if (!isPatch || payload.record_type !== undefined) {
    if (typeof payload.record_type !== "string") {
      return { ok: false, message: "Medical record type is required." };
    }
    const rType = payload.record_type.trim().toLowerCase();
    if (!ALLOWED_MEDICAL_RECORD_TYPES.has(rType)) {
      return {
        ok: false,
        message: "Invalid medical record type.",
      };
    }
    out.recordType = rType;
  }

  if (!isPatch || payload.title !== undefined) {
    if (typeof payload.title !== "string") {
      return { ok: false, message: "Medical record title is required." };
    }
    const cleanTitle = payload.title.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 160) {
      return {
        ok: false,
        message: "Medical record title must be between 2 and 160 characters.",
      };
    }
    out.title = cleanTitle;
  }

  if (!isPatch) {
    const memberRes = parseOptionalPositiveIdInput(
      payload.family_member_id,
      "family member ID"
    );
    if (!memberRes.ok) return memberRes;
    out.familyMemberId = memberRes.provided ? memberRes.value : null;

    const apptRes = parseOptionalPositiveIdInput(
      payload.appointment_id,
      "appointment ID",
      { max: 2147483647 }
    );
    if (!apptRes.ok) return apptRes;
    out.appointmentId = apptRes.provided ? apptRes.value : null;
  }

  if (payload.record_date !== undefined) {
    const cal = validateCalendarDate(payload.record_date, {
      label: "Record date",
      allowFuture: false,
    });
    if (!cal.ok) return cal;
    out.recordDate = cal.value;
  } else if (!isPatch) {
    out.recordDate = null;
  }

  const facilityRes = normalizeOptionalBoundedText(
    payload.facility_name,
    "Facility name",
    160
  );
  if (!facilityRes.ok) return facilityRes;
  if (facilityRes.provided || !isPatch) {
    out.facilityName = facilityRes.provided ? facilityRes.value : null;
  }

  const notesRes = normalizeOptionalBoundedText(payload.notes, "Medical notes", 4000);
  if (!notesRes.ok) return notesRes;
  if (notesRes.provided || !isPatch) {
    out.notes = notesRes.provided ? notesRes.value : null;
  }

  const shareRes = parseOptionalBooleanInput(
    payload.share_with_doctors,
    "share_with_doctors"
  );
  if (!shareRes.ok) return shareRes;
  if (shareRes.provided) out.shareWithDoctors = shareRes.value;
  else if (!isPatch) out.shareWithDoctors = true;

  if (!isPatch && !hasFile && !out.notes) {
    return {
      ok: false,
      message: "Please provide clinical notes or upload a private medical record file.",
    };
  }

  return { ok: true, data: out };
}

function validateVitalsObject(rawVitals) {
  if (rawVitals === undefined) {
    return { provided: false, ok: true, value: undefined };
  }
  if (rawVitals === null) {
    return { provided: true, ok: true, value: null };
  }
  if (typeof rawVitals !== "object" || Array.isArray(rawVitals)) {
    return { ok: false, message: "vitals_json must be a plain JSON object." };
  }

  const numericBounds = {
    bp_systolic: [40, 300],
    bp_diastolic: [20, 200],
    pulse: [20, 250],
    heart_rate: [20, 250],
    temperature_c: [30, 45],
    temperature_f: [85, 113],
    spo2: [40, 100],
    respiratory_rate: [5, 80],
    weight_kg: [0.5, 400],
    height_cm: [20, 260],
    blood_sugar_mgdl: [10, 1200],
  };

  const sanitized = {};
  const entries = Object.entries(rawVitals);
  if (entries.length > 20) {
    return { ok: false, message: "vitals_json cannot contain more than 20 fields." };
  }

  for (const [key, val] of entries) {
    if (!/^[a-z0-9_]{1,40}$/i.test(key)) {
      return { ok: false, message: `Invalid vitals field key: ${key}.` };
    }
    if (val === undefined || val === null || val === "") {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(numericBounds, key)) {
      const n = Number(val);
      const [min, max] = numericBounds[key];
      if (typeof val === "boolean" || !Number.isFinite(n) || n < min || n > max) {
        return {
          ok: false,
          message: `Vitals field ${key} must be between ${min} and ${max}.`,
        };
      }
      sanitized[key] = Number(n.toFixed(2));
    } else if (typeof val === "string") {
      const clean = val.trim();
      if (clean.length > 100) {
        return { ok: false, message: `Vitals field ${key} cannot exceed 100 characters.` };
      }
      if (clean) sanitized[key] = clean;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      sanitized[key] = val;
    } else {
      return { ok: false, message: `Invalid value for vitals field ${key}.` };
    }
  }

  if (Object.keys(sanitized).length === 0) {
    return { provided: true, ok: true, value: null };
  }
  return { provided: true, ok: true, value: sanitized };
}

function validatePrescriptionItemsArray(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
    return {
      ok: false,
      message: "Prescription must contain between 1 and 30 medicine items.",
    };
  }

  const normalizedItems = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, message: `Medicine item #${i + 1} is invalid.` };
    }

    const reqSpecs = [
      ["medicine_name", "Medicine name", 160],
      ["dosage", "Dosage", 80],
      ["frequency", "Frequency", 80],
      ["duration", "Duration", 80],
    ];
    const clean = { sortOrder: i + 1 };
    for (const [key, label, maxLen] of reqSpecs) {
      if (typeof item[key] !== "string" || !item[key].trim()) {
        return { ok: false, message: `${label} is required for medicine item #${i + 1}.` };
      }
      const trimmed = item[key].trim();
      if (trimmed.length > maxLen) {
        return {
          ok: false,
          message: `${label} on medicine item #${i + 1} cannot exceed ${maxLen} characters.`,
        };
      }
      clean[key] = trimmed;
    }

    const strengthRes = normalizeOptionalBoundedText(
      item.strength,
      `Strength on item #${i + 1}`,
      80
    );
    if (!strengthRes.ok) return strengthRes;
    const routeRes = normalizeOptionalBoundedText(item.route, `Route on item #${i + 1}`, 40);
    if (!routeRes.ok) return routeRes;
    const timingRes = normalizeOptionalBoundedText(
      item.timing_instruction,
      `Timing instruction on item #${i + 1}`,
      120
    );
    if (!timingRes.ok) return timingRes;
    const notesRes = normalizeOptionalBoundedText(item.notes, `Notes on item #${i + 1}`, 300);
    if (!notesRes.ok) return notesRes;

    normalizedItems.push({
      sortOrder: i + 1,
      medicineName: clean.medicine_name,
      strength: strengthRes.provided ? strengthRes.value : null,
      dosage: clean.dosage,
      frequency: clean.frequency,
      duration: clean.duration,
      route: routeRes.provided ? routeRes.value : null,
      timingInstruction: timingRes.provided ? timingRes.value : null,
      notes: notesRes.provided ? notesRes.value : null,
    });
  }

  return { ok: true, items: normalizedItems };
}

function validatePrescriptionInput(body, { isPatch = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a valid JSON object." };
  }
  const payload = body;
  const clinical = {};

  const ccRes = normalizeOptionalBoundedText(payload.chief_complaint, "Chief complaint", 500);
  if (!ccRes.ok) return ccRes;
  if (ccRes.provided || !isPatch) {
    clinical.chiefComplaint = ccRes.provided ? ccRes.value : null;
  }

  const diagRes = normalizeOptionalBoundedText(payload.diagnosis, "Diagnosis", 1000);
  if (!diagRes.ok) return diagRes;
  if (diagRes.provided || !isPatch) {
    clinical.diagnosis = diagRes.provided ? diagRes.value : null;
  }

  const vitalsRes = validateVitalsObject(payload.vitals_json);
  if (!vitalsRes.ok) return vitalsRes;
  if (vitalsRes.provided || !isPatch) {
    clinical.vitalsJson = vitalsRes.provided ? vitalsRes.value : null;
  }

  const notesRes = normalizeOptionalBoundedText(payload.clinical_notes, "Clinical notes", 4000);
  if (!notesRes.ok) return notesRes;
  if (notesRes.provided || !isPatch) {
    clinical.clinicalNotes = notesRes.provided ? notesRes.value : null;
  }

  const instrRes = normalizeOptionalBoundedText(
    payload.general_instructions,
    "General instructions",
    2000
  );
  if (!instrRes.ok) return instrRes;
  if (instrRes.provided || !isPatch) {
    clinical.generalInstructions = instrRes.provided ? instrRes.value : null;
  }

  if (payload.follow_up_date !== undefined) {
    const cal = validateCalendarDate(payload.follow_up_date, {
      label: "Follow-up date",
      allowPast: false,
    });
    if (!cal.ok) return cal;
    clinical.followUpDate = cal.value;
  } else if (!isPatch) {
    clinical.followUpDate = null;
  }

  if (!isPatch || payload.prescribed_tests !== undefined) {
    if (payload.prescribed_tests === undefined || payload.prescribed_tests === null) {
      clinical.prescribedTests = [];
    } else if (!Array.isArray(payload.prescribed_tests) || payload.prescribed_tests.length > 20) {
      return {
        ok: false,
        message: "Prescribed laboratory tests must be an array of at most 20 tests.",
      };
    } else {
      const normalizedTests = [];
      for (let i = 0; i < payload.prescribed_tests.length; i += 1) {
        const rawEntry = payload.prescribed_tests[i];
        if (typeof rawEntry === "string") {
          const cleanName = rawEntry.trim();
          if (!cleanName || cleanName.length > 160) {
            return {
              ok: false,
              message: `Prescribed test #${i + 1} must be 1 to 160 characters.`,
            };
          }
          normalizedTests.push({ test_name: cleanName, sample_type: null, notes: null });
        } else if (rawEntry && typeof rawEntry === "object" && !Array.isArray(rawEntry)) {
          const cleanName =
            typeof rawEntry.test_name === "string" ? rawEntry.test_name.trim() : "";
          if (!cleanName || cleanName.length > 160) {
            return {
              ok: false,
              message: `Prescribed test #${i + 1} requires a valid test_name (1-160 chars).`,
            };
          }
          const sampleRes = normalizeOptionalBoundedText(
            rawEntry.sample_type,
            `Sample type on test #${i + 1}`,
            60
          );
          if (!sampleRes.ok) return sampleRes;
          const testNotesRes = normalizeOptionalBoundedText(
            rawEntry.notes,
            `Notes on test #${i + 1}`,
            300
          );
          if (!testNotesRes.ok) return testNotesRes;
          normalizedTests.push({
            test_name: cleanName,
            sample_type: sampleRes.provided ? sampleRes.value : null,
            notes: testNotesRes.provided ? testNotesRes.value : null,
          });
        } else {
          return { ok: false, message: `Prescribed test #${i + 1} is invalid.` };
        }
      }
      clinical.prescribedTests = normalizedTests;
    }
  }

  let items;
  if (!isPatch || payload.items !== undefined) {
    const itemsRes = validatePrescriptionItemsArray(payload.items);
    if (!itemsRes.ok) return itemsRes;
    items = itemsRes.items;
  }

  let amendmentReason;
  if (isPatch) {
    const reasonRes = normalizeOptionalBoundedText(
      payload.amendment_reason,
      "Amendment reason",
      500
    );
    if (!reasonRes.ok) return reasonRes;
    amendmentReason = reasonRes.provided ? reasonRes.value : null;
  }

  return {
    ok: true,
    data: {
      clinical,
      items,
      hasItems: items !== undefined,
      amendmentReason,
    },
  };
}

function validatePrescriptionVoidInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "Request body must be a valid JSON object." };
  }
  const rawReason = body.reason;
  if (typeof rawReason !== "string") {
    return { ok: false, message: "A non-empty void reason is required." };
  }
  const cleanReason = rawReason.trim();
  if (cleanReason.length < 3 || cleanReason.length > 500) {
    return {
      ok: false,
      message: "Void reason must be between 3 and 500 characters.",
    };
  }
  return { ok: true, data: { reason: cleanReason } };
}

module.exports = {
  VALID_GENDERS,
  MAX_CONSULTATION_FEE,
  ALLOWED_PAYMENT_METHODS,
  ALLOWED_PAYMENT_STATUSES,
  MAX_PROFILE_IMAGE_BYTES,
  ALLOWED_FAMILY_RELATIONSHIPS,
  ALLOWED_FAMILY_GENDERS,
  ALLOWED_BLOOD_GROUPS,
  ALLOWED_MEDICAL_RECORD_TYPES,
  stripPhoneSeparators,
  getPhoneLookupCandidates,
  normalizePakistaniPhone,
  normalizeOptionalEmail,
  getTodayPktDateString,
  validateRegistrationInput,
  validateLoginInput,
  validateDateOfBirth,
  validateGender,
  validatePatientProfileInput,
  validateAreaName,
  normalizePmdcNumber,
  validateCalendarDate,
  validateConsultationFee,
  validateBookingPaymentMethod,
  validateCashMarkPaidInput,
  validateDoctorRegistrationInput,
  validateDoctorVerificationUpdateInput,
  validateDoctorProfileInput,
  validateProfileImageUpload,
  validateAvailabilitySettingsInput,
  validateFamilyMemberInput,
  validateMedicalRecordInput,
  validatePrescriptionInput,
  validatePrescriptionVoidInput,
};
