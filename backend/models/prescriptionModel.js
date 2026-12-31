const defaultDb = require("../config/db");
const { AppError } = require("../utils/responseUtils");
const {
  withTransaction,
  insertAuditLog,
  assertFamilyMemberOwned,
} = require("./medicalRecordModel");

const PRESCRIPTION_SELECT = `
  p.id,
  p.appointment_id,
  p.doctor_id,
  p.patient_id,
  p.family_member_id,
  p.doctor_name_snapshot,
  p.doctor_pmdc_snapshot,
  p.doctor_qualification_snapshot,
  p.clinic_name_snapshot,
  p.clinic_address_snapshot,
  p.patient_name_snapshot,
  p.patient_age_years,
  p.patient_gender,
  p.chief_complaint,
  p.diagnosis,
  p.vitals_json,
  p.clinical_notes,
  p.general_instructions,
  TO_CHAR(p.follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
  COALESCE(to_jsonb(p)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
  p.status,
  p.issued_at,
  p.created_at,
  p.updated_at
`;

const PRESCRIPTION_VERSION_SELECT = `
  pv.id,
  pv.prescription_id,
  pv.version_number,
  pv.change_type,
  pv.doctor_id,
  pv.doctor_name_snapshot,
  pv.doctor_pmdc_snapshot,
  pv.doctor_qualification_snapshot,
  pv.clinic_name_snapshot,
  pv.clinic_address_snapshot,
  pv.patient_name_snapshot,
  pv.patient_age_years,
  pv.patient_gender,
  pv.chief_complaint,
  pv.diagnosis,
  pv.vitals_json,
  pv.clinical_notes,
  pv.general_instructions,
  TO_CHAR(pv.follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
  COALESCE(to_jsonb(pv)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
  pv.status,
  pv.items_json,
  pv.amendment_reason,
  pv.created_at
`;

