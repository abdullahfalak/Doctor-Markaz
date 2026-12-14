const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { authenticateAdmin, ensureDoctorRole } = require("../middleware/roleMiddleware");
const {
  guardCloudinaryConfigured,
  uploadSingleProfileImage,
} = require("../middleware/uploadMiddleware");
const uploadController = require("../controllers/uploadController");

const router = express.Router();

router.post(
  "/api/admin/upload-image",
  authenticateToken,
  authenticateAdmin,
  guardCloudinaryConfigured,
  uploadSingleProfileImage,
  uploadController.uploadProfileImage
);

router.post(
  "/api/doctor/upload-image",
  authenticateToken,
  ensureDoctorRole,
  guardCloudinaryConfigured,
  uploadSingleProfileImage,
  uploadController.uploadProfileImage
);

module.exports = router;
