const defaultDb = require("../config/db");
const userModel = require("../models/userModel");
const doctorModel = require("../models/doctorModel");
const appointmentModel = require("../models/appointmentModel");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const paymentMethodModel = require("../models/paymentMethodModel");
const { isVideoFeatureEnabled, getVideoProviderConfig } = require("./videoService");
const { VERIFICATION_STATUSES } = require("./verificationService");
const {
  validateDoctorProfileInput,
  validateAvailabilitySettingsInput,
} = require("../utils/validationUtils");
const { signAuthToken } = require("../utils/jwtUtils");
const { AppError } = require("../utils/responseUtils");

const ALLOWED_PAYMENT_METHODS = ["easypaisa", "jazzcash", "bank_transfer", "cash"];

function formatPublicDoctor(doc, videoEnabled, nextSlotByDoctorId = null) {
  const acceptingAppointments = doc.accepting_appointments !== false;
  const avgConsultationMinutes = Math.max(
    5,
    Math.min(120, Math.round(Number(doc.avg_consultation_minutes) || 15))
  );
  const isClinicOpen = Boolean(doc.is_clinic_open);
  const waitingCount = Math.max(0, Number(doc.waiting_count) || 0);
  const inConsultationCount = Math.max(0, Number(doc.in_consultation_count) || 0);
  const estimatedWaitMinutes = Math.max(
    0,
    (waitingCount + inConsultationCount) * avgConsultationMinutes
  );

  let availabilityStatus = "scheduled";
  if (!acceptingAppointments) {
    availabilityStatus = "not_accepting";
  } else if (isClinicOpen && (inConsultationCount > 0 || waitingCount > 0)) {
    availabilityStatus = "busy";
  } else if (isClinicOpen) {
    availabilityStatus = "available";
  }

  const nextAvailableSlot =
    acceptingAppointments && nextSlotByDoctorId ? nextSlotByDoctorId.get(doc.id) || null : null;

  return {
    ...doc,
    supports_video: Boolean(doc.supports_video),
    can_book_video: Boolean(videoEnabled && doc.is_verified && doc.supports_video),
    accepting_appointments: acceptingAppointments,
    avg_consultation_minutes: avgConsultationMinutes,
    is_clinic_open: isClinicOpen,
    current_serving_token: doc.current_serving_token || null,
    waiting_count: waitingCount,
    in_consultation_count: inConsultationCount,
    estimated_wait_minutes: estimatedWaitMinutes,
    availability_status: availabilityStatus,
    next_available_slot: nextAvailableSlot,
  };
}

async function computeNextSlotsBatch(rows) {
  const doctorIds = rows
    .filter((d) => d.accepting_appointments !== false)
    .map((d) => d.id);
  const slotMap = new Map();
  if (doctorIds.length === 0) return slotMap;

  const [availRows, windowData] = await Promise.all([
    doctorModel.listBatchAvailabilityActive(doctorIds),
    doctorModel.listBatchBookedWindowPkt(doctorIds, 7),
  ]);

  const windowDays = windowData?.windowDays || [];
  if (windowDays.length === 0 || availRows.length === 0) {
    return slotMap;
  }

  const [nowH, nowM] = String(windowData.nowTimePkt || "00:00:00")
    .split(":")
    .map(Number);
  const nowTotalMins = (nowH || 0) * 60 + (nowM || 0);

  const availByDoctor = new Map();
  for (const row of availRows) {
    if (!availByDoctor.has(row.doctor_id)) {
      availByDoctor.set(row.doctor_id, []);
    }
    availByDoctor.get(row.doctor_id).push(row);
  }

  const bookedByDoctorDate = new Map();
  for (const b of windowData.booked || []) {
    const key = `${b.doctor_id}:${b.appointment_date}`;
    if (!bookedByDoctorDate.has(key)) {
      bookedByDoctorDate.set(key, new Set());
    }
    bookedByDoctorDate.get(key).add(b.appointment_time);
  }

  for (const docId of doctorIds) {
    const docAvail = availByDoctor.get(docId) || [];
    if (docAvail.length === 0) continue;

    let found = null;
    for (let dayOffset = 0; dayOffset < windowDays.length; dayOffset++) {
      const { date, dow } = windowDays[dayOffset];
      const dayRows = docAvail.filter((a) => Number(a.day_of_week) === Number(dow));
      if (dayRows.length === 0) continue;

      const bookedSet = bookedByDoctorDate.get(`${docId}:${date}`) || new Set();

      for (const sched of dayRows) {
        const [startH, startM] = sched.start_time.split(":").map(Number);
        const [endH, endM] = sched.end_time.split(":").map(Number);
        let currM = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;

        while (currM < endMinutes) {
          const hh = String(Math.floor(currM / 60)).padStart(2, "0");
          const mm = String(currM % 60).padStart(2, "0");
          const slotStr = `${hh}:${mm}`;
          const isPast = dayOffset === 0 && currM <= nowTotalMins;

          if (!isPast && !bookedSet.has(slotStr)) {
            found = { date, time: slotStr, day_of_week: dow };
            break;
          }
          currM += 30;
        }
        if (found) break;
      }
      if (found) break;
    }

    if (found) {
      slotMap.set(docId, found);
    }
  }

  return slotMap;
}

