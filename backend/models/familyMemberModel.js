const defaultDb = require("../config/db");

const FAMILY_MEMBER_SELECT = `
  id,
  patient_id,
  full_name,
  relationship,
  TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
  gender,
  blood_group,
  phone,
  allergies_summary,
  chronic_conditions_summary,
  can_view_records,
  can_book_appointments,
  consent_confirmed,
  consent_confirmed_at,
  is_active,
  created_at,
  updated_at
`;

async function listByPatientId(
  patientId,
  { includeInactive = false, limit = 50, offset = 0 } = {},
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT
       ${FAMILY_MEMBER_SELECT},
       COUNT(*) OVER()::int AS total_count
     FROM public.patient_family_members
     WHERE patient_id = $1
       AND ($2::boolean = TRUE OR is_active = TRUE)
     ORDER BY is_active DESC, created_at DESC, id DESC
     LIMIT $3 OFFSET $4`,
    [patientId, Boolean(includeInactive), safeLimit, safeOffset]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const members = res.rows.map(({ total_count, ...row }) => row);
  return { members, total, limit: safeLimit, offset: safeOffset };
}

async function findOwnedById(
  { memberId, patientId, activeOnly = true },
  db = defaultDb
) {
  const res = await db.query(
    `SELECT ${FAMILY_MEMBER_SELECT}
     FROM public.patient_family_members
     WHERE id = $1
       AND patient_id = $2
       AND ($3::boolean = FALSE OR is_active = TRUE)
     LIMIT 1`,
    [memberId, patientId, Boolean(activeOnly)]
  );
  return res.rows[0] || null;
}

async function createMember(
  {
    patientId,
    fullName,
    relationship,
    dateOfBirth = null,
    gender = null,
    bloodGroup = null,
    phone = null,
    allergiesSummary = null,
    chronicConditionsSummary = null,
    canViewRecords = true,
    canBookAppointments = true,
    consentConfirmed = false,
  },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO public.patient_family_members (
       patient_id,
       full_name,
       relationship,
       date_of_birth,
       gender,
       blood_group,
       phone,
       allergies_summary,
       chronic_conditions_summary,
       can_view_records,
       can_book_appointments,
       consent_confirmed,
       consent_confirmed_at
     )
     VALUES (
       $1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12,
       CASE WHEN $12::boolean = TRUE THEN CURRENT_TIMESTAMP ELSE NULL END
     )
     RETURNING ${FAMILY_MEMBER_SELECT}`,
    [
      patientId,
      fullName,
      relationship,
      dateOfBirth,
      gender,
      bloodGroup,
      phone,
      allergiesSummary,
      chronicConditionsSummary,
      Boolean(canViewRecords),
      Boolean(canBookAppointments),
      Boolean(consentConfirmed),
    ]
  );
  return res.rows[0];
}

async function updateOwnedMember(
  {
    memberId,
    patientId,
    fullName,
    relationship,
    dateOfBirth = null,
    gender = null,
    bloodGroup = null,
    phone = null,
    allergiesSummary = null,
    chronicConditionsSummary = null,
    canViewRecords = true,
    canBookAppointments = true,
    consentConfirmed = false,
  },
  db = defaultDb
) {
  const res = await db.query(
    `UPDATE public.patient_family_members
     SET full_name = $3,
         relationship = $4,
         date_of_birth = $5::date,
         gender = $6,
         blood_group = $7,
         phone = $8,
         allergies_summary = $9,
         chronic_conditions_summary = $10,
         can_view_records = $11,
         can_book_appointments = $12,
         consent_confirmed = $13,
         consent_confirmed_at = CASE
           WHEN $13::boolean = TRUE AND consent_confirmed_at IS NULL THEN CURRENT_TIMESTAMP
           WHEN $13::boolean = FALSE THEN NULL
           ELSE consent_confirmed_at
         END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND patient_id = $2
       AND is_active = TRUE
     RETURNING ${FAMILY_MEMBER_SELECT}`,
    [
      memberId,
      patientId,
      fullName,
      relationship,
      dateOfBirth,
      gender,
      bloodGroup,
      phone,
      allergiesSummary,
      chronicConditionsSummary,
      Boolean(canViewRecords),
      Boolean(canBookAppointments),
      Boolean(consentConfirmed),
    ]
  );
  return res.rows[0] || null;
}

async function deactivateOwnedMember({ memberId, patientId }, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.patient_family_members
     SET is_active = FALSE,
         can_book_appointments = FALSE,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND patient_id = $2
       AND is_active = TRUE
     RETURNING ${FAMILY_MEMBER_SELECT}`,
    [memberId, patientId]
  );
  return res.rows[0] || null;
}

module.exports = {
  listByPatientId,
  findOwnedById,
  createMember,
  updateOwnedMember,
  deactivateOwnedMember,
};
