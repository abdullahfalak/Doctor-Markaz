const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensureDoctorRole } = require("../middleware/roleMiddleware");
const { authLimiter } = require("../middleware/rateLimitMiddleware");
const doctorController = require("../controllers/doctorController");
const appointmentController = require("../controllers/appointmentController");
const authController = require("../controllers/authController");

const router = express.Router();

// Public doctor discovery endpoints (specific routes before :id)
router.get("/api/doctors", doctorController.listPublicDoctors);
router.get("/api/doctors/search", doctorController.searchPublicDoctors);
router.get("/api/doctors/:id/availability", doctorController.getPublicAvailability);
router.get("/api/doctors/:id/booked-slots", doctorController.getPublicBookedSlots);
router.get("/api/doctors/:id/alternatives", doctorController.getAlternativeDoctors);
router.get("/api/doctors/:id/live-queue", appointmentController.getPublicLiveQueue);
router.get("/api/doctors/:id", doctorController.getPublicDoctor);

// Authenticated doctor management endpoints
router.get("/api/doctor/profile", authenticateToken, ensureDoctorRole, doctorController.getOwnProfile);
router.put("/api/doctor/profile", authenticateToken, ensureDoctorRole, doctorController.updateOwnProfile);
router.patch(
  "/api/doctor/password",
  authLimiter,
  authenticateToken,
  ensureDoctorRole,
  authController.changeDoctorPassword
);

router.get("/api/doctor/availability", authenticateToken, ensureDoctorRole, doctorController.getOwnAvailability);
router.put("/api/doctor/availability", authenticateToken, ensureDoctorRole, doctorController.updateOwnAvailability);
router.patch(
  "/api/doctor/availability/settings",
  authenticateToken,
  ensureDoctorRole,
  doctorController.updateAvailabilitySettings
);
router.put(
  "/api/doctor/availability/settings",
  authenticateToken,
  ensureDoctorRole,
  doctorController.updateAvailabilitySettings
);

router.get("/api/doctor/appointments", authenticateToken, ensureDoctorRole, appointmentController.getDoctorAppointments);
router.patch(
  "/api/doctor/appointments/:id/status",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.updateDoctorAppointmentStatus
);
router.patch(
  "/api/doctor/appointments/:id/check-in",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.doctorManualCheckIn
);
router.patch(
  "/api/doctor/appointments/:id/reschedule",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.rescheduleByDoctor
);
router.post(
  "/api/doctor/appointments/:id/video/start",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.startVideoCall
);
router.post(
  "/api/doctor/appointments/:id/video/end",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.endVideoCall
);

router.get("/api/doctor/queue/today", authenticateToken, ensureDoctorRole, appointmentController.getDoctorTodayQueue);
router.post("/api/doctor/queue/start", authenticateToken, ensureDoctorRole, appointmentController.startClinicSession);
router.post("/api/doctor/queue/end", authenticateToken, ensureDoctorRole, appointmentController.endClinicSession);
router.patch(
  "/api/doctor/queue/call-next",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.callNextPatient
);
router.patch(
  "/api/doctor/queue/complete-current",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.completeCurrentConsultation
);
router.patch(
  "/api/doctor/queue/skip-current",
  authenticateToken,
  ensureDoctorRole,
  appointmentController.skipCurrentPatient
);

router.get("/api/doctor/payment-methods", authenticateToken, ensureDoctorRole, doctorController.getPaymentMethods);
router.put("/api/doctor/payment-methods", authenticateToken, ensureDoctorRole, doctorController.savePaymentMethod);

module.exports = router;
