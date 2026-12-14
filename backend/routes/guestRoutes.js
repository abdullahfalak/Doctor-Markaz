const express = require("express");
const { otpRequestLimiter } = require("../middleware/rateLimitMiddleware");
const guestController = require("../controllers/guestController");

const router = express.Router();

router.post("/api/guest/request-otp", otpRequestLimiter, guestController.requestOtp);
router.post("/api/guest/verify-otp", guestController.verifyOtp);
router.get("/api/guest/payment-methods/:doctorId", guestController.getDoctorPaymentMethods);

module.exports = router;
