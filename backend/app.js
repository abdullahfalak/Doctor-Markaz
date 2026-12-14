const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const { isProduction } = require("./config/env");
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

const app = express();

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

if (!isProduction) {
  app.use("/uploads", express.static(UPLOAD_DIR));
}

const defaultAllowedOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  "https://doctor-markaz-cz73.vercel.app",
  "https://doctor-markaz.vercel.app",
];

function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

const envAllowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map(normalizeOrigin).filter(Boolean)
  : [];

const allowedOrigins = Array.from(
  new Set([...defaultAllowedOrigins.map(normalizeOrigin), ...envAllowedOrigins])
);

function isOriginAllowed(origin) {
  if (!origin) {
    return true;
  }
  const normalized = normalizeOrigin(origin);
  if (allowedOrigins.includes(normalized)) {
    return true;
  }
  if (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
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

app.use(notFoundHandler);
app.use(errorHandler);

app.isOriginAllowed = isOriginAllowed;

module.exports = app;
