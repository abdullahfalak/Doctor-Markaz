const defaultDb = require("../config/db");

async function insertAuditLog(
  {
    doctorId,
    actorUserId = null,
    actorRole,
    action,
    previousStatus = null,
    newStatus,
    reason = null,
    metadata = {},
    ipAddress = null,
  },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO public.doctor_verification_audit_logs (
       doctor_id,
       actor_user_id,
       actor_role,
       action,
       previous_status,
       new_status,
       reason,
       metadata,
       ip_address
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     RETURNING id, doctor_id, actor_user_id, actor_role, action, previous_status, new_status, reason, metadata, created_at`,
    [
      doctorId,
      actorUserId,
      String(actorRole || "system").slice(0, 24),
      String(action).slice(0, 40),
      previousStatus,
      newStatus,
      reason || null,
      JSON.stringify(metadata || {}),
      ipAddress ? String(ipAddress).slice(0, 64) : null,
    ]
  );
  return res.rows[0] || null;
}

async function listApprovedWithExpiry(db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, d.pmdc_number,
            TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
            d.verification_status, d.is_verified,
            u.name AS doctor_name
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     WHERE d.verification_status = 'approved'
       AND d.pmdc_expiry_date IS NOT NULL
     ORDER BY d.id ASC`
  );
  return res.rows;
}

async function lockDoctorForExpirySweep(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, verification_status, is_verified,
            TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date
     FROM public.doctors
     WHERE id = $1
     FOR UPDATE`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function suspendExpiredDoctor({ doctorId, expiredMessage }, db = defaultDb) {
  await db.query(
    `UPDATE public.doctors
     SET verification_status = 'suspended',
         is_verified = FALSE,
         supports_video = FALSE,
         rejection_reason = $2,
         last_reviewed_at = NOW()
     WHERE id = $1`,
    [doctorId, expiredMessage]
  );
}

async function findExistingExpiredAudit({ doctorId, pmdcExpiryDate }, db = defaultDb) {
  const res = await db.query(
    `SELECT id FROM public.doctor_verification_audit_logs
     WHERE doctor_id = $1
       AND action = 'expired'
       AND metadata->>'pmdc_expiry_date' = $2
     LIMIT 1`,
    [doctorId, pmdcExpiryDate]
  );
  return res.rows[0] || null;
}

async function findDoctorByPmdcNumber({ pmdcNumber, excludeDoctorId = null }, db = defaultDb) {
  if (excludeDoctorId !== null) {
    const res = await db.query(
      `SELECT id
       FROM public.doctors
       WHERE id <> $1
         AND pmdc_number IS NOT NULL
         AND UPPER(BTRIM(pmdc_number)) = UPPER($2)
       LIMIT 1`,
      [excludeDoctorId, pmdcNumber]
    );
    return res.rows[0] || null;
  }

  const res = await db.query(
    `SELECT id
     FROM public.doctors
     WHERE pmdc_number IS NOT NULL
       AND UPPER(BTRIM(pmdc_number)) = UPPER($1)
     LIMIT 1`,
    [pmdcNumber]
  );
  return res.rows[0] || null;
}

async function createSelfRegisteredDoctor(fields, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO public.doctors (
       user_id,
       specialization_id,
       area_id,
       qualification,
       experience,
       consultation_fee,
       clinic_name,
       address,
       bio,
       pmdc_number,
       pmdc_issue_date,
       pmdc_expiry_date,
       is_verified,
       supports_video,
       verification_status,
       verification_submitted_at
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
       FALSE, FALSE, 'pending', NOW()
     )
     RETURNING id, user_id, specialization_id, area_id, qualification, experience,
               consultation_fee, clinic_name, address, bio, pmdc_number,
               TO_CHAR(pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
               TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
               is_verified, supports_video, verification_status, verification_submitted_at`,
    [
      fields.userId,
      fields.specializationId,
      fields.areaId,
      fields.qualification,
      fields.experience,
      fields.consultationFee,
      fields.clinicName,
      fields.address,
      fields.bio,
      fields.pmdcNumber,
      fields.pmdcIssueDate,
      fields.pmdcExpiryDate,
    ]
  );
  return res.rows[0];
}

