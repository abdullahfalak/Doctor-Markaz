const defaultDb = require("../config/db");
const { isDeployedEnvironment } = require("../config/env");
const { cloudinary, hasCloudinary } = require("../config/cloudinary");
const userModel = require("../models/userModel");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const notificationModel = require("../models/notificationModel");
const verificationModel = require("../models/verificationModel");
const { createNotification, NOTIFICATION_TYPES } = require("./notificationService");
const {
  ALLOWED_DOCUMENT_TYPES,
  validateUploadedVerificationFile,
  storePrivateVerificationFile,
  readPrivateVerificationFileBuffer,
} = require("./privateStorage");
const { getTodayPktDateString } = require("../utils/dateUtils");
const { AppError } = require("../utils/responseUtils");

const OFFICIAL_PMDC_SEARCH_URL = "https://verification.pmdc.pk";
const MAX_ACTIVE_DOCS_PER_DOCTOR = 10;

const VERIFICATION_STATUSES = {
  NOT_SUBMITTED: "not_submitted",
  PENDING: "pending",
  UNDER_REVIEW: "under_review",
  APPROVED: "approved",
  REJECTED: "rejected",
  RESUBMISSION_REQUIRED: "resubmission_required",
  SUSPENDED: "suspended",
};

const VALID_ADMIN_TARGET_STATUSES = new Set([
  VERIFICATION_STATUSES.UNDER_REVIEW,
  VERIFICATION_STATUSES.APPROVED,
  VERIFICATION_STATUSES.REJECTED,
  VERIFICATION_STATUSES.RESUBMISSION_REQUIRED,
  VERIFICATION_STATUSES.SUSPENDED,
]);

const VERIFICATION_NOTIFICATION_TYPES = {
  SUBMITTED: "doctor_verification_submitted",
  UNDER_REVIEW: "doctor_verification_under_review",
  APPROVED: "doctor_verification_approved",
  REJECTED: "doctor_verification_rejected",
  RESUBMISSION_REQUIRED: "doctor_verification_resubmission_required",
  SUSPENDED: "doctor_verification_suspended",
  EXPIRING: "pmdc_expiring",
  EXPIRED: "pmdc_expired",
};

const REQUIRED_DOCUMENT_TYPES = ["pmdc_certificate"];
const RECOMMENDED_DOCUMENT_TYPES = [
  "pmdc_certificate",
  "medical_degree",
  "cnic_front",
  "cnic_back",
];

async function recordVerificationAuditLog(db, payload) {
  return verificationModel.insertAuditLog(payload, db);
}

async function notifyVerificationEvent(db, { userId, type, title, message, dedupKey }) {
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    return null;
  }

  try {
    return await createNotification(db, {
      userId: numericUserId,
      type: type || NOTIFICATION_TYPES.GENERAL,
      title,
      message,
      appointmentId: null,
      dedupKey,
    });
  } catch (err) {
    // Fallback for local DBs before add_notification_system_columns.sql has been applied
    if (err && err.code === "42703") {
      return notificationModel.insertLegacyNotificationFallback(
        {
          userId: numericUserId,
          title: String(title).slice(0, 200),
          message: String(message),
        },
        db
      );
    }
    throw err;
  }
}

function calculateDaysUntilExpiry(pmdcExpiryDate, todayDateStr = getTodayPktDateString()) {
  if (!pmdcExpiryDate) return null;
  const expiryStr = String(pmdcExpiryDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryStr) || !/^\d{4}-\d{2}-\d{2}$/.test(todayDateStr)) {
    return null;
  }
  const [ey, em, ed] = expiryStr.split("-").map(Number);
  const [ty, tm, td] = todayDateStr.split("-").map(Number);
  const expMs = Date.UTC(ey, em - 1, ed);
  const todayMs = Date.UTC(ty, tm - 1, td);
  return Math.round((expMs - todayMs) / (24 * 60 * 60 * 1000));
}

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

