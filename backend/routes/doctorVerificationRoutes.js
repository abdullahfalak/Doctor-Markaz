const express = require("express");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const {
  validateDoctorRegistrationInput,
  validateDoctorVerificationUpdateInput,
  getTodayPktDateString,
} = require("../validation");
const {
  MAX_VERIFICATION_FILE_BYTES,
  ALLOWED_DOCUMENT_TYPES,
  validateUploadedVerificationFile,
  storePrivateVerificationFile,
  readPrivateVerificationFileBuffer,
} = require("../privateStorage");
const {
  VERIFICATION_STATUSES,
  VALID_ADMIN_TARGET_STATUSES,
  VERIFICATION_NOTIFICATION_TYPES,
  recordVerificationAuditLog,
  notifyVerificationEvent,
  calculateDaysUntilExpiry,
  processPmdcExpirySweep,
} = require("../verificationService");

const OFFICIAL_PMDC_SEARCH_URL = "https://verification.pmdc.pk";
const MAX_ACTIVE_DOCS_PER_DOCTOR = 10;

function createVerificationUploadMiddleware() {
  const uploader = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_VERIFICATION_FILE_BYTES,
      files: 1,
    },
  }).single("document");

  return (req, res, next) => {
    uploader(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            success: false,
            message: "File size exceeds the 4 MB maximum upload limit.",
          });
        }
        return res.status(400).json({
          success: false,
          message: err.message || "Invalid file upload request.",
        });
      }
      next();
    });
  };
}

/**
 * Compute expiry warning banner metadata cleanly for doctor and admin responses.
 */
function buildExpiryMeta(pmdcExpiryDate, verificationStatus) {
  const daysRemaining = calculateDaysUntilExpiry(pmdcExpiryDate);
  if (daysRemaining === null) {
    return {
      days_until_expiry: null,
      expiry_alert_level: null,
      is_pmdc_expired: false,
    };
  }

  let alertLevel = null;
  if (daysRemaining < 0) {
    alertLevel = "expired";
  } else if (verificationStatus === VERIFICATION_STATUSES.APPROVED && daysRemaining <= 7) {
    alertLevel = "critical_7d";
  } else if (verificationStatus === VERIFICATION_STATUSES.APPROVED && daysRemaining <= 30) {
    alertLevel = "warning_30d";
  }

  return {
    days_until_expiry: daysRemaining,
    expiry_alert_level: alertLevel,
    is_pmdc_expired: daysRemaining < 0,
  };
}

function getClientIp(req) {
  return (
    req.ip ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    null
  );
}

/**
 * Register all Phase 1B doctor self-registration, private document, and admin PMDC verification routes.
 */
