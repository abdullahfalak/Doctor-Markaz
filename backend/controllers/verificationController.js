const verificationService = require("../services/verificationService");
const { sendPrivateFileResponse } = require("../services/privateStorage");
const { validateDoctorVerificationUpdateInput } = require("../utils/validationUtils");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");

function getClientIp(req) {
  return req.ip || req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() || null;
}

async function getOwnVerification(req, res, next) {
  try {
    const data = await verificationService.getDoctorVerificationSummary(req.user.id);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateOwnVerification(req, res, next) {
  try {
    const validated = validateDoctorVerificationUpdateInput(req.body || {});
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    const data = await verificationService.updateDoctorVerificationDetails({
      userId: req.user.id,
      validated,
      clientIp: getClientIp(req),
    });

    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function submitOwnVerification(req, res, next) {
  try {
    const data = await verificationService.submitDoctorVerification({
      userId: req.user.id,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function uploadVerificationDocument(req, res, next) {
  try {
    const docType = String(req.body?.document_type || "").trim();
    const document = await verificationService.uploadDoctorVerificationDocument({
      userId: req.user.id,
      docType,
      file: req.file,
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message: "Verification document uploaded securely.",
      document,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteVerificationDocument(req, res, next) {
  try {
    const docId = parsePositiveId(req.params.docId, { max: MAX_PG_INT4 });
    if (!docId) {
      return res.status(400).json({ success: false, message: "Invalid document ID." });
    }
    await verificationService.deleteDoctorVerificationDocument({
      userId: req.user.id,
      docId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Document removed.",
    });
  } catch (error) {
    return next(error);
  }
}

async function streamDocument(req, res, next, { adminOnly = false } = {}) {
  try {
    const docId = parsePositiveId(req.params.docId, { max: MAX_PG_INT4 });
    if (!docId) {
      return res.status(400).json({ success: false, message: "Invalid document ID." });
    }

    const { doc, buffer } = await verificationService.readAuthorizedVerificationDocument({
      docId,
      actor: req.user,
      adminOnly,
    });

    return sendPrivateFileResponse(res, {
      buffer,
      mimeType: doc.mime_type,
      originalFilename: doc.original_filename,
      defaultFilename: "document",
    });
  } catch (error) {
    return next(error);
  }
}

function streamOwnVerificationDocument(req, res, next) {
  return streamDocument(req, res, next, { adminOnly: false });
}

function streamAdminVerificationDocument(req, res, next) {
  return streamDocument(req, res, next, { adminOnly: true });
}

async function listVerificationQueue(req, res, next) {
  try {
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const expiringDays = req.query.expiring_days ? Number(req.query.expiring_days) : null;
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || "15"), 10) || 15));

    const data = await verificationService.listAdminVerificationQueue({
      status,
      search,
      expiringDays,
      page,
      limit,
    });

    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function getDoctorDossier(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const data = await verificationService.getAdminDoctorDossier(doctorId);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateVerificationStatus(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }

    const targetStatus = String(req.body?.status || "").trim();
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    const correctionNotes =
      typeof req.body?.correction_notes === "string" ? req.body.correction_notes.trim() : "";
    const actionType = typeof req.body?.action === "string" ? req.body.action.trim() : "";
    const requestedDocuments = req.body?.requested_documents;

    const doctor = await verificationService.decideDoctorVerificationStatus({
      doctorId,
      adminUserId: req.user.id,
      targetStatus,
      reason,
      correctionNotes,
      requestedDocuments,
      actionType,
      clientIp: getClientIp(req),
    });

    return res.json({
      success: true,
      message: `Doctor verification status updated to ${targetStatus}.`,
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getOwnVerification,
  updateOwnVerification,
  submitOwnVerification,
  uploadVerificationDocument,
  deleteVerificationDocument,
  streamOwnVerificationDocument,
  streamAdminVerificationDocument,
  listVerificationQueue,
  getDoctorDossier,
  updateVerificationStatus,
};
