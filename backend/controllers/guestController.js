const guestService = require("../services/guestService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");

function requestOtp(req, res, next) {
  try {
    guestService.requestGuestOtp(req.body?.phone);
  } catch (error) {
    return next(error);
  }
}

function verifyOtp(req, res) {
  return res.status(503).json({
    success: false,
    code: "OTP_VERIFICATION_NOT_READY",
    message: "OTP verification is not available yet.",
  });
}

async function getDoctorPaymentMethods(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.doctorId, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({
        success: false,
        message: "Invalid doctor ID.",
      });
    }
    const payment_methods = await guestService.getDoctorPublicPaymentMethods(doctorId);
    return res.json({
      success: true,
      payment_methods,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  requestOtp,
  verifyOtp,
  getDoctorPaymentMethods,
};
