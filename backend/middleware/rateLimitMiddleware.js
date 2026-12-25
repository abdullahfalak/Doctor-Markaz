const rateLimit = require("express-rate-limit");

/**
 * NOTE ON RATE-LIMITER STORAGE (MemoryStore):
 * Each rate-limiter below uses its own independent default MemoryStore instance
 * (never shared across limiters so stores remain cleanly isolated per bucket).
 * MemoryStore counters are process-local: single-instance hosts (e.g. Render
 * single instance) share state across all requests cleanly, whereas horizontal
 * multi-instance / serverless scale-out will require a shared external store
 * (e.g. Redis / Upstash) or edge/gateway rate limiting.
 */

const EXACT_POLLING_STATIC_PATHS = new Set([
  "/api/notifications",
  "/api/appointments/my",
  "/api/doctor/queue/today",
]);

// Matches only the exact single-parameter GET video-session route shape
const EXACT_VIDEO_SESSION_PATH_REGEX = /^\/api\/appointments\/[^/]+\/video-session$/;

function normalizeApiPath(req) {
  const combinedPath = `${req?.baseUrl || ""}${req?.path || ""}`;
  if (!combinedPath) {
    return "";
  }
  // Normalize at most one trailing slash (matches Express 5 default non-strict router semantics)
  return combinedPath.length > 1 && combinedPath.endsWith("/")
    ? combinedPath.slice(0, -1)
    : combinedPath;
}

function isExactPollingGetRequest(req) {
  if (String(req?.method || "").toUpperCase() !== "GET") {
    return false;
  }
  const normalizedPath = normalizeApiPath(req);
  if (EXACT_POLLING_STATIC_PATHS.has(normalizedPath)) {
    return true;
  }
  return EXACT_VIDEO_SESSION_PATH_REGEX.test(normalizedPath);
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many attempts. Please try again after 15 minutes.",
  },
});

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  // Only the 4 exact polling GET routes bypass generalLimiter; they are guarded instead by
  // pollingIpLimiter (pre-auth, 2400/15m/IP) + authenticatedPollingLimiter (post-auth, 450/15m/user).
  // Never inspect Authorization/JWT here so unauthenticated/revoked traffic cannot bypass IP protection.
  skip: isExactPollingGetRequest,
  message: {
    success: false,
    message: "Too many requests. Please slow down.",
  },
});

const pollingIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2400,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests from this network. Please slow down.",
  },
});

const authenticatedPollingLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 450,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const userId = Number(req?.user?.id);
    if (Number.isInteger(userId) && userId > 0) {
      return `user:${userId}`;
    }
    // Defensive fail-closed fallback; routes must always mount authenticateToken before this limiter.
    return `unauthenticated:${req?.ip || "unknown"}`;
  },
  message: {
    success: false,
    message: "Too many polling requests. Please slow down.",
  },
});

const otpRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many OTP requests. Please try again later.",
  },
});

module.exports = {
  authLimiter,
  generalLimiter,
  pollingIpLimiter,
  authenticatedPollingLimiter,
  otpRequestLimiter,
  normalizeApiPath,
  isExactPollingGetRequest,
};
