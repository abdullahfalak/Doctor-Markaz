const crypto = require("crypto");
const jwt = require("jsonwebtoken");

function computeSessionVersion(passwordHash, tokenVersion = null) {
  const hasPassword = typeof passwordHash === "string" && passwordHash.length > 0;
  const hasTokenVersion = tokenVersion !== null && tokenVersion !== undefined && tokenVersion !== "";
  if (!hasPassword && !hasTokenVersion) {
    return null;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return null;
  }

  return crypto
    .createHmac("sha256", secret)
    .update(`sv:${hasTokenVersion ? String(tokenVersion) : ""}:${hasPassword ? passwordHash : ""}`)
    .digest("hex")
    .slice(0, 24);
}

function signAuthToken(user, expiresIn = "7d") {
  const payload = {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role,
  };

  const sv = computeSessionVersion(user.password || user.password_hash, user.token_version);
  if (sv) {
    payload.sv = sv;
  }

  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn });
}

function verifyAuthToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

module.exports = {
  computeSessionVersion,
  signAuthToken,
  verifyAuthToken,
};