async function listPublicDoctors({ limit, offset } = {}) {
  const videoConfig = getVideoProviderConfig();
  const { doctors: rows, ...meta } = await doctorModel.listPublicApproved({
    limit,
    offset,
    withMeta: true,
  });
  const nextSlotMap = await computeNextSlotsBatch(rows);
  return {
    video_consultation_enabled: videoConfig.enabled,
    video_provider: videoConfig.provider,
    video_has_turn: videoConfig.hasTurn,
    video_notice: videoConfig.notice,
    ...meta,
    doctors: rows.map((d) => formatPublicDoctor(d, videoConfig.enabled, nextSlotMap)),
  };
}

async function searchPublicDoctors({ area, specialization, name, limit, offset }) {
  const videoConfig = getVideoProviderConfig();
  const { doctors: rows, ...meta } = await doctorModel.searchPublicApproved({
    area,
    specialization,
    name,
    limit,
    offset,
    withMeta: true,
  });
  const nextSlotMap = await computeNextSlotsBatch(rows);
  return {
    video_consultation_enabled: videoConfig.enabled,
    video_provider: videoConfig.provider,
    video_has_turn: videoConfig.hasTurn,
    video_notice: videoConfig.notice,
    ...meta,
    doctors: rows.map((d) => formatPublicDoctor(d, videoConfig.enabled, nextSlotMap)),
  };
}

async function getPublicDoctor(doctorId) {
  const videoConfig = getVideoProviderConfig();
  const doc = await doctorModel.findPublicApprovedById(doctorId);
  if (!doc) {
    throw new AppError(404, "Doctor not found");
  }
  return {
    video_consultation_enabled: videoConfig.enabled,
    video_provider: videoConfig.provider,
    video_has_turn: videoConfig.hasTurn,
    video_notice: videoConfig.notice,
    doctor: formatPublicDoctor(doc, videoConfig.enabled),
  };
}

async function getPublicAvailability(doctorId) {
  const approved = await doctorModel.isPublicApprovedById(doctorId);
  if (!approved) {
    throw new AppError(404, "Doctor not found.");
  }
  return doctorModel.getAvailabilityActive(doctorId);
}

async function getPublicBookedSlots({ doctorId, date }) {
  if (!date) {
    throw new AppError(400, "Appointment date is required.");
  }

  let result;
  const approved = await doctorModel.isPublicApprovedById(doctorId);
  // Check date format cleanly via PostgreSQL cast parity
  result = await appointmentModel.listBookedSlotsForDate({ doctorId, date });
  if (!result) {
    throw new AppError(400, "Invalid appointment date.");
  }
  if (!approved) {
    throw new AppError(404, "Doctor not found.");
  }

  return result;
}

