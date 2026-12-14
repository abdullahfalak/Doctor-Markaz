const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  ensurePatientRole,
  ensureDoctorRole,
  authenticateAdmin,
} = require("../middleware/roleMiddleware");
const paymentController = require("../controllers/paymentController");

const router = express.Router();

// Public safe gateway status (no secrets exposed)
router.get("/api/payments/config", paymentController.getPaymentConfig);

// Verified gateway webhook (authenticated via HMAC signature, never client JWT)
router.post("/api/payments/webhook", paymentController.handleWebhook);

// Patient payment APIs
router.get("/api/payments/my", authenticateToken, ensurePatientRole, paymentController.getMyPayments);
router.post(
  "/api/payments/online/initiate",
  authenticateToken,
  ensurePatientRole,
  paymentController.initiateOnlinePayment
);

// Shared transaction history (strictly scoped by role/ownership inside paymentService)
router.get(
  "/api/payments/:appointmentId/history",
  authenticateToken,
  paymentController.getAppointmentTransactionHistory
);

// Doctor payment, fee & earnings APIs
router.patch(
  "/api/doctor/consultation-fee",
  authenticateToken,
  ensureDoctorRole,
  paymentController.updateDoctorConsultationFee
);
router.get(
  "/api/doctor/payments",
  authenticateToken,
  ensureDoctorRole,
  paymentController.getDoctorPayments
);
router.patch(
  "/api/doctor/payments/:appointmentId/mark-paid",
  authenticateToken,
  ensureDoctorRole,
  paymentController.markDoctorCashPaid
);

// Admin payment monitoring & cash confirmation APIs
router.get(
  "/api/admin/payments",
  authenticateToken,
  authenticateAdmin,
  paymentController.listAdminPayments
);
router.patch(
  "/api/admin/payments/:appointmentId/mark-paid",
  authenticateToken,
  authenticateAdmin,
  paymentController.markAdminCashPaid
);

module.exports = router;
