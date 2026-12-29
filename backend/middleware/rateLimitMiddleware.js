const rateLimit = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");
const Redis = require("ioredis");
const { isDeployedEnvironment, isVercelRuntime } = require("../config/env");
const { parseRedisUrl } = require("../services/signalingService");

/**
 * NOTE ON RATE-LIMITER STORAGE:
 * - Security-critical `authLimiter` and `otpRequestLimiter` use a shared RedisStore
 *   when `REDIS_URL` is configured (and fail closed in Vercel/mandatory-Redis mode if
 *   Redis is missing or errors) so brute-force & OTP limits hold across instances.
 * - High-frequency polling limiters (`pollingIpLimiter`, `authenticatedPollingLimiter`)
 *   and `generalLimiter` stay on isolated per-limiter MemoryStores so polling traffic
 *   never consumes Redis command quotas.
 */

const activeRateLimitRedisClients = new Set();
const DEFAULT_RATE_LIMIT_COMMAND_TIMEOUT_MS = 2500;
const DEFAULT_RATE_LIMIT_MAX_PENDING_COMMANDS = 100;

function isSharedRateLimitRequired() {
  return (
    process.env.REQUIRE_REDIS_RATE_LIMIT === "true" ||
    process.env.REQUIRE_SHARED_REDIS === "true" ||
    (isVercelRuntime() && isDeployedEnvironment())
  );
}

function defaultCreateRateLimitRedisClient(redisUrl) {
  const useTls = redisUrl.toLowerCase().startsWith("rediss://");
  return new Redis(redisUrl, {
    ...(useTls ? { tls: { rejectUnauthorized: true } } : {}),
    // Allow cold-start TLS/AUTH commands to wait briefly until ready rather than failing
    // the first login/OTP request immediately, while still bounding queue size & latency.
    enableOfflineQueue: true,
    connectTimeout: 2500,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => (times <= 3 ? Math.min(times * 100, 300) : 2000),
  });
}

function buildRedisRateLimitStore(
  redisClient,
  prefix,
  StoreCtor = RedisStore,
  {
    commandTimeoutMs = DEFAULT_RATE_LIMIT_COMMAND_TIMEOUT_MS,
    maxPendingCommands = DEFAULT_RATE_LIMIT_MAX_PENDING_COMMANDS,
  } = {}
) {
  let pendingCommands = 0;

  const boundedSendCommand = (...args) => {
    if (!redisClient || redisClient.status === "end") {
      return Promise.reject(new Error("Rate-limit Redis client is closed."));
    }
    if (pendingCommands >= maxPendingCommands) {
      return Promise.reject(new Error("Rate-limit Redis pending command queue exceeded."));
    }

    pendingCommands += 1;
    let timeoutId = null;
    const cmdPromise = Promise.resolve().then(() => redisClient.call(...args));
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error("Rate-limit Redis command timed out."));
      }, commandTimeoutMs);
      if (typeof timeoutId.unref === "function") {
        timeoutId.unref();
      }
    });

    return Promise.race([cmdPromise, timeoutPromise]).finally(() => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      pendingCommands = Math.max(0, pendingCommands - 1);
    });
  };

  const store = new StoreCtor({
    prefix,
    sendCommand: boundedSendCommand,
  });
  Promise.resolve(store.incrementScriptSha).catch(() => {});
  Promise.resolve(store.getScriptSha).catch(() => {});
  return store;
}

function wrapFailClosedSharedLimiter(limiter, { requireRedis, hasRedis }) {
  const middleware = (req, res, next) => {
    if (requireRedis && !hasRedis) {
      return res.status(503).json({
        success: false,
        message: "Security rate limiting is temporarily unavailable. Please try again shortly.",
      });
    }

    return limiter(req, res, (err) => {
      if (err) {
        console.error("[RateLimit] Store failure (fail-closed):", err?.message || "unknown error");
        return res.status(503).json({
          success: false,
          message: "Security rate limiting is temporarily unavailable. Please try again shortly.",
        });
      }
      return next();
    });
  };
  middleware.limiter = limiter;
  middleware.isSharedRedisBacked = Boolean(hasRedis);
  middleware.requireRedis = Boolean(requireRedis);
  return middleware;
}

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

function createRateLimiters({
  redisUrl = process.env.REDIS_URL,
  requireRedis = isSharedRateLimitRequired(),
  createRedisClient = defaultCreateRateLimitRedisClient,
  StoreCtor = RedisStore,
  commandTimeoutMs = DEFAULT_RATE_LIMIT_COMMAND_TIMEOUT_MS,
  maxPendingCommands = DEFAULT_RATE_LIMIT_MAX_PENDING_COMMANDS,
} = {}) {
  const effectiveRedisUrl = parseRedisUrl(redisUrl, {
    requireTls: isDeployedEnvironment(),
  });

  if (
    (process.env.REQUIRE_REDIS_RATE_LIMIT === "true" ||
      process.env.REQUIRE_SHARED_REDIS === "true") &&
    !effectiveRedisUrl
  ) {
    throw new Error(
      "Startup aborted: REDIS_URL is required when shared Redis rate limiting is enforced."
    );
  }

  let sharedRedisClient = null;
  let authStore;
  let otpStore;
  let hasRedis = false;

  if (effectiveRedisUrl) {
    sharedRedisClient = createRedisClient(effectiveRedisUrl);
    if (sharedRedisClient && typeof sharedRedisClient.on === "function") {
      sharedRedisClient.on("error", (err) => {
        console.error("[RateLimit] Redis client error:", err?.message || "unknown error");
      });
    }
    activeRateLimitRedisClients.add(sharedRedisClient);
    const storeOpts = { commandTimeoutMs, maxPendingCommands };
    authStore = buildRedisRateLimitStore(sharedRedisClient, "dm:rl:auth:", StoreCtor, storeOpts);
    otpStore = buildRedisRateLimitStore(sharedRedisClient, "dm:rl:otp:", StoreCtor, storeOpts);
    hasRedis = true;
  }

  const rawAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: false,
    ...(authStore ? { store: authStore } : {}),
    message: {
      success: false,
      message: "Too many attempts. Please try again after 15 minutes.",
    },
  });

  const rawOtpRequestLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: false,
    ...(otpStore ? { store: otpStore } : {}),
    message: {
      success: false,
      message: "Too many OTP requests. Please try again later.",
    },
  });

  return {
    authLimiter: wrapFailClosedSharedLimiter(rawAuthLimiter, {
      requireRedis,
      hasRedis,
    }),
    otpRequestLimiter: wrapFailClosedSharedLimiter(rawOtpRequestLimiter, {
      requireRedis,
      hasRedis,
    }),
    sharedRedisClient,
  };
}

async function closeRateLimitRedis() {
  const clients = Array.from(activeRateLimitRedisClients);
  activeRateLimitRedisClients.clear();
  await Promise.allSettled(
    clients.map(async (client) => {
      try {
        if (typeof client.quit === "function" && client.status !== "end") {
          await client.quit();
          return;
        }
      } catch {
        // Fall through to disconnect
      }
      if (typeof client.disconnect === "function") {
        client.disconnect();
      }
    })
  );
}

const { authLimiter, otpRequestLimiter } = createRateLimiters();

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

module.exports = {
  authLimiter,
  generalLimiter,
  pollingIpLimiter,
  authenticatedPollingLimiter,
  otpRequestLimiter,
  normalizeApiPath,
  isExactPollingGetRequest,
  isSharedRateLimitRequired,
  createRateLimiters,
  closeRateLimitRedis,
};
