const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensurePatientRole } = require("../middleware/roleMiddleware");
const { authLimiter } = require("../middleware/rateLimitMiddleware");
const patientController = require("../controllers/patientController");
const authController = require("../controllers/authController");
const familyMemberController = require("../controllers/familyMemberController");
const medicalRecordController = require("../controllers/medicalRecordController");
const prescriptionController = require("../controllers/prescriptionController");
const { uploadSingleMedicalRecordFile } = require("../middleware/uploadMiddleware");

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

// Phase 7 — Family member profiles
router.get(
  "/api/patient/family-members",
  authenticateToken,
  ensurePatientRole,
  familyMemberController.listMembers
);
router.post(
  "/api/patient/family-members",
  authenticateToken,
  ensurePatientRole,
  familyMemberController.createMember
);
router.put(
  "/api/patient/family-members/:id",
  authenticateToken,
  ensurePatientRole,
  familyMemberController.updateMember
);
router.delete(
  "/api/patient/family-members/:id",
  authenticateToken,
  ensurePatientRole,
  familyMemberController.deactivateMember
);

// Phase 7 — Patient medical records
router.get(
  "/api/patient/medical-records",
  authenticateToken,
  ensurePatientRole,
  medicalRecordController.listPatientRecords
);
router.post(
  "/api/patient/medical-records",
  authenticateToken,
  ensurePatientRole,
  uploadSingleMedicalRecordFile,
  medicalRecordController.createPatientRecord
);
router.get(
  "/api/patient/medical-records/:id/file",
  authenticateToken,
  ensurePatientRole,
  medicalRecordController.streamPatientRecordFile
);
router.get(
  "/api/patient/medical-records/:id",
  authenticateToken,
  ensurePatientRole,
  medicalRecordController.getPatientRecord
);
router.patch(
  "/api/patient/medical-records/:id",
  authenticateToken,
  ensurePatientRole,
  medicalRecordController.updatePatientRecord
);
router.delete(
  "/api/patient/medical-records/:id",
  authenticateToken,
  ensurePatientRole,
  medicalRecordController.deletePatientRecord
);

// Phase 7 — Patient prescriptions
router.get(
  "/api/patient/prescriptions",
  authenticateToken,
  ensurePatientRole,
  prescriptionController.listPatientPrescriptions
);
router.get(
  "/api/patient/prescriptions/:id/versions",
  authenticateToken,
  ensurePatientRole,
  prescriptionController.getPatientPrescriptionVersions
);
router.get(
  "/api/patient/prescriptions/:id",
  authenticateToken,
  ensurePatientRole,
  prescriptionController.getPatientPrescription
);

module.exports = router;
