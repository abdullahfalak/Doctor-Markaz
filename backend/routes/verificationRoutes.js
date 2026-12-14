const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { authenticateAdmin, ensureDoctorRole } = require("../middleware/roleMiddleware");
const { uploadSingleVerificationDocument } = require("../middleware/uploadMiddleware");
const verificationController = require("../controllers/verificationController");

const router = express.Router();

// Doctor verification center routes (own account only)
router.get(
  "/api/doctor/verification",
  authenticateToken,
  ensureDoctorRole,
  verificationController.getOwnVerification
);
router.put(
  "/api/doctor/verification",
  authenticateToken,
  ensureDoctorRole,
  verificationController.updateOwnVerification
);
router.post(
  "/api/doctor/verification/submit",
  authenticateToken,
  ensureDoctorRole,
  verificationController.submitOwnVerification
);
router.post(
  "/api/doctor/verification/documents",
  authenticateToken,
  ensureDoctorRole,
  uploadSingleVerificationDocument,
  verificationController.uploadVerificationDocument
);
router.delete(
  "/api/doctor/verification/documents/:docId",
  authenticateToken,
  ensureDoctorRole,
  verificationController.deleteVerificationDocument
);
router.get(
  "/api/doctor/verification/documents/:docId/file",
  authenticateToken,
  ensureDoctorRole,
  verificationController.streamOwnVerificationDocument
);

// Admin verification workflow routes
router.get(
  "/api/admin/verification/doctors",
  authenticateToken,
  authenticateAdmin,
  verificationController.listVerificationQueue
);
router.get(
  "/api/admin/verification/doctors/:id",
  authenticateToken,
  authenticateAdmin,
  verificationController.getDoctorDossier
);
router.get(
  "/api/admin/verification/documents/:docId/file",
  authenticateToken,
  authenticateAdmin,
  verificationController.streamAdminVerificationDocument
);
router.patch(
  "/api/admin/verification/doctors/:id/status",
  authenticateToken,
  authenticateAdmin,
  verificationController.updateVerificationStatus
);

module.exports = router;
