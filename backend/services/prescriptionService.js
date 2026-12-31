const defaultDb = require("../config/db");
const appointmentModel = require("../models/appointmentModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const prescriptionModel = require("../models/prescriptionModel");
const { createNotification, formatPktDate } = require("./notificationService");
const { getTodayPktDateString } = require("../utils/dateUtils");
const {
  validatePrescriptionInput,
  validatePrescriptionVoidInput,
} = require("../utils/validationUtils");
const {
  parseFamilyScopeFilters,
  requirePatientIdByUserId,
  requireApprovedDoctorByUserId,
  computeAgeYearsPkt,
  safeInsertAuditLog,
} = require("../utils/clinicalHelpers");
const { AppError } = require("../utils/responseUtils");

function mapExistingItemsForAmendment(items = []) {
  return items.map((item, idx) => ({
    sortOrder: Number.isInteger(item.sort_order) ? item.sort_order : idx + 1,
    medicineName: item.medicine_name,
    strength: item.strength || null,
    dosage: item.dosage,
    frequency: item.frequency,
    duration: item.duration,
    route: item.route || null,
    timingInstruction: item.timing_instruction || null,
    notes: item.notes || null,
  }));
}

async function createPrescription({ userId, appointmentId, body, clientIp }) {
  const doctor = await requireApprovedDoctorByUserId(userId);

  const validated = validatePrescriptionInput(body, { isPatch: false });
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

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
      resourceType: "prescription",
      resourceId: appt.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "You are not authorized to issue a prescription for this appointment."
    );
  }

  if (!["confirmed", "completed"].includes(appt.status)) {
    throw new AppError(
      409,
      "Prescriptions can only be issued for confirmed or completed appointments."
    );
  }

  const existing = await prescriptionModel.findByAppointmentIdForDoctor({
    appointmentId: appt.id,
    doctorId: doctor.id,
  });
  if (existing) {
    throw new AppError(
      409,
      "A prescription already exists for this appointment. Use the amendment endpoint to update it."
    );
  }

  const isFamilyMember = appt.family_member_id !== null;
  const patientName = isFamilyMember ? appt.family_member_name : appt.patient_self_name;
  const patientGender = isFamilyMember ? appt.family_member_gender : appt.patient_self_gender;
  const patientDob = isFamilyMember ? appt.family_member_dob : appt.patient_self_dob;
  const patientAgeYears = computeAgeYearsPkt(patientDob, getTodayPktDateString());

  let created;
  try {
    created = await prescriptionModel.createWithItems({
      appointmentId: appt.id,
      doctorId: doctor.id,
      patientId: appt.patient_id,
      familyMemberId: appt.family_member_id,
      snapshots: {
        doctorName: appt.doctor_name,
        doctorPmdc: appt.doctor_pmdc || null,
        doctorQualification: appt.doctor_qualification || null,
        clinicName: appt.clinic_name || null,
        clinicAddress: appt.clinic_address || null,
        patientName: patientName || "Patient",
        patientAgeYears,
        patientGender: patientGender || null,
      },
      clinical: validated.data.clinical,
      items: validated.data.items,
      status: "issued",
      actorUserId: userId,
      ipAddress: clientIp,
    });
  } catch (err) {
    if (err && err.code === "23505") {
      throw new AppError(
        409,
        "A prescription already exists for this appointment. Use the amendment endpoint to update it."
      );
    }
    throw err;
  }

  if (appt.patient_user_id) {
    await createNotification(defaultDb, {
      userId: appt.patient_user_id,
      type: "prescription_issued",
      title: "New Prescription Issued",
      message: `${appt.doctor_name} issued a prescription for ${patientName || "your"} appointment on ${formatPktDate(appt.appointment_date)}.`,
      appointmentId: appt.id,
      dedupKey: `prescription_issued:rx:${created.id}`,
    }).catch(() => null);
  }

  return created;
}