async function findVerificationSummaryByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       d.id,
       d.user_id,
       u.name,
       u.email,
       u.phone,
       d.specialization_id,
       s.name AS specialization,
       d.area_id,
       a.name AS area,
       d.qualification,
       d.experience,
       d.consultation_fee,
       d.clinic_name,
       d.address,
       d.bio,
       d.pmdc_number,
       TO_CHAR(d.pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
       TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
       d.is_verified,
       d.verification_status,
       d.verification_submitted_at,
       d.verified_at,
       d.rejection_reason,
       d.correction_notes,
       COALESCE(
         CASE WHEN jsonb_typeof(to_jsonb(d)->'requested_documents') = 'array'
           THEN to_jsonb(d)->'requested_documents'
           ELSE '[]'::jsonb
         END,
         '[]'::jsonb
       ) AS requested_documents,
       to_jsonb(d)->>'verification_feedback' AS verification_feedback,
       d.last_reviewed_at
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.areas a ON d.area_id = a.id
     WHERE d.user_id = $1 AND u.role = 'doctor'
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function listActiveDocumentsForDoctor(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, document_type, original_filename, mime_type, file_size_bytes,
            review_status, reviewer_note, created_at
     FROM public.doctor_verification_documents
     WHERE doctor_id = $1 AND is_active = TRUE
     ORDER BY created_at DESC`,
    [doctorId]
  );
  return res.rows;
}

async function listAuditLogsForDoctor(doctorId, limit = 30, db = defaultDb) {
  const res = await db.query(
    `SELECT id, actor_role, action, previous_status, new_status, reason, created_at
     FROM public.doctor_verification_audit_logs
     WHERE doctor_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [doctorId, limit]
  );
  return res.rows;
}

async function lockDoctorVerificationByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, d.pmdc_number,
            TO_CHAR(d.pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
            TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
            d.verification_status, d.is_verified,
            COALESCE(
              CASE WHEN jsonb_typeof(to_jsonb(d)->'requested_documents') = 'array'
                THEN to_jsonb(d)->'requested_documents'
                ELSE '[]'::jsonb
              END,
              '[]'::jsonb
            ) AS requested_documents,
            u.name AS current_name
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     WHERE d.user_id = $1 AND u.role = 'doctor'
     FOR UPDATE OF d`,
    [userId]
  );
  return res.rows[0] || null;
}

async function updateDoctorVerificationDetails(doctorId, fields, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.doctors
     SET specialization_id = $1,
         area_id = $2,
         qualification = $3,
         experience = $4,
         consultation_fee = $5,
         clinic_name = $6,
         address = $7,
         bio = $8,
         pmdc_number = $9,
         pmdc_issue_date = $10,
         pmdc_expiry_date = $11,
         verification_status = $12,
         is_verified = $13,
         supports_video = COALESCE($14, supports_video),
         verification_submitted_at = CASE WHEN $15::boolean THEN NOW() ELSE verification_submitted_at END,
         rejection_reason = CASE WHEN $16::boolean THEN NULL ELSE rejection_reason END,
         correction_notes = CASE WHEN $16::boolean THEN NULL ELSE correction_notes END
     WHERE id = $17
     RETURNING id, user_id, specialization_id, area_id, qualification, experience,
               consultation_fee, clinic_name, address, bio, pmdc_number,
               TO_CHAR(pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
               TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
               is_verified, verification_status, verification_submitted_at,
               verified_at, rejection_reason, correction_notes, last_reviewed_at`,
    [
      fields.specializationId,
      fields.areaId,
      fields.qualification,
      fields.experience,
      fields.consultationFee,
      fields.clinicName,
      fields.address,
      fields.bio,
      fields.pmdcNumber,
      fields.pmdcIssueDate,
      fields.pmdcExpiryDate,
      fields.nextStatus,
      fields.nextIsVerified,
      fields.nextSupportsVideo,
      fields.updateSubmittedAt,
      fields.clearRejectionNotes,
      doctorId,
    ]
  );
  return res.rows[0];
}

async function findDoctorIdAndStatusByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, verification_status FROM public.doctors WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function countActiveDocuments(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::int AS cnt
     FROM public.doctor_verification_documents
     WHERE doctor_id = $1 AND is_active = TRUE`,
    [doctorId]
  );
  return res.rows[0].cnt;
}

async function insertDocumentMetadata(fields, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO public.doctor_verification_documents (
       doctor_id,
       document_type,
       storage_provider,
       storage_key,
       resource_type,
       mime_type,
       original_filename,
       file_size_bytes,
       uploaded_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, document_type, original_filename, mime_type, file_size_bytes,
               review_status, reviewer_note, created_at`,
    [
      fields.doctorId,
      fields.documentType,
      fields.storageProvider,
      fields.storageKey,
      fields.resourceType,
      fields.mimeType,
      fields.originalFilename,
      fields.fileSizeBytes,
      fields.uploadedBy,
    ]
  );
  return res.rows[0];
}

async function findDocumentById(docId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, document_type, is_active
     FROM public.doctor_verification_documents
     WHERE id = $1
     LIMIT 1`,
    [docId]
  );
  return res.rows[0] || null;
}

async function countOtherActivePmdcCertificates({ doctorId, excludeDocId }, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::int AS cnt
     FROM public.doctor_verification_documents
     WHERE doctor_id = $1
       AND is_active = TRUE
       AND document_type = 'pmdc_certificate'
       AND id <> $2`,
    [doctorId, excludeDocId]
  );
  return res.rows[0].cnt;
}

async function countActivePmdcCertificates(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::int AS cnt
     FROM public.doctor_verification_documents
     WHERE doctor_id = $1
       AND is_active = TRUE
       AND document_type = 'pmdc_certificate'`,
    [doctorId]
  );
  return res.rows[0].cnt;
}

async function deactivateDocument({ docId, doctorId }, db = defaultDb) {
  await db.query(
    `UPDATE public.doctor_verification_documents
     SET is_active = FALSE
     WHERE id = $1 AND doctor_id = $2`,
    [docId, doctorId]
  );
}

async function findActiveDocumentWithOwner(docId, db = defaultDb) {
  const res = await db.query(
    `SELECT dvd.id, dvd.doctor_id, dvd.storage_provider, dvd.storage_key,
            dvd.resource_type, dvd.mime_type, dvd.original_filename, dvd.is_active,
            doc.user_id AS owner_user_id
     FROM public.doctor_verification_documents dvd
     JOIN public.doctors doc ON dvd.doctor_id = doc.id
     WHERE dvd.id = $1 AND dvd.is_active = TRUE
     LIMIT 1`,
    [docId]
  );
  return res.rows[0] || null;
}

async function getAdminQueueCounts(db = defaultDb) {
  const res = await db.query(`
    SELECT
      COUNT(*)::int AS all,
      COUNT(*) FILTER (WHERE verification_status = 'not_submitted')::int AS not_submitted,
      COUNT(*) FILTER (WHERE verification_status = 'pending')::int AS pending,
      COUNT(*) FILTER (WHERE verification_status = 'under_review')::int AS under_review,
      COUNT(*) FILTER (WHERE verification_status = 'approved')::int AS approved,
      COUNT(*) FILTER (WHERE verification_status = 'rejected')::int AS rejected,
      COUNT(*) FILTER (WHERE verification_status = 'resubmission_required')::int AS resubmission_required,
      COUNT(*) FILTER (WHERE verification_status = 'suspended')::int AS suspended
    FROM public.doctors
  `);
  return res.rows[0];
}

async function queryAdminVerificationQueue({ whereClause, params, limit, offset }, db = defaultDb) {
  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     ${whereClause}`,
    params
  );
  const total = totalRes.rows[0].total;

  const listParams = [...params, limit, offset];
  const listRes = await db.query(
    `SELECT
       d.id,
       d.user_id,
       u.name,
       u.phone,
       u.email,
       s.name AS specialization,
       a.name AS area,
       d.qualification,
       d.experience,
       d.clinic_name,
       d.pmdc_number,
       TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
       d.is_verified,
       d.verification_status,
       d.verification_submitted_at,
       d.verified_at,
       d.last_reviewed_at,
       (
         SELECT COUNT(*)::int
         FROM public.doctor_verification_documents dvd
         WHERE dvd.doctor_id = d.id AND dvd.is_active = TRUE
       ) AS document_count
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.areas a ON d.area_id = a.id
     ${whereClause}
     ORDER BY
       CASE d.verification_status
         WHEN 'pending' THEN 1
         WHEN 'under_review' THEN 2
         WHEN 'resubmission_required' THEN 3
         WHEN 'rejected' THEN 4
         WHEN 'not_submitted' THEN 5
         WHEN 'suspended' THEN 6
         ELSE 7
       END ASC,
       COALESCE(d.verification_submitted_at, d.created_at) DESC,
       d.id DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams
  );

  return { total, rows: listRes.rows };
}

async function findAdminDossierDoctor(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       d.id,
       d.user_id,
       u.name,
       u.phone,
       u.email,
       u.created_at AS user_created_at,
       d.specialization_id,
       s.name AS specialization,
       d.area_id,
       a.name AS area,
       d.qualification,
       d.experience,
       d.consultation_fee,
       d.clinic_name,
       d.address,
       d.bio,
       d.profile_image,
       d.pmdc_number,
       TO_CHAR(d.pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
       TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
       d.is_verified,
       d.verification_status,
       d.verification_submitted_at,
       d.verified_at,
       d.verified_by,
       verifier.name AS verified_by_name,
       d.rejection_reason,
       d.correction_notes,
       COALESCE(
         CASE WHEN jsonb_typeof(to_jsonb(d)->'requested_documents') = 'array'
           THEN to_jsonb(d)->'requested_documents'
           ELSE '[]'::jsonb
         END,
         '[]'::jsonb
       ) AS requested_documents,
       to_jsonb(d)->>'verification_feedback' AS verification_feedback,
       d.last_reviewed_at
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.areas a ON d.area_id = a.id
     LEFT JOIN public.users verifier ON d.verified_by = verifier.id
     WHERE d.id = $1
     LIMIT 1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function listAdminDossierAuditLogs(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT al.id, al.actor_user_id, actor.name AS actor_name, al.actor_role,
            al.action, al.previous_status, al.new_status, al.reason,
            al.metadata, al.created_at
     FROM public.doctor_verification_audit_logs al
     LEFT JOIN public.users actor ON al.actor_user_id = actor.id
     WHERE al.doctor_id = $1
     ORDER BY al.created_at DESC`,
    [doctorId]
  );
  return res.rows;
}

