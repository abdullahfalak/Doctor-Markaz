const defaultDb = require("../config/db");

// Safe DTO columns (explicitly excludes storage_provider, storage_key, and resource_type)
const SAFE_RECORD_COLUMNS = `
  m.id,
  m.patient_id,
  m.family_member_id,
  m.appointment_id,
  m.uploaded_by_user_id,
  m.record_type,
  m.title,
  TO_CHAR(m.record_date, 'YYYY-MM-DD') AS record_date,
  m.facility_name,
  m.notes,
  m.mime_type,
  m.original_filename,
  m.file_size_bytes,
  (m.storage_key IS NOT NULL) AS has_file,
  m.share_with_doctors,
  m.created_at,
  m.updated_at
`;

async function withTransaction(dbOrClient, fn) {
  const isPool =
    !dbOrClient ||
    dbOrClient === defaultDb ||
    (typeof dbOrClient.connect === "function" && typeof dbOrClient.totalCount === "number");

  if (!isPool) {
    return fn(dbOrClient);
  }

  const pool = dbOrClient || defaultDb;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function insertAuditLog(
  {
    actorUserId = null,
    actorRole,
    patientId,
    familyMemberId = null,
    appointmentId = null,
    resourceType,
    resourceId = null,
    action,
    ipAddress = null,
  },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO public.medical_access_audit_logs (
       actor_user_id,
       actor_role,
       patient_id,
       family_member_id,
       appointment_id,
       resource_type,
       resource_id,
       action,
       ip_address
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, actor_role, patient_id, family_member_id, appointment_id,
               resource_type, resource_id, action, created_at`,
    [
      actorUserId,
      actorRole,
      patientId,
      familyMemberId,
      appointmentId,
      resourceType,
      resourceId,
      action,
      ipAddress,
    ]
  );
  return res.rows[0];
}

async function assertFamilyMemberOwned(client, { patientId, familyMemberId }) {
  if (familyMemberId === null || familyMemberId === undefined) {
    return null;
  }
  const res = await client.query(
    `SELECT id, is_active
     FROM public.patient_family_members
     WHERE id = $1 AND patient_id = $2
     LIMIT 1`,
    [familyMemberId, patientId]
  );
  if (res.rows.length === 0) {
    const err = new Error("Family member does not belong to this patient account.");
    err.statusCode = 403;
    throw err;
  }
  return res.rows[0];
}

async function listByPatient(
  {
    patientId,
    familyMemberScope = "all",
    familyMemberId = null,
    recordType = null,
    appointmentId = null,
    limit = 25,
    offset = 0,
  },
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT
       ${SAFE_RECORD_COLUMNS},
       fm.full_name AS family_member_name,
       fm.relationship AS family_member_relationship,
       COUNT(*) OVER()::int AS total_count
     FROM public.medical_records m
     LEFT JOIN public.patient_family_members fm
       ON fm.id = m.family_member_id
      AND fm.patient_id = m.patient_id
     WHERE m.patient_id = $1
       AND m.is_deleted = FALSE
       AND (
         $2::text = 'all'
         OR ($2::text = 'self' AND m.family_member_id IS NULL)
         OR ($2::text = 'member' AND m.family_member_id = $3::bigint)
       )
       AND ($4::text IS NULL OR m.record_type = $4::text)
       AND ($5::integer IS NULL OR m.appointment_id = $5::integer)
     ORDER BY COALESCE(m.record_date, m.created_at::date) DESC, m.created_at DESC, m.id DESC
     LIMIT $6 OFFSET $7`,
    [
      patientId,
      familyMemberScope,
      familyMemberId,
      recordType,
      appointmentId,
      safeLimit,
      safeOffset,
    ]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const records = res.rows.map(({ total_count, ...row }) => row);
  return { records, total, limit: safeLimit, offset: safeOffset };
}

async function findOwnedById({ recordId, patientId }, db = defaultDb) {
  const res = await db.query(
    `SELECT
       ${SAFE_RECORD_COLUMNS},
       fm.full_name AS family_member_name,
       fm.relationship AS family_member_relationship
     FROM public.medical_records m
     LEFT JOIN public.patient_family_members fm
       ON fm.id = m.family_member_id
      AND fm.patient_id = m.patient_id
     WHERE m.id = $1
       AND m.patient_id = $2
       AND m.is_deleted = FALSE
     LIMIT 1`,
    [recordId, patientId]
  );
  return res.rows[0] || null;
}

async function findFileDescriptorByIdForPatient({ recordId, patientId }, db = defaultDb) {
  const res = await db.query(
    `SELECT id, patient_id, family_member_id, storage_provider, storage_key,
            resource_type, mime_type, original_filename, file_size_bytes
     FROM public.medical_records
     WHERE id = $1
       AND patient_id = $2
       AND is_deleted = FALSE
       AND storage_key IS NOT NULL
     LIMIT 1`,
    [recordId, patientId]
  );
  return res.rows[0] || null;
}

async function createRecord(
  {
    patientId,
    familyMemberId = null,
    appointmentId = null,
    uploadedByUserId,
    recordType,
    title,
    recordDate = null,
    facilityName = null,
    notes = null,
    storageProvider = null,
    storageKey = null,
    resourceType = null,
    mimeType = null,
    originalFilename = null,
    fileSizeBytes = null,
    shareWithDoctors = true,
    actorRole = "patient",
    ipAddress = null,
  },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    await assertFamilyMemberOwned(client, { patientId, familyMemberId });

    const res = await client.query(
      `INSERT INTO public.medical_records (
         patient_id,
         family_member_id,
         appointment_id,
         uploaded_by_user_id,
         record_type,
         title,
         record_date,
         facility_name,
         notes,
         storage_provider,
         storage_key,
         resource_type,
         mime_type,
         original_filename,
         file_size_bytes,
         share_with_doctors
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING
         id, patient_id, family_member_id, appointment_id, uploaded_by_user_id,
         record_type, title, TO_CHAR(record_date, 'YYYY-MM-DD') AS record_date,
         facility_name, notes, mime_type, original_filename, file_size_bytes,
         (storage_key IS NOT NULL) AS has_file,
         share_with_doctors, created_at, updated_at`,
      [
        patientId,
        familyMemberId,
        appointmentId,
        uploadedByUserId,
        recordType,
        title,
        recordDate,
        facilityName,
        notes,
        storageProvider,
        storageKey,
        resourceType,
        mimeType,
        originalFilename,
        fileSizeBytes,
        Boolean(shareWithDoctors),
      ]
    );
    const created = res.rows[0];

    await insertAuditLog(
      {
        actorUserId: uploadedByUserId,
        actorRole,
        patientId,
        familyMemberId,
        appointmentId,
        resourceType: "medical_record",
        resourceId: created.id,
        action: "created",
        ipAddress,
      },
      client
    );

    return created;
  });
}