async function getAlternativeDoctors({ doctorId, date }) {
  if (!date || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    throw new AppError(400, "Appointment date is required in YYYY-MM-DD format.");
  }

  const appointmentDate = date.trim();
  const [year, month, day] = appointmentDate.split("-").map(Number);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() !== month - 1 ||
    parsedDate.getUTCDate() !== day
  ) {
    throw new AppError(400, "Invalid calendar date.");
  }

  const dateCheck = await appointmentModel.checkCalendarDatePkt(appointmentDate);
  if (!dateCheck.is_future_or_today) {
    throw new AppError(400, "Please select today or a future date.");
  }

  const { is_today, current_time_pkt, day_of_week } = dateCheck;

  const preferredDoctor = await doctorModel.findWithAreaForAlternatives(doctorId);
  if (!preferredDoctor) {
    throw new AppError(404, "Doctor not found.");
  }
  if (
    !preferredDoctor.is_verified ||
    preferredDoctor.verification_status !== VERIFICATION_STATUSES.APPROVED
  ) {
    throw new AppError(404, "Doctor is not verified.");
  }
  if (!preferredDoctor.specialization_id) {
    throw new AppError(400, "Doctor does not have a specialization assigned.");
  }
  if (preferredDoctor.latitude == null || preferredDoctor.longitude == null) {
    throw new AppError(400, "Doctor area coordinates are not configured.");
  }

  const candidates = await doctorModel.findAlternativeCandidates({
    excludedDoctorId: preferredDoctor.id,
    lat: preferredDoctor.latitude,
    lng: preferredDoctor.longitude,
    specializationId: preferredDoctor.specialization_id,
  });

  const alternatives = [];
  for (const cand of candidates) {
    const scheduleRows = await doctorModel.getAvailabilityForDay(cand.id, day_of_week);
    if (scheduleRows.length === 0) continue;

    const candidateSlots = [];
    for (const sched of scheduleRows) {
      const [startH, startM] = sched.start_time.split(":").map(Number);
      const [endH, endM] = sched.end_time.split(":").map(Number);
      let currentMinutes = startH * 60 + startM;
      const endMinutes = endH * 60 + endM;

      while (currentMinutes < endMinutes) {
        const hh = String(Math.floor(currentMinutes / 60)).padStart(2, "0");
        const mm = String(currentMinutes % 60).padStart(2, "0");
        candidateSlots.push(`${hh}:${mm}`);
        currentMinutes += 30;
      }
    }

    if (candidateSlots.length === 0) continue;

    const bookedSet = await appointmentModel.listBookedTimesSet({
      doctorId: cand.id,
      appointmentDate,
    });

    const freeSlots = candidateSlots.filter((slot) => {
      if (bookedSet.has(slot)) return false;
      if (is_today && slot <= current_time_pkt.slice(0, 5)) return false;
      return true;
    });

    if (freeSlots.length === 0) continue;

    const isSameArea = Number(cand.area_id) === Number(preferredDoctor.area_id);
    const distNum = isSameArea ? 0 : Number(cand.distance_km);

    alternatives.push({
      id: cand.id,
      name: cand.name,
      specialization: cand.specialization,
      area: cand.area,
      consultation_fee: cand.consultation_fee,
      profile_image: cand.profile_image,
      distance_km: distNum,
      distance_display: isSameArea ? "Same Area" : `${cand.distance_km} km`,
      is_same_area: isSameArea,
      availability: {
        date: appointmentDate,
        day_of_week,
        start_time: scheduleRows[0].start_time.slice(0, 5),
        end_time: scheduleRows[scheduleRows.length - 1].end_time.slice(0, 5),
        total_slots: candidateSlots.length,
        booked_slots_count: bookedSet.size,
        free_slots_count: freeSlots.length,
        next_available_slot: freeSlots[0],
        available_slots: freeSlots,
      },
    });
  }

  alternatives.sort((a, b) => {
    if (a.distance_km !== b.distance_km) return a.distance_km - b.distance_km;
    return Number(a.consultation_fee) - Number(b.consultation_fee);
  });

  const message =
    alternatives.length > 0
      ? `Found ${alternatives.length} nearby alternative doctor${
          alternatives.length > 1 ? "s" : ""
        } with available slots.`
      : "No alternative doctors found with available slots for the selected date and specialization.";

  return {
    message,
    preferred_doctor: {
      id: preferredDoctor.id,
      name: preferredDoctor.name,
      specialization: preferredDoctor.specialization,
      area: preferredDoctor.area,
    },
    date: appointmentDate,
    count: alternatives.length,
    alternatives,
  };
}

async function getOwnProfile(userId) {
  const row = await doctorModel.getOwnProfileByUserId(userId);
  if (!row) {
    throw new AppError(404, "Doctor profile not found.");
  }
  const videoConfig = getVideoProviderConfig();
  return {
    ...row,
    supports_video: Boolean(row.supports_video),
    video_feature_enabled: videoConfig.enabled,
    video_provider: videoConfig.provider,
    video_has_turn: videoConfig.hasTurn,
    video_notice: videoConfig.notice,
  };
}

