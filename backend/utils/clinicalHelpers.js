const patientModel = require("../models/patientModel");
const doctorModel = require("../models/doctorModel");
const familyMemberModel = require("../models/familyMemberModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { AppError } = require("./responseUtils");

function getClientIp(req) {
  return (
    req.ip ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    null
  );
}

function parsePaginationParams(
  query,
  { defaultLimit = 25, maxLimit = 100 } = {}
) {
  const rawLimit = query?.limit;
  const rawOffset = query?.offset;

  let parsedLimit = defaultLimit;
  if (rawLimit !== undefined && rawLimit !== "") {
    const trimmed = String(rawLimit).trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw new AppError(400, `limit must be an integer between 1 and ${maxLimit}.`);
    }
    parsedLimit = Number(trimmed);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maxLimit) {
      throw new AppError(400, `limit must be an integer between 1 and ${maxLimit}.`);
    }
  }

  let parsedOffset = 0;
  if (rawOffset !== undefined && rawOffset !== "") {
    const trimmedOffset = String(rawOffset).trim();
    if (!/^(?:0|[1-9]\d*)$/.test(trimmedOffset)) {
      throw new AppError(400, "offset must be a non-negative integer.");
    }
    parsedOffset = Number(trimmedOffset);
    if (!Number.isSafeInteger(parsedOffset) || parsedOffset < 0 || parsedOffset > MAX_PG_INT4) {
      throw new AppError(400, "offset must be a non-negative integer.");
    }
  }

  return { limit: parsedLimit, offset: parsedOffset };
}

async function parseFamilyScopeFilters(query, patientId, db) {
  const rawScope =
    query?.family_member_scope === undefined || query?.family_member_scope === ""
      ? null
      : String(query.family_member_scope).trim().toLowerCase();

  let familyMemberId = null;
  if (
    query?.family_member_id !== undefined &&
    query?.family_member_id !== null &&
    query?.family_member_id !== ""
  ) {
    const parsedId = parsePositiveId(query.family_member_id);
    if (!parsedId) {
      throw new AppError(400, "Invalid family member ID filter.");
    }
    const member = await familyMemberModel.findOwnedById(
      { memberId: parsedId, patientId, activeOnly: false },
      db
    );
    if (!member) {
      throw new AppError(404, "Family member profile not found.");
    }
    familyMemberId = parsedId;
  }

  let familyMemberScope = rawScope;
  if (!familyMemberScope) {
    familyMemberScope = familyMemberId ? "member" : "all";
  }

  if (!["all", "self", "member"].includes(familyMemberScope)) {
    throw new AppError(
      400,
      "Invalid family_member_scope. Allowed values: all, self, member."
    );
  }

  if (familyMemberScope === "member" && !familyMemberId) {
    throw new AppError(
      400,
      "family_member_id is required when family_member_scope is 'member'."
    );
  }
  if (familyMemberScope === "self") {
    familyMemberId = null;
  }

  return { familyMemberScope, familyMemberId };
}

async function requirePatientIdByUserId(userId, db) {
  const patientId = await patientModel.findPatientIdByUserId(userId, db);
  if (!patientId) {
    throw new AppError(404, "Patient profile not found.");
  }
  return patientId;
}

async function requireApprovedDoctorByUserId(userId, db) {
  const doctor = await doctorModel.findVerificationStatusByUserId(userId, db);
  if (!doctor) {
    throw new AppError(404, "Doctor profile not found.");
  }
  if (doctor.is_verified !== true || doctor.verification_status !== "approved") {
    throw new AppError(
      403,
      "Only PMDC-verified and approved doctors can access clinical records or issue prescriptions."
    );
  }
  return doctor;
}

function computeAgeYearsPkt(dobStr, todayStr) {
  if (!dobStr || !todayStr) return null;
  const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dobStr));
  const todayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(todayStr));
  if (!dobMatch || !todayMatch) return null;

  const birthYear = Number(dobMatch[1]);
  const birthMonth = Number(dobMatch[2]);
  const birthDay = Number(dobMatch[3]);
  const curYear = Number(todayMatch[1]);
  const curMonth = Number(todayMatch[2]);
  const curDay = Number(todayMatch[3]);

  let age = curYear - birthYear;
  if (curMonth < birthMonth || (curMonth === birthMonth && curDay < birthDay)) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}

/**
 * Best-effort audit telemetry for denied access paths so 403/404 denials still
 * fire even if telemetry logging fails, while surfacing the failure in logs.
 */
async function safeInsertAuditLog(payload, db) {
  try {
    return await medicalRecordModel.insertAuditLog(payload, db);
  } catch (err) {
    console.error("[ClinicalAudit] Denied-access audit log write failed:", err?.message || "unknown error");
    return null;
  }
}

module.exports = {
  getClientIp,
  parsePaginationParams,
  parseFamilyScopeFilters,
  requirePatientIdByUserId,
  requireApprovedDoctorByUserId,
  computeAgeYearsPkt,
  safeInsertAuditLog,
};
