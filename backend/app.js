const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const { isDeployedEnvironment, validateProductionStartupConfig } = require("./config/env");

validateProductionStartupConfig();

const isDeployed = isDeployedEnvironment();
const { UPLOAD_DIR } = require("./config/cloudinary");
const { authLimiter, generalLimiter } = require("./middleware/rateLimitMiddleware");
const { notFoundHandler, errorHandler } = require("./middleware/errorMiddleware");

const cronRoutes = require("./routes/cronRoutes");
const authRoutes = require("./routes/authRoutes");
const guestRoutes = require("./routes/guestRoutes");
const patientRoutes = require("./routes/patientRoutes");
const doctorRoutes = require("./routes/doctorRoutes");
const appointmentRoutes = require("./routes/appointmentRoutes");
const reviewRoutes = require("./routes/reviewRoutes");
const verificationRoutes = require("./routes/verificationRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const adminRoutes = require("./routes/adminRoutes");
const uploadRoutes = require("./routes/uploadRoutes");
const marketplaceRoutes = require("./routes/marketplaceRoutes");

const app = express();
app.disable("x-powered-by");

// Trust single reverse proxy hop (Vercel / Render) for accurate client IP in express-rate-limit
app.set("trust proxy", 1);

// Production-safe security headers without an overly strict CSP or breaking Jitsi/cross-origin fetches
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

if (!isDeployed) {
  app.use("/uploads", express.static(UPLOAD_DIR));
}

const DEV_DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:3001",
];

function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function parseExplicitAllowedOrigin(rawEntry) {
  const trimmed = normalizeOrigin(rawEntry);
  if (!trimmed || trimmed === "*" || trimmed.includes("*")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.origin === "null" || parsed.pathname !== "/" || parsed.search || parsed.hash) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function buildAllowedOrigins(rawEnvOrigins, { isProd }) {
  const validEnvOrigins = [];
  if (typeof rawEnvOrigins === "string" && rawEnvOrigins.trim() !== "") {
    for (const part of rawEnvOrigins.split(",")) {
      const candidate = part.trim();
      if (!candidate) continue;
      const valid = parseExplicitAllowedOrigin(candidate);
      if (valid) {
        validEnvOrigins.push(valid);
      } else {
        console.warn(`[CORS] Ignoring invalid ALLOWED_ORIGINS entry: "${candidate}"`);
      }
    }
  }

  const baseOrigins = isProd ? [] : DEV_DEFAULT_ALLOWED_ORIGINS;
  const resolved = Array.from(
    new Set([...baseOrigins.map(normalizeOrigin), ...validEnvOrigins])
  );

  if (isProd && resolved.length === 0) {
    console.warn(
      "[CORS] ALLOWED_ORIGINS is missing or has no valid origins in deployed environment; browser cross-origin requests will be rejected."
    );
  }

  return resolved;
}

const allowedOrigins = buildAllowedOrigins(process.env.ALLOWED_ORIGINS, {
  isProd: isDeployed,
});

function isOriginAllowed(origin) {
  if (!origin) {
    return true;
  }
  const normalized = normalizeOrigin(origin);
  if (!normalized || normalized === "*" || normalized.toLowerCase() === "null") {
    return false;
  }
  const canonical = parseExplicitAllowedOrigin(normalized);
  if (!canonical) {
    return false;
  }
  if (allowedOrigins.includes(canonical)) {
    return true;
  }
  if (!isDeployed && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(canonical)) {
    return true;
  }
  return false;
}

app.use(
  cors({
    origin: function (origin, callback) {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      console.warn(`[CORS] Request rejected for origin: ${origin}`);
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "Accept"],
    exposedHeaders: ["Content-Range", "X-Content-Range"],
    maxAge: 86400,
  })
);

app.use(
  express.json({
    verify: (req, res, buf) => {
      if (req.originalUrl && req.originalUrl.startsWith("/api/payments/webhook")) {
        req.rawBody = buf.toString("utf8");
      }
    },
  })
);
app.use(express.urlencoded({ extended: true }));

app.use("/api/auth", authLimiter);
app.use("/api", generalLimiter);

app.use(cronRoutes);
app.use(authRoutes);
app.use(guestRoutes);
app.use(patientRoutes);
app.use(doctorRoutes);
app.use(appointmentRoutes);
app.use(reviewRoutes);
app.use(verificationRoutes);
app.use(notificationRoutes);
app.use(paymentRoutes);
app.use(adminRoutes);
app.use(uploadRoutes);
app.use(marketplaceRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

app.isOriginAllowed = isOriginAllowed;

module.exports = app;