async function detectPhase8PrescriptionSchema(client) {
  const res = await client.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND (
         (table_name = 'prescriptions' AND column_name = 'prescribed_tests_json')
         OR (table_name = 'prescription_items' AND column_name = 'strength')
       )`
  );
  const cols = new Set(res.rows.map((r) => r.column_name));
  return {
    hasPrescribedTests: cols.has("prescribed_tests_json"),
    hasItemStrength: cols.has("strength"),
  };
}

function serializeVersionItemsJson(items = []) {
  if (!Array.isArray(items)) {
    throw new AppError(400, "Prescription items must be an array.");
  }
  const normalized = items.map((item, idx) => ({
    sort_order: Number.isInteger(item.sort_order)
      ? item.sort_order
      : Number.isInteger(item.sortOrder) && item.sortOrder >= 1
        ? item.sortOrder
        : idx + 1,
    medicine_name: item.medicine_name !== undefined ? item.medicine_name : item.medicineName,
    strength: item.strength || null,
    dosage: item.dosage,
    frequency: item.frequency,
    duration: item.duration,
    route: item.route || null,
    timing_instruction:
      item.timing_instruction !== undefined ? item.timing_instruction : item.timingInstruction || null,
    notes: item.notes || null,
  }));
  return JSON.stringify(normalized);
}

async function insertItemsVersion(client, prescriptionId, items = [], versionNumber = 1) {
  await client.query(
    `UPDATE public.prescription_items
     SET is_current = FALSE
     WHERE prescription_id = $1 AND is_current = TRUE`,
    [prescriptionId]
  );

  const { hasItemStrength } = await detectPhase8PrescriptionSchema(client);
  const inserted = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const itemRes = hasItemStrength
      ? await client.query(
          `INSERT INTO public.prescription_items (
             prescription_id,
             sort_order,
             medicine_name,
             strength,
             dosage,
             frequency,
             duration,
             route,
             timing_instruction,
             notes,
             version_number,
             is_current
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)
           RETURNING id, prescription_id, sort_order, medicine_name, strength, dosage,
                     frequency, duration, route, timing_instruction, notes,
                     version_number, is_current`,
          [
            prescriptionId,
            Number.isInteger(item.sortOrder) && item.sortOrder >= 1 ? item.sortOrder : i + 1,
            item.medicineName,
            item.strength || null,
            item.dosage,
            item.frequency,
            item.duration,
            item.route || null,
            item.timingInstruction || null,
            item.notes || null,
            versionNumber,
          ]
        )
      : await client.query(
          `INSERT INTO public.prescription_items (
             prescription_id,
             sort_order,
             medicine_name,
             dosage,
             frequency,
             duration,
             route,
             timing_instruction,
             notes,
             version_number,
             is_current
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE)
           RETURNING id, prescription_id, sort_order, medicine_name, dosage,
                     frequency, duration, route, timing_instruction, notes,
                     version_number, is_current`,
          [
            prescriptionId,
            Number.isInteger(item.sortOrder) && item.sortOrder >= 1 ? item.sortOrder : i + 1,
            item.medicineName,
            item.dosage,
            item.frequency,
            item.duration,
            item.route || null,
            item.timingInstruction || null,
            item.notes || null,
            versionNumber,
          ]
        );
    inserted.push(itemRes.rows[0]);
  }
  return inserted;
}

async function listItemsByPrescriptionIds(prescriptionIds, db = defaultDb) {
  if (!Array.isArray(prescriptionIds) || prescriptionIds.length === 0) {
    return new Map();
  }
  const res = await db.query(
    `SELECT id, prescription_id, sort_order, medicine_name,
            to_jsonb(prescription_items)->>'strength' AS strength,
            dosage, frequency, duration, route, timing_instruction, notes
     FROM public.prescription_items
     WHERE prescription_id = ANY($1::bigint[])
       AND is_current = TRUE
     ORDER BY prescription_id ASC, sort_order ASC, id ASC`,
    [prescriptionIds]
  );
  const grouped = new Map();
  for (const row of res.rows) {
    if (!grouped.has(row.prescription_id)) {
      grouped.set(row.prescription_id, []);
    }
    grouped.get(row.prescription_id).push(row);
  }
  return grouped;
}

async function insertPrescriptionVersion(
  {
    prescriptionId,
    versionNumber,
    changeType,
    doctorId,
    snapshots,
    clinical = {},
    status,
    items = [],
    amendmentReason = null,
  },
  db = defaultDb
) {
  const vitalsPayload =
    clinical.vitalsJson && typeof clinical.vitalsJson === "object" && !Array.isArray(clinical.vitalsJson)
      ? clinical.vitalsJson
      : {};

  const { hasPrescribedTests } = await detectPhase8PrescriptionSchema(db);
  const prescribedTestsJson = JSON.stringify(
    Array.isArray(clinical.prescribedTests) ? clinical.prescribedTests : []
  );

  const res = hasPrescribedTests
    ? await db.query(
        `INSERT INTO public.prescription_versions (
           prescription_id,
           version_number,
           change_type,
           doctor_id,
           doctor_name_snapshot,
           doctor_pmdc_snapshot,
           doctor_qualification_snapshot,
           clinic_name_snapshot,
           clinic_address_snapshot,
           patient_name_snapshot,
           patient_age_years,
           patient_gender,
           chief_complaint,
           diagnosis,
           vitals_json,
           clinical_notes,
           general_instructions,
           follow_up_date,
           prescribed_tests_json,
           status,
           items_json,
           amendment_reason
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15::jsonb, $16, $17, $18::date, $19::jsonb, $20, $21::jsonb, $22
         )
         RETURNING
           id, prescription_id, version_number, change_type, doctor_id,
           doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
           clinic_name_snapshot, clinic_address_snapshot,
           patient_name_snapshot, patient_age_years, patient_gender,
           chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
           TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
           COALESCE(to_jsonb(prescription_versions)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
           status, items_json, amendment_reason, created_at`,
        [
          prescriptionId,
          versionNumber,
          changeType,
          doctorId,
          snapshots.doctorName,
          snapshots.doctorPmdc || null,
          snapshots.doctorQualification || null,
          snapshots.clinicName || null,
          snapshots.clinicAddress || null,
          snapshots.patientName,
          snapshots.patientAgeYears !== undefined ? snapshots.patientAgeYears : null,
          snapshots.patientGender || null,
          clinical.chiefComplaint || null,
          clinical.diagnosis || null,
          JSON.stringify(vitalsPayload),
          clinical.clinicalNotes || null,
          clinical.generalInstructions || null,
          clinical.followUpDate || null,
          prescribedTestsJson,
          status,
          serializeVersionItemsJson(items),
          amendmentReason || null,
        ]
      )
    : await db.query(
        `INSERT INTO public.prescription_versions (
           prescription_id,
           version_number,
           change_type,
           doctor_id,
           doctor_name_snapshot,
           doctor_pmdc_snapshot,
           doctor_qualification_snapshot,
           clinic_name_snapshot,
           clinic_address_snapshot,
           patient_name_snapshot,
           patient_age_years,
           patient_gender,
           chief_complaint,
           diagnosis,
           vitals_json,
           clinical_notes,
           general_instructions,
           follow_up_date,
           status,
           items_json,
           amendment_reason
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15::jsonb, $16, $17, $18::date, $19, $20::jsonb, $21
         )
         RETURNING
           id, prescription_id, version_number, change_type, doctor_id,
           doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
           clinic_name_snapshot, clinic_address_snapshot,
           patient_name_snapshot, patient_age_years, patient_gender,
           chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
           TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
           status, items_json, amendment_reason, created_at`,
        [
          prescriptionId,
          versionNumber,
          changeType,
          doctorId,
          snapshots.doctorName,
          snapshots.doctorPmdc || null,
          snapshots.doctorQualification || null,
          snapshots.clinicName || null,
          snapshots.clinicAddress || null,
          snapshots.patientName,
          snapshots.patientAgeYears !== undefined ? snapshots.patientAgeYears : null,
          snapshots.patientGender || null,
          clinical.chiefComplaint || null,
          clinical.diagnosis || null,
          JSON.stringify(vitalsPayload),
          clinical.clinicalNotes || null,
          clinical.generalInstructions || null,
          clinical.followUpDate || null,
          status,
          serializeVersionItemsJson(items),
          amendmentReason || null,
        ]
      );
  return res.rows[0];
}

async function snapshotPrescriptionState(
  {
    rxRow,
    items = [],
    versionNumber = 1,
    changeType = "issued",
    amendmentReason = null,
  },
  client
) {
  return insertPrescriptionVersion(
    {
      prescriptionId: rxRow.id,
      versionNumber,
      changeType,
      doctorId: rxRow.doctor_id,
      snapshots: {
        doctorName: rxRow.doctor_name_snapshot,
        doctorPmdc: rxRow.doctor_pmdc_snapshot,
        doctorQualification: rxRow.doctor_qualification_snapshot,
        clinicName: rxRow.clinic_name_snapshot,
        clinicAddress: rxRow.clinic_address_snapshot,
        patientName: rxRow.patient_name_snapshot,
        patientAgeYears: rxRow.patient_age_years,
        patientGender: rxRow.patient_gender,
      },
      clinical: {
        chiefComplaint: rxRow.chief_complaint,
        diagnosis: rxRow.diagnosis,
        vitalsJson: rxRow.vitals_json,
        clinicalNotes: rxRow.clinical_notes,
        generalInstructions: rxRow.general_instructions,
        followUpDate: rxRow.follow_up_date,
        prescribedTests: Array.isArray(rxRow.prescribed_tests) ? rxRow.prescribed_tests : [],
      },
      status: rxRow.status,
      items,
      amendmentReason,
    },
    client
  );
}

async function listPrescriptionVersions({ prescriptionId }, db = defaultDb) {
  const res = await db.query(
    `SELECT ${PRESCRIPTION_VERSION_SELECT}
     FROM public.prescription_versions pv
     WHERE pv.prescription_id = $1
     ORDER BY pv.version_number ASC, pv.id ASC`,
    [prescriptionId]
  );
  return res.rows;
}

async function findPrescriptionVersion({ prescriptionId, versionNumber }, db = defaultDb) {
  const res = await db.query(
    `SELECT ${PRESCRIPTION_VERSION_SELECT}
     FROM public.prescription_versions pv
     WHERE pv.prescription_id = $1
       AND pv.version_number = $2
     LIMIT 1`,
    [prescriptionId, versionNumber]
  );
  return res.rows[0] || null;
}

async function createWithItems(
  {
    appointmentId,
    doctorId,
    patientId,
    familyMemberId = null,
    snapshots,
    clinical = {},
    items = [],
    status = "issued",
    actorUserId = null,
    ipAddress = null,
  },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    await assertFamilyMemberOwned(client, { patientId, familyMemberId });
    const { hasPrescribedTests } = await detectPhase8PrescriptionSchema(client);
    const prescribedTestsJson = JSON.stringify(
      Array.isArray(clinical.prescribedTests) ? clinical.prescribedTests : []
    );

    const res = hasPrescribedTests
      ? await client.query(
          `INSERT INTO public.prescriptions (
             appointment_id,
             doctor_id,
             patient_id,
             family_member_id,
             doctor_name_snapshot,
             doctor_pmdc_snapshot,
             doctor_qualification_snapshot,
             clinic_name_snapshot,
             clinic_address_snapshot,
             patient_name_snapshot,
             patient_age_years,
             patient_gender,
             chief_complaint,
             diagnosis,
             vitals_json,
             clinical_notes,
             general_instructions,
             follow_up_date,
             prescribed_tests_json,
             status,
             issued_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             $13, $14, $15::jsonb, $16, $17, $18::date, $19::jsonb, $20::varchar,
             CASE WHEN $20::varchar IN ('issued', 'amended') THEN CURRENT_TIMESTAMP ELSE NULL END
           )
           RETURNING
             id, appointment_id, doctor_id, patient_id, family_member_id,
             doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
             clinic_name_snapshot, clinic_address_snapshot,
             patient_name_snapshot, patient_age_years, patient_gender,
             chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
             TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
             COALESCE(to_jsonb(prescriptions)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
             status, issued_at, created_at, updated_at`,
          [
            appointmentId,
            doctorId,
            patientId,
            familyMemberId,
            snapshots.doctorName,
            snapshots.doctorPmdc || null,
            snapshots.doctorQualification || null,
            snapshots.clinicName || null,
            snapshots.clinicAddress || null,
            snapshots.patientName,
            snapshots.patientAgeYears !== undefined ? snapshots.patientAgeYears : null,
            snapshots.patientGender || null,
            clinical.chiefComplaint || null,
            clinical.diagnosis || null,
            JSON.stringify(clinical.vitalsJson || {}),
            clinical.clinicalNotes || null,
            clinical.generalInstructions || null,
            clinical.followUpDate || null,
            prescribedTestsJson,
            status,
          ]
        )
      : await client.query(
          `INSERT INTO public.prescriptions (
             appointment_id,
             doctor_id,
             patient_id,
             family_member_id,
             doctor_name_snapshot,
             doctor_pmdc_snapshot,
             doctor_qualification_snapshot,
             clinic_name_snapshot,
             clinic_address_snapshot,
             patient_name_snapshot,
             patient_age_years,
             patient_gender,
             chief_complaint,
             diagnosis,
             vitals_json,
             clinical_notes,
             general_instructions,
             follow_up_date,
             status,
             issued_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             $13, $14, $15::jsonb, $16, $17, $18::date, $19::varchar,
             CASE WHEN $19::varchar IN ('issued', 'amended') THEN CURRENT_TIMESTAMP ELSE NULL END
           )
           RETURNING
             id, appointment_id, doctor_id, patient_id, family_member_id,
             doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
             clinic_name_snapshot, clinic_address_snapshot,
             patient_name_snapshot, patient_age_years, patient_gender,
             chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
             TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
             status, issued_at, created_at, updated_at`,
          [
            appointmentId,
            doctorId,
            patientId,
            familyMemberId,
            snapshots.doctorName,
            snapshots.doctorPmdc || null,
            snapshots.doctorQualification || null,
            snapshots.clinicName || null,
            snapshots.clinicAddress || null,
            snapshots.patientName,
            snapshots.patientAgeYears !== undefined ? snapshots.patientAgeYears : null,
            snapshots.patientGender || null,
            clinical.chiefComplaint || null,
            clinical.diagnosis || null,
            JSON.stringify(clinical.vitalsJson || {}),
            clinical.clinicalNotes || null,
            clinical.generalInstructions || null,
            clinical.followUpDate || null,
            status,
          ]
        );

    const prescription = res.rows[0];
    const createdItems = await insertItemsVersion(client, prescription.id, items, 1);

    await insertPrescriptionVersion(
      {
        prescriptionId: prescription.id,
        versionNumber: 1,
        changeType: status === "voided" ? "voided" : "issued",
        doctorId,
        snapshots,
        clinical,
        status,
        items: createdItems,
        amendmentReason: null,
      },
      client
    );

    await insertAuditLog(
      {
        actorUserId,
        actorRole: "doctor",
        patientId,
        familyMemberId,
        appointmentId,
        resourceType: "prescription",
        resourceId: prescription.id,
        action: "created",
        ipAddress,
      },
      client
    );

    return { ...prescription, version_number: 1, items: createdItems };
  });
}

async function amendWithItems(
  {
    prescriptionId,
    doctorId,
    clinical = {},
    items = [],
    status = "amended",
    amendmentReason = null,
    actorUserId = null,
    ipAddress = null,
  },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    const lockRes = await client.query(
      `SELECT
         id, appointment_id, doctor_id, patient_id, family_member_id,
         doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
         clinic_name_snapshot, clinic_address_snapshot,
         patient_name_snapshot, patient_age_years, patient_gender,
         chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
         TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
         COALESCE(to_jsonb(prescriptions)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
         status, issued_at
       FROM public.prescriptions
       WHERE id = $1 AND doctor_id = $2
       FOR UPDATE`,
      [prescriptionId, doctorId]
    );
    if (lockRes.rows.length === 0) {
      return null;
    }

    const currentRx = lockRes.rows[0];
    if (currentRx.status === "voided") {
      throw new AppError(409, "Voided prescriptions cannot be amended.");
    }
    if (!["draft", "issued", "amended"].includes(currentRx.status) || status !== "amended") {
      throw new AppError(409, "Invalid prescription status transition.");
    }

    const verRes = await client.query(
      `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
       FROM public.prescription_versions
       WHERE prescription_id = $1`,
      [prescriptionId]
    );
    const maxVer = verRes.rows[0].max_ver;

    let nextVersion;
    if (maxVer === 0) {
      const existingItemsRes = await client.query(
        `SELECT sort_order, medicine_name, dosage, frequency, duration, route, timing_instruction, notes
         FROM public.prescription_items
         WHERE prescription_id = $1 AND is_current = TRUE
         ORDER BY sort_order ASC, id ASC`,
        [prescriptionId]
      );
      const baselineChangeType =
        currentRx.status === "amended" ? "amended" : "issued";
      await snapshotPrescriptionState(
        {
          rxRow: currentRx,
          items: existingItemsRes.rows,
          versionNumber: 1,
          changeType: baselineChangeType,
          amendmentReason: null,
        },
        client
      );
      nextVersion = 2;
    } else {
      nextVersion = maxVer + 1;
    }

    const updatedItems = await insertItemsVersion(client, currentRx.id, items, nextVersion);
    const { hasPrescribedTests } = await detectPhase8PrescriptionSchema(client);
    const prescribedTestsJson = JSON.stringify(
      Array.isArray(clinical.prescribedTests) ? clinical.prescribedTests : []
    );

    const res = hasPrescribedTests
      ? await client.query(
          `UPDATE public.prescriptions
           SET chief_complaint = $3,
               diagnosis = $4,
               vitals_json = $5::jsonb,
               clinical_notes = $6,
               general_instructions = $7,
               follow_up_date = $8::date,
               prescribed_tests_json = $9::jsonb,
               status = $10,
               issued_at = COALESCE(issued_at, CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND doctor_id = $2
           RETURNING
             id, appointment_id, doctor_id, patient_id, family_member_id,
             doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
             clinic_name_snapshot, clinic_address_snapshot,
             patient_name_snapshot, patient_age_years, patient_gender,
             chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
             TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
             COALESCE(to_jsonb(prescriptions)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
             status, issued_at, created_at, updated_at`,
          [
            prescriptionId,
            doctorId,
            clinical.chiefComplaint || null,
            clinical.diagnosis || null,
            JSON.stringify(clinical.vitalsJson || {}),
            clinical.clinicalNotes || null,
            clinical.generalInstructions || null,
            clinical.followUpDate || null,
            prescribedTestsJson,
            status,
          ]
        )
      : await client.query(
          `UPDATE public.prescriptions
           SET chief_complaint = $3,
               diagnosis = $4,
               vitals_json = $5::jsonb,
               clinical_notes = $6,
               general_instructions = $7,
               follow_up_date = $8::date,
               status = $9,
               issued_at = COALESCE(issued_at, CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND doctor_id = $2
           RETURNING
             id, appointment_id, doctor_id, patient_id, family_member_id,
             doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
             clinic_name_snapshot, clinic_address_snapshot,
             patient_name_snapshot, patient_age_years, patient_gender,
             chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
             TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
             status, issued_at, created_at, updated_at`,
          [
            prescriptionId,
            doctorId,
            clinical.chiefComplaint || null,
            clinical.diagnosis || null,
            JSON.stringify(clinical.vitalsJson || {}),
            clinical.clinicalNotes || null,
            clinical.generalInstructions || null,
            clinical.followUpDate || null,
            status,
          ]
        );

    const updated = res.rows[0];
    await snapshotPrescriptionState(
      {
        rxRow: updated,
        items: updatedItems,
        versionNumber: nextVersion,
        changeType: "amended",
        amendmentReason: amendmentReason || null,
      },
      client
    );

    await insertAuditLog(
      {
        actorUserId,
        actorRole: "doctor",
        patientId: updated.patient_id,
        familyMemberId: updated.family_member_id,
        appointmentId: updated.appointment_id,
        resourceType: "prescription",
        resourceId: updated.id,
        action: "updated",
        ipAddress,
      },
      client
    );

    return { ...updated, version_number: nextVersion, items: updatedItems };
  });
}

async function voidByDoctor(
  {
    prescriptionId,
    doctorId,
    amendmentReason = null,
    actorUserId = null,
    ipAddress = null,
  },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    const lockRes = await client.query(
      `SELECT
         id, appointment_id, doctor_id, patient_id, family_member_id,
         doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
         clinic_name_snapshot, clinic_address_snapshot,
         patient_name_snapshot, patient_age_years, patient_gender,
         chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
         TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
         COALESCE(to_jsonb(prescriptions)->'prescribed_tests_json', '[]'::jsonb) AS prescribed_tests,
         status, issued_at
       FROM public.prescriptions
       WHERE id = $1 AND doctor_id = $2
       FOR UPDATE`,
      [prescriptionId, doctorId]
    );
    if (lockRes.rows.length === 0) {
      return null;
    }

    const currentRx = lockRes.rows[0];
    if (currentRx.status === "voided") {
      throw new AppError(409, "Prescription is already voided.");
    }

    const existingItemsRes = await client.query(
      `SELECT id, prescription_id, sort_order, medicine_name,
              to_jsonb(prescription_items)->>'strength' AS strength,
              dosage, frequency, duration, route, timing_instruction, notes
       FROM public.prescription_items
       WHERE prescription_id = $1 AND is_current = TRUE
       ORDER BY sort_order ASC, id ASC`,
      [prescriptionId]
    );

    const verRes = await client.query(
      `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
       FROM public.prescription_versions
       WHERE prescription_id = $1`,
      [prescriptionId]
    );
    let maxVer = verRes.rows[0].max_ver;
    if (maxVer === 0) {
      await snapshotPrescriptionState(
        {
          rxRow: currentRx,
          items: existingItemsRes.rows,
          versionNumber: 1,
          changeType: currentRx.status === "amended" ? "amended" : "issued",
          amendmentReason: null,
        },
        client
      );
      maxVer = 1;
    }

    const nextVersion = maxVer + 1;
    const updRes = await client.query(
      `UPDATE public.prescriptions
       SET status = 'voided',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND doctor_id = $2
       RETURNING
         id, appointment_id, doctor_id, patient_id, family_member_id,
         doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
         clinic_name_snapshot, clinic_address_snapshot,
         patient_name_snapshot, patient_age_years, patient_gender,
         chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
         TO_CHAR(follow_up_date, 'YYYY-MM-DD') AS follow_up_date,
         status, issued_at, created_at, updated_at`,
      [prescriptionId, doctorId]
    );
    const voided = updRes.rows[0];

    await snapshotPrescriptionState(
      {
        rxRow: voided,
        items: existingItemsRes.rows,
        versionNumber: nextVersion,
        changeType: "voided",
        amendmentReason: amendmentReason || null,
      },
      client
    );

    await insertAuditLog(
      {
        actorUserId,
        actorRole: "doctor",
        patientId: voided.patient_id,
        familyMemberId: voided.family_member_id,
        appointmentId: voided.appointment_id,
        resourceType: "prescription",
        resourceId: voided.id,
        action: "updated",
        ipAddress,
      },
      client
    );

    return { ...voided, version_number: nextVersion, items: existingItemsRes.rows };
  });
}

async function findByIdForPatient({ prescriptionId, patientId }, db = defaultDb) {
  const res = await db.query(
    `SELECT ${PRESCRIPTION_SELECT},
            TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
            a.appointment_time,
            fm.full_name AS family_member_name,
            fm.relationship AS family_member_relationship
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     LEFT JOIN public.patient_family_members fm
       ON fm.id = p.family_member_id
      AND fm.patient_id = p.patient_id
     WHERE p.id = $1
       AND p.patient_id = $2
     LIMIT 1`,
    [prescriptionId, patientId]
  );

  const row = res.rows[0];
  if (!row) return null;

  const itemsMap = await listItemsByPrescriptionIds([row.id], db);
  return { ...row, items: itemsMap.get(row.id) || [] };
}

async function findBasicScopeById(prescriptionId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, appointment_id, doctor_id, patient_id, family_member_id, status
     FROM public.prescriptions
     WHERE id = $1
     LIMIT 1`,
    [prescriptionId]
  );
  return res.rows[0] || null;
}

async function findByIdForDoctor({ prescriptionId, doctorId }, db = defaultDb) {
  const res = await db.query(
    `SELECT ${PRESCRIPTION_SELECT},
            TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
            a.appointment_time
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     WHERE p.id = $1
       AND p.doctor_id = $2
     LIMIT 1`,
    [prescriptionId, doctorId]
  );

  const row = res.rows[0];
  if (!row) return null;

  const itemsMap = await listItemsByPrescriptionIds([row.id], db);
  return { ...row, items: itemsMap.get(row.id) || [] };
}

async function findByAppointmentIdForDoctor({ appointmentId, doctorId }, db = defaultDb) {
  const res = await db.query(
    `SELECT ${PRESCRIPTION_SELECT},
            TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
            a.appointment_time
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     WHERE p.appointment_id = $1
       AND p.doctor_id = $2
     LIMIT 1`,
    [appointmentId, doctorId]
  );

  const row = res.rows[0];
  if (!row) return null;

  const itemsMap = await listItemsByPrescriptionIds([row.id], db);
  return { ...row, items: itemsMap.get(row.id) || [] };
}

async function listByPatient(
  { patientId, familyMemberScope = "all", familyMemberId = null, limit = 25, offset = 0 },
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT
       ${PRESCRIPTION_SELECT},
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       fm.full_name AS family_member_name,
       fm.relationship AS family_member_relationship,
       COUNT(*) OVER()::int AS total_count
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     LEFT JOIN public.patient_family_members fm
       ON fm.id = p.family_member_id
      AND fm.patient_id = p.patient_id
     WHERE p.patient_id = $1
       AND p.status IN ('issued', 'amended', 'voided')
       AND (
         $2::text = 'all'
         OR ($2::text = 'self' AND p.family_member_id IS NULL)
         OR ($2::text = 'member' AND p.family_member_id = $3::bigint)
       )
     ORDER BY COALESCE(p.issued_at, p.created_at) DESC, p.id DESC
     LIMIT $4 OFFSET $5`,
    [patientId, familyMemberScope, familyMemberId, safeLimit, safeOffset]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const rxIds = res.rows.map((r) => r.id);
  const itemsMap = await listItemsByPrescriptionIds(rxIds, db);
  const prescriptions = res.rows.map(({ total_count, ...row }) => ({
    ...row,
    items: itemsMap.get(row.id) || [],
  }));
  return { prescriptions, total, limit: safeLimit, offset: safeOffset };
}

async function listByDoctor(
  { doctorId, patientId = null, limit = 25, offset = 0 },
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT
       ${PRESCRIPTION_SELECT},
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       COUNT(*) OVER()::int AS total_count
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     WHERE p.doctor_id = $1
       AND ($2::integer IS NULL OR p.patient_id = $2::integer)
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT $3 OFFSET $4`,
    [doctorId, patientId, safeLimit, safeOffset]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const rxIds = res.rows.map((r) => r.id);
  const itemsMap = await listItemsByPrescriptionIds(rxIds, db);
  const prescriptions = res.rows.map(({ total_count, ...row }) => ({
    ...row,
    items: itemsMap.get(row.id) || [],
  }));
  return { prescriptions, total, limit: safeLimit, offset: safeOffset };
}

async function listForDoctorClinicalContext(
  { patientId, doctorId, familyMemberId = null, limit = 10 },
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
  const res = await db.query(
    `SELECT ${PRESCRIPTION_SELECT},
            TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date
     FROM public.prescriptions p
     JOIN public.appointments a ON a.id = p.appointment_id
     WHERE p.patient_id = $1
       AND p.doctor_id = $2
       AND (
         ($3::bigint IS NULL AND p.family_member_id IS NULL)
         OR p.family_member_id = $3::bigint
       )
       AND p.status IN ('issued', 'amended')
     ORDER BY COALESCE(p.issued_at, p.created_at) DESC, p.id DESC
     LIMIT $4`,
    [patientId, doctorId, familyMemberId, safeLimit]
  );
  const rxIds = res.rows.map((r) => r.id);
  const itemsMap = await listItemsByPrescriptionIds(rxIds, db);
  return res.rows.map((row) => ({
    ...row,
    items: itemsMap.get(row.id) || [],
  }));
}

module.exports = {
  createWithItems,
  amendWithItems,
  voidByDoctor,
  insertPrescriptionVersion,
  snapshotPrescriptionState,
  listPrescriptionVersions,
  findPrescriptionVersion,
  findByIdForPatient,
  findBasicScopeById,
  findByIdForDoctor,
  findByAppointmentIdForDoctor,
  listByPatient,
  listByDoctor,
  listForDoctorClinicalContext,
};
