const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { authenticateAdmin } = require("../middleware/roleMiddleware");
const { authLimiter } = require("../middleware/rateLimitMiddleware");
const adminController = require("../controllers/adminController");

const router = express.Router();

const requireAdmin = [authenticateToken, authenticateAdmin];

router.get("/api/admin/stats", ...requireAdmin, adminController.getStats);

router.get("/api/admin/doctors", ...requireAdmin, adminController.listDoctors);
router.post("/api/admin/doctors", ...requireAdmin, adminController.addDoctor);
router.put("/api/admin/doctors/:id", ...requireAdmin, adminController.editDoctor);
router.patch("/api/admin/doctors/:id/verify", ...requireAdmin, adminController.verifyDoctor);
router.patch("/api/admin/doctors/:id/unverify", ...requireAdmin, adminController.unverifyDoctor);
router.patch("/api/admin/doctors/:id/deactivate", ...requireAdmin, adminController.deactivateDoctor);
router.delete("/api/admin/doctors/:id", ...requireAdmin, adminController.deleteDoctor);

router.get("/api/admin/patients", ...requireAdmin, adminController.listPatients);
router.post(
  "/api/admin/users/:id/reset-password",
  authLimiter,
  ...requireAdmin,
  adminController.resetUserPassword
);
router.get("/api/admin/appointments", ...requireAdmin, adminController.listAppointments);
router.patch("/api/admin/appointments/:id/status", ...requireAdmin, adminController.updateAppointmentStatus);

router.get("/api/admin/specializations", ...requireAdmin, adminController.listSpecializations);
router.post("/api/admin/specializations", ...requireAdmin, adminController.addSpecialization);
router.put("/api/admin/specializations/:id", ...requireAdmin, adminController.editSpecialization);
router.delete("/api/admin/specializations/:id", ...requireAdmin, adminController.deleteSpecialization);

router.get("/api/admin/areas", ...requireAdmin, adminController.listAreas);
router.post("/api/admin/areas", ...requireAdmin, adminController.addArea);
router.put("/api/admin/areas/:id", ...requireAdmin, adminController.editArea);
router.delete("/api/admin/areas/:id", ...requireAdmin, adminController.deleteArea);

module.exports = router;