async function updateOwnedRecord(
  {
    recordId,
    patientId,
    recordType,
    title,
    recordDate = null,
    facilityName = null,
    notes = null,
    shareWithDoctors = true,
    actorUserId = null,
    actorRole = "patient",
    ipAddress = null,
  },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    const res = await client.query(
      `UPDATE public.medical_records
       SET record_type = $3,
           title = $4,
           record_date = $5::date,
           facility_name = $6,
           notes = $7,
           share_with_doctors = $8,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND patient_id = $2
         AND is_deleted = FALSE
       RETURNING
         id, patient_id, family_member_id, appointment_id, uploaded_by_user_id,
         record_type, title, TO_CHAR(record_date, 'YYYY-MM-DD') AS record_date,
         facility_name, notes, mime_type, original_filename, file_size_bytes,
         (storage_key IS NOT NULL) AS has_file,
         share_with_doctors, created_at, updated_at`,
      [
        recordId,
        patientId,
        recordType,
        title,
        recordDate,
        facilityName,
        notes,
        Boolean(shareWithDoctors),
      ]
    );

    const updated = res.rows[0] || null;
    if (!updated) return null;

    await insertAuditLog(
      {
        actorUserId,
        actorRole,
        patientId,
        familyMemberId: updated.family_member_id,
        appointmentId: updated.appointment_id,
        resourceType: "medical_record",
        resourceId: updated.id,
        action: "updated",
        ipAddress,
      },
      client
    );

    return updated;
  });
}

