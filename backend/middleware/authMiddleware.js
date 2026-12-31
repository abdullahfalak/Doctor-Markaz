const crypto = require("crypto");
const defaultDb = require("../config/db");
const { isDeployedEnvironment } = require("../config/env");
const { computeSessionVersion, verifyAuthToken } = require("../utils/jwtUtils");
const userModel = require("../models/userModel");

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

async function verifyActiveSession(decoded) {
  const userId = Number(decoded?.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return { ok: false, status: 403, message: "Invalid or expired token" };
  }

  const sessionUser = await userModel.findSessionStateById(userId);
  if (!sessionUser) {
    return {
      ok: false,
      status: 401,
      message: "Session is no longer valid. Please sign in again.",
    };
  }

  if (decoded.role && sessionUser.role && decoded.role !== sessionUser.role) {
    return {
      ok: false,
      status: 403,
      message: "Access denied for account role.",
    };
  }

  if (
    sessionUser.role === "doctor" &&
    sessionUser.doctor_verification_status === "suspended"
  ) {
    return {
      ok: false,
      status: 403,
      message: "Your doctor account has been suspended. Please contact an administrator.",
    };
  }

  if (["pharmacy", "laboratory", "rider"].includes(sessionUser.role)) {
    const partnerTableByRole = {
      pharmacy: "public.pharmacies",
      laboratory: "public.laboratories",
      rider: "public.delivery_riders",
    };
    const partnerRes = await defaultDb.query(
      `SELECT verification_status FROM ${partnerTableByRole[sessionUser.role]} WHERE user_id = $1 LIMIT 1`,
      [userId]
    );
    if (partnerRes.rows[0]?.verification_status === "suspended") {
      return {
        ok: false,
        status: 403,
        message: `Your ${sessionUser.role} account has been suspended. Please contact an administrator.`,
      };
    }
  }

  const expectedSv = computeSessionVersion(
    sessionUser.password_hash,
    sessionUser.token_version
  );

  if (decoded.sv) {
    if (!expectedSv || !timingSafeHexEqual(String(decoded.sv), expectedSv)) {
      return {
        ok: false,
        status: 401,
        message: "Your session has been revoked or expired. Please sign in again.",
      };
    }
  } else if (
    expectedSv &&
    (isDeployedEnvironment() || process.env.REQUIRE_SESSION_FINGERPRINT === "true")
  ) {
    return {
      ok: false,
      status: 401,
      message: "Your session has expired. Please sign in again.",
    };
  }

  return { ok: true, sessionUser };
}

async function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader) {
    return res.status(401).json({
      success: false,
      message: "Authentication required",
    });
  }

  const token = authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Authentication required",
    });
  }

  let decoded;
  try {
    decoded = verifyAuthToken(token);
  } catch {
    return res.status(403).json({
      success: false,
      message: "Invalid or expired token",
    });
  }

  try {
    const check = await verifyActiveSession(decoded);
    if (!check.ok) {
      return res.status(check.status).json({
        success: false,
        message: check.message,
      });
    }

    req.user = decoded;
    return next();
  } catch (error) {
    return next(error);
  }
}

function verifyCronSecret(req, res, next) {
  const expectedSecret = process.env.CRON_SECRET ? process.env.CRON_SECRET.trim() : "";
  if (!expectedSecret) {
    return res.status(503).json({
      success: false,
      message: "CRON_SECRET is not configured on the server.",
    });
  }

  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerSecret =
    typeof req.headers["x-cron-secret"] === "string" ? req.headers["x-cron-secret"].trim() : "";
  const providedSecret = bearerToken || headerSecret;

  const providedBuf = Buffer.from(providedSecret, "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const authorized =
    providedBuf.length > 0 &&
    providedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(providedBuf, expectedBuf);

  if (!authorized) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized cron request.",
    });
  }

  if (typeof next === "function") {
    next();
  }
  return true;
}

module.exports = {
  authenticateToken,
  verifyActiveSession,
  verifyCronSecret,
};
