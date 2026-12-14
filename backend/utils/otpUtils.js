const crypto = require("crypto");
const { normalizePakistanPhone } = require("./phoneUtils");

function getOtpSecret() {
  const secret = process.env.OTP_HMAC_SECRET;

  if (!secret || secret.length < 64) {
    throw new Error("OTP_HMAC_SECRET is missing or invalid.");
  }

  return secret;
}

function generateOtp() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, "0");
}

function hashOtp(phone, challengeId, otp) {
  return crypto
    .createHmac("sha256", getOtpSecret())
    .update(`${challengeId}:${phone}:${otp}`)
    .digest("hex");
}

function verifyOtp(phone, challengeId, otp, storedHash) {
  if (!/^\d{6}$/.test(String(otp))) {
    return false;
  }

  if (typeof storedHash !== "string" || !/^[a-f0-9]{64}$/i.test(storedHash)) {
    return false;
  }

  const expectedHash = Buffer.from(hashOtp(phone, challengeId, otp), "hex");
  const actualHash = Buffer.from(storedHash, "hex");

  return crypto.timingSafeEqual(expectedHash, actualHash);
}

function generateBookingReference() {
  return "DM-" + crypto.randomBytes(8).toString("hex").toUpperCase();
}

module.exports = {
  generateOtp,
  hashOtp,
  verifyOtp,
  normalizePakistanPhone,
  generateBookingReference,
};