async function lockDoctorForAdminDecision(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, d.pmdc_number,
            TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
            d.verification_status, d.is_verified, u.name AS doctor_name
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     WHERE d.id = $1
     FOR UPDATE OF d`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function applyAdminVerificationDecision(
  {
    targetStatus,
    nextIsVerified,
    disableVideo,
    adminUserId,
    reason,
    correctionNotes,
    requestedDocuments = [],
    doctorId,
  },
  db = defaultDb
) {
  const feedbackText = correctionNotes || reason || null;
  const reqDocsJson = JSON.stringify(
    targetStatus === "approved" ? [] : Array.isArray(requestedDocuments) ? requestedDocuments : []
  );

  await db.query("SAVEPOINT admin_verif_p4_sp");
  try {
    const res = await db.query(
      `UPDATE public.doctors
       SET verification_status = $1::varchar,
           is_verified = $2::boolean,
           supports_video = CASE WHEN $3::boolean THEN FALSE ELSE supports_video END,
           verified_at = CASE WHEN $2::boolean THEN NOW() ELSE verified_at END,
           verified_by = CASE WHEN $2::boolean THEN $4::integer ELSE verified_by END,
           rejection_reason = CASE
             WHEN $1::text IN ('rejected', 'suspended') THEN $5::text
             WHEN $1::text IN ('approved', 'pending') THEN NULL
             ELSE rejection_reason
           END,
           correction_notes = CASE
             WHEN $1::text IN ('rejected', 'under_review', 'resubmission_required') AND $6::text <> '' THEN $6::text
             WHEN $1::text = 'approved' THEN NULL
             ELSE correction_notes
           END,
           requested_documents = CASE
             WHEN $1::text = 'approved' THEN '[]'::jsonb
             ELSE $7::jsonb
           END,
           verification_feedback = CASE
             WHEN $1::text = 'approved' THEN NULL
             ELSE COALESCE(NULLIF($8::text, ''), verification_feedback)
           END,
           last_reviewed_at = NOW()
       WHERE id = $9::integer
       RETURNING id, user_id, pmdc_number,
                 TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
                 is_verified, verification_status, verified_at, verified_by,
                 rejection_reason, correction_notes, requested_documents,
                 verification_feedback, last_reviewed_at`,
      [
        targetStatus,
        nextIsVerified,
        disableVideo,
        adminUserId,
        reason,
        correctionNotes,
        reqDocsJson,
        feedbackText || "",
        doctorId,
      ]
    );
    await db.query("RELEASE SAVEPOINT admin_verif_p4_sp");
    return res.rows[0];
  } catch (err) {
    await db.query("ROLLBACK TO SAVEPOINT admin_verif_p4_sp").catch(() => {});
    await db.query("RELEASE SAVEPOINT admin_verif_p4_sp").catch(() => {});
    if (!err || err.code !== "42703") {
      throw err;
    }
    const fallback = await db.query(
      `UPDATE public.doctors
       SET verification_status = $1::varchar,
           is_verified = $2::boolean,
           supports_video = CASE WHEN $3::boolean THEN FALSE ELSE supports_video END,
           verified_at = CASE WHEN $2::boolean THEN NOW() ELSE verified_at END,
           verified_by = CASE WHEN $2::boolean THEN $4::integer ELSE verified_by END,
           rejection_reason = CASE
             WHEN $1::text IN ('rejected', 'suspended') THEN $5::text
             WHEN $1::text IN ('approved', 'pending') THEN NULL
             ELSE rejection_reason
           END,
           correction_notes = CASE
             WHEN $1::text IN ('rejected', 'under_review', 'resubmission_required') AND $6::text <> '' THEN $6::text
             WHEN $1::text = 'approved' THEN NULL
             ELSE correction_notes
           END,
           last_reviewed_at = NOW()
       WHERE id = $7::integer
       RETURNING id, user_id, pmdc_number,
                 TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
                 is_verified, verification_status, verified_at, verified_by,
                 rejection_reason, correction_notes, last_reviewed_at`,
      [targetStatus, nextIsVerified, disableVideo, adminUserId, reason, correctionNotes, doctorId]
    );
    return fallback.rows[0];
  }
}

async function submitDoctorVerificationForReview(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.doctors
     SET verification_status = 'pending',
         is_verified = FALSE,
         supports_video = FALSE,
         verification_submitted_at = NOW(),
         rejection_reason = NULL
     WHERE id = $1
     RETURNING id, user_id, pmdc_number,
               TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
               is_verified, verification_status, verification_submitted_at,
               verified_at, rejection_reason, correction_notes, last_reviewed_at`,
    [doctorId]
  );
  return res.rows[0];
}

