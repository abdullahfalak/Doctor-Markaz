const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensurePatientRole } = require("../middleware/roleMiddleware");
const reviewController = require("../controllers/reviewController");

const router = express.Router();

router.get("/api/doctors/:id/reviews", reviewController.getDoctorReviews);
router.post(
  "/api/appointments/:appointmentId/review",
  authenticateToken,
  ensurePatientRole,
  reviewController.submitReview
);
router.get(
  "/api/appointments/:appointmentId/review",
  authenticateToken,
  ensurePatientRole,
  reviewController.getAppointmentReview
);

module.exports = router;