async function getDoctorAppointmentPrescription({ userId, appointmentId, clientIp }) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const appt = await appointmentModel.findBasicScopeById(appointmentId);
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
      resourceType: "prescription",
      resourceId: appt.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "You are not authorized to view this appointment's prescription."
    );
  }

  const rx = await prescriptionModel.findByAppointmentIdForDoctor({
    appointmentId: appt.id,
    doctorId: doctor.id,
  });
  if (!rx) {
    throw new AppError(404, "No prescription found for this appointment.");
  }

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "doctor",
    patientId: rx.patient_id,
    familyMemberId: rx.family_member_id,
    appointmentId: rx.appointment_id,
    resourceType: "prescription",
    resourceId: rx.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return rx;
}

async function amendPrescription({ userId, prescriptionId, body, clientIp }) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const validated = validatePrescriptionInput(body, { isPatch: true });
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const existing = await prescriptionModel.findByIdForDoctor({
    prescriptionId,
    doctorId: doctor.id,
  });
  if (!existing) {
    const scope = await prescriptionModel.findBasicScopeById(prescriptionId);
    if (!scope) {
      throw new AppError(404, "Prescription not found.");
    }
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: scope.patient_id,
      familyMemberId: scope.family_member_id,
      appointmentId: scope.appointment_id,
      resourceType: "prescription",
      resourceId: scope.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(403, "You are not authorized to amend this prescription.");
  }

  if (existing.status === "voided") {
    throw new AppError(409, "Voided prescriptions cannot be amended.");
  }

  const incomingClinical = validated.data.clinical;
  const mergedClinical = {
    chiefComplaint:
      incomingClinical.chiefComplaint !== undefined
        ? incomingClinical.chiefComplaint
        : existing.chief_complaint,
    diagnosis:
      incomingClinical.diagnosis !== undefined
        ? incomingClinical.diagnosis
        : existing.diagnosis,
    vitalsJson:
      incomingClinical.vitalsJson !== undefined
        ? incomingClinical.vitalsJson
        : existing.vitals_json,
    clinicalNotes:
      incomingClinical.clinicalNotes !== undefined
        ? incomingClinical.clinicalNotes
        : existing.clinical_notes,
    generalInstructions:
      incomingClinical.generalInstructions !== undefined
        ? incomingClinical.generalInstructions
        : existing.general_instructions,
    followUpDate:
      incomingClinical.followUpDate !== undefined
        ? incomingClinical.followUpDate
        : existing.follow_up_date,
    prescribedTests:
      incomingClinical.prescribedTests !== undefined
        ? incomingClinical.prescribedTests
        : Array.isArray(existing.prescribed_tests)
          ? existing.prescribed_tests
          : [],
  };

  const resolvedItems = validated.data.hasItems
    ? validated.data.items
    : mapExistingItemsForAmendment(existing.items);

  if (!resolvedItems || resolvedItems.length === 0) {
    throw new AppError(400, "Prescription must contain at least one medicine item.");
  }

  const amended = await prescriptionModel.amendWithItems({
    prescriptionId: existing.id,
    doctorId: doctor.id,
    clinical: mergedClinical,
    items: resolvedItems,
    status: "amended",
    amendmentReason: validated.data.amendmentReason || null,
    actorUserId: userId,
    ipAddress: clientIp,
  });
  if (!amended) {
    throw new AppError(404, "Prescription not found.");
  }

  return amended;
}

async function listPatientPrescriptions({ userId, query = {}, limit = 25, offset = 0 }) {
  const patientId = await requirePatientIdByUserId(userId);
  const { familyMemberScope, familyMemberId } = await parseFamilyScopeFilters(
    query,
    patientId,
    defaultDb
  );

  return prescriptionModel.listByPatient({
    patientId,
    familyMemberScope,
    familyMemberId,
    limit,
    offset,
  });
}

