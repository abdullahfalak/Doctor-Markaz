const defaultDb = require("../config/db");
const { isDeployedEnvironment } = require("../config/env");
const { cloudinary, hasCloudinary } = require("../config/cloudinary");
const appointmentModel = require("../models/appointmentModel");
const familyMemberModel = require("../models/familyMemberModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const prescriptionModel = require("../models/prescriptionModel");
const {
  validateUploadedPrivateDocumentFile,
  storePrivateDocumentFile,
  deleteStoredPrivateFile,
  readPrivateDocumentFileBuffer,
} = require("./privateStorage");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { getTodayPktDateString } = require("../utils/dateUtils");
const {
  ALLOWED_MEDICAL_RECORD_TYPES,
  validateMedicalRecordInput,
} = require("../utils/validationUtils");
const {
  parseFamilyScopeFilters,
  requirePatientIdByUserId,
  requireApprovedDoctorByUserId,
  computeAgeYearsPkt,
  safeInsertAuditLog,
} = require("../utils/clinicalHelpers");
const { AppError } = require("../utils/responseUtils");

async function listPatientRecords({ userId, query = {}, limit = 25, offset = 0 }) {
  const patientId = await requirePatientIdByUserId(userId);
  const { familyMemberScope, familyMemberId } = await parseFamilyScopeFilters(
    query,
    patientId,
    defaultDb
  );

  let recordType = null;
  if (
    query.record_type !== undefined &&
    query.record_type !== null &&
    String(query.record_type).trim() !== ""
  ) {
    const normalized = String(query.record_type).trim().toLowerCase();
    if (!ALLOWED_MEDICAL_RECORD_TYPES.has(normalized)) {
      throw new AppError(400, "Invalid record_type filter.");
    }
    recordType = normalized;
  }

  let appointmentId = null;
  if (
    query.appointment_id !== undefined &&
    query.appointment_id !== null &&
    String(query.appointment_id).trim() !== ""
  ) {
    const parsedApptId = parsePositiveId(String(query.appointment_id), { max: MAX_PG_INT4 });
    if (!parsedApptId) {
      throw new AppError(400, "Invalid appointment_id filter.");
    }
    appointmentId = parsedApptId;
  }

  return medicalRecordModel.listByPatient({
    patientId,
    familyMemberScope,
    familyMemberId,
    recordType,
    appointmentId,
    limit,
    offset,
  });
}

async function createPatientRecord({ userId, body, file, clientIp }) {
  const validated = validateMedicalRecordInput(body, {
    isPatch: false,
    hasFile: Boolean(file),
  });
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  let validatedFile = null;
  if (file) {
    const fileCheck = validateUploadedPrivateDocumentFile(file, {
      oversizedStatus: 413,
      unsupportedMediaStatus: 415,
    });
    if (!fileCheck.ok) {
      throw new AppError(fileCheck.status, fileCheck.message);
    }
    validatedFile = fileCheck;
  }

  const patientId = await requirePatientIdByUserId(userId);
  const { familyMemberId, appointmentId } = validated.data;

  if (familyMemberId !== null) {
    const member = await familyMemberModel.findOwnedById({
      memberId: familyMemberId,
      patientId,
      activeOnly: false,
    });
    if (!member) {
      throw new AppError(404, "Family member profile not found.");
    }
    if (!member.is_active) {
      throw new AppError(
        400,
        "Cannot upload medical records for an inactive family member profile."
      );
    }
    if (member.consent_confirmed !== true) {
      throw new AppError(
        403,
        "Guardian consent must be confirmed for this family member before uploading medical records."
      );
    }
  }

  if (appointmentId !== null) {
    const appt = await appointmentModel.findBasicScopeById(appointmentId);
    if (!appt || Number(appt.patient_id) !== Number(patientId)) {
      throw new AppError(404, "Appointment not found.");
    }
    const apptMemberId = appt.family_member_id ? Number(appt.family_member_id) : null;
    if (apptMemberId !== familyMemberId) {
      throw new AppError(
        400,
        "Selected appointment does not match the selected patient or family member profile."
      );
    }
  }

  let storedFile = null;
  if (file && validatedFile) {
    storedFile = await storePrivateDocumentFile({
      file,
      validatedFile,
      ownerId: patientId,
      bucket: "medical_record",
      filePrefix: "rec",
      isProduction: isDeployedEnvironment(),
      hasCloudinary,
      cloudinary,
    });
  }

  try {
    return await medicalRecordModel.createRecord({
      patientId,
      familyMemberId,
      appointmentId,
      uploadedByUserId: userId,
      recordType: validated.data.recordType,
      title: validated.data.title,
      recordDate: validated.data.recordDate,
      facilityName: validated.data.facilityName,
      notes: validated.data.notes,
      storageProvider: storedFile ? storedFile.storage_provider : null,
      storageKey: storedFile ? storedFile.storage_key : null,
      resourceType: storedFile ? storedFile.resource_type : null,
      mimeType: validatedFile ? validatedFile.canonicalMime : null,
      originalFilename: validatedFile ? validatedFile.safeDisplayFilename : null,
      fileSizeBytes: file ? file.size : null,
      shareWithDoctors: validated.data.shareWithDoctors,
      actorRole: "patient",
      ipAddress: clientIp,
    });
  } catch (err) {
    if (storedFile) {
      await deleteStoredPrivateFile({
        doc: storedFile,
        hasCloudinary,
        cloudinary,
        bucket: "medical_record",
      });
    }
    throw err;
  }
}

async function getPatientRecord({ userId, recordId, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const record = await medicalRecordModel.findOwnedById({ recordId, patientId });
  if (!record) {
    throw new AppError(404, "Medical record not found.");
  }

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "patient",
    patientId,
    familyMemberId: record.family_member_id,
    appointmentId: record.appointment_id,
    resourceType: "medical_record",
    resourceId: record.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return record;
}

async function updatePatientRecord({ userId, recordId, body, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const existing = await medicalRecordModel.findOwnedById({ recordId, patientId });
  if (!existing) {
    throw new AppError(404, "Medical record not found.");
  }

  const validated = validateMedicalRecordInput(body, {
    isPatch: true,
    hasFile: existing.has_file,
  });
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const mergedNotes =
    validated.data.notes !== undefined ? validated.data.notes : existing.notes;
  if (!existing.has_file && !mergedNotes) {
    throw new AppError(
      400,
      "Cannot remove notes from a medical record without an attached private file."
    );
  }

  const updated = await medicalRecordModel.updateOwnedRecord({
    recordId,
    patientId,
    recordType:
      validated.data.recordType !== undefined
        ? validated.data.recordType
        : existing.record_type,
    title: validated.data.title !== undefined ? validated.data.title : existing.title,
    recordDate:
      validated.data.recordDate !== undefined
        ? validated.data.recordDate
        : existing.record_date,
    facilityName:
      validated.data.facilityName !== undefined
        ? validated.data.facilityName
        : existing.facility_name,
    notes: mergedNotes,
    shareWithDoctors:
      validated.data.shareWithDoctors !== undefined
        ? validated.data.shareWithDoctors
        : existing.share_with_doctors,
    actorUserId: userId,
    actorRole: "patient",
    ipAddress: clientIp,
  });

  if (!updated) {
    throw new AppError(404, "Medical record not found.");
  }

  return updated;
}

async function deletePatientRecord({ userId, recordId, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const deleted = await medicalRecordModel.softDeleteOwnedRecord({
    recordId,
    patientId,
    actorUserId: userId,
    actorRole: "patient",
    ipAddress: clientIp,
  });
  if (!deleted) {
    throw new AppError(404, "Medical record not found.");
  }
  return deleted;
}

async function streamPatientRecordFile({ userId, recordId, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const owned = await medicalRecordModel.findOwnedById({ recordId, patientId });
  if (!owned) {
    throw new AppError(404, "Medical record not found.");
  }

  const descriptor = await medicalRecordModel.findFileDescriptorByIdForPatient({
    recordId,
    patientId,
  });
  if (!descriptor) {
    throw new AppError(404, "This medical record does not have an attached file.");
  }

  const buffer = await readPrivateDocumentFileBuffer({
    doc: descriptor,
    hasCloudinary,
    cloudinary,
    bucket: "medical_record",
  });

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "patient",
    patientId,
    familyMemberId: owned.family_member_id,
    appointmentId: owned.appointment_id,
    resourceType: "medical_record",
    resourceId: owned.id,
    action: "downloaded",
    ipAddress: clientIp,
  });

  return { buffer, descriptor };
}

async function getDoctorAppointmentMedicalContext({
  userId,
  appointmentId,
  limit = 25,
  offset = 0,
  clientIp,
}) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const appt = await appointmentModel.findClinicalContextAppointment(appointmentId);
  if (!appt) {
    throw new AppError(404, "Appointment not found.");
  }

  if (Number(appt.doctor_id) !== Number(doctor.id)) {
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      appointmentId: appt.id,
      resourceType: "medical_context",
      resourceId: appt.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "You are not authorized to access clinical context for this appointment."
    );
  }

  if (!["confirmed", "completed"].includes(appt.status)) {
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      appointmentId: appt.id,
      resourceType: "medical_context",
      resourceId: appt.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "Clinical context is only available for confirmed or completed appointments."
    );
  }

  const isFamilyMember = appt.family_member_id !== null;
  const canViewHistoricalRecords =
    !isFamilyMember ||
    (appt.family_member_can_view_records === true &&
      appt.family_member_is_active === true &&
      appt.family_member_consent_confirmed === true);

  const todayPkt = getTodayPktDateString();
  const subjectDob = isFamilyMember ? appt.family_member_dob : appt.patient_self_dob;

  const subjectPatient = isFamilyMember
    ? {
      scope: "family_member",
      patient_id: appt.patient_id,
      family_member_id: appt.family_member_id,
      full_name: appt.family_member_name,
      relationship: appt.family_member_relationship,
      age_years: computeAgeYearsPkt(subjectDob, todayPkt),
      gender: appt.family_member_gender,
      blood_group: canViewHistoricalRecords ? appt.family_member_blood_group : null,
      allergies_summary: canViewHistoricalRecords ? appt.family_member_allergies_summary : null,
      chronic_conditions_summary: canViewHistoricalRecords
        ? appt.family_member_chronic_conditions_summary
        : null,
      can_view_records: canViewHistoricalRecords,
    }
    : {
      scope: "self",
      patient_id: appt.patient_id,
      family_member_id: null,
      full_name: appt.patient_self_name,
      relationship: "self",
      age_years: computeAgeYearsPkt(subjectDob, todayPkt),
      gender: appt.patient_self_gender,
      can_view_records: true,
    };

  const doctorSnapshot = {
    doctor_name: appt.doctor_name || null,
    doctor_pmdc: appt.doctor_pmdc || null,
    doctor_qualification: appt.doctor_qualification || null,
    clinic_name: appt.clinic_name || null,
    clinic_address: appt.clinic_address || null,
  };

  // Current consultation prescription is authored by this same doctor for this appointment only.
  const currentPrescription = await prescriptionModel.findByAppointmentIdForDoctor({
    appointmentId: appt.id,
    doctorId: doctor.id,
  });

  if (!canViewHistoricalRecords) {
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      appointmentId: appt.id,
      resourceType: "medical_context",
      resourceId: appt.id,
      action: "denied",
      ipAddress: clientIp,
    });

    return {
      appointment: {
        id: appt.id,
        appointment_date: appt.appointment_date,
        appointment_time: appt.appointment_time,
        status: appt.status,
        consultation_mode: appt.consultation_mode,
        reason: appt.reason,
        token_number: appt.token_number,
        family_member_id: appt.family_member_id,
      },
      doctor_snapshot: doctorSnapshot,
      subject_patient: subjectPatient,
      records_access_restricted: true,
      records: [],
      records_total: 0,
      prior_prescriptions: [],
      current_prescription: currentPrescription,
    };
  }

  const [recordsResult, priorPrescriptions] = await Promise.all([
    medicalRecordModel.listAuthorizedForDoctorAppointment({
      doctorId: doctor.id,
      appointmentId: appt.id,
      limit,
      offset,
    }),
    prescriptionModel.listForDoctorClinicalContext({
      patientId: appt.patient_id,
      doctorId: doctor.id,
      familyMemberId: appt.family_member_id,
    }),
  ]);

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "doctor",
    patientId: appt.patient_id,
    familyMemberId: appt.family_member_id,
    appointmentId: appt.id,
    resourceType: "medical_context",
    resourceId: appt.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return {
    appointment: {
      id: appt.id,
      appointment_date: appt.appointment_date,
      appointment_time: appt.appointment_time,
      status: appt.status,
      consultation_mode: appt.consultation_mode,
      reason: appt.reason,
      token_number: appt.token_number,
      family_member_id: appt.family_member_id,
    },
    doctor_snapshot: doctorSnapshot,
    subject_patient: subjectPatient,
    records_access_restricted: false,
    records: recordsResult.records,
    records_total: recordsResult.total,
    prior_prescriptions: priorPrescriptions,
    current_prescription: currentPrescription,
  };
}

