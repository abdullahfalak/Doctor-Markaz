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

module.exports = {
  VALID_GENDERS,
  MAX_CONSULTATION_FEE,
  ALLOWED_PAYMENT_METHODS,
  ALLOWED_PAYMENT_STATUSES,
  MAX_PROFILE_IMAGE_BYTES,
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
};
