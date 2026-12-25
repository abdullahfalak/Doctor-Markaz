const multer = require("multer");
const { isDeployedEnvironment } = require("../config/env");
const { hasCloudinary } = require("../config/cloudinary");
const { MAX_PROFILE_IMAGE_BYTES } = require("../utils/validationUtils");
const { MAX_VERIFICATION_FILE_BYTES } = require("../services/privateStorage");

const profileImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PROFILE_IMAGE_BYTES,
    files: 1,
  },
});

const verificationDocUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_VERIFICATION_FILE_BYTES,
    files: 1,
  },
});

function guardCloudinaryConfigured(req, res, next) {
  if (isDeployedEnvironment() && !hasCloudinary) {
    return res.status(503).json({
      success: false,
      message: "Image uploads are temporarily disabled in this production deployment.",
    });
  }
  next();
}

function uploadSingleProfileImage(req, res, next) {
  const handler = profileImageUpload.single("image");
  handler(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "Image exceeds the 4 MB maximum file size limit.",
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || "Invalid image upload request.",
      });
    }
    next();
  });
}

function uploadSingleVerificationDocument(req, res, next) {
  const handler = verificationDocUpload.single("document");
  handler(req, res, (err) => {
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
}

/**
 * Optional single private file upload middleware for patient medical records.
 * Supports JSON requests (note-only records) and multipart/form-data (file + metadata).
 * Returns HTTP 413 when an uploaded file exceeds MAX_VERIFICATION_FILE_BYTES (4 MB).
 */
function uploadSingleMedicalRecordFile(req, res, next) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return next();
  }

  const handler = verificationDocUpload.fields([
    { name: "file", maxCount: 1 },
    { name: "document", maxCount: 1 },
  ]);
  handler(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          success: false,
          message: "Medical record file size exceeds the 4 MB maximum upload limit.",
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || "Invalid medical record upload request.",
      });
    }
    req.file = req.files?.file?.[0] || req.files?.document?.[0] || null;
    next();
  });
}

module.exports = {
  guardCloudinaryConfigured,
  uploadSingleProfileImage,
  uploadSingleVerificationDocument,
  uploadSingleMedicalRecordFile,
};
