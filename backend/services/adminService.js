const bcrypt = require("bcryptjs");
const defaultDb = require("../config/db");
const userModel = require("../models/userModel");
const patientModel = require("../models/patientModel");
const doctorModel = require("../models/doctorModel");
const appointmentModel = require("../models/appointmentModel");
const reviewModel = require("../models/reviewModel");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const { VERIFICATION_STATUSES, recordVerificationAuditLog } = require("./verificationService");
const { notifyPatientOnStatusChange } = require("./notificationService");
const paymentService = require("./paymentService");
const { isVideoFeatureEnabled } = require("./videoService");
const {
  normalizePakistaniPhone,
  getPhoneLookupCandidates,
  normalizeOptionalEmail,
  validateAreaName,
} = require("../utils/validationUtils");
const { AppError } = require("../utils/responseUtils");

async function getStats() {
  const docStats = await doctorModel.countStats();
  const totalPatients = await userModel.countPatients();
  const apptStats = await appointmentModel.countAdminStats();
  return {
    total_doctors: docStats.total_doctors,
    verified_doctors: docStats.verified_doctors,
    total_patients: totalPatients,
    ...apptStats,
  };
}

async function listDoctors(pagination = {}) {
  return doctorModel.listAdminDoctors({ ...pagination, withMeta: true });
}

