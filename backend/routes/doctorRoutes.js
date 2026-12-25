const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensureDoctorRole } = require("../middleware/roleMiddleware");
const { authLimiter, pollingIpLimiter, authenticatedPollingLimiter } = require("../middleware/rateLimitMiddleware");
const doctorController = require("../controllers/doctorController");
const appointmentController = require("../controllers/appointmentController");
const authController = require("../controllers/authController");
const medicalRecordController = require("../controllers/medicalRecordController");
const prescriptionController = require("../controllers/prescriptionController");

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

router.get(
  "/api/doctor/queue/today",
  pollingIpLimiter,
  authenticateToken,
  ensureDoctorRole,
  authenticatedPollingLimiter,
  appointmentController.getDoctorTodayQueue
);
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

// Phase 7 — Doctor appointment clinical context & prescriptions
router.get(
  "/api/doctor/appointments/:id/medical-context",
  authenticateToken,
  ensureDoctorRole,
  medicalRecordController.getDoctorAppointmentMedicalContext
);
router.get(
  "/api/doctor/appointments/:id/medical-records/:recordId/file",
  authenticateToken,
  ensureDoctorRole,
  medicalRecordController.streamDoctorAppointmentRecordFile
);
router.post(
  "/api/doctor/appointments/:id/prescription",
  authenticateToken,
  ensureDoctorRole,
  prescriptionController.createPrescription
);
router.get(
  "/api/doctor/appointments/:id/prescription",
  authenticateToken,
  ensureDoctorRole,
  prescriptionController.getDoctorAppointmentPrescription
);
router.patch(
  "/api/doctor/prescriptions/:id",
  authenticateToken,
  ensureDoctorRole,
  prescriptionController.amendPrescription
);
router.post(
  "/api/doctor/prescriptions/:id/void",
  authenticateToken,
  ensureDoctorRole,
  prescriptionController.voidPrescription
);
router.get(
  "/api/doctor/prescriptions/:id/versions",
  authenticateToken,
  ensureDoctorRole,
  prescriptionController.getDoctorPrescriptionVersions
);

module.exports = router;
