const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensurePatientRole } = require("../middleware/roleMiddleware");
const { authLimiter } = require("../middleware/rateLimitMiddleware");
const patientController = require("../controllers/patientController");
const authController = require("../controllers/authController");

const router = express.Router();

router.get("/api/patient/profile", authenticateToken, ensurePatientRole, patientController.getProfile);
router.put("/api/patient/profile", authenticateToken, ensurePatientRole, patientController.updateProfile);
router.patch(
  "/api/patient/password",
  authLimiter,
  authenticateToken,
  ensurePatientRole,
  authController.changePatientPassword
);

module.exports = router;