async function updateOwnProfile({ userId, body }) {
  const validated = validateDoctorProfileInput(body || {});
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }
  const d = validated.data;

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const existingDoc = await doctorModel.lockProfileByUserId(userId, client);
    if (!existingDoc) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor profile not found.");
    }

    if (d.supports_video === true) {
      if (!isVideoFeatureEnabled()) {
        await client.query("ROLLBACK");
        throw new AppError(
          403,
          "Online Video Consultations are currently disabled on this deployment."
        );
      }
      if (
        !existingDoc.is_verified ||
        existingDoc.verification_status !== VERIFICATION_STATUSES.APPROVED
      ) {
        await client.query("ROLLBACK");
        throw new AppError(
          403,
          "Only PMDC-verified doctors can enable Online Video Consultations."
        );
      }
    }

    const spec = await specializationModel.findById(d.specialization_id, client);
    if (!spec) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Invalid specialization selected.");
    }

    const area = await areaModel.findById(d.area_id, client);
    if (!area) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Invalid practice area selected.");
    }

    await userModel.updateNameByIdAndRole(userId, "doctor", d.name, client);
    await doctorModel.updateOwnProfile(userId, d, client);

    const row = await doctorModel.getOwnProfileByUserId(userId, client);
    const sessionState = await userModel.findSessionStateById(row.user_id, client);
    await client.query("COMMIT");

    const videoConfig = getVideoProviderConfig();
    const profile = {
      ...row,
      supports_video: Boolean(row.supports_video),
      video_feature_enabled: videoConfig.enabled,
      video_provider: videoConfig.provider,
      video_has_turn: videoConfig.hasTurn,
      video_notice: videoConfig.notice,
    };
    // Sign auth token with users.id (row.user_id) and internal session state (never expose password_hash)
    const token = signAuthToken({
      id: row.user_id,
      name: row.name,
      phone: row.phone,
      role: row.role,
      password_hash: sessionState?.password_hash || undefined,
      token_version: sessionState?.token_version ?? undefined,
    });

    return { profile, token };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getOwnAvailability(userId) {
  const doc = await doctorModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found");
  }
  return doctorModel.getAvailabilityAll(doc.id);
}

async function getOwnAvailabilitySettings(userId) {
  const row = await doctorModel.getAvailabilitySettingsByUserId(userId);
  if (!row) {
    throw new AppError(404, "Doctor profile not found");
  }
  return {
    accepting_appointments: Boolean(row.accepting_appointments),
    avg_consultation_minutes: Number(row.avg_consultation_minutes) || 15,
  };
}

async function updateOwnAvailabilitySettings({ userId, body }) {
  const validated = validateAvailabilitySettingsInput(body);
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }
  const { accepting_appointments, avg_consultation_minutes } = validated.data;

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const existingDoc = await doctorModel.lockProfileByUserId(userId, client);
    if (!existingDoc) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor profile not found");
    }

    const updated = await doctorModel.updateAvailabilitySettingsByDoctorId(
      {
        doctorId: existingDoc.id,
        acceptingAppointments: accepting_appointments,
        avgConsultationMinutes: avg_consultation_minutes,
      },
      client
    );

    await client.query("COMMIT");

    return {
      accepting_appointments: Boolean(updated.accepting_appointments),
      avg_consultation_minutes: Number(updated.avg_consultation_minutes) || 15,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const MAX_AVAILABILITY_ENTRIES = 50;
const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

function parseTimeToSeconds(rawTime) {
  if (typeof rawTime !== "string") return null;
  const trimmed = rawTime.trim();
  const match = TIME_24H_REGEX.exec(trimmed);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] ? Number(match[3]) : 0;
  return { normalized: trimmed, totalSeconds: h * 3600 + m * 60 + s };
}