async function streamDoctorAppointmentRecordFile({
  userId,
  appointmentId,
  recordId,
  clientIp,
}) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const appt = await appointmentModel.findClinicalContextAppointment(appointmentId);
  if (!appt) {
    throw new AppError(404, "Appointment not found.");
  }

  const isDoctorOwner = Number(appt.doctor_id) === Number(doctor.id);
  const isEligibleStatus = ["confirmed", "completed"].includes(appt.status);
  const isFamilyRestricted =
    appt.family_member_id !== null &&
    (appt.family_member_can_view_records !== true ||
      appt.family_member_is_active !== true ||
      appt.family_member_consent_confirmed !== true);

  if (!isDoctorOwner || !isEligibleStatus || isFamilyRestricted) {
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      appointmentId: appt.id,
      resourceType: "medical_record",
      resourceId: recordId,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "You are not authorized to access this medical record file for this appointment."
    );
  }

  const descriptor = await medicalRecordModel.findFileDescriptorForDoctorAppointment({
    doctorId: doctor.id,
    appointmentId: appt.id,
    recordId,
  });
  if (!descriptor) {
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      appointmentId: appt.id,
      resourceType: "medical_record",
      resourceId: recordId,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      404,
      "Medical record file not found or not shared for this appointment."
    );
  }

  const buffer = await readPrivateDocumentFileBuffer({
    doc: descriptor,
    hasCloudinary,
    cloudinary,
    bucket: "medical_record",
  });

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "doctor",
    patientId: appt.patient_id,
    familyMemberId: appt.family_member_id,
    appointmentId: appt.id,
    resourceType: "medical_record",
    resourceId: recordId,
    action: "downloaded",
    ipAddress: clientIp,
  });

  return { buffer, descriptor };
}

module.exports = {
  listPatientRecords,
  createPatientRecord,
  getPatientRecord,
  updatePatientRecord,
  deletePatientRecord,
  streamPatientRecordFile,
  getDoctorAppointmentMedicalContext,
  streamDoctorAppointmentRecordFile,
};