async function softDeleteOwnedRecord(
  { recordId, patientId, actorUserId = null, actorRole = "patient", ipAddress = null },
  db = defaultDb
) {
  return withTransaction(db, async (client) => {
    const res = await client.query(
      `UPDATE public.medical_records
       SET is_deleted = TRUE,
           deleted_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND patient_id = $2
         AND is_deleted = FALSE
       RETURNING id, patient_id, family_member_id, appointment_id, is_deleted, deleted_at`,
      [recordId, patientId]
    );

    const deleted = res.rows[0] || null;
    if (!deleted) return null;

    await insertAuditLog(
      {
        actorUserId,
        actorRole,
        patientId,
        familyMemberId: deleted.family_member_id,
        appointmentId: deleted.appointment_id,
        resourceType: "medical_record",
        resourceId: deleted.id,
        action: "deleted",
        ipAddress,
      },
      client
    );

    return deleted;
  });
}

async function listAuthorizedForDoctorAppointment(
  { doctorId, appointmentId, limit = 25, offset = 0 },
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT
       ${SAFE_RECORD_COLUMNS},
       COUNT(*) OVER()::int AS total_count
     FROM public.appointments a
     JOIN public.medical_records m
       ON m.patient_id = a.patient_id
      AND m.is_deleted = FALSE
      AND m.share_with_doctors = TRUE
      AND (
        (a.family_member_id IS NULL AND m.family_member_id IS NULL)
        OR (a.family_member_id IS NOT NULL AND m.family_member_id = a.family_member_id)
      )
     WHERE a.id = $1
       AND a.doctor_id = $2
       AND a.patient_id IS NOT NULL
       AND a.status IN ('confirmed', 'completed')
     ORDER BY COALESCE(m.record_date, m.created_at::date) DESC, m.created_at DESC, m.id DESC
     LIMIT $3 OFFSET $4`,
    [appointmentId, doctorId, safeLimit, safeOffset]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const records = res.rows.map(({ total_count, ...row }) => row);
  return { records, total, limit: safeLimit, offset: safeOffset };
}

async function findFileDescriptorForDoctorAppointment(
  { doctorId, appointmentId, recordId },
  db = defaultDb
) {
  const res = await db.query(
    `SELECT m.id, m.patient_id, m.family_member_id, m.storage_provider, m.storage_key,
            m.resource_type, m.mime_type, m.original_filename, m.file_size_bytes
     FROM public.appointments a
     JOIN public.medical_records m
       ON m.patient_id = a.patient_id
      AND m.is_deleted = FALSE
      AND m.share_with_doctors = TRUE
      AND m.storage_key IS NOT NULL
      AND (
        (a.family_member_id IS NULL AND m.family_member_id IS NULL)
        OR (a.family_member_id IS NOT NULL AND m.family_member_id = a.family_member_id)
      )
     WHERE a.id = $1
       AND a.doctor_id = $2
       AND m.id = $3
       AND a.patient_id IS NOT NULL
       AND a.status IN ('confirmed', 'completed')
     LIMIT 1`,
    [appointmentId, doctorId, recordId]
  );
  return res.rows[0] || null;
}

async function listAuditLogsByPatient(
  patientId,
  { limit = 50, offset = 0 } = {},
  db = defaultDb
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);

  const res = await db.query(
    `SELECT id, actor_user_id, actor_role, patient_id, family_member_id, appointment_id,
            resource_type, resource_id, action, created_at,
            COUNT(*) OVER()::int AS total_count
     FROM public.medical_access_audit_logs
     WHERE patient_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [patientId, safeLimit, safeOffset]
  );

  const total = res.rows.length > 0 ? res.rows[0].total_count : 0;
  const logs = res.rows.map(({ total_count, ...row }) => row);
  return { logs, total, limit: safeLimit, offset: safeOffset };
}

module.exports = {
  withTransaction,
  insertAuditLog,
  assertFamilyMemberOwned,
  listByPatient,
  findOwnedById,
  findFileDescriptorByIdForPatient,
  createRecord,
  updateOwnedRecord,
  softDeleteOwnedRecord,
  listAuthorizedForDoctorAppointment,
  findFileDescriptorForDoctorAppointment,
  listAuditLogsByPatient,
};