function createDoctorVerificationRoutes({
  pool,
  authenticateToken,
  authenticateAdmin,
  ensureDoctorRole,
  authLimiter,
  verifyCronSecret,
  isProduction,
  hasCloudinary,
  cloudinary,
  sendServerError,
}) {
  const router = express.Router();
  const uploadSingleDocument = createVerificationUploadMiddleware();

  /* =========================================================
     1. PUBLIC DOCTOR SELF-REGISTRATION
     Always creates pending, unverified doctor inside transaction
     ========================================================= */
  router.post("/api/auth/doctor/register", authLimiter, async (req, res) => {
    const validated = validateDoctorRegistrationInput(req.body || {});
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");

      const specRes = await client.query(
        `SELECT id, name FROM public.specializations WHERE id = $1 LIMIT 1`,
        [validated.specialization_id]
      );
      if (specRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          success: false,
          message: "Selected specialization does not exist.",
        });
      }

      const areaRes = await client.query(
        `SELECT id, name FROM public.areas WHERE id = $1 LIMIT 1`,
        [validated.area_id]
      );
      if (areaRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          success: false,
          message: "Selected service area does not exist.",
        });
      }

      const dupUser = await client.query(
        `SELECT id, phone, email
         FROM public.users
         WHERE phone = ANY($1::text[])
            OR ($2::text IS NOT NULL AND email IS NOT NULL AND LOWER(email::text) = LOWER($2::text))
         LIMIT 1`,
        [validated.phoneCandidates, validated.email]
      );
      if (dupUser.rows.length > 0) {
        await client.query("ROLLBACK");
        const existing = dupUser.rows[0];
        const isEmailDup =
          validated.email &&
          existing.email &&
          String(existing.email).toLowerCase() === validated.email.toLowerCase();
        return res.status(409).json({
          success: false,
          message: isEmailDup
            ? "An account with this email address already exists."
            : "An account with this phone number already exists.",
        });
      }

      const dupPmdc = await client.query(
        `SELECT id
         FROM public.doctors
         WHERE pmdc_number IS NOT NULL
           AND UPPER(BTRIM(pmdc_number)) = UPPER($1)
         LIMIT 1`,
        [validated.pmdc_number]
      );
      if (dupPmdc.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: "This PMDC registration number is already registered on Doctor Markaz.",
        });
      }

      const hashedPassword = await bcrypt.hash(validated.password, 10);

      // Force role = 'doctor', ignoring any caller-supplied role or verification fields.
      const userInsert = await client.query(
        `INSERT INTO public.users (name, email, phone, password, role)
         VALUES ($1, $2, $3, $4, 'doctor')
         RETURNING id, name, email, phone, role, created_at`,
        [validated.name, validated.email, validated.phone, hashedPassword]
      );
      const user = userInsert.rows[0];

      // Force is_verified = FALSE, verification_status = 'pending', supports_video = FALSE.
      const doctorInsert = await client.query(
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
          user.id,
          validated.specialization_id,
          validated.area_id,
          validated.qualification,
          validated.experience,
          validated.consultation_fee,
          validated.clinic_name,
          validated.address,
          validated.bio,
          validated.pmdc_number,
          validated.pmdc_issue_date || null,
          validated.pmdc_expiry_date || null,
        ]
      );
      const doctor = doctorInsert.rows[0];

      await recordVerificationAuditLog(client, {
        doctorId: doctor.id,
        actorUserId: user.id,
        actorRole: "doctor",
        action: "submitted",
        previousStatus: null,
        newStatus: VERIFICATION_STATUSES.PENDING,
        reason: "Self-registered doctor account created pending PMDC verification.",
        metadata: {
          pmdc_number: doctor.pmdc_number,
          pmdc_expiry_date: doctor.pmdc_expiry_date,
        },
        ipAddress: getClientIp(req),
      });

      await client.query("COMMIT");

      const token = jwt.sign(
        {
          id: user.id,
          name: user.name,
          phone: user.phone,
          role: user.role,
        },
        process.env.JWT_SECRET,
        { expiresIn: "7d" }
      );

      // Notify doctor & admins cleanly (best effort, post-commit)
      try {
        await notifyVerificationEvent(pool, {
          userId: user.id,
          type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
          title: "Doctor Registration Submitted — Upload PMDC Certificate",
          message:
            "Your account is pending PMDC verification. Please upload your PMDC registration certificate and supporting documents so an administrator can verify your profile.",
          dedupKey: `doc_reg_submitted:doctor:${doctor.id}`,
        });

        const admins = await pool.query(`SELECT id FROM public.users WHERE role = 'admin'`);
        for (const adm of admins.rows) {
          await notifyVerificationEvent(pool, {
            userId: adm.id,
            type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
            title: `New Doctor Pending Verification: Dr. ${user.name}`,
            message: `Dr. ${user.name} (PMDC: ${doctor.pmdc_number}) registered and awaits credential review.`,
            dedupKey: `doc_reg_submitted:admin:${adm.id}:doc:${doctor.id}`,
          });
        }
      } catch (notifErr) {
        console.error("Doctor register notification warning:", notifErr.message);
      }

      return res.status(201).json({
        success: true,
        message:
          "Doctor account created! Please upload your PMDC certificate in Verification & Documents for admin approval before appearing in public search.",
        token,
        user,
        doctor,
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});

      if (error && error.code === "23505") {
        const detail = String(error.constraint || error.detail || "").toLowerCase();
        return res.status(409).json({
          success: false,
          message: detail.includes("pmdc")
            ? "This PMDC registration number is already registered on Doctor Markaz."
            : detail.includes("email")
            ? "An account with this email address already exists."
            : "An account with this phone number already exists.",
        });
      }

      return sendServerError(res, "Failed to register doctor account.", error);
    } finally {
      if (client) client.release();
    }
  });

  /* =========================================================
     2. DOCTOR VERIFICATION CENTER (OWN ACCOUNT ONLY)
     ========================================================= */
  router.get(
    "/api/doctor/verification",
    authenticateToken,
    ensureDoctorRole,
    async (req, res) => {
      try {
        const docRes = await pool.query(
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
             d.last_reviewed_at
           FROM public.doctors d
           JOIN public.users u ON d.user_id = u.id
           LEFT JOIN public.specializations s ON d.specialization_id = s.id
           LEFT JOIN public.areas a ON d.area_id = a.id
           WHERE d.user_id = $1 AND u.role = 'doctor'
           LIMIT 1`,
          [req.user.id]
        );

        if (docRes.rows.length === 0) {
          return res.status(404).json({
            success: false,
            message: "Doctor profile not found.",
          });
        }

        const doctor = docRes.rows[0];

        const docsRes = await pool.query(
          `SELECT id, document_type, original_filename, mime_type, file_size_bytes,
                  review_status, reviewer_note, created_at
           FROM public.doctor_verification_documents
           WHERE doctor_id = $1 AND is_active = TRUE
           ORDER BY created_at DESC`,
          [doctor.id]
        );

        const auditRes = await pool.query(
          `SELECT id, actor_role, action, previous_status, new_status, reason, created_at
           FROM public.doctor_verification_audit_logs
           WHERE doctor_id = $1
           ORDER BY created_at DESC
           LIMIT 30`,
          [doctor.id]
        );

        return res.json({
          success: true,
          verification: {
            ...doctor,
            ...buildExpiryMeta(doctor.pmdc_expiry_date, doctor.verification_status),
          },
          documents: docsRes.rows,
          audit_logs: auditRes.rows,
        });
      } catch (error) {
        return sendServerError(res, "Failed to load verification details.", error);
      }
    }
  );

  router.put(
    "/api/doctor/verification",
    authenticateToken,
    ensureDoctorRole,
    async (req, res) => {
      const validated = validateDoctorVerificationUpdateInput(req.body || {});
      if (!validated.ok) {
        return res.status(400).json({
          success: false,
          message: validated.message,
        });
      }

      let client;
      try {
        client = await pool.connect();
        await client.query("BEGIN");

        const docRes = await client.query(
          `SELECT d.id, d.user_id, d.pmdc_number,
                  TO_CHAR(d.pmdc_issue_date, 'YYYY-MM-DD') AS pmdc_issue_date,
                  TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
                  d.verification_status, d.is_verified,
                  u.name AS current_name
           FROM public.doctors d
           JOIN public.users u ON d.user_id = u.id
           WHERE d.user_id = $1 AND u.role = 'doctor'
           FOR UPDATE OF d`,
          [req.user.id]
        );

        if (docRes.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({
            success: false,
            message: "Doctor profile not found.",
          });
        }

        const current = docRes.rows[0];

        const specCheck = await client.query(
          `SELECT id FROM public.specializations WHERE id = $1 LIMIT 1`,
          [validated.specialization_id]
        );
        if (specCheck.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            success: false,
            message: "Selected specialization does not exist.",
          });
        }

        const areaCheck = await client.query(
          `SELECT id FROM public.areas WHERE id = $1 LIMIT 1`,
          [validated.area_id]
        );
        if (areaCheck.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(400).json({
            success: false,
            message: "Selected service area does not exist.",
          });
        }

        const dupPmdc = await client.query(
          `SELECT id
           FROM public.doctors
           WHERE id <> $1
             AND pmdc_number IS NOT NULL
             AND UPPER(BTRIM(pmdc_number)) = UPPER($2)
           LIMIT 1`,
          [current.id, validated.pmdc_number]
        );
        if (dupPmdc.rows.length > 0) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            success: false,
            message: "This PMDC registration number is already assigned to another doctor.",
          });
        }

        const pmdcChanged =
          (current.pmdc_number || "").toUpperCase() !== validated.pmdc_number ||
          (current.pmdc_issue_date || null) !== (validated.has_issue_date ? validated.pmdc_issue_date : current.pmdc_issue_date) ||
          (current.pmdc_expiry_date || null) !== (validated.has_expiry_date ? validated.pmdc_expiry_date : current.pmdc_expiry_date);

        let nextStatus = current.verification_status;
        let nextIsVerified = current.is_verified;
        let nextSupportsVideo = undefined;
        let auditAction = null;
        let nextSubmittedAt = null;
        let clearRejectionNotes = false;

        if (current.verification_status === VERIFICATION_STATUSES.APPROVED && pmdcChanged) {
          // Changing PMDC credentials on an approved doctor triggers mandatory re-verification.
          nextStatus = VERIFICATION_STATUSES.PENDING;
          nextIsVerified = false;
          nextSupportsVideo = false;
          auditAction = "reverification_triggered";
          nextSubmittedAt = true;
          clearRejectionNotes = true;
        } else if (
          validated.resubmit &&
          [
            VERIFICATION_STATUSES.REJECTED,
            VERIFICATION_STATUSES.SUSPENDED,
            VERIFICATION_STATUSES.PENDING,
          ].includes(current.verification_status)
        ) {
          nextStatus = VERIFICATION_STATUSES.PENDING;
          nextIsVerified = false;
          nextSupportsVideo = false;
          auditAction = "resubmitted";
          nextSubmittedAt = true;
          clearRejectionNotes = true;
        }

        if (validated.name && validated.name !== current.current_name) {
          await client.query(
            `UPDATE public.users SET name = $1 WHERE id = $2 AND role = 'doctor'`,
            [validated.name, req.user.id]
          );
        }

        const nextIssueDate = validated.has_issue_date
          ? validated.pmdc_issue_date
          : current.pmdc_issue_date;
        const nextExpiryDate = validated.has_expiry_date
          ? validated.pmdc_expiry_date
          : current.pmdc_expiry_date;

        const updatedRes = await client.query(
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
            validated.specialization_id,
            validated.area_id,
            validated.qualification,
            validated.experience,
            validated.consultation_fee,
            validated.clinic_name,
            validated.address,
            validated.bio,
            validated.pmdc_number,
            nextIssueDate,
            nextExpiryDate,
            nextStatus,
            nextIsVerified,
            nextSupportsVideo === undefined ? null : nextSupportsVideo,
            Boolean(nextSubmittedAt),
            clearRejectionNotes,
            current.id,
          ]
        );

        if (auditAction) {
          await recordVerificationAuditLog(client, {
            doctorId: current.id,
            actorUserId: req.user.id,
            actorRole: "doctor",
            action: auditAction,
            previousStatus: current.verification_status,
            newStatus: nextStatus,
            reason:
              auditAction === "reverification_triggered"
                ? "PMDC credentials changed after prior approval; re-verification required."
                : "Doctor resubmitted credentials for admin verification.",
            metadata: {
              pmdc_number: validated.pmdc_number,
              pmdc_expiry_date: nextExpiryDate,
            },
            ipAddress: getClientIp(req),
          });
        }

        await client.query("COMMIT");

        if (auditAction) {
          try {
            const admins = await pool.query(`SELECT id FROM public.users WHERE role = 'admin'`);
            const docName = validated.name || current.current_name;
            for (const adm of admins.rows) {
              await notifyVerificationEvent(pool, {
                userId: adm.id,
                type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
                title: `Verification Review Needed: Dr. ${docName}`,
                message: `Dr. ${docName} (${validated.pmdc_number}) ${
                  auditAction === "reverification_triggered"
                    ? "updated PMDC details requiring re-verification"
                    : "resubmitted verification documents for review"
                }.`,
                dedupKey: null,
              });
            }
          } catch (notifErr) {
            console.error("Verification resubmit notification warning:", notifErr.message);
          }
        }

        const updatedDoctor = updatedRes.rows[0];
        return res.json({
          success: true,
          message:
            auditAction === "reverification_triggered"
              ? "PMDC details updated. Because registration credentials changed, your profile requires admin re-verification before appearing in public search."
              : auditAction === "resubmitted"
              ? "Verification details resubmitted for admin review."
              : "Verification details saved.",
          verification: {
            ...updatedDoctor,
            ...buildExpiryMeta(updatedDoctor.pmdc_expiry_date, updatedDoctor.verification_status),
          },
        });
      } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});

        if (error && error.code === "23505") {
          return res.status(409).json({
            success: false,
            message: "This PMDC registration number is already assigned to another doctor.",
          });
        }

        return sendServerError(res, "Failed to update verification details.", error);
      } finally {
        if (client) client.release();
      }
    }
  );

  router.post(
    "/api/doctor/verification/documents",
    authenticateToken,
    ensureDoctorRole,
    uploadSingleDocument,
    async (req, res) => {
      try {
        const docType = String(req.body?.document_type || "").trim();
        if (!ALLOWED_DOCUMENT_TYPES.has(docType)) {
          return res.status(400).json({
            success: false,
            message: "Please select a valid document type.",
          });
        }

        const validatedFile = validateUploadedVerificationFile(req.file);
        if (!validatedFile.ok) {
          return res.status(validatedFile.status).json({
            success: false,
            message: validatedFile.message,
          });
        }

        const docRes = await pool.query(
          `SELECT id, verification_status FROM public.doctors WHERE user_id = $1 LIMIT 1`,
          [req.user.id]
        );
        if (docRes.rows.length === 0) {
          return res.status(404).json({
            success: false,
            message: "Doctor profile not found.",
          });
        }
        const doctor = docRes.rows[0];

        const countRes = await pool.query(
          `SELECT COUNT(*)::int AS cnt
           FROM public.doctor_verification_documents
           WHERE doctor_id = $1 AND is_active = TRUE`,
          [doctor.id]
        );
        if (countRes.rows[0].cnt >= MAX_ACTIVE_DOCS_PER_DOCTOR) {
          return res.status(400).json({
            success: false,
            message: `You can have up to ${MAX_ACTIVE_DOCS_PER_DOCTOR} active verification documents. Please remove an older file first.`,
          });
        }

        const stored = await storePrivateVerificationFile({
          file: req.file,
          validatedFile,
          doctorId: doctor.id,
          isProduction,
          hasCloudinary,
          cloudinary,
        });

        const insertRes = await pool.query(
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
            doctor.id,
            docType,
            stored.storage_provider,
            stored.storage_key,
            stored.resource_type,
            validatedFile.canonicalMime,
            validatedFile.safeDisplayFilename,
            req.file.size,
            req.user.id,
          ]
        );

        await recordVerificationAuditLog(pool, {
          doctorId: doctor.id,
          actorUserId: req.user.id,
          actorRole: "doctor",
          action: "document_uploaded",
          previousStatus: doctor.verification_status,
          newStatus: doctor.verification_status,
          reason: `Uploaded ${docType} verification document.`,
          metadata: {
            document_id: insertRes.rows[0].id,
            document_type: docType,
            mime_type: validatedFile.canonicalMime,
            file_size_bytes: req.file.size,
          },
          ipAddress: getClientIp(req),
        });

        return res.status(201).json({
          success: true,
          message: "Verification document uploaded securely.",
          document: insertRes.rows[0],
        });
      } catch (error) {
        if (error && error.statusCode) {
          return res.status(error.statusCode).json({
            success: false,
            message: error.message,
          });
        }
        return sendServerError(res, "Failed to upload verification document.", error);
      }
    }
  );

  router.delete(
    "/api/doctor/verification/documents/:docId",
    authenticateToken,
    ensureDoctorRole,
    async (req, res) => {
      try {
        const docId = Number(req.params.docId);
        if (!Number.isInteger(docId) || docId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid document ID." });
        }

        const doctorRes = await pool.query(
          `SELECT id, verification_status FROM public.doctors WHERE user_id = $1 LIMIT 1`,
          [req.user.id]
        );
        if (doctorRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: "Doctor profile not found." });
        }
        const doctor = doctorRes.rows[0];

        const docRowRes = await pool.query(
          `SELECT id, doctor_id, document_type, is_active
           FROM public.doctor_verification_documents
           WHERE id = $1
           LIMIT 1`,
          [docId]
        );
        if (docRowRes.rows.length === 0 || !docRowRes.rows[0].is_active) {
          return res.status(404).json({ success: false, message: "Document not found." });
        }

        const docRow = docRowRes.rows[0];
        if (docRow.doctor_id !== doctor.id) {
          return res.status(403).json({
            success: false,
            message: "Access denied.",
          });
        }

        if (
          doctor.verification_status === VERIFICATION_STATUSES.APPROVED &&
          docRow.document_type === "pmdc_certificate"
        ) {
          const otherCerts = await pool.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.doctor_verification_documents
             WHERE doctor_id = $1
               AND is_active = TRUE
               AND document_type = 'pmdc_certificate'
               AND id <> $2`,
            [doctor.id, docRow.id]
          );
          if (otherCerts.rows[0].cnt === 0) {
            return res.status(400).json({
              success: false,
              message:
                "Upload a replacement PMDC certificate before removing the active verified certificate.",
            });
          }
        }

        await pool.query(
          `UPDATE public.doctor_verification_documents
           SET is_active = FALSE
           WHERE id = $1 AND doctor_id = $2`,
          [docRow.id, doctor.id]
        );

        await recordVerificationAuditLog(pool, {
          doctorId: doctor.id,
          actorUserId: req.user.id,
          actorRole: "doctor",
          action: "document_removed",
          previousStatus: doctor.verification_status,
          newStatus: doctor.verification_status,
          reason: `Deactivated ${docRow.document_type} verification document.`,
          metadata: { document_id: docRow.id, document_type: docRow.document_type },
          ipAddress: getClientIp(req),
        });

        return res.json({
          success: true,
          message: "Document removed.",
        });
      } catch (error) {
        return sendServerError(res, "Failed to remove verification document.", error);
      }
    }
  );

  /**
   * Shared authenticated document access handler: allowed ONLY for owning doctor or admin.
   */
  async function handleAuthorizedDocumentRead(req, res, { adminOnly = false } = {}) {
    try {
      const docId = Number(req.params.docId);
      if (!Number.isInteger(docId) || docId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid document ID." });
      }

      if (adminOnly && req.user.role !== "admin") {
        return res.status(403).json({ success: false, message: "Admin access required." });
      }

      if (!adminOnly && req.user.role !== "doctor" && req.user.role !== "admin") {
        return res.status(403).json({ success: false, message: "Access denied." });
      }

      const docRes = await pool.query(
        `SELECT dvd.id, dvd.doctor_id, dvd.storage_provider, dvd.storage_key,
                dvd.resource_type, dvd.mime_type, dvd.original_filename, dvd.is_active,
                doc.user_id AS owner_user_id
         FROM public.doctor_verification_documents dvd
         JOIN public.doctors doc ON dvd.doctor_id = doc.id
         WHERE dvd.id = $1 AND dvd.is_active = TRUE
         LIMIT 1`,
        [docId]
      );

      if (docRes.rows.length === 0) {
        return res.status(404).json({ success: false, message: "Verification document not found." });
      }

      const doc = docRes.rows[0];

      if (req.user.role !== "admin" && doc.owner_user_id !== req.user.id) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to access this verification document.",
        });
      }

      const buffer = await readPrivateVerificationFileBuffer({
        doc,
        hasCloudinary,
        cloudinary,
      });

      res.setHeader("Content-Type", doc.mime_type);
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${doc.original_filename || "document"}"`
      );
      return res.send(buffer);
    } catch (error) {
      if (error && error.statusCode) {
        return res.status(error.statusCode).json({
          success: false,
          message: error.message,
        });
      }
      return sendServerError(res, "Failed to retrieve verification document.", error);
    }
  }

  router.get(
    "/api/doctor/verification/documents/:docId/file",
    authenticateToken,
    ensureDoctorRole,
    (req, res) => handleAuthorizedDocumentRead(req, res, { adminOnly: false })
  );

  /* =========================================================
     3. ADMIN VERIFICATION WORKFLOW
     ========================================================= */
  router.get(
    "/api/admin/verification/doctors",
    authenticateToken,
    authenticateAdmin,
    async (req, res) => {
      try {
        const rawStatus = typeof req.query.status === "string" ? req.query.status.trim() : "";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const expiringDays = req.query.expiring_days ? Number(req.query.expiring_days) : null;
        const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
        const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || "15"), 10) || 15));
        const offset = (page - 1) * limit;

        const conditions = [];
        const params = [];

        if (
          rawStatus &&
          rawStatus !== "all" &&
          Object.values(VERIFICATION_STATUSES).includes(rawStatus)
        ) {
          params.push(rawStatus);
          conditions.push(`d.verification_status = $${params.length}`);
        }

        if (search) {
          params.push(`%${search}%`);
          const idx = params.length;
          conditions.push(
            `(u.name ILIKE $${idx} OR u.phone ILIKE $${idx} OR COALESCE(d.pmdc_number, '') ILIKE $${idx} OR COALESCE(d.clinic_name, '') ILIKE $${idx})`
          );
        }

        if (Number.isInteger(expiringDays) && expiringDays >= 0 && expiringDays <= 365) {
          const todayPkt = getTodayPktDateString();
          params.push(todayPkt, expiringDays);
          conditions.push(
            `d.pmdc_expiry_date IS NOT NULL AND (d.pmdc_expiry_date - $${params.length - 1}::date) <= $${params.length}`
          );
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const countsRes = await pool.query(`
          SELECT
            COUNT(*)::int AS all,
            COUNT(*) FILTER (WHERE verification_status = 'pending')::int AS pending,
            COUNT(*) FILTER (WHERE verification_status = 'under_review')::int AS under_review,
            COUNT(*) FILTER (WHERE verification_status = 'approved')::int AS approved,
            COUNT(*) FILTER (WHERE verification_status = 'rejected')::int AS rejected,
            COUNT(*) FILTER (WHERE verification_status = 'suspended')::int AS suspended
          FROM public.doctors
        `);

        const totalRes = await pool.query(
          `SELECT COUNT(*)::int AS total
           FROM public.doctors d
           JOIN public.users u ON d.user_id = u.id
           ${whereClause}`,
          params
        );
        const total = totalRes.rows[0].total;

        const listParams = [...params, limit, offset];
        const listRes = await pool.query(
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
               WHEN 'rejected' THEN 3
               WHEN 'suspended' THEN 4
               ELSE 5
             END ASC,
             COALESCE(d.verification_submitted_at, d.created_at) DESC,
             d.id DESC
           LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams
        );

        const doctors = listRes.rows.map((row) => ({
          ...row,
          ...buildExpiryMeta(row.pmdc_expiry_date, row.verification_status),
        }));

        return res.json({
          success: true,
          counts: countsRes.rows[0],
          pagination: {
            page,
            limit,
            total,
            total_pages: Math.max(1, Math.ceil(total / limit)),
          },
          official_pmdc_search_url: OFFICIAL_PMDC_SEARCH_URL,
          doctors,
        });
      } catch (error) {
        return sendServerError(res, "Failed to load verification queue.", error);
      }
    }
  );

  router.get(
    "/api/admin/verification/doctors/:id",
    authenticateToken,
    authenticateAdmin,
    async (req, res) => {
      try {
        const doctorId = Number(req.params.id);
        if (!Number.isInteger(doctorId) || doctorId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid doctor ID." });
        }

        const docRes = await pool.query(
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

        if (docRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: "Doctor not found." });
        }

        const doctor = docRes.rows[0];

        const docsRes = await pool.query(
          `SELECT id, document_type, original_filename, mime_type, file_size_bytes,
                  review_status, reviewer_note, created_at
           FROM public.doctor_verification_documents
           WHERE doctor_id = $1 AND is_active = TRUE
           ORDER BY created_at DESC`,
          [doctor.id]
        );

        const auditRes = await pool.query(
          `SELECT al.id, al.actor_user_id, actor.name AS actor_name, al.actor_role,
                  al.action, al.previous_status, al.new_status, al.reason,
                  al.metadata, al.created_at
           FROM public.doctor_verification_audit_logs al
           LEFT JOIN public.users actor ON al.actor_user_id = actor.id
           WHERE al.doctor_id = $1
           ORDER BY al.created_at DESC`,
          [doctor.id]
        );

        return res.json({
          success: true,
          official_pmdc_search_url: OFFICIAL_PMDC_SEARCH_URL,
          doctor: {
            ...doctor,
            ...buildExpiryMeta(doctor.pmdc_expiry_date, doctor.verification_status),
          },
          documents: docsRes.rows,
          audit_logs: auditRes.rows,
        });
      } catch (error) {
        return sendServerError(res, "Failed to load doctor verification dossier.", error);
      }
    }
  );

  router.get(
    "/api/admin/verification/documents/:docId/file",
    authenticateToken,
    authenticateAdmin,
    (req, res) => handleAuthorizedDocumentRead(req, res, { adminOnly: true })
  );

  router.patch(
    "/api/admin/verification/doctors/:id/status",
    authenticateToken,
    authenticateAdmin,
    async (req, res) => {
      const doctorId = Number(req.params.id);
      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid doctor ID." });
      }

      const targetStatus = String(req.body?.status || "").trim();
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
      const correctionNotes =
        typeof req.body?.correction_notes === "string"
          ? req.body.correction_notes.trim()
          : "";
      const actionType =
        typeof req.body?.action === "string" ? req.body.action.trim() : "";

      if (!VALID_ADMIN_TARGET_STATUSES.has(targetStatus)) {
        return res.status(400).json({
          success: false,
          message:
            "Target status must be under_review, approved, rejected, or suspended.",
        });
      }

      if (
        (targetStatus === VERIFICATION_STATUSES.REJECTED ||
          targetStatus === VERIFICATION_STATUSES.SUSPENDED) &&
        reason.length < 5
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Please provide a clear reason (at least 5 characters) when rejecting or suspending a doctor.",
        });
      }

      if (reason.length > 2000 || correctionNotes.length > 2000) {
        return res.status(400).json({
          success: false,
          message: "Verification notes must be 2000 characters or fewer.",
        });
      }

      let client;
      try {
        client = await pool.connect();
        await client.query("BEGIN");

        const docRes = await client.query(
          `SELECT d.id, d.user_id, d.pmdc_number,
                  TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
                  d.verification_status, d.is_verified, u.name AS doctor_name
           FROM public.doctors d
           JOIN public.users u ON d.user_id = u.id
           WHERE d.id = $1
           FOR UPDATE OF d`,
          [doctorId]
        );

        if (docRes.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({ success: false, message: "Doctor not found." });
        }

        const current = docRes.rows[0];
        const todayPkt = getTodayPktDateString();

        if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
          if (!current.pmdc_number || !String(current.pmdc_number).trim()) {
            await client.query("ROLLBACK");
            return res.status(400).json({
              success: false,
              message: "Cannot approve — PMDC registration number is required.",
            });
          }

          if (current.pmdc_expiry_date && current.pmdc_expiry_date < todayPkt) {
            await client.query("ROLLBACK");
            return res.status(400).json({
              success: false,
              message:
                "Cannot approve — PMDC registration expiry date is in the past. Ask the doctor to update their renewed expiry date.",
            });
          }

          const certRes = await client.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.doctor_verification_documents
             WHERE doctor_id = $1
               AND is_active = TRUE
               AND document_type = 'pmdc_certificate'`,
            [doctorId]
          );
          if (certRes.rows[0].cnt === 0) {
            await client.query("ROLLBACK");
            return res.status(400).json({
              success: false,
              message:
                "Cannot approve — an active uploaded PMDC certificate is required before approval.",
            });
          }
        }

        const nextIsVerified = targetStatus === VERIFICATION_STATUSES.APPROVED;
        const disableVideo = !nextIsVerified;

        const updateRes = await client.query(
          `UPDATE public.doctors
           SET verification_status = $1::varchar,
               is_verified = $2::boolean,
               supports_video = CASE WHEN $3::boolean THEN FALSE ELSE supports_video END,
               verified_at = CASE WHEN $2::boolean THEN NOW() ELSE verified_at END,
               verified_by = CASE WHEN $2::boolean THEN $4::integer ELSE verified_by END,
               rejection_reason = CASE
                 WHEN $1::text IN ('rejected', 'suspended') THEN $5::text
                 WHEN $1::text = 'approved' THEN NULL
                 ELSE rejection_reason
               END,
               correction_notes = CASE
                 WHEN $1::text IN ('rejected', 'under_review') AND $6::text <> '' THEN $6::text
                 WHEN $1::text = 'approved' THEN NULL
                 ELSE correction_notes
               END,
               last_reviewed_at = NOW()
           WHERE id = $7::integer
           RETURNING id, user_id, pmdc_number,
                     TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
                     is_verified, verification_status, verified_at, verified_by,
                     rejection_reason, correction_notes, last_reviewed_at`,
          [
            targetStatus,
            nextIsVerified,
            disableVideo,
            req.user.id,
            reason || null,
            correctionNotes,
            doctorId,
          ]
        );

        if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
          await client.query(
            `UPDATE public.doctor_verification_documents
             SET review_status = 'accepted'
             WHERE doctor_id = $1 AND is_active = TRUE AND review_status = 'pending'`,
            [doctorId]
          );
        }

        const resolvedAuditAction =
          targetStatus === VERIFICATION_STATUSES.APPROVED
            ? "approved"
            : targetStatus === VERIFICATION_STATUSES.SUSPENDED
            ? "suspended"
            : targetStatus === VERIFICATION_STATUSES.UNDER_REVIEW
            ? "marked_under_review"
            : actionType === "correction_requested"
            ? "correction_requested"
            : "rejected";

        await recordVerificationAuditLog(client, {
          doctorId,
          actorUserId: req.user.id,
          actorRole: "admin",
          action: resolvedAuditAction,
          previousStatus: current.verification_status,
          newStatus: targetStatus,
          reason: reason || correctionNotes || `Admin changed status to ${targetStatus}.`,
          metadata: {
            pmdc_number: current.pmdc_number,
            pmdc_expiry_date: current.pmdc_expiry_date,
            correction_notes: correctionNotes || null,
          },
          ipAddress: getClientIp(req),
        });

        await client.query("COMMIT");

        // Notify doctor of verification decision
        try {
          let notifType = VERIFICATION_NOTIFICATION_TYPES.UNDER_REVIEW;
          let title = "PMDC Verification Update";
          let message = "Your verification submission is now under administrator review.";

          if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
            notifType = VERIFICATION_NOTIFICATION_TYPES.APPROVED;
            title = "PMDC Verification Approved";
            message =
              "Congratulations! Your PMDC credentials have been verified. Your profile is now visible in Doctor Markaz public search and open for patient appointments.";
          } else if (targetStatus === VERIFICATION_STATUSES.REJECTED) {
            notifType = VERIFICATION_NOTIFICATION_TYPES.REJECTED;
            title =
              resolvedAuditAction === "correction_requested"
                ? "PMDC Verification Corrections Requested"
                : "PMDC Verification Rejected";
            message = `Verification requires your attention: ${reason}${
              correctionNotes ? ` (${correctionNotes})` : ""
            }`;
          } else if (targetStatus === VERIFICATION_STATUSES.SUSPENDED) {
            notifType = VERIFICATION_NOTIFICATION_TYPES.SUSPENDED;
            title = "Doctor Profile Suspended";
            message = `Your verified profile has been suspended: ${reason}`;
          }

          await notifyVerificationEvent(pool, {
            userId: current.user_id,
            type: notifType,
            title,
            message,
            dedupKey: null,
          });
        } catch (notifErr) {
          console.error("Verification decision notification warning:", notifErr.message);
        }

        return res.json({
          success: true,
          message: `Doctor verification status updated to ${targetStatus}.`,
          doctor: updateRes.rows[0],
        });
      } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        return sendServerError(res, "Failed to update verification status.", error);
      } finally {
        if (client) client.release();
      }
    }
  );

  /* =========================================================
     4. PMDC EXPIRY CHECK & NOTIFICATIONS CRON
     ========================================================= */
  async function handlePmdcExpiryCron(req, res) {
    if (!verifyCronSecret(req, res)) return;
    try {
      const summary = await processPmdcExpirySweep(pool);
      return res.json({
        success: true,
        ...summary,
      });
    } catch (error) {
      return sendServerError(res, "Failed to process PMDC expiry checks.", error);
    }
  }

  router.get("/api/cron/pmdc-expiry", handlePmdcExpiryCron);
  router.post("/api/cron/pmdc-expiry", handlePmdcExpiryCron);

  return router;
}

module.exports = {
  OFFICIAL_PMDC_SEARCH_URL,
  createDoctorVerificationRoutes,
};
