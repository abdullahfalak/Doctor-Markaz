const paymentMethodModel = require("../models/paymentMethodModel");
const { normalizePakistanPhone } = require("../utils/phoneUtils");
const { AppError } = require("../utils/responseUtils");

function requestGuestOtp(rawPhone) {
  const phone = normalizePakistanPhone(rawPhone);
  if (!phone) {
    throw new AppError(400, "Please enter a valid Pakistani mobile number.");
  }

  const smsProviderConfigured =
    process.env.SMS_PROVIDER && process.env.SMS_API_KEY && process.env.SMS_SENDER_ID;

  if (!smsProviderConfigured) {
    throw new AppError(503, "SMS verification is temporarily unavailable.", {
      code: "SMS_PROVIDER_NOT_CONFIGURED",
    });
  }

  throw new AppError(503, "SMS service integration is not completed yet.", {
    code: "SMS_PROVIDER_INTEGRATION_PENDING",
  });
}

async function getDoctorPublicPaymentMethods(doctorId) {
  return paymentMethodModel.listPublicEnabledForDoctor(doctorId);
}

module.exports = {
  requestGuestOtp,
  getDoctorPublicPaymentMethods,
};
