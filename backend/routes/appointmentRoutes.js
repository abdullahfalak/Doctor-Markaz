const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensurePatientRole } = require("../middleware/roleMiddleware");
const { pollingIpLimiter, authenticatedPollingLimiter } = require("../middleware/rateLimitMiddleware");
const appointmentController = require("../controllers/appointmentController");

const router = express.Router();

router.post("/api/appointments", authenticateToken, ensurePatientRole, appointmentController.createAppointment);
router.get(
  "/api/appointments/my",
  pollingIpLimiter,
  authenticateToken,
  ensurePatientRole,
  authenticatedPollingLimiter,
  appointmentController.getMyAppointments
);
router.patch("/api/appointments/:id/cancel", authenticateToken, ensurePatientRole, appointmentController.cancelAppointment);
router.patch(
  "/api/appointments/:id/check-in",
  authenticateToken,
  ensurePatientRole,
  appointmentController.patientCheckIn
);
router.patch(
  "/api/appointments/:id/reschedule",
  authenticateToken,
  ensurePatientRole,
  appointmentController.rescheduleByPatient
);
router.get(
  "/api/appointments/:id/video-session",
  pollingIpLimiter,
  authenticateToken,
  authenticatedPollingLimiter,
  appointmentController.getVideoSession
);
router.post(
  "/api/appointments/:id/video/waiting",
  authenticateToken,
  ensurePatientRole,
  appointmentController.patientEnterVideoWaiting
);
router.post(
  "/api/appointments/:id/video/connection-state",
  authenticateToken,
  appointmentController.updateVideoConnectionState
);

module.exports = router;