async function markPendingDocumentsAccepted(doctorId, db = defaultDb) {
  await db.query(
    `UPDATE public.doctor_verification_documents
     SET review_status = 'accepted'
     WHERE doctor_id = $1 AND is_active = TRUE AND review_status = 'pending'`,
    [doctorId]
  );
}

module.exports = {
  insertAuditLog,
  listApprovedWithExpiry,
  lockDoctorForExpirySweep,
  suspendExpiredDoctor,
  findExistingExpiredAudit,
  findDoctorByPmdcNumber,
  createSelfRegisteredDoctor,
  findVerificationSummaryByUserId,
  listActiveDocumentsForDoctor,
  listAuditLogsForDoctor,
  lockDoctorVerificationByUserId,
  updateDoctorVerificationDetails,
  findDoctorIdAndStatusByUserId,
  countActiveDocuments,
  insertDocumentMetadata,
  findDocumentById,
  countOtherActivePmdcCertificates,
  countActivePmdcCertificates,
  deactivateDocument,
  findActiveDocumentWithOwner,
  getAdminQueueCounts,
  queryAdminVerificationQueue,
  findAdminDossierDoctor,
  listAdminDossierAuditLogs,
  lockDoctorForAdminDecision,
  applyAdminVerificationDecision,
  submitDoctorVerificationForReview,
  markPendingDocumentsAccepted,
};