async function getPatientPrescription({ userId, prescriptionId, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const rx = await prescriptionModel.findByIdForPatient({
    prescriptionId,
    patientId,
  });
  if (!rx) {
    throw new AppError(404, "Prescription not found.");
  }

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "patient",
    patientId,
    familyMemberId: rx.family_member_id,
    appointmentId: rx.appointment_id,
    resourceType: "prescription",
    resourceId: rx.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return rx;
}

function formatVersionDto(v) {
  return {
    id: v.id,
    prescription_id: v.prescription_id,
    version_number: v.version_number,
    change_type: v.change_type,
    status: v.status,
    doctor_id: v.doctor_id,
    doctor_snapshot: {
      doctor_name: v.doctor_name_snapshot,
      doctor_pmdc: v.doctor_pmdc_snapshot,
      doctor_qualification: v.doctor_qualification_snapshot,
      clinic_name: v.clinic_name_snapshot,
      clinic_address: v.clinic_address_snapshot,
    },
    patient_snapshot: {
      patient_name: v.patient_name_snapshot,
      patient_age_years: v.patient_age_years,
      patient_gender: v.patient_gender,
    },
    chief_complaint: v.chief_complaint,
    diagnosis: v.diagnosis,
    vitals_json: v.vitals_json || {},
    clinical_notes: v.clinical_notes,
    general_instructions: v.general_instructions,
    follow_up_date: v.follow_up_date,
    prescribed_tests: Array.isArray(v.prescribed_tests) ? v.prescribed_tests : [],
    items: Array.isArray(v.items_json) ? v.items_json : [],
    amendment_reason: v.amendment_reason || null,
    created_at: v.created_at,
  };
}

function formatCurrentRxAsVersionDto(rx) {
  return formatVersionDto({
    id: rx.id,
    prescription_id: rx.id,
    version_number: 1,
    change_type:
      rx.status === "voided"
        ? "voided"
        : rx.status === "amended"
          ? "amended"
          : "issued",
    status: rx.status,
    doctor_id: rx.doctor_id,
    doctor_name_snapshot: rx.doctor_name_snapshot,
    doctor_pmdc_snapshot: rx.doctor_pmdc_snapshot,
    doctor_qualification_snapshot: rx.doctor_qualification_snapshot,
    clinic_name_snapshot: rx.clinic_name_snapshot,
    clinic_address_snapshot: rx.clinic_address_snapshot,
    patient_name_snapshot: rx.patient_name_snapshot,
    patient_age_years: rx.patient_age_years,
    patient_gender: rx.patient_gender,
    chief_complaint: rx.chief_complaint,
    diagnosis: rx.diagnosis,
    vitals_json: rx.vitals_json,
    clinical_notes: rx.clinical_notes,
    general_instructions: rx.general_instructions,
    follow_up_date: rx.follow_up_date,
    prescribed_tests: Array.isArray(rx.prescribed_tests) ? rx.prescribed_tests : [],
    items_json: Array.isArray(rx.items) ? rx.items : [],
    amendment_reason: null,
    created_at: rx.issued_at || rx.created_at,
  });
}

async function getPatientPrescriptionVersions({ userId, prescriptionId, clientIp }) {
  const patientId = await requirePatientIdByUserId(userId);
  const rx = await prescriptionModel.findByIdForPatient({
    prescriptionId,
    patientId,
  });
  if (!rx) {
    throw new AppError(404, "Prescription not found.");
  }

  const rows = await prescriptionModel.listPrescriptionVersions({
    prescriptionId: rx.id,
  });
  const versions =
    rows.length > 0 ? rows.map(formatVersionDto) : [formatCurrentRxAsVersionDto(rx)];

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "patient",
    patientId,
    familyMemberId: rx.family_member_id,
    appointmentId: rx.appointment_id,
    resourceType: "prescription",
    resourceId: rx.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return {
    prescription_id: rx.id,
    appointment_id: rx.appointment_id,
    current_status: rx.status,
    total_versions: versions.length,
    versions,
  };
}

async function getDoctorPrescriptionVersions({ userId, prescriptionId, clientIp }) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const rx = await prescriptionModel.findByIdForDoctor({
    prescriptionId,
    doctorId: doctor.id,
  });
  if (!rx) {
    const scope = await prescriptionModel.findBasicScopeById(prescriptionId);
    if (!scope) {
      throw new AppError(404, "Prescription not found.");
    }
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: scope.patient_id,
      familyMemberId: scope.family_member_id,
      appointmentId: scope.appointment_id,
      resourceType: "prescription",
      resourceId: scope.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(
      403,
      "You are not authorized to view this prescription's history."
    );
  }

  const rows = await prescriptionModel.listPrescriptionVersions({
    prescriptionId: rx.id,
  });
  const versions =
    rows.length > 0 ? rows.map(formatVersionDto) : [formatCurrentRxAsVersionDto(rx)];

  await medicalRecordModel.insertAuditLog({
    actorUserId: userId,
    actorRole: "doctor",
    patientId: rx.patient_id,
    familyMemberId: rx.family_member_id,
    appointmentId: rx.appointment_id,
    resourceType: "prescription",
    resourceId: rx.id,
    action: "viewed",
    ipAddress: clientIp,
  });

  return {
    prescription_id: rx.id,
    appointment_id: rx.appointment_id,
    current_status: rx.status,
    total_versions: versions.length,
    versions,
  };
}