async function processPmdcExpirySweep(dbOrPool = defaultDb, { todayDateStr = getTodayPktDateString() } = {}) {
  const client = await dbOrPool.connect();
  const summary = {
    today_pkt: todayDateStr,
    revoked_expired_count: 0,
    warnings_30d_sent: 0,
    warnings_7d_sent: 0,
    revoked_doctor_ids: [],
  };

  try {
    const adminIds = await userModel.findAdminIds(client);
    const doctors = await verificationModel.listApprovedWithExpiry(client);

    for (const doc of doctors) {
      const daysRemaining = calculateDaysUntilExpiry(doc.pmdc_expiry_date, todayDateStr);
      if (daysRemaining === null) continue;

      if (daysRemaining < 0) {
        await client.query("BEGIN");
        const current = await verificationModel.lockDoctorForExpirySweep(doc.id, client);
        if (!current || current.verification_status !== VERIFICATION_STATUSES.APPROVED) {
          await client.query("ROLLBACK");
          continue;
        }

        const expiredMessage =
          "PMDC registration expired on " +
          doc.pmdc_expiry_date +
          ". Verified practice access has been suspended until you upload a renewed PMDC certificate and expiry date.";

        await verificationModel.suspendExpiredDoctor(
          { doctorId: doc.id, expiredMessage },
          client
        );

        const existingAudit = await verificationModel.findExistingExpiredAudit(
          { doctorId: doc.id, pmdcExpiryDate: doc.pmdc_expiry_date },
          client
        );

        if (!existingAudit) {
          await recordVerificationAuditLog(client, {
            doctorId: doc.id,
            actorUserId: null,
            actorRole: "system_cron",
            action: "expired",
            previousStatus: current.verification_status,
            newStatus: VERIFICATION_STATUSES.SUSPENDED,
            reason: expiredMessage,
            metadata: {
              pmdc_number: doc.pmdc_number,
              pmdc_expiry_date: doc.pmdc_expiry_date,
            },
          });
        }

        await client.query("COMMIT");

        await notifyVerificationEvent(dbOrPool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRED,
          title: "PMDC Registration Expired — Re-verification Required",
          message: expiredMessage,
          dedupKey: `pmdc_expired:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });

        for (const adminId of adminIds) {
          await notifyVerificationEvent(dbOrPool, {
            userId: adminId,
            type: VERIFICATION_NOTIFICATION_TYPES.EXPIRED,
            title: `PMDC Expired: Dr. ${doc.doctor_name}`,
            message: `Dr. ${doc.doctor_name} (${doc.pmdc_number || "No PMDC"}) registration expired on ${doc.pmdc_expiry_date} and was automatically suspended.`,
            dedupKey: `pmdc_expired:admin:${adminId}:doc:${doc.id}:${doc.pmdc_expiry_date}`,
          });
        }

        summary.revoked_expired_count += 1;
        summary.revoked_doctor_ids.push(doc.id);
      } else if (daysRemaining <= 7) {
        const sent = await notifyVerificationEvent(dbOrPool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRING,
          title: `Urgent: PMDC Registration Expires in ${daysRemaining === 0 ? "Today" : `${daysRemaining} Days`}`,
          message: `Your PMDC registration (${doc.pmdc_number || "on file"}) expires on ${doc.pmdc_expiry_date}. Please renew and submit your updated PMDC certificate to prevent suspension.`,
          dedupKey: `pmdc_expiring_7d:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });
        if (sent) summary.warnings_7d_sent += 1;

        for (const adminId of adminIds) {
          await notifyVerificationEvent(dbOrPool, {
            userId: adminId,
            type: VERIFICATION_NOTIFICATION_TYPES.EXPIRING,
            title: `PMDC Expiring Soon: Dr. ${doc.doctor_name}`,
            message: `Dr. ${doc.doctor_name}'s PMDC registration expires on ${doc.pmdc_expiry_date}.`,
            dedupKey: `pmdc_expiring_7d:admin:${adminId}:doc:${doc.id}:${doc.pmdc_expiry_date}`,
          });
        }
      } else if (daysRemaining <= 30) {
        const sent = await notifyVerificationEvent(dbOrPool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRING,
          title: "PMDC Registration Expiring Within 30 Days",
          message: `Reminder: Your PMDC registration (${doc.pmdc_number || "on file"}) expires on ${doc.pmdc_expiry_date}. Please prepare your renewal certificate.`,
          dedupKey: `pmdc_expiring_30d:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });
        if (sent) summary.warnings_30d_sent += 1;
      }
    }

    return summary;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function getDoctorVerificationSummary(userId) {
  const doctor = await verificationModel.findVerificationSummaryByUserId(userId);
  if (!doctor) {
    throw new AppError(404, "Doctor profile not found.");
  }

  const documents = await verificationModel.listActiveDocumentsForDoctor(doctor.id);
  const auditLogs = await verificationModel.listAuditLogsForDoctor(doctor.id, 30);

  return {
    verification: {
      ...doctor,
      ...buildExpiryMeta(doctor.pmdc_expiry_date, doctor.verification_status),
    },
    documents,
    audit_logs: auditLogs,
    document_policy: {
      required: REQUIRED_DOCUMENT_TYPES,
      recommended: RECOMMENDED_DOCUMENT_TYPES,
      allowed: Array.from(ALLOWED_DOCUMENT_TYPES),
      max_file_bytes: 4 * 1024 * 1024,
    },
  };
}

async function updateDoctorVerificationDetails({ userId, validated, clientIp }) {
  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const current = await verificationModel.lockDoctorVerificationByUserId(userId, client);
    if (!current) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor profile not found.");
    }

    if (current.verification_status === VERIFICATION_STATUSES.UNDER_REVIEW) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        "Your verification application is currently under administrator review and cannot be edited or resubmitted until the review decision is issued."
      );
    }

    const spec = await specializationModel.findById(validated.specialization_id, client);
    if (!spec) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Selected specialization does not exist.");
    }

    const area = await areaModel.findById(validated.area_id, client);
    if (!area) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Selected service area does not exist.");
    }

    const dupPmdc = await verificationModel.findDoctorByPmdcNumber(
      { pmdcNumber: validated.pmdc_number, excludeDoctorId: current.id },
      client
    );
    if (dupPmdc) {
      await client.query("ROLLBACK");
      throw new AppError(409, "This PMDC registration number is already assigned to another doctor.");
    }

    const nextIssueDate = validated.has_issue_date ? validated.pmdc_issue_date : current.pmdc_issue_date;
    const nextExpiryDate = validated.has_expiry_date
      ? validated.pmdc_expiry_date
      : current.pmdc_expiry_date;

    const pmdcChanged =
      (current.pmdc_number || "").toUpperCase() !== validated.pmdc_number ||
      (current.pmdc_issue_date || null) !== nextIssueDate ||
      (current.pmdc_expiry_date || null) !== nextExpiryDate;

    let nextStatus = current.verification_status;
    let nextIsVerified = current.is_verified;
    let nextSupportsVideo = null;
    let auditAction = null;
    let updateSubmittedAt = false;
    let clearRejectionNotes = false;

    if (current.verification_status === VERIFICATION_STATUSES.APPROVED && pmdcChanged) {
      nextStatus = VERIFICATION_STATUSES.PENDING;
      nextIsVerified = false;
      nextSupportsVideo = false;
      auditAction = "reverification_triggered";
      updateSubmittedAt = true;
      clearRejectionNotes = true;
    } else if (
      validated.resubmit &&
      [
        VERIFICATION_STATUSES.NOT_SUBMITTED,
        VERIFICATION_STATUSES.REJECTED,
        VERIFICATION_STATUSES.RESUBMISSION_REQUIRED,
        VERIFICATION_STATUSES.SUSPENDED,
        VERIFICATION_STATUSES.PENDING,
      ].includes(current.verification_status)
    ) {
      const certCount = await verificationModel.countActivePmdcCertificates(current.id, client);
      if (certCount === 0) {
        await client.query("ROLLBACK");
        throw new AppError(
          400,
          "Please upload your PMDC registration certificate before submitting for review."
        );
      }
      nextStatus = VERIFICATION_STATUSES.PENDING;
      nextIsVerified = false;
      nextSupportsVideo = false;
      auditAction =
        current.verification_status === VERIFICATION_STATUSES.NOT_SUBMITTED
          ? "submitted"
          : "resubmitted";
      updateSubmittedAt = true;
      clearRejectionNotes = true;
    }

    if (validated.name && validated.name !== current.current_name) {
      await userModel.updateNameByIdAndRole(userId, "doctor", validated.name, client);
    }

    const updatedDoctor = await verificationModel.updateDoctorVerificationDetails(
      current.id,
      {
        specializationId: validated.specialization_id,
        areaId: validated.area_id,
        qualification: validated.qualification,
        experience: validated.experience,
        consultationFee: validated.consultation_fee,
        clinicName: validated.clinic_name,
        address: validated.address,
        bio: validated.bio,
        pmdcNumber: validated.pmdc_number,
        pmdcIssueDate: nextIssueDate,
        pmdcExpiryDate: nextExpiryDate,
        nextStatus,
        nextIsVerified,
        nextSupportsVideo,
        updateSubmittedAt,
        clearRejectionNotes,
      },
      client
    );

    let createdAuditLog = null;
    if (auditAction) {
      createdAuditLog = await recordVerificationAuditLog(client, {
        doctorId: current.id,
        actorUserId: userId,
        actorRole: "doctor",
        action: auditAction,
        previousStatus: current.verification_status,
        newStatus: nextStatus,
        reason:
          auditAction === "reverification_triggered"
            ? "PMDC credentials changed after prior approval; re-verification required."
            : auditAction === "submitted"
            ? "Doctor submitted credentials for admin verification."
            : "Doctor resubmitted credentials for admin verification.",
        metadata: {
          pmdc_number: validated.pmdc_number,
          pmdc_expiry_date: nextExpiryDate,
        },
        ipAddress: clientIp,
      });
    }

    await client.query("COMMIT");

    if (auditAction) {
      try {
        const auditDedupPrefix = createdAuditLog?.id
          ? `doc_verif:audit:${createdAuditLog.id}`
          : `doc_verif:${auditAction}:${current.id}:${nextStatus}`;
        const docName = validated.name || current.current_name;

        await notifyVerificationEvent(defaultDb, {
          userId,
          type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
          title:
            auditAction === "reverification_triggered"
              ? "Re-verification Submitted"
              : "Verification Application Submitted",
          message:
            auditAction === "reverification_triggered"
              ? `Your updated PMDC details (${validated.pmdc_number}) have been submitted for admin re-verification.`
              : `Your PMDC verification application (${validated.pmdc_number}) has been submitted and is pending administrator review.`,
          dedupKey: `${auditDedupPrefix}:doctor`,
        });

        const adminIds = await userModel.findAdminIds(defaultDb);
        for (const adminId of adminIds) {
          await notifyVerificationEvent(defaultDb, {
            userId: adminId,
            type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
            title: `Verification Review Needed: Dr. ${docName}`,
            message: `Dr. ${docName} (${validated.pmdc_number}) ${
              auditAction === "reverification_triggered"
                ? "updated PMDC details requiring re-verification"
                : "submitted verification documents for review"
            }.`,
            dedupKey: `${auditDedupPrefix}:admin:${adminId}`,
          });
        }
      } catch (notifErr) {
        console.error("Verification resubmit notification warning:", notifErr.message);
      }
    }

    return {
      message:
        auditAction === "reverification_triggered"
          ? "PMDC details updated. Because registration credentials changed, your profile requires admin re-verification before appearing in public search."
          : auditAction === "submitted" || auditAction === "resubmitted"
          ? "Verification application submitted for admin review."
          : "Verification details saved.",
      verification: {
        ...updatedDoctor,
        ...buildExpiryMeta(updatedDoctor.pmdc_expiry_date, updatedDoctor.verification_status),
      },
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error && error.code === "23505") {
      throw new AppError(409, "This PMDC registration number is already assigned to another doctor.");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function submitDoctorVerification({ userId, clientIp }) {
  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const current = await verificationModel.lockDoctorVerificationByUserId(userId, client);
    if (!current) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor profile not found.");
    }

    if (current.verification_status === VERIFICATION_STATUSES.UNDER_REVIEW) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        "Your application is currently under administrator review and cannot be submitted again until reviewed."
      );
    }

    if (current.verification_status === VERIFICATION_STATUSES.APPROVED) {
      await client.query("ROLLBACK");
      throw new AppError(409, "Your PMDC profile is already verified and approved.");
    }

    if (!current.pmdc_number || !String(current.pmdc_number).trim()) {
      await client.query("ROLLBACK");
      throw new AppError(
        400,
        "Please save your PMDC registration number before submitting for verification."
      );
    }

    const todayPkt = getTodayPktDateString();
    if (current.pmdc_expiry_date && current.pmdc_expiry_date < todayPkt) {
      await client.query("ROLLBACK");
      throw new AppError(
        400,
        "Your PMDC expiry date is in the past. Please update your renewed PMDC expiry date before submitting."
      );
    }

    const activeDocs = await verificationModel.listActiveDocumentsForDoctor(current.id, client);
    const activeTypes = new Set(activeDocs.map((d) => d.document_type));

    const missingRequired = REQUIRED_DOCUMENT_TYPES.filter((reqType) => !activeTypes.has(reqType));
    if (missingRequired.length > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        400,
        "Please upload your PMDC Registration Certificate before submitting your verification application."
      );
    }

    const requestedDocs = Array.isArray(current.requested_documents)
      ? current.requested_documents
      : [];
    const missingRequested = requestedDocs.filter((docType) => !activeTypes.has(docType));
    if (missingRequested.length > 0) {
      await client.query("ROLLBACK");
      throw new AppError(
        400,
        `Please upload the requested verification document(s): ${missingRequested
          .map((d) => d.replace(/_/g, " "))
          .join(", ")}.`
      );
    }

    const actionType =
      current.verification_status === VERIFICATION_STATUSES.REJECTED ||
      current.verification_status === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED ||
      current.verification_status === VERIFICATION_STATUSES.SUSPENDED
        ? "resubmitted"
        : "submitted";

    const updatedDoctor = await verificationModel.submitDoctorVerificationForReview(
      current.id,
      client
    );

    const createdAuditLog = await recordVerificationAuditLog(client, {
      doctorId: current.id,
      actorUserId: userId,
      actorRole: "doctor",
      action: actionType,
      previousStatus: current.verification_status,
      newStatus: VERIFICATION_STATUSES.PENDING,
      reason:
        actionType === "resubmitted"
          ? "Doctor resubmitted verification application and documents for admin review."
          : "Doctor submitted PMDC verification application and documents for admin review.",
      metadata: {
        pmdc_number: current.pmdc_number,
        pmdc_expiry_date: current.pmdc_expiry_date,
        document_count: activeDocs.length,
      },
      ipAddress: clientIp,
    });

    await client.query("COMMIT");

    try {
      const dedupBase = `doc_verif:audit:${createdAuditLog?.id || `${current.id}:${actionType}`}`;
      await notifyVerificationEvent(defaultDb, {
        userId,
        type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
        title:
          actionType === "resubmitted"
            ? "Verification Application Resubmitted"
            : "Verification Application Submitted",
        message: `Your PMDC verification application (${current.pmdc_number}) with ${activeDocs.length} document(s) has been submitted for admin review.`,
        dedupKey: `${dedupBase}:doctor`,
      });

      const adminIds = await userModel.findAdminIds(defaultDb);
      for (const adminId of adminIds) {
        await notifyVerificationEvent(defaultDb, {
          userId: adminId,
          type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
          title: `Verification Review Needed: Dr. ${current.current_name}`,
          message: `Dr. ${current.current_name} (${current.pmdc_number}) submitted ${activeDocs.length} verification document(s) for review.`,
          dedupKey: `${dedupBase}:admin:${adminId}`,
        });
      }
    } catch (notifErr) {
      console.error("Verification submission notification warning:", notifErr.message);
    }

    return {
      message: "Verification application submitted successfully. Our admin team will review it shortly.",
      verification: {
        ...updatedDoctor,
        ...buildExpiryMeta(updatedDoctor.pmdc_expiry_date, updatedDoctor.verification_status),
      },
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function uploadDoctorVerificationDocument({ userId, docType, file, clientIp }) {
  if (!ALLOWED_DOCUMENT_TYPES.has(docType)) {
    throw new AppError(400, "Please select a valid document type.");
  }

  const validatedFile = validateUploadedVerificationFile(file);
  if (!validatedFile.ok) {
    throw new AppError(validatedFile.status, validatedFile.message);
  }

  const doctor = await verificationModel.findDoctorIdAndStatusByUserId(userId);
  if (!doctor) {
    throw new AppError(404, "Doctor profile not found.");
  }

  if (doctor.verification_status === VERIFICATION_STATUSES.UNDER_REVIEW) {
    throw new AppError(
      409,
      "Verification documents cannot be modified while your application is under administrator review."
    );
  }

  const activeCount = await verificationModel.countActiveDocuments(doctor.id);
  if (activeCount >= MAX_ACTIVE_DOCS_PER_DOCTOR) {
    throw new AppError(
      400,
      `You can have up to ${MAX_ACTIVE_DOCS_PER_DOCTOR} active verification documents. Please remove an older file first.`
    );
  }

  const stored = await storePrivateVerificationFile({
    file,
    validatedFile,
    doctorId: doctor.id,
    isProduction: isDeployedEnvironment(),
    hasCloudinary,
    cloudinary,
  });

  const document = await verificationModel.insertDocumentMetadata({
    doctorId: doctor.id,
    documentType: docType,
    storageProvider: stored.storage_provider,
    storageKey: stored.storage_key,
    resourceType: stored.resource_type,
    mimeType: validatedFile.canonicalMime,
    originalFilename: validatedFile.safeDisplayFilename,
    fileSizeBytes: file.size,
    uploadedBy: userId,
  });

  await recordVerificationAuditLog(defaultDb, {
    doctorId: doctor.id,
    actorUserId: userId,
    actorRole: "doctor",
    action: "document_uploaded",
    previousStatus: doctor.verification_status,
    newStatus: doctor.verification_status,
    reason: `Uploaded ${docType} verification document.`,
    metadata: {
      document_id: document.id,
      document_type: docType,
      mime_type: validatedFile.canonicalMime,
      file_size_bytes: file.size,
    },
    ipAddress: clientIp,
  });

  return document;
}

async function deleteDoctorVerificationDocument({ userId, docId, clientIp }) {
  const doctor = await verificationModel.findDoctorIdAndStatusByUserId(userId);
  if (!doctor) {
    throw new AppError(404, "Doctor profile not found.");
  }

  if (doctor.verification_status === VERIFICATION_STATUSES.UNDER_REVIEW) {
    throw new AppError(
      409,
      "Verification documents cannot be removed while your application is under administrator review."
    );
  }

  const docRow = await verificationModel.findDocumentById(docId);
  if (!docRow || !docRow.is_active) {
    throw new AppError(404, "Document not found.");
  }

  if (docRow.doctor_id !== doctor.id) {
    throw new AppError(403, "Access denied.");
  }

  if (
    doctor.verification_status === VERIFICATION_STATUSES.APPROVED &&
    docRow.document_type === "pmdc_certificate"
  ) {
    const otherCertCount = await verificationModel.countOtherActivePmdcCertificates({
      doctorId: doctor.id,
      excludeDocId: docRow.id,
    });
    if (otherCertCount === 0) {
      throw new AppError(
        400,
        "Upload a replacement PMDC certificate before removing the active verified certificate."
      );
    }
  }

  await verificationModel.deactivateDocument({ docId: docRow.id, doctorId: doctor.id });

  await recordVerificationAuditLog(defaultDb, {
    doctorId: doctor.id,
    actorUserId: userId,
    actorRole: "doctor",
    action: "document_removed",
    previousStatus: doctor.verification_status,
    newStatus: doctor.verification_status,
    reason: `Deactivated ${docRow.document_type} verification document.`,
    metadata: { document_id: docRow.id, document_type: docRow.document_type },
    ipAddress: clientIp,
  });
}

async function readAuthorizedVerificationDocument({ docId, actor, adminOnly = false }) {
  if (adminOnly && actor.role !== "admin") {
    throw new AppError(403, "Admin access required.");
  }

  if (!adminOnly && actor.role !== "doctor" && actor.role !== "admin") {
    throw new AppError(403, "Access denied.");
  }

  const doc = await verificationModel.findActiveDocumentWithOwner(docId);
  if (!doc) {
    throw new AppError(404, "Verification document not found.");
  }

  if (actor.role !== "admin" && doc.owner_user_id !== actor.id) {
    throw new AppError(403, "You do not have permission to access this verification document.");
  }

  const buffer = await readPrivateVerificationFileBuffer({
    doc,
    hasCloudinary,
    cloudinary,
  });

  return { doc, buffer };
}

async function listAdminVerificationQueue({ status, search, expiringDays, page, limit }) {
  const offset = (page - 1) * limit;
  const conditions = [];
  const params = [];

  if (status && status !== "all" && Object.values(VERIFICATION_STATUSES).includes(status)) {
    params.push(status);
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
  const counts = await verificationModel.getAdminQueueCounts();
  const { total, rows } = await verificationModel.queryAdminVerificationQueue({
    whereClause,
    params,
    limit,
    offset,
  });

  return {
    counts,
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
    official_pmdc_search_url: OFFICIAL_PMDC_SEARCH_URL,
    doctors: rows.map((row) => ({
      ...row,
      ...buildExpiryMeta(row.pmdc_expiry_date, row.verification_status),
    })),
  };
}

async function getAdminDoctorDossier(doctorId) {
  const doctor = await verificationModel.findAdminDossierDoctor(doctorId);
  if (!doctor) {
    throw new AppError(404, "Doctor not found.");
  }

  const documents = await verificationModel.listActiveDocumentsForDoctor(doctor.id);
  const auditLogs = await verificationModel.listAdminDossierAuditLogs(doctor.id);

  return {
    official_pmdc_search_url: OFFICIAL_PMDC_SEARCH_URL,
    doctor: {
      ...doctor,
      ...buildExpiryMeta(doctor.pmdc_expiry_date, doctor.verification_status),
    },
    documents,
    audit_logs: auditLogs,
  };
}

async function decideDoctorVerificationStatus({
  doctorId,
  adminUserId,
  targetStatus,
  reason,
  correctionNotes,
  requestedDocuments = [],
  actionType,
  clientIp,
}) {
  if (!VALID_ADMIN_TARGET_STATUSES.has(targetStatus)) {
    throw new AppError(
      400,
      "Target status must be under_review, approved, rejected, resubmission_required, or suspended."
    );
  }

  const normalizedRequestedDocs = [];
  if (Array.isArray(requestedDocuments)) {
    for (const item of requestedDocuments) {
      const cleanType = String(item || "").trim();
      if (!cleanType) continue;
      if (!ALLOWED_DOCUMENT_TYPES.has(cleanType)) {
        throw new AppError(400, `Unsupported requested document type: ${cleanType}`);
      }
      if (!normalizedRequestedDocs.includes(cleanType)) {
        normalizedRequestedDocs.push(cleanType);
      }
    }
  } else if (requestedDocuments !== undefined && requestedDocuments !== null) {
    throw new AppError(400, "requested_documents must be an array of document types.");
  }

  const explanationText = reason || correctionNotes;
  if (
    (targetStatus === VERIFICATION_STATUSES.REJECTED ||
      targetStatus === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED ||
      targetStatus === VERIFICATION_STATUSES.SUSPENDED) &&
    explanationText.length < 5
  ) {
    throw new AppError(
      400,
      "Please provide a clear reason or instructions (at least 5 characters) when rejecting, requesting additional documents, or suspending a doctor."
    );
  }

  if (reason.length > 2000 || correctionNotes.length > 2000) {
    throw new AppError(400, "Verification notes must be 2000 characters or fewer.");
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const current = await verificationModel.lockDoctorForAdminDecision(doctorId, client);
    if (!current) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Doctor not found.");
    }

    const todayPkt = getTodayPktDateString();
    if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
      if (!current.pmdc_number || !String(current.pmdc_number).trim()) {
        await client.query("ROLLBACK");
        throw new AppError(400, "Cannot approve — PMDC registration number is required.");
      }

      if (current.pmdc_expiry_date && current.pmdc_expiry_date < todayPkt) {
        await client.query("ROLLBACK");
        throw new AppError(
          400,
          "Cannot approve — PMDC registration expiry date is in the past. Ask the doctor to update their renewed expiry date."
        );
      }

      const certCount = await verificationModel.countActivePmdcCertificates(doctorId, client);
      if (certCount === 0) {
        await client.query("ROLLBACK");
        throw new AppError(
          400,
          "Cannot approve — an active uploaded PMDC certificate is required before approval."
        );
      }
    }

    const nextIsVerified = targetStatus === VERIFICATION_STATUSES.APPROVED;
    const disableVideo = !nextIsVerified;

    const updatedDoctor = await verificationModel.applyAdminVerificationDecision(
      {
        targetStatus,
        nextIsVerified,
        disableVideo,
        adminUserId,
        reason:
          reason ||
          (targetStatus === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED ? correctionNotes : null),
        correctionNotes:
          correctionNotes ||
          (targetStatus === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED ? reason : ""),
        requestedDocuments: normalizedRequestedDocs,
        doctorId,
      },
      client
    );

    if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
      await verificationModel.markPendingDocumentsAccepted(doctorId, client);
    }

    const resolvedAuditAction =
      targetStatus === VERIFICATION_STATUSES.APPROVED
        ? "approved"
        : targetStatus === VERIFICATION_STATUSES.SUSPENDED
        ? "suspended"
        : targetStatus === VERIFICATION_STATUSES.UNDER_REVIEW
        ? "marked_under_review"
        : targetStatus === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED
        ? "additional_documents_requested"
        : actionType === "correction_requested"
        ? "correction_requested"
        : "rejected";

    const createdAuditLog = await recordVerificationAuditLog(client, {
      doctorId,
      actorUserId: adminUserId,
      actorRole: "admin",
      action: resolvedAuditAction,
      previousStatus: current.verification_status,
      newStatus: targetStatus,
      reason: reason || correctionNotes || `Admin changed status to ${targetStatus}.`,
      metadata: {
        pmdc_number: current.pmdc_number,
        pmdc_expiry_date: current.pmdc_expiry_date,
        correction_notes: correctionNotes || null,
        requested_documents: normalizedRequestedDocs,
      },
      ipAddress: clientIp,
    });

    await client.query("COMMIT");

    try {
      let notifType = VERIFICATION_NOTIFICATION_TYPES.UNDER_REVIEW;
      let title = "PMDC Verification Under Review";
      let message = "Your verification submission is now under administrator review.";

      if (targetStatus === VERIFICATION_STATUSES.APPROVED) {
        notifType = VERIFICATION_NOTIFICATION_TYPES.APPROVED;
        title = "PMDC Verification Approved";
        message =
          "Congratulations! Your PMDC credentials have been verified. Your profile is now visible in Doctor Markaz public search and open for patient appointments.";
      } else if (targetStatus === VERIFICATION_STATUSES.RESUBMISSION_REQUIRED) {
        notifType = VERIFICATION_NOTIFICATION_TYPES.RESUBMISSION_REQUIRED;
        title = "Additional Verification Documents Requested";
        const docsSuffix =
          normalizedRequestedDocs.length > 0
            ? ` Requested documents: ${normalizedRequestedDocs
                .map((d) => d.replace(/_/g, " "))
                .join(", ")}.`
            : "";
        message = `An administrator requested additional information or documents before approval: ${explanationText}.${docsSuffix}`;
      } else if (targetStatus === VERIFICATION_STATUSES.REJECTED) {
        notifType = VERIFICATION_NOTIFICATION_TYPES.REJECTED;
        title =
          resolvedAuditAction === "correction_requested"
            ? "PMDC Verification Corrections Requested"
            : "PMDC Verification Rejected";
        message = `Verification requires your attention: ${explanationText}${
          correctionNotes && correctionNotes !== reason ? ` (${correctionNotes})` : ""
        }`;
      } else if (targetStatus === VERIFICATION_STATUSES.SUSPENDED) {
        notifType = VERIFICATION_NOTIFICATION_TYPES.SUSPENDED;
        title = "Doctor Profile Suspended";
        message = `Your verified profile has been suspended: ${explanationText}`;
      }

      const auditDedupKey = createdAuditLog?.id
        ? `doc_verif:audit:${createdAuditLog.id}:doctor`
        : `doc_verif:decision:${doctorId}:${targetStatus}`;

      await notifyVerificationEvent(defaultDb, {
        userId: current.user_id,
        type: notifType,
        title,
        message,
        dedupKey: auditDedupKey,
      });
    } catch (notifErr) {
      console.error("Verification decision notification warning:", notifErr.message);
    }

    return updatedDoctor;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  OFFICIAL_PMDC_SEARCH_URL,
  MAX_ACTIVE_DOCS_PER_DOCTOR,
  VERIFICATION_STATUSES,
  VALID_ADMIN_TARGET_STATUSES,
  VERIFICATION_NOTIFICATION_TYPES,
  REQUIRED_DOCUMENT_TYPES,
  RECOMMENDED_DOCUMENT_TYPES,
  recordVerificationAuditLog,
  notifyVerificationEvent,
  calculateDaysUntilExpiry,
  buildExpiryMeta,
  processPmdcExpirySweep,
  getDoctorVerificationSummary,
  updateDoctorVerificationDetails,
  submitDoctorVerification,
  uploadDoctorVerificationDocument,
  deleteDoctorVerificationDocument,
  readAuthorizedVerificationDocument,
  listAdminVerificationQueue,
  getAdminDoctorDossier,
  decideDoctorVerificationStatus,
};