async function updateOwnAvailability({ userId, availability }) {
  if (!Array.isArray(availability)) {
    throw new AppError(400, "Availability must be an array");
  }
  if (availability.length > MAX_AVAILABILITY_ENTRIES) {
    throw new AppError(400, `Availability cannot exceed ${MAX_AVAILABILITY_ENTRIES} schedule entries.`);
  }

  const normalizedEntries = [];
  for (const item of availability) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new AppError(400, "Each availability entry must be an object");
    }
    const { day_of_week, start_time, end_time, is_available } = item;
    if (day_of_week === undefined || start_time === undefined || end_time === undefined) {
      throw new AppError(400, "Day, start time and end time are required");
    }
    const day = Number(day_of_week);
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new AppError(400, "day_of_week must be between 0 and 6");
    }
    const startParsed = parseTimeToSeconds(start_time);
    const endParsed = parseTimeToSeconds(end_time);
    if (!startParsed || !endParsed) {
      throw new AppError(400, "Start time and end time must be valid HH:MM or HH:MM:SS 24-hour strings");
    }
    if (startParsed.totalSeconds >= endParsed.totalSeconds) {
      throw new AppError(400, "End time must be later than start time");
    }
    if (typeof is_available !== "boolean") {
      throw new AppError(400, "is_available must be true or false");
    }
    normalizedEntries.push({
      day_of_week: day,
      start_time: startParsed.normalized,
      end_time: endParsed.normalized,
      is_available,
      _startSeconds: startParsed.totalSeconds,
      _endSeconds: endParsed.totalSeconds,
    });
  }

  const intervalsByDay = new Map();
  for (const entry of normalizedEntries) {
    if (!intervalsByDay.has(entry.day_of_week)) {
      intervalsByDay.set(entry.day_of_week, []);
    }
    intervalsByDay.get(entry.day_of_week).push(entry);
  }
  for (const [, dayEntries] of intervalsByDay) {
    dayEntries.sort((a, b) => a._startSeconds - b._startSeconds || a._endSeconds - b._endSeconds);
    for (let i = 1; i < dayEntries.length; i += 1) {
      const prev = dayEntries[i - 1];
      const curr = dayEntries[i];
      if (curr._startSeconds < prev._endSeconds) {
        throw new AppError(
          400,
          "Availability intervals on the same day cannot overlap or duplicate."
        );
      }
    }
  }

  const sanitizedEntries = normalizedEntries.map(
    ({ day_of_week, start_time, end_time, is_available }) => ({
      day_of_week,
      start_time,
      end_time,
      is_available,
    })
  );

  const client = await defaultDb.connect();
  let transactionStarted = false;
  try {
    const doc = await doctorModel.findByUserId(userId, client);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found");
    }

    await client.query("BEGIN");
    transactionStarted = true;

    await doctorModel.replaceAvailability(doc.id, sanitizedEntries, client);

    await client.query("COMMIT");
    transactionStarted = false;

    return doctorModel.getAvailabilityAll(doc.id);
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
}

async function getOwnPaymentMethods(userId) {
  const doc = await doctorModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found.");
  }
  return paymentMethodModel.listAllForDoctor(doc.id);
}

async function saveOwnPaymentMethod({ userId, body }) {
  const doc = await doctorModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found.");
  }

  const method = typeof body?.method === "string" ? body.method.trim().toLowerCase() : "";
  if (!ALLOWED_PAYMENT_METHODS.includes(method)) {
    throw new AppError(400, "Invalid payment method.");
  }

  const accountTitle = typeof body?.account_title === "string" ? body.account_title.trim() : null;
  const accountNumber =
    typeof body?.account_number === "string" ? body.account_number.trim() : null;
  const iban = typeof body?.iban === "string" ? body.iban.trim() : null;
  const bankName = typeof body?.bank_name === "string" ? body.bank_name.trim() : null;
  const instructions = typeof body?.instructions === "string" ? body.instructions.trim() : null;
  const isEnabled = body?.is_enabled === undefined ? true : body.is_enabled;

  if (typeof isEnabled !== "boolean") {
    throw new AppError(400, "is_enabled must be true or false.");
  }

  if (method !== "cash") {
    if (!accountTitle || !accountNumber) {
      throw new AppError(400, "Account title and account number are required.");
    }
    if (method === "bank_transfer" && !bankName && !iban) {
      throw new AppError(400, "Bank name or IBAN is required for bank transfer.");
    }
  }

  return paymentMethodModel.upsertForDoctor({
    doctorId: doc.id,
    method,
    accountTitle,
    accountNumber,
    iban,
    bankName,
    instructions,
    isEnabled,
  });
}

module.exports = {
  listPublicDoctors,
  searchPublicDoctors,
  getPublicDoctor,
  getPublicAvailability,
  getPublicBookedSlots,
  getAlternativeDoctors,
  getOwnProfile,
  updateOwnProfile,
  getOwnAvailability,
  getOwnAvailabilitySettings,
  updateOwnAvailabilitySettings,
  updateOwnAvailability,
  getOwnPaymentMethods,
  saveOwnPaymentMethod,
};