async function voidPrescription({ userId, prescriptionId, body, clientIp }) {
  const doctor = await requireApprovedDoctorByUserId(userId);
  const validated = validatePrescriptionVoidInput(body);
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const existing = await prescriptionModel.findByIdForDoctor({
    prescriptionId,
    doctorId: doctor.id,
  });
  if (!existing) {
    const scope = await prescriptionModel.findBasicScopeById(prescriptionId);
    if (!scope) {
      throw new AppError(404, "Prescription not found.");
    }
    await safeInsertAuditLog({
      actorUserId: userId,
      actorRole: "doctor",
      patientId: scope.patient_id,
      familyMemberId: scope.family_member_id,
      appointmentId: scope.appointment_id,
      resourceType: "prescription",
      resourceId: scope.id,
      action: "denied",
      ipAddress: clientIp,
    });
    throw new AppError(403, "You are not authorized to void this prescription.");
  }

  if (existing.status === "voided") {
    throw new AppError(409, "Prescription is already voided.");
  }
  if (!["draft", "issued", "amended"].includes(existing.status)) {
    throw new AppError(409, "Prescription cannot be voided from its current status.");
  }

  const voided = await prescriptionModel.voidByDoctor({
    prescriptionId: existing.id,
    doctorId: doctor.id,
    amendmentReason: validated.data.reason,
    actorUserId: userId,
    ipAddress: clientIp,
  });
  if (!voided) {
    throw new AppError(404, "Prescription not found.");
  }

  const appt = await appointmentModel
    .findClinicalContextAppointment(voided.appointment_id)
    .catch(() => null);
  if (appt && appt.patient_user_id) {
    const subjectName =
      appt.family_member_id !== null
        ? appt.family_member_name || voided.patient_name_snapshot
        : "your";
    await createNotification(defaultDb, {
      userId: appt.patient_user_id,
      type: "prescription_voided",
      title: "Prescription Voided by Doctor",
      message: `${voided.doctor_name_snapshot} marked Rx #${voided.id} (${subjectName === "your" ? "your consultation" : subjectName}) as voided. Reason: ${validated.data.reason}`,
      appointmentId: voided.appointment_id,
      dedupKey: `prescription_voided:rx:${voided.id}:v:${voided.version_number}`,
    }).catch(() => null);
  }

  return voided;
}

module.exports = {
  createPrescription,
  getDoctorAppointmentPrescription,
  amendPrescription,
  voidPrescription,
  listPatientPrescriptions,
  getPatientPrescription,
  getPatientPrescriptionVersions,
  getDoctorPrescriptionVersions,
};