async function addDoctor({ adminUserId, body }) {
  const {
    name,
    email,
    phone,
    password,
    specialization_id,
    area_id,
    qualification,
    experience,
    consultation_fee,
    clinic_name,
    address,
    bio,
    profile_image,
    is_verified,
  } = body || {};

  if (!name || !String(name).trim() || !phone || !password || !specialization_id || !area_id) {
    throw new AppError(400, "Name, phone, password, specialization and area are required");
  }

  const phoneCheck = normalizePakistaniPhone(phone);
  if (!phoneCheck.ok) {
    throw new AppError(400, phoneCheck.message);
  }
  const canonicalPhone = phoneCheck.phone;
  const phoneCandidates = getPhoneLookupCandidates(canonicalPhone);

  const emailCheck = normalizeOptionalEmail(email);
  if (!emailCheck.ok) {
    throw new AppError(400, emailCheck.message);
  }
  const normalizedEmail = emailCheck.email;

  if (typeof password !== "string" || password.length < 6) {
    throw new AppError(400, "Password must be at least 6 characters long");
  }

  const client = await defaultDb.connect();
  try {
    const spec = await specializationModel.findById(specialization_id, client);
    if (!spec) throw new AppError(400, "Invalid specialization");

    const area = await areaModel.findById(area_id, client);
    if (!area) throw new AppError(400, "Invalid area");

    const existingUser = await userModel.findByPhoneOrEmailCandidates(
      { phoneCandidates, email: normalizedEmail },
      client
    );
    if (existingUser) {
      throw new AppError(409, "User with this phone or email already exists");
    }

    const doctorExperience =
      experience === undefined || experience === null || experience === "" ? 0 : Number(experience);
    if (!Number.isInteger(doctorExperience) || doctorExperience < 0) {
      throw new AppError(400, "Experience must be a valid number");
    }

    const doctorFee =
      consultation_fee === undefined || consultation_fee === null || consultation_fee === ""
        ? 0
        : Number(consultation_fee);
    if (!Number.isFinite(doctorFee) || doctorFee < 0) {
      throw new AppError(400, "Consultation fee must be a valid number");
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const initialVerified = is_verified === true;
    const initialStatus = initialVerified
      ? VERIFICATION_STATUSES.APPROVED
      : VERIFICATION_STATUSES.NOT_SUBMITTED;

    await client.query("BEGIN");

    const user = await userModel.createUser(
      {
        name: String(name).trim(),
        email: normalizedEmail,
        phone: canonicalPhone,
        hashedPassword,
        role: "doctor",
      },
      client
    );

    const doctor = await doctorModel.createAdminDoctor(
      {
        userId: user.id,
        specializationId: specialization_id,
        areaId: area_id,
        qualification: qualification || null,
        experience: doctorExperience,
        consultationFee: doctorFee,
        clinicName: clinic_name || null,
        address: address || null,
        bio: bio || null,
        profileImage: profile_image || null,
        isVerified: initialVerified,
        verificationStatus: initialStatus,
        verifiedAt: initialVerified ? new Date() : null,
        verifiedBy: initialVerified ? adminUserId : null,
      },
      client
    );

    await recordVerificationAuditLog(client, {
      doctorId: doctor.id,
      actorUserId: adminUserId,
      actorRole: "admin",
      action: initialVerified ? "admin_created_verified" : "admin_created_pending",
      previousStatus: null,
      newStatus: initialStatus,
      reason: initialVerified
        ? "Doctor account created and verified via admin management."
        : "Doctor account created via admin management pending verification.",
    });

    await client.query("COMMIT");

    return {
      id: doctor.id,
      user_id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      specialization_id: doctor.specialization_id,
      area_id: doctor.area_id,
      qualification: doctor.qualification,
      experience: doctor.experience,
      consultation_fee: doctor.consultation_fee,
      clinic_name: doctor.clinic_name,
      address: doctor.address,
      bio: doctor.bio,
      profile_image: doctor.profile_image,
      is_verified: doctor.is_verified,
      verification_status: doctor.verification_status,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { });
    if (error && error.code === "23505") {
      throw new AppError(409, "User with this phone or email already exists");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function editDoctor({ adminUserId, doctorId, body }) {
  const {
    name,
    email,
    phone,
    specialization_id,
    area_id,
    qualification,
    experience,
    consultation_fee,
    clinic_name,
    address,
    bio,
    profile_image,
  } = body || {};

  if (!name?.trim() || !phone?.trim() || !specialization_id || !area_id) {
    throw new AppError(400, "Name, phone, specialization and area are required");
  }

  const phoneCheck = normalizePakistaniPhone(phone);
  if (!phoneCheck.ok) {
    throw new AppError(400, phoneCheck.message);
  }
  const canonicalPhone = phoneCheck.phone;
  const phoneCandidates = getPhoneLookupCandidates(canonicalPhone);

  const emailCheck = normalizeOptionalEmail(email);
  if (!emailCheck.ok) {
    throw new AppError(400, emailCheck.message);
  }
  const normalizedEmail = emailCheck.email;

  const client = await defaultDb.connect();
  let transactionStarted = false;
  try {
    const currentDoc = await doctorModel.findWithUserDetailsById(doctorId, client);
    if (!currentDoc) {
      throw new AppError(404, "Doctor not found");
    }

    const spec = await specializationModel.findById(specialization_id, client);
    if (!spec) throw new AppError(400, "Invalid specialization");

    const area = await areaModel.findById(area_id, client);
    if (!area) throw new AppError(400, "Invalid area");

    const existingUser = await userModel.findCombinedConflictExcludingUser(
      { userId: currentDoc.user_id, phoneCandidates, email: normalizedEmail },
      client
    );
    if (existingUser) {
      throw new AppError(409, "This phone number or email is already in use");
    }

    const doctorExperience =
      experience === "" || experience === undefined || experience === null ? 0 : Number(experience);
    if (!Number.isInteger(doctorExperience) || doctorExperience < 0) {
      throw new AppError(400, "Experience must be a non-negative whole number");
    }

    const doctorFee =
      consultation_fee === "" || consultation_fee === undefined || consultation_fee === null
        ? 0
        : Number(consultation_fee);
    if (!Number.isFinite(doctorFee) || doctorFee < 0) {
      throw new AppError(400, "Consultation fee must be a valid non-negative number");
    }

    await client.query("BEGIN");
    transactionStarted = true;

    await userModel.updateIdentityById(
      {
        userId: currentDoc.user_id,
        name: name.trim(),
        email: normalizedEmail,
        phone: canonicalPhone,
      },
      client
    );

    const updatedDoctor = await doctorModel.updateAdminDoctorById(
      doctorId,
      {
        specializationId: Number(specialization_id),
        areaId: Number(area_id),
        qualification: qualification?.trim() || null,
        experience: doctorExperience,
        consultationFee: doctorFee,
        clinicName: clinic_name?.trim() || null,
        address: address?.trim() || null,
        bio: bio?.trim() || null,
        profileImage: profile_image?.trim() || null,
      },
      client
    );

    const detailsChanged =
      currentDoc.user_name !== name.trim() ||
      currentDoc.user_phone !== canonicalPhone ||
      (currentDoc.user_email || null) !== normalizedEmail ||
      Number(currentDoc.specialization_id) !== Number(specialization_id) ||
      Number(currentDoc.area_id) !== Number(area_id) ||
      (currentDoc.qualification || null) !== (qualification?.trim() || null) ||
      (currentDoc.clinic_name || null) !== (clinic_name?.trim() || null);

    if (detailsChanged) {
      await recordVerificationAuditLog(client, {
        doctorId,
        actorUserId: adminUserId,
        actorRole: "admin",
        action: "admin_profile_updated",
        previousStatus: currentDoc.verification_status,
        newStatus: currentDoc.verification_status,
        reason: "Doctor profile details updated via admin management.",
      });
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return {
      ...updatedDoctor,
      name: name.trim(),
      phone: canonicalPhone,
      email: normalizedEmail,
    };
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => { });
    }
    if (error && error.code === "23505") {
      throw new AppError(409, "This phone number or email is already in use");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function verifyDoctor({ doctorId, adminUserId }) {
  const prev = await doctorModel.findStatusById(doctorId);
  if (!prev) throw new AppError(404, "Doctor not found");

  const updated = await doctorModel.legacyVerifyById(doctorId, adminUserId);

  await recordVerificationAuditLog(defaultDb, {
    doctorId,
    actorUserId: adminUserId,
    actorRole: "admin",
    action: "legacy_admin_verify",
    previousStatus: prev.verification_status,
    newStatus: VERIFICATION_STATUSES.APPROVED,
    reason: "Verified via admin doctor management action.",
  });

  return updated;
}

async function unverifyDoctor({ doctorId, adminUserId }) {
  const prev = await doctorModel.findStatusById(doctorId);
  if (!prev) throw new AppError(404, "Doctor not found");

  const updated = await doctorModel.legacyUnverifyById(doctorId);

  await recordVerificationAuditLog(defaultDb, {
    doctorId,
    actorUserId: adminUserId,
    actorRole: "admin",
    action: "legacy_admin_unverify",
    previousStatus: prev.verification_status,
    newStatus: VERIFICATION_STATUSES.PENDING,
    reason: "Verification removed via admin doctor management action.",
  });

  return updated;
}

async function deactivateDoctor({ doctorId, adminUserId }) {
  const prev = await doctorModel.findStatusById(doctorId);
  if (!prev) throw new AppError(404, "Doctor not found.");

  const updated = await doctorModel.deactivateById(doctorId);

  await recordVerificationAuditLog(defaultDb, {
    doctorId,
    actorUserId: adminUserId,
    actorRole: "admin",
    action: "suspended",
    previousStatus: prev.verification_status,
    newStatus: VERIFICATION_STATUSES.SUSPENDED,
    reason: "Deactivated via admin doctor management action.",
  });

  return updated;
}

async function deleteDoctor(doctorId) {
  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const doc = await doctorModel.lockUserInfoForDelete(doctorId, client);
    if (!doc) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor not found.");
    }

    const totalAppointments = await appointmentModel.countByDoctorId(doctorId, client);
    if (totalAppointments > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `"${doc.name}" has ${totalAppointments} appointment record${totalAppointments !== 1 ? "s" : ""
        } and cannot be permanently deleted. Use Deactivate to hide this doctor from public listings while preserving all records.`,
        { extra: { appointment_count: totalAppointments } }
      );
    }

    const totalReviews = await reviewModel.countByDoctorId(doctorId, client);
    if (totalReviews > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `"${doc.name}" has ${totalReviews} review record${totalReviews !== 1 ? "s" : ""
        } and cannot be permanently deleted.`,
        { extra: { review_count: totalReviews } }
      );
    }

    const financialRefs = await doctorModel.countFinancialReferencesForDoctor(
      { doctorId, userId: doc.user_id },
      client
    );
    if (financialRefs > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `"${doc.name}" has payment or financial history (${financialRefs} record${financialRefs !== 1 ? "s" : ""
        }) and cannot be permanently deleted. Use Deactivate to hide this doctor while preserving financial records.`,
        { extra: { financial_record_count: financialRefs } }
      );
    }

    const externalDocs = await doctorModel.countExternalVerificationDocsUploadedByUser(
      doctorId,
      doc.user_id,
      client
    );
    if (externalDocs > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `"${doc.name}" cannot be permanently deleted because user-uploaded verification records reference this account. Use Deactivate instead.`
      );
    }

    await doctorModel.deleteDoctorAndAvailability(doctorId, client);
    await userModel.deleteUserById(doc.user_id, client);
    await client.query("COMMIT");

    return { doctorName: doc.name, deleted_doctor_id: doctorId };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { });
    if (error && error.code === "23503") {
      throw new AppError(
        409,
        "Cannot permanently delete this doctor because related payment, verification, or audit records reference this account. Use Deactivate instead."
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listPatients(pagination = {}) {
  return patientModel.listAdminPatients({ ...pagination, withMeta: true });
}

async function listAppointments(pagination = {}) {
  const paginated = await appointmentModel.listAdminAppointments({
    ...pagination,
    withMeta: true,
  });
  return {
    video_feature_enabled: isVideoFeatureEnabled(),
    ...paginated,
  };
}

async function updateAppointmentStatus({ appointmentId, status }) {
  const allowedStatuses = ["pending", "confirmed", "cancelled", "completed"];
  if (!allowedStatuses.includes(status)) {
    throw new AppError(400, "Invalid appointment status");
  }

  const updated = await appointmentModel.updateStatusByAdmin({ appointmentId, status });
  if (!updated) throw new AppError(404, "Appointment not found");

  if (status === "cancelled") {
    const payClient = await defaultDb.connect();
    try {
      await payClient.query("BEGIN");
      await paymentService.cancelPendingPaymentForAppointmentInTx(payClient, {
        appointmentId: updated.id,
        actorRole: "admin",
        notes: "Pending payment cancelled due to admin appointment cancellation.",
      });
      await payClient.query("COMMIT");
    } catch (payCancelError) {
      await payClient.query("ROLLBACK").catch(() => { });
      if (!payCancelError || payCancelError.code !== "42P01") {
        console.error("Admin cancel payment cleanup error:", payCancelError.message);
      }
    } finally {
      payClient.release();
    }
  }

  if (status === "confirmed" || status === "cancelled") {
    try {
      await notifyPatientOnStatusChange(defaultDb, updated.id, status, { actorRole: "admin" });
    } catch (notifError) {
      console.error("Admin status notification error:", notifError.message);
    }
  }

  return updated;
}

async function listSpecializations() {
  return specializationModel.listAdminSpecializations();
}

async function addSpecialization(rawName) {
  if (!rawName || !rawName.trim()) {
    throw new AppError(400, "Specialization name is required.");
  }
  try {
    return await specializationModel.createSpecialization(rawName.trim());
  } catch (error) {
    if (error && error.code === "23505") {
      throw new AppError(409, "A specialization with this name already exists.");
    }
    throw error;
  }
}

async function editSpecialization({ specId, rawName }) {
  if (!rawName || !rawName.trim()) {
    throw new AppError(400, "Specialization name is required.");
  }
  try {
    const updated = await specializationModel.updateSpecialization(specId, rawName.trim());
    if (!updated) throw new AppError(404, "Specialization not found.");
    return updated;
  } catch (error) {
    if (error && error.code === "23505") {
      throw new AppError(409, "A specialization with this name already exists.");
    }
    throw error;
  }
}

async function deleteSpecialization(specId) {
  const count = await specializationModel.countDoctorReferences(specId);
  if (count > 0) {
    throw new AppError(
      409,
      `Cannot delete — ${count} doctor${count !== 1 ? "s are" : " is"} using this specialization.`
    );
  }
  const deleted = await specializationModel.deleteSpecialization(specId);
  if (!deleted) throw new AppError(404, "Specialization not found.");
  return deleted;
}

async function listAreas() {
  return areaModel.listAdminAreas();
}

async function addArea(rawName) {
  const validated = validateAreaName(rawName);
  if (!validated.ok) throw new AppError(400, validated.message);

  const dup = await areaModel.findByNameCaseInsensitive(validated.name);
  if (dup) throw new AppError(409, "An area with this name already exists.");

  try {
    return await areaModel.createArea(validated.name);
  } catch (error) {
    if (error && error.code === "23505") {
      throw new AppError(409, "An area with this name already exists.");
    }
    throw error;
  }
}

async function editArea({ areaId, rawName }) {
  const validated = validateAreaName(rawName);
  if (!validated.ok) throw new AppError(400, validated.message);

  const existing = await areaModel.findById(areaId);
  if (!existing) throw new AppError(404, "Area not found.");

  const dup = await areaModel.findByNameCaseInsensitive(validated.name, areaId);
  if (dup) throw new AppError(409, "An area with this name already exists.");

  try {
    const updated = await areaModel.updateArea(areaId, validated.name);
    if (!updated) throw new AppError(404, "Area not found.");
    return updated;
  } catch (error) {
    if (error && error.code === "23505") {
      throw new AppError(409, "An area with this name already exists.");
    }
    throw error;
  }
}

async function deleteArea(areaId) {
  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const lockedArea = await areaModel.lockForUpdate(areaId, client);
    if (!lockedArea) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Area not found.");
    }

    const count = await areaModel.countDoctorReferences(areaId, client);
    if (count > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `Cannot delete — ${count} doctor${count !== 1 ? "s are" : " is"} assigned to this area.`
      );
    }

    const deleted = await areaModel.deleteArea(areaId, client);
    if (!deleted) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Area not found.");
    }

    await client.query("COMMIT");
    return deleted;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { });
    if (error && error.code === "23503") {
      throw new AppError(409, "Cannot delete — this area is currently referenced by existing records.");
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getStats,
  listDoctors,
  addDoctor,
  editDoctor,
  verifyDoctor,
  unverifyDoctor,
  deactivateDoctor,
  deleteDoctor,
  listPatients,
  listAppointments,
  updateAppointmentStatus,
  listSpecializations,
  addSpecialization,
  editSpecialization,
  deleteSpecialization,
  listAreas,
  addArea,
  editArea,
  deleteArea,
};
