
const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const rateLimit = require("express-rate-limit");
const cloudinary = require("cloudinary").v2;
const crypto = require("crypto");

const createGuestRoutes = require("./guestRoutes");
const createDoctorPaymentRoutes = require("./doctorPaymentRoutes");
const {
  notifyDoctorOnBooking,
  notifyDoctorOnPatientCancel,
  notifyPatientOnStatusChange,
  notifyPatientVideoStarted,
  notifyOnReschedule,
  generateDueAppointmentReminders,
} = require("./notificationService");
const {
  CONSULTATION_MODES,
  VIDEO_CALL_STATUSES,
  isVideoFeatureEnabled,
  getVideoProviderConfig,
  generateVideoRoomName,
  evaluatePktJoinWindow,
  buildVideoSessionPayload,
} = require("./videoService");
const {
  validateRegistrationInput,
  validateLoginInput,
  validatePatientProfileInput,
  validateAreaName,
} = require("./validation");
const {
  VERIFICATION_STATUSES,
  recordVerificationAuditLog,
} = require("./verificationService");
const {
  createDoctorVerificationRoutes,
} = require("./routes/doctorVerificationRoutes");

/* =========================
   ENVIRONMENT CONFIGURATION
========================= */

// Deterministic environment precedence:
// 1. Process environment (OS / hosting runtime / Vercel)
// 2. backend/.env (local backend settings)
// 3. root .env.local (root project settings, including Neon DATABASE_URL)
const backendEnvPath = path.join(__dirname, ".env");
if (fs.existsSync(backendEnvPath)) {
  dotenv.config({ path: backendEnvPath });
}

const rootEnvLocalPath = path.join(__dirname, "..", ".env.local");
if (fs.existsSync(rootEnvLocalPath)) {
  dotenv.config({ path: rootEnvLocalPath });
}

/* =========================
   STORAGE & CLOUDINARY SETUP
========================= */

const isProduction = process.env.NODE_ENV === "production";
const hasCloudinary = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

// In production, log informational message if Cloudinary is not configured
if (isProduction && !hasCloudinary) {
  console.log(
    "INFO: Cloudinary credentials not configured. Image uploads are disabled in this production deployment."
  );
}

if (hasCloudinary) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

// In production, do not create or write to the local uploads directory
const UPLOAD_DIR = path.join(__dirname, "uploads");
if (!isProduction) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Dual-mode storage: memoryStorage for Cloudinary in production; diskStorage in development
const storage = isProduction
  ? multer.memoryStorage()
  : multer.diskStorage({
    destination: function (req, file, cb) {
      cb(null, UPLOAD_DIR);
    },
    filename: function (req, file, cb) {
      const uniqueName = Date.now() + "-" + Math.round(Math.random() * 1e9);
      cb(null, uniqueName + path.extname(file.originalname));
    },
  });

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: function (req, file, cb) {
    const allowedExtensions = new Set([
      ".jpg",
      ".jpeg",
      ".png",
      ".webp",
    ]);

    const allowedMimeTypes = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);

    const extension = path.extname(file.originalname).toLowerCase();

    if (
      allowedExtensions.has(extension) &&
      allowedMimeTypes.has(file.mimetype)
    ) {
      cb(null, true);
    } else {
      cb(new Error("Only JPG, JPEG, PNG and WEBP images are allowed."));
    }
  },
});

const app = express();

// Trust Render's reverse proxy for accurate client IP identification in express-rate-limit
app.set("trust proxy", 1);

app.use("/uploads", express.static(UPLOAD_DIR));

/* =========================
   SAFE ERROR RESPONDER
========================= */

function sendServerError(res, clientMessage, error) {
  console.error(`[Server Error] ${clientMessage}:`, error?.stack || error?.message || error);
  const payload = {
    success: false,
    message: clientMessage,
  };
  if (process.env.NODE_ENV !== "production" && error?.message) {
    payload.error = error.message;
  }
  return res.status(500).json(payload);
}


/* =========================
   CORS
========================= */

const defaultAllowedOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  "https://doctor-markaz-cz73.vercel.app",
  "https://doctor-markaz.vercel.app",
];

const envAllowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
  : [];

const allowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...envAllowedOrigins]));

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (e.g. server-to-server, curl, mobile apps)
      if (!origin) {
        return callback(null, true);
      }

      // Check explicit allowed origins list
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      // Allow any Vercel deployment of Doctor Markaz (production, preview, branch URLs)
      if (/^https:\/\/doctor-markaz(-[a-z0-9-]+)?\.vercel\.app$/.test(origin)) {
        return callback(null, true);
      }

      // In development, allow any local port
      if (!isProduction && /^http:\/\/localhost(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }

      // Gracefully reject unauthorized origin without throwing unhandled 500 error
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

app.use(express.json());

/* =========================
   RATE LIMITING
========================= */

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
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests. Please slow down.",
  },
});

app.use("/api/auth", authLimiter);
app.use("/api", generalLimiter);


/* =========================
   DATABASE
========================= */

// Support Neon cloud database via DATABASE_URL, POSTGRES_URL, or discrete variables,
// while retaining seamless local PostgreSQL fallback.
const rawDatabaseUrl = (
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.NEON_DATABASE_URL
)
  ? (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.NEON_DATABASE_URL
  ).trim().replace(/^["']|["']$/g, "")
  : null;

let poolConfig;

if (rawDatabaseUrl) {
  poolConfig = {
    connectionString: rawDatabaseUrl,
    ssl: {
      rejectUnauthorized: false,
    },
    max: Number(process.env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };
} else if (process.env.DB_HOST) {
  const host = process.env.DB_HOST.trim();
  const isRemoteHost =
    host.includes("neon.tech") ||
    host.includes("aws") ||
    process.env.DB_SSL === "true" ||
    isProduction;

  poolConfig = {
    host,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME ? process.env.DB_NAME.trim() : "neondb",
    user: process.env.DB_USER ? process.env.DB_USER.trim() : undefined,
    password: process.env.DB_PASSWORD
      ? process.env.DB_PASSWORD.trim().replace(/^["']|["']$/g, "")
      : undefined,
    ...(isRemoteHost ? { ssl: { rejectUnauthorized: false } } : {}),
    max: Number(process.env.DB_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };
} else {
  if (isProduction) {
    console.warn("WARNING: Neither DATABASE_URL nor DB_HOST is configured in production environment!");
  }
  poolConfig = {
    host: "127.0.0.1",
    port: 5432,
    database: "doctor_markaz",
  };
}

const pool = new Pool(poolConfig);

// Handle idle connection errors gracefully so the process does not terminate
pool.on("error", (err) => {
  console.error("Unexpected error on idle database client:", err.message);
});

app.use("/api/guest", createGuestRoutes(pool));

/* =========================
   AUTHENTICATION
========================= */

function authenticateToken(req, res, next) {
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

  try {
    const user = jwt.verify(
      token,
      process.env.JWT_SECRET
    );

    req.user = user;
    next();
  } catch (error) {
    return res.status(403).json({
      success: false,
      message: "Invalid or expired token",
    });
  }
}
app.use(
  "/api/doctor/payment-methods",
  authenticateToken,
  createDoctorPaymentRoutes(pool)
);

function authenticateAdmin(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Admin access required",
    });
  }

  next();
}

/* =========================
   BASIC ROUTES
========================= */

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Doctor Markaz Backend is running!",
  });
});


/* =========================
   DATABASE TEST
========================= */

app.get("/api/db-test", async (req, res) => {
  const configSource = rawDatabaseUrl
    ? "DATABASE_URL"
    : (process.env.DB_HOST ? `DB_HOST (${process.env.DB_HOST.trim().split(".")[0]})` : "LOCAL_FALLBACK");

  try {
    const result = await pool.query(
      "SELECT NOW() as now, current_database() as db, current_user as db_user"
    );

    res.json({
      success: true,
      message: "Doctor Markaz database connected successfully!",
      configSource,
      database: result.rows[0].db,
      dbUser: result.rows[0].db_user,
      time: result.rows[0].now,
    });
  } catch (error) {
    console.error("Database connection test error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Database connection failed",
      configSource,
      error: error.message,
    });
  }
});

/* =========================
   PUBLIC SPECIALIZATIONS & AREAS
========================= */

app.get("/api/public/specializations", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, name
      FROM specializations
      ORDER BY name ASC
    `);

    res.json({
      success: true,
      specializations: result.rows,
    });
  } catch (error) {
    console.error("Public specializations error:", error.message);

    res.status(500).json({
      success: false,
      message: "Failed to get specializations",
    });
  }
});

app.get("/api/public/areas", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, name
      FROM areas
      ORDER BY name ASC
    `);

    res.json({
      success: true,
      areas: result.rows,
    });
  } catch (error) {
    console.error("Public areas error:", error.message);

    res.status(500).json({
      success: false,
      message: "Failed to get areas",
    });
  }
});

/* =========================
   PUBLIC DOCTORS
========================= */

app.get("/api/doctors", async (req, res) => {
  try {
    const videoEnabled = isVideoFeatureEnabled();
    const result = await pool.query(`
      SELECT
        doctors.id,
        users.name,
        specializations.name AS specialization,
        areas.name AS area,
        doctors.qualification,
        doctors.experience,
        doctors.consultation_fee,
        doctors.clinic_name,
        doctors.address,
        doctors.bio,
        doctors.profile_image,
        doctors.is_verified,
        COALESCE(doctors.supports_video, FALSE) AS supports_video
      FROM doctors
      JOIN users
        ON doctors.user_id = users.id
      LEFT JOIN specializations
        ON doctors.specialization_id = specializations.id
      LEFT JOIN areas
        ON doctors.area_id = areas.id
      WHERE doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
      ORDER BY doctors.id DESC
    `);

    const doctors = result.rows.map((doc) => ({
      ...doc,
      supports_video: Boolean(doc.supports_video),
      can_book_video: Boolean(videoEnabled && doc.is_verified && doc.supports_video),
    }));

    res.json({
      success: true,
      video_consultation_enabled: videoEnabled,
      count: doctors.length,
      doctors,
    });
  } catch (error) {
    return sendServerError(res, "Failed to get doctors", error);
  }
});

/* =========================
   SEARCH DOCTORS
========================= */

app.get("/api/doctors/search", async (req, res) => {
  try {
    const { area, specialization, name } = req.query;
    const videoEnabled = isVideoFeatureEnabled();

    let query = `
      SELECT
        doctors.id,
        users.name,
        specializations.name AS specialization,
        areas.name AS area,
        doctors.qualification,
        doctors.experience,
        doctors.consultation_fee,
        doctors.clinic_name,
        doctors.address,
        doctors.bio,
        doctors.profile_image,
        doctors.is_verified,
        COALESCE(doctors.supports_video, FALSE) AS supports_video
      FROM doctors
      JOIN users
        ON doctors.user_id = users.id
      LEFT JOIN specializations
        ON doctors.specialization_id = specializations.id
      LEFT JOIN areas
        ON doctors.area_id = areas.id
      WHERE doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
    `;

    const values = [];

    if (typeof name === "string" && name.trim() !== "") {
      values.push(`%${name.trim()}%`);
      query += ` AND users.name ILIKE $${values.length}`;
    }

    if (typeof area === "string" && area.trim() !== "") {
      values.push(area.trim());
      query += ` AND areas.name = $${values.length}`;
    }

    if (typeof specialization === "string" && specialization.trim() !== "") {
      values.push(specialization.trim());
      query += ` AND specializations.name = $${values.length}`;
    }

    query += ` ORDER BY doctors.id DESC`;

    const result = await pool.query(query, values);

    const doctors = result.rows.map((doc) => ({
      ...doc,
      supports_video: Boolean(doc.supports_video),
      can_book_video: Boolean(videoEnabled && doc.is_verified && doc.supports_video),
    }));

    res.json({
      success: true,
      video_consultation_enabled: videoEnabled,
      count: doctors.length,
      doctors,
    });
  } catch (error) {
    return sendServerError(res, "Failed to search doctors", error);
  }
});

/* =========================
   SINGLE DOCTOR
========================= */

app.get("/api/doctors/:id", async (req, res) => {
  try {
    const doctorId = req.params.id;
    const videoEnabled = isVideoFeatureEnabled();

    const result = await pool.query(
      `
      SELECT
        doctors.id,
        users.name,
        specializations.name AS specialization,
        areas.name AS area,
        doctors.qualification,
        doctors.experience,
        doctors.consultation_fee,
        doctors.clinic_name,
        doctors.address,
        doctors.bio,
        doctors.profile_image,
        doctors.is_verified,
        COALESCE(doctors.supports_video, FALSE) AS supports_video
      FROM doctors
      JOIN users
        ON doctors.user_id = users.id
      LEFT JOIN specializations
        ON doctors.specialization_id = specializations.id
      LEFT JOIN areas
        ON doctors.area_id = areas.id
      WHERE doctors.id = $1
        AND doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
      `,
      [doctorId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Doctor not found",
      });
    }

    const doc = result.rows[0];

    res.json({
      success: true,
      video_consultation_enabled: videoEnabled,
      doctor: {
        ...doc,
        supports_video: Boolean(doc.supports_video),
        can_book_video: Boolean(videoEnabled && doc.is_verified && doc.supports_video),
      },
    });
  } catch (error) {
    return sendServerError(res, "Failed to get doctor", error);
  }
});/* =========================
   PUBLIC DOCTOR REVIEWS
   Returns reviews + average rating
========================= */

app.get("/api/doctors/:id/reviews", async (req, res) => {
  try {
    const doctorId = Number(req.params.id);

    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid doctor ID.",
      });
    }

    const docCheck = await pool.query(
      `SELECT id FROM doctors WHERE id = $1 AND is_verified = TRUE AND COALESCE(verification_status, 'approved') = 'approved'`,
      [doctorId]
    );

    if (docCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Doctor not found.",
      });
    }

    const result = await pool.query(
      `SELECT
         r.id,
         r.rating,
         r.comment,
         r.created_at,
         SPLIT_PART(u.name, ' ', 1) AS patient_first_name
       FROM reviews r
       JOIN patients p ON r.patient_id = p.id
       JOIN users u ON p.user_id = u.id
       WHERE r.doctor_id = $1
       ORDER BY r.created_at DESC`,
      [doctorId]
    );

    const aggResult = await pool.query(
      `SELECT
         COUNT(*)::int AS total_reviews,
         COALESCE(AVG(rating), 0)::numeric(3,1) AS average_rating
       FROM reviews
       WHERE doctor_id = $1`,
      [doctorId]
    );

    const { total_reviews, average_rating } = aggResult.rows[0];

    return res.json({
      success: true,
      total_reviews,
      average_rating: parseFloat(average_rating),
      reviews: result.rows,
    });
  } catch (error) {
    console.error("Get doctor reviews error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Failed to get reviews.",
    });
  }
});

/* =========================
   SUBMIT REVIEW
   Patient reviews a completed appointment
========================= */

app.post(
  "/api/appointments/:appointmentId/review",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "patient") {
        return res.status(403).json({
          success: false,
          message: "Only patients can submit reviews.",
        });
      }

      const appointmentId = Number(req.params.appointmentId);

      if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment ID.",
        });
      }

      const { rating, comment } = req.body;
      const parsedRating = Number(rating);

      if (
        !Number.isInteger(parsedRating) ||
        parsedRating < 1 ||
        parsedRating > 5
      ) {
        return res.status(400).json({
          success: false,
          message: "Rating must be a whole number between 1 and 5.",
        });
      }

      if (comment !== undefined && comment !== null) {
        if (typeof comment !== "string") {
          return res.status(400).json({
            success: false,
            message: "Comment must be text.",
          });
        }

        if (comment.trim().length > 1000) {
          return res.status(400).json({
            success: false,
            message: "Comment must be 1000 characters or fewer.",
          });
        }
      }

      const apptResult = await pool.query(
        `SELECT
           a.id,
           a.doctor_id,
           a.status,
           p.id AS patient_id
         FROM appointments a
         JOIN patients p ON a.patient_id = p.id
         WHERE a.id = $1 AND p.user_id = $2`,
        [appointmentId, req.user.id]
      );

      if (apptResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Appointment not found or does not belong to you.",
        });
      }

      const appointment = apptResult.rows[0];

      if (appointment.status !== "completed") {
        return res.status(400).json({
          success: false,
          message: "You can only review completed appointments.",
        });
      }

      const existingReview = await pool.query(
        `SELECT id FROM reviews WHERE appointment_id = $1`,
        [appointmentId]
      );

      if (existingReview.rows.length > 0) {
        return res.status(409).json({
          success: false,
          message: "You have already submitted a review for this appointment.",
        });
      }

      const insertResult = await pool.query(
        `INSERT INTO reviews
           (patient_id, doctor_id, appointment_id, rating, comment)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, patient_id, doctor_id, appointment_id,
                   rating, comment, created_at`,
        [
          appointment.patient_id,
          appointment.doctor_id,
          appointmentId,
          parsedRating,
          comment ? comment.trim() : null,
        ]
      );

      return res.status(201).json({
        success: true,
        message: "Review submitted successfully.",
        review: insertResult.rows[0],
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "You have already submitted a review for this appointment.",
        });
      }

      console.error("Submit review error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to submit review.",
      });
    }
  }
);

/* =========================
   GET REVIEW FOR APPOINTMENT
========================= */

app.get(
  "/api/appointments/:appointmentId/review",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "patient") {
        return res.status(403).json({
          success: false,
          message: "Patient access required.",
        });
      }

      const appointmentId = Number(req.params.appointmentId);

      if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment ID.",
        });
      }

      const apptCheck = await pool.query(
        `SELECT a.id
         FROM appointments a
         JOIN patients p ON a.patient_id = p.id
         WHERE a.id = $1 AND p.user_id = $2`,
        [appointmentId, req.user.id]
      );

      if (apptCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Appointment not found or does not belong to you.",
        });
      }

      const reviewResult = await pool.query(
        `SELECT id, rating, comment, created_at
         FROM reviews
         WHERE appointment_id = $1`,
        [appointmentId]
      );

      if (reviewResult.rows.length === 0) {
        return res.json({
          success: true,
          reviewed: false,
          review: null,
        });
      }

      return res.json({
        success: true,
        reviewed: true,
        review: reviewResult.rows[0],
      });
    } catch (error) {
      console.error("Get appointment review error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to get review.",
      });
    }
  }
);

/* =========================
   REGISTER
========================= */

app.post("/api/auth/register", async (req, res) => {
  try {
    const validated = validateRegistrationInput(req.body || {});
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    const existingUser = await pool.query(
      `
      SELECT id, phone, email
      FROM users
      WHERE phone = ANY($1::text[])
         OR ($2::text IS NOT NULL AND email IS NOT NULL AND LOWER(email::text) = LOWER($2::text))
      LIMIT 1
      `,
      [validated.phoneCandidates, validated.email]
    );

    if (existingUser.rows.length > 0) {
      const existing = existingUser.rows[0];
      const emailConflict =
        validated.email &&
        existing.email &&
        String(existing.email).toLowerCase() === validated.email.toLowerCase();

      return res.status(409).json({
        success: false,
        message: emailConflict
          ? "An account with this email address already exists."
          : "An account with this phone number already exists.",
      });
    }

    const hashedPassword = await bcrypt.hash(validated.password, 10);

    const result = await pool.query(
      `
      INSERT INTO users
        (name, email, phone, password, role)
      VALUES
        ($1, $2, $3, $4, 'patient')
      RETURNING id, name, email, phone, role
      `,
      [
        validated.name,
        validated.email,
        validated.phone,
        hashedPassword,
      ]
    );

    const user = result.rows[0];

    await pool.query(
      `
      INSERT INTO patients (user_id)
      VALUES ($1)
      `,
      [user.id]
    );

    const token = jwt.sign(
      {
        id: user.id,
        name: user.name,
        phone: user.phone,
        role: user.role,
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "7d",
      }
    );

    res.status(201).json({
      success: true,
      message: "Registration successful",
      token,
      user,
    });
  } catch (error) {
    if (error && error.code === "23505") {
      const detail = String(error.constraint || error.detail || "").toLowerCase();
      return res.status(409).json({
        success: false,
        message: detail.includes("email")
          ? "An account with this email address already exists."
          : "An account with this phone number already exists.",
      });
    }
    return sendServerError(res, "Registration failed", error);
  }
});

/* =========================
   LOGIN
========================= */

app.post("/api/auth/login", async (req, res) => {
  try {
    const validated = validateLoginInput(req.body || {});
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    const result = await pool.query(
      `
      SELECT
        id,
        name,
        email,
        phone,
        password,
        role
      FROM users
      WHERE phone = ANY($1::text[])
      `,
      [validated.lookupCandidates]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Invalid phone or password",
      });
    }

    // Prefer exact raw match first to preserve compatibility with any legacy stored phone format.
    const user =
      result.rows.find((row) => row.phone === validated.rawPhone) ||
      result.rows.find((row) => row.phone === validated.compactPhone) ||
      result.rows[0];

    const passwordMatch = await bcrypt.compare(
      validated.password,
      user.password
    );

    if (!passwordMatch) {
      return res.status(401).json({
        success: false,
        message: "Invalid phone or password",
      });
    }

    const token = jwt.sign(
      {
        id: user.id,
        name: user.name,
        phone: user.phone,
        role: user.role,
      },
      process.env.JWT_SECRET,
      {
        expiresIn: "7d",
      }
    );

    delete user.password;

    res.json({
      success: true,
      message: "Login successful",
      token,
      user,
    });
  } catch (error) {
    return sendServerError(res, "Login failed", error);
  }
});/* =========================
   CREATE APPOINTMENT
   Validate doctor schedule and prevent duplicate booking
========================= */

/**
 * Validate slot date/time, acquire per-(doctor, date) advisory lock,
 * verify weekly availability, guard against double booking, and assign token number.
 */
async function validateAndReserveSlot(client, {
  doctorId,
  appointmentDate,
  appointmentTime,
  excludeAppointmentId = null,
  requireFutureTimePkt = false,
}) {
  // Validate date and time formats.
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) ||
    !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(appointmentTime)
  ) {
    return { ok: false, status: 400, message: "Invalid appointment date or time format." };
  }

  // Reject impossible calendar dates.
  const [dateYear, dateMonth, dateDay] = appointmentDate.split("-").map(Number);
  const checkDate = new Date(Date.UTC(dateYear, dateMonth - 1, dateDay));
  if (
    checkDate.getUTCFullYear() !== dateYear ||
    checkDate.getUTCMonth() !== dateMonth - 1 ||
    checkDate.getUTCDate() !== dateDay
  ) {
    return { ok: false, status: 400, message: "Invalid appointment date." };
  }

  // Reject past dates (and optionally past PKT time-of-day for rescheduling).
  if (requireFutureTimePkt) {
    const timeCheck = await client.query(
      `SELECT (($1::date + $2::time) AT TIME ZONE 'Asia/Karachi') > NOW() AS is_future_slot`,
      [appointmentDate, appointmentTime]
    );
    if (!timeCheck.rows[0]?.is_future_slot) {
      return {
        ok: false,
        status: 400,
        message: "Please select a future date and time in Pakistan Standard Time.",
      };
    }
  } else {
    const dateResult = await client.query(
      `SELECT $1::date >= CURRENT_DATE AS is_future_or_today`,
      [appointmentDate]
    );
    if (!dateResult.rows[0].is_future_or_today) {
      return { ok: false, status: 400, message: "Please select today or a future date." };
    }
  }

  // Verify doctor remains verified & approved (protects reschedules as well as new bookings).
  const docEligibility = await client.query(
    `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
     FROM doctors
     WHERE id = $1`,
    [doctorId]
  );
  if (
    docEligibility.rows.length === 0 ||
    !docEligibility.rows[0].is_verified ||
    docEligibility.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED
  ) {
    return {
      ok: false,
      status: 400,
      message: "Doctor is not currently PMDC-verified and approved for appointments.",
    };
  }

  // Serialize bookings/reschedules for the same doctor and date to eliminate slot/token race conditions.
  await client.query(
    `SELECT pg_advisory_xact_lock($1::integer, hashtext($2::text))`,
    [doctorId, appointmentDate]
  );

  // PostgreSQL DOW: Sunday = 0, Monday = 1, ..., Saturday = 6.
  const availabilityResult = await client.query(
    `SELECT id, start_time, end_time
     FROM doctor_availability
     WHERE doctor_id = $1
       AND day_of_week = EXTRACT(DOW FROM $2::date)::integer
       AND is_available = TRUE
       AND start_time <= $3::time
       AND end_time > $3::time
     LIMIT 1`,
    [doctorId, appointmentDate, appointmentTime]
  );

  if (availabilityResult.rows.length === 0) {
    return {
      ok: false,
      status: 400,
      message: "Doctor is not available on this day or at this time. Please select another slot.",
    };
  }

  // Check whether this slot is already booked by another active appointment.
  const bookedResult = await client.query(
    `SELECT id
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND appointment_time = $3::time
       AND status IN ('pending', 'confirmed')
       AND ($4::integer IS NULL OR id <> $4::integer)
     LIMIT 1`,
    [doctorId, appointmentDate, appointmentTime, excludeAppointmentId]
  );

  if (bookedResult.rows.length > 0) {
    return {
      ok: false,
      status: 409,
      message: "This time slot is already booked. Please select another time.",
    };
  }

  // Calculate base token number based on doctor schedule slot order.
  const startTimeStr = availabilityResult.rows[0].start_time;
  const [startH, startM] = startTimeStr.split(":").map(Number);
  const [appH, appM] = appointmentTime.split(":").map(Number);
  const slotIndex = Math.max(1, Math.floor(((appH * 60 + appM) - (startH * 60 + startM)) / 30) + 1);

  const existingTokensRes = await client.query(
    `SELECT token_number FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND ($5::integer IS NULL OR id <> $5::integer)
       AND (token_number = $3 OR token_number LIKE $4)`,
    [doctorId, appointmentDate, String(slotIndex), `${slotIndex}-%`, excludeAppointmentId]
  );

  const existingTokens = new Set(existingTokensRes.rows.map((r) => r.token_number));
  let assignedToken = String(slotIndex);

  if (existingTokens.has(assignedToken)) {
    let suffixIndex = 0;
    let candidateToken = "";
    do {
      let letters = "";
      let n = suffixIndex;
      while (n >= 0) {
        letters = String.fromCharCode(65 + (n % 26)) + letters;
        n = Math.floor(n / 26) - 1;
      }
      candidateToken = `${slotIndex}-${letters}`;
      suffixIndex++;
    } while (existingTokens.has(candidateToken));
    assignedToken = candidateToken;
  }

  return { ok: true, assignedToken };
}

app.post(
  "/api/appointments",
  authenticateToken,
  async (req, res) => {
    let client;

    try {
      if (req.user.role !== "patient") {
        return res.status(403).json({
          success: false,
          message: "Only patients can create appointments.",
        });
      }

      const {
        doctor_id,
        appointment_date,
        appointment_time,
        reason,
        consultation_mode,
      } = req.body;

      const requestedMode =
        consultation_mode === undefined || consultation_mode === null || consultation_mode === ""
          ? CONSULTATION_MODES.IN_PERSON
          : String(consultation_mode).trim();

      if (
        requestedMode !== CONSULTATION_MODES.IN_PERSON &&
        requestedMode !== CONSULTATION_MODES.ONLINE_VIDEO
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid consultation mode. Choose 'in_person' or 'online_video'.",
        });
      }

      if (requestedMode === CONSULTATION_MODES.ONLINE_VIDEO && !isVideoFeatureEnabled()) {
        return res.status(403).json({
          success: false,
          message: "Online video consultations are currently disabled.",
        });
      }

      if (
        !doctor_id ||
        !Number.isInteger(Number(doctor_id)) ||
        Number(doctor_id) <= 0 ||
        !appointment_date ||
        !appointment_time
      ) {
        return res.status(400).json({
          success: false,
          message: "Doctor, date and time are required.",
        });
      }

      // Validate date and time formats.
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(appointment_date) ||
        !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(
          appointment_time
        )
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment date or time format.",
        });
      }

      client = await pool.connect();

      await client.query("BEGIN");

      // Check patient profile.
      const patientResult = await client.query(
        `SELECT id
         FROM patients
         WHERE user_id = $1`,
        [req.user.id]
      );

      if (patientResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message: "Patient profile not found.",
        });
      }

      const patientId = patientResult.rows[0].id;
      const doctorId = Number(doctor_id);

      // Verify doctor.
      const doctorResult = await client.query(
        `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status,
                COALESCE(supports_video, FALSE) AS supports_video
         FROM doctors
         WHERE id = $1
           AND is_verified = TRUE
           AND COALESCE(verification_status, 'approved') = 'approved'`,
        [doctorId]
      );

      if (doctorResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          success: false,
          message: "Verified doctor not found.",
        });
      }

      if (
        requestedMode === CONSULTATION_MODES.ONLINE_VIDEO &&
        !doctorResult.rows[0].supports_video
      ) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          success: false,
          message: "This doctor is not currently accepting Online Video Consultations.",
        });
      }

      const slotReservation = await validateAndReserveSlot(client, {
        doctorId,
        appointmentDate: appointment_date,
        appointmentTime: appointment_time,
      });

      if (!slotReservation.ok) {
        await client.query("ROLLBACK");
        return res.status(slotReservation.status).json({
          success: false,
          message: slotReservation.message,
        });
      }

      const assignedToken = slotReservation.assignedToken;
      const videoConfig = getVideoProviderConfig();

      // Create appointment with token, consultation_mode, and queue status 'booked'.
      const result = await client.query(
        `INSERT INTO appointments (
           patient_id,
           doctor_id,
           appointment_date,
           appointment_time,
           status,
           reason,
           token_number,
           queue_status,
           consultation_mode,
           video_provider,
           video_call_status
         )
         VALUES ($1, $2, $3::date, $4::time, 'pending', $5, $6, 'booked', $7, $8, 'not_started')
         RETURNING id, patient_id, doctor_id,
                   TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
                   appointment_time,
                   (appointment_date = CURRENT_DATE) AS is_today,
                   status, reason, token_number, queue_status,
                   consultation_mode, video_provider, video_call_status, created_at`,
        [
          patientId,
          doctorId,
          appointment_date,
          appointment_time,
          reason || null,
          assignedToken,
          requestedMode,
          videoConfig.provider,
        ]
      );

      if (requestedMode === CONSULTATION_MODES.ONLINE_VIDEO) {
        const roomName = generateVideoRoomName(result.rows[0].id);
        await client.query(
          `UPDATE appointments SET video_room_name = $1 WHERE id = $2`,
          [roomName, result.rows[0].id]
        );
      }

      await client.query("COMMIT");

      try {
        await notifyDoctorOnBooking(pool, result.rows[0].id);
      } catch (notifError) {
        console.error("Booking notification error:", notifError.message);
      }

      return res.status(201).json({
        success: true,
        message: "Appointment booked successfully.",
        appointment: result.rows[0],
      });
    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => { });
      }

      console.error("Create appointment error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to create appointment.",
      });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);

/* =========================
   PATIENT APPOINTMENTS
========================= */

app.get(
  "/api/appointments/my",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "patient") {
        return res.status(403).json({
          success: false,
          message: "Patient access required",
        });
      }

      const result = await pool.query(
        `
        SELECT
          appointments.id,
          appointments.doctor_id,
          users.name AS doctor_name,
          specializations.name AS specialization,
          areas.name AS area,
          doctors.clinic_name,
          doctors.address,
          doctors.profile_image,
          doctors.consultation_fee,
          TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
          appointments.appointment_time,
          (appointments.appointment_date = CURRENT_DATE) AS is_today,
          appointments.status,
          appointments.reason,
          appointments.token_number,
          appointments.queue_status,
          appointments.check_in_time,
          COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
          COALESCE(appointments.video_provider, 'jitsi_public') AS video_provider,
          COALESCE(appointments.video_call_status, 'not_started') AS video_call_status,
          appointments.video_started_at,
          appointments.video_ended_at,
          appointments.created_at,
          COALESCE(ddq.is_clinic_open, FALSE) AS is_clinic_open,
          ddq.current_serving_token,
          (
            SELECT COUNT(*)::integer
            FROM appointments a2
            WHERE a2.doctor_id = appointments.doctor_id
              AND a2.appointment_date = appointments.appointment_date
              AND a2.status IN ('pending', 'confirmed')
              AND a2.queue_status = 'waiting'
              AND a2.check_in_time IS NOT NULL
              AND (
                a2.appointment_time < appointments.appointment_time
                OR (a2.appointment_time = appointments.appointment_time AND a2.token_number < appointments.token_number)
              )
          ) AS patients_ahead
        FROM appointments
        JOIN patients
          ON appointments.patient_id = patients.id
        JOIN doctors
          ON appointments.doctor_id = doctors.id
        JOIN users
          ON doctors.user_id = users.id
        LEFT JOIN specializations
          ON doctors.specialization_id = specializations.id
        LEFT JOIN areas
          ON doctors.area_id = areas.id
        LEFT JOIN doctor_daily_queues ddq
          ON ddq.doctor_id = appointments.doctor_id
         AND ddq.queue_date = appointments.appointment_date
        WHERE patients.user_id = $1
        ORDER BY
          appointments.appointment_date DESC,
          appointments.appointment_time DESC
        `,
        [req.user.id]
      );

      res.json({
        success: true,
        video_feature_enabled: isVideoFeatureEnabled(),
        appointments: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get appointments", error);
    }
  }
);

/* =========================
   PATIENT CANCEL APPOINTMENT
   Patient can only cancel their own pending or confirmed appointment
========================= */

app.patch(
  "/api/appointments/:id/cancel",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "patient") {
        return res.status(403).json({
          success: false,
          message: "Only patients can cancel appointments.",
        });
      }

      const appointmentId = req.params.id;

      // Get patient profile.
      const patientResult = await pool.query(
        `SELECT id FROM patients WHERE user_id = $1`,
        [req.user.id]
      );

      if (patientResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Patient profile not found.",
        });
      }

      const patientId = patientResult.rows[0].id;

      // FIX 5: Atomic cancellation and daily queue reference cleanup
      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        const result = await client.query(
          `UPDATE appointments
           SET status = 'cancelled',
               queue_status = 'cancelled'
           WHERE id = $1
             AND patient_id = $2
             AND status IN ('pending', 'confirmed')
           RETURNING *`,
          [appointmentId, patientId]
        );

        if (result.rows.length === 0) {
          await client.query("ROLLBACK");
          return res.status(404).json({
            success: false,
            message:
              "Appointment not found or cannot be cancelled (already completed or cancelled).",
          });
        }

        const cancelledAppt = result.rows[0];

        // Safely clear matching current_appointment_id if this appointment was currently in consultation
        await client.query(
          `UPDATE doctor_daily_queues
           SET current_appointment_id = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE doctor_id = $1
             AND current_appointment_id = $2`,
          [cancelledAppt.doctor_id, cancelledAppt.id]
        );

        await client.query("COMMIT");

        try {
          await notifyDoctorOnPatientCancel(pool, cancelledAppt.id);
        } catch (notifError) {
          console.error("Cancel notification error:", notifError.message);
        }

        res.json({
          success: true,
          message: "Appointment cancelled successfully.",
          appointment: cancelledAppt,
        });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => { });
        throw err;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error("Cancel appointment error:", error.message);

      res.status(500).json({
        success: false,
        message: "Failed to cancel appointment.",
      });
    }
  }
);


/* =========================
   DOCTOR APPOINTMENTS
========================= */

app.get(
  "/api/doctor/appointments",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "doctor") {
        return res.status(403).json({
          success: false,
          message: "Doctor access required",
        });
      }

      const doctorResult = await pool.query(
        `
        SELECT id
        FROM doctors
        WHERE user_id = $1
        `,
        [req.user.id]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor profile not found",
        });
      }

      const doctorId = doctorResult.rows[0].id;

      const result = await pool.query(
        `
        SELECT
          appointments.id,
          appointments.patient_id,
          appointments.doctor_id,
          COALESCE(
            users.name,
            appointments.guest_name
          ) AS patient_name,
          COALESCE(
            users.phone,
            appointments.guest_phone
          ) AS patient_phone,
          appointments.guest_name,
          appointments.guest_phone,
          appointments.booking_reference,
          TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
          (appointments.appointment_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_today,
          (appointments.appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future,
          appointments.appointment_time,
          appointments.status,
          appointments.queue_status,
          appointments.token_number,
          appointments.check_in_time,
          appointments.reason,
          COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
          COALESCE(appointments.video_provider, 'jitsi_public') AS video_provider,
          COALESCE(appointments.video_call_status, 'not_started') AS video_call_status,
          appointments.video_started_at,
          appointments.video_ended_at,
          appointments.created_at
        FROM appointments
        LEFT JOIN patients
          ON appointments.patient_id = patients.id
        LEFT JOIN users
          ON patients.user_id = users.id
        WHERE appointments.doctor_id = $1
        ORDER BY
          appointments.appointment_date DESC,
          appointments.appointment_time DESC
        `,
        [doctorId]
      );

      res.json({
        success: true,
        video_feature_enabled: isVideoFeatureEnabled(),
        appointments: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get doctor appointments", error);
    }
  }
);


/* =========================
   DOCTOR UPDATE APPOINTMENT STATUS
========================= */

app.patch(
  "/api/doctor/appointments/:id/status",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "doctor") {
        return res.status(403).json({
          success: false,
          message: "Doctor access required",
        });
      }

      const appointmentId = Number(req.params.id);
      const { status } = req.body;

      const allowedStatuses = [
        "confirmed",
        "cancelled",
        "completed",
      ];

      if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment ID",
        });
      }

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment status",
        });
      }

      // Find the logged-in doctor's profile
      const doctorResult = await pool.query(
        `
        SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
        FROM doctors
        WHERE user_id = $1
        `,
        [req.user.id]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor profile not found",
        });
      }

      if (
        status === "confirmed" &&
        (!doctorResult.rows[0].is_verified ||
          doctorResult.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED)
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Your account must be PMDC-verified and approved before confirming appointments.",
        });
      }

      const doctorId = doctorResult.rows[0].id;

      // Prevent future appointments from being marked as completed before their appointment date
      if (status === "completed") {
        const appointmentCheck = await pool.query(
          `
          SELECT
            id,
            appointment_date,
            (appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future
          FROM appointments
          WHERE id = $1 AND doctor_id = $2
          `,
          [appointmentId, doctorId]
        );

        if (appointmentCheck.rows.length === 0) {
          return res.status(404).json({
            success: false,
            message: "Appointment not found for this doctor",
          });
        }

        if (appointmentCheck.rows[0].is_future) {
          return res.status(400).json({
            success: false,
            message: "Cannot mark a future appointment as completed before its appointment date.",
          });
        }
      }

      // Update only this doctor's appointment (never return video_room_name here)
      const result = await pool.query(
        `
        UPDATE appointments
        SET status = $1,
            queue_status = CASE
              WHEN $1::varchar = 'completed' THEN 'completed'
              WHEN $1::varchar = 'cancelled' THEN 'cancelled'
              ELSE queue_status
            END,
            video_room_name = CASE
              WHEN $1::varchar = 'confirmed'
               AND COALESCE(consultation_mode, 'in_person') = 'online_video'
               AND video_room_name IS NULL
              THEN $4
              ELSE video_room_name
            END,
            video_call_status = CASE
              WHEN COALESCE(consultation_mode, 'in_person') = 'online_video'
               AND $1::varchar IN ('completed', 'cancelled')
               AND COALESCE(video_call_status, 'not_started') <> 'ended'
              THEN 'ended'
              ELSE COALESCE(video_call_status, 'not_started')
            END,
            video_ended_at = CASE
              WHEN COALESCE(consultation_mode, 'in_person') = 'online_video'
               AND $1::varchar = 'completed'
               AND video_ended_at IS NULL
              THEN NOW()
              ELSE video_ended_at
            END
        WHERE id = $2
          AND doctor_id = $3
        RETURNING id, patient_id, doctor_id,
                  TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
                  appointment_time, status, queue_status, token_number,
                  check_in_time, reason,
                  COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                  COALESCE(video_provider, 'jitsi_public') AS video_provider,
                  COALESCE(video_call_status, 'not_started') AS video_call_status,
                  video_started_at, video_ended_at, created_at
        `,
        [status, appointmentId, doctorId, generateVideoRoomName(appointmentId)]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Appointment not found for this doctor",
        });
      }

      if (status === "completed" || status === "cancelled") {
        await pool.query(
          `UPDATE doctor_daily_queues
           SET current_appointment_id = NULL
           WHERE doctor_id = $1 AND current_appointment_id = $2`,
          [doctorId, appointmentId]
        );
      }

      if (status === "confirmed" || status === "cancelled") {
        try {
          await notifyPatientOnStatusChange(pool, result.rows[0].id, status);
        } catch (notifError) {
          console.error("Status notification error:", notifError.message);
        }
      }

      return res.json({
        success: true,
        message: "Appointment status updated successfully",
        appointment: result.rows[0],
      });

    } catch (error) {
      console.error(
        "Update appointment status error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Failed to update appointment",
      });
    }
  }
);

;/* =========================
   ADMIN STATS
========================= */

app.get(
  "/api/admin/stats",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const doctorsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM doctors
      `);

      const verifiedDoctorsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM doctors
        WHERE is_verified = TRUE
      `);

      const patientsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM users
        WHERE role = 'patient'
      `);

      const appointmentsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM appointments
      `);

      const pendingAppointmentsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM appointments
        WHERE status = 'pending'
      `);

      const confirmedAppointmentsResult = await pool.query(`
        SELECT COUNT(*)::int AS count
        FROM appointments
        WHERE status = 'confirmed'
      `);

      res.json({
        success: true,
        stats: {
          total_doctors: doctorsResult.rows[0].count,
          verified_doctors: verifiedDoctorsResult.rows[0].count,
          total_patients: patientsResult.rows[0].count,
          total_appointments: appointmentsResult.rows[0].count,
          pending_appointments: pendingAppointmentsResult.rows[0].count,
          confirmed_appointments: confirmedAppointmentsResult.rows[0].count,
        },
      });
    } catch (error) {
      return sendServerError(res, "Failed to get admin statistics", error);
    }
  }
);

/* =========================
   ADMIN DOCTORS
========================= */

app.get(
  "/api/admin/doctors",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          doctors.id,
          users.name,
          users.email,
          users.phone,
          specializations.name AS specialization,
          doctors.specialization_id,
          areas.name AS area,
          doctors.area_id,
          doctors.qualification,
          doctors.experience,
          doctors.consultation_fee,
          doctors.clinic_name,
          doctors.address,
          doctors.bio,
          doctors.profile_image,
          doctors.is_verified,
          doctors.pmdc_number,
          TO_CHAR(doctors.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
          COALESCE(doctors.verification_status, CASE WHEN doctors.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
        FROM doctors
        JOIN users
          ON doctors.user_id = users.id
        LEFT JOIN specializations
          ON doctors.specialization_id = specializations.id
        LEFT JOIN areas
          ON doctors.area_id = areas.id
        ORDER BY doctors.id DESC
      `);

      res.json({
        success: true,
        doctors: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get doctors", error);
    }
  }
);

/* =========================
   ADMIN ADD DOCTOR
========================= */

app.post(
  "/api/admin/doctors",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    const client = await pool.connect();

    try {
      const {
        name,
        email,
        phone,
        password,
        specialization_id,
        area_id,
        qualification,
        experience,
        consultation_fee,
        clinic_name,
        address,
        bio,
        profile_image,
        is_verified,
      } = req.body;

      if (
        !name ||
        !phone ||
        !password ||
        !specialization_id ||
        !area_id
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Name, phone, password, specialization and area are required",
        });
      }

      if (password.length < 6) {
        return res.status(400).json({
          success: false,
          message:
            "Password must be at least 6 characters long",
        });
      }

      const specializationResult = await client.query(
        `
        SELECT id
        FROM specializations
        WHERE id = $1
        `,
        [specialization_id]
      );

      if (specializationResult.rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid specialization",
        });
      }

      const areaResult = await client.query(
        `
        SELECT id
        FROM areas
        WHERE id = $1
        `,
        [area_id]
      );

      if (areaResult.rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid area",
        });
      }

      const existingUser = await client.query(
        `
        SELECT id
        FROM users
        WHERE phone = $1
           OR (
             $2::text IS NOT NULL
             AND email::text = $2::text
           )
        `,
        [phone, email || null]
      );

      if (existingUser.rows.length > 0) {
        return res.status(400).json({
          success: false,
          message:
            "User with this phone or email already exists",
        });
      }

      const doctorExperience =
        experience === undefined ||
          experience === null ||
          experience === ""
          ? 0
          : Number(experience);

      if (
        !Number.isInteger(doctorExperience) ||
        doctorExperience < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Experience must be a valid number",
        });
      }

      const doctorFee =
        consultation_fee === undefined ||
          consultation_fee === null ||
          consultation_fee === ""
          ? 0
          : Number(consultation_fee);

      if (
        !Number.isFinite(doctorFee) ||
        doctorFee < 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Consultation fee must be a valid number",
        });
      }

      const hashedPassword = await bcrypt.hash(password, 10);

      await client.query("BEGIN");

      const userResult = await client.query(
        `
        INSERT INTO users
          (name, email, phone, password, role)
        VALUES
          ($1, $2, $3, $4, 'doctor')
        RETURNING id, name, email, phone, role
        `,
        [
          name,
          email || null,
          phone,
          hashedPassword,
        ]
      );

      const user = userResult.rows[0];

      const doctorResult = await client.query(
        `
        INSERT INTO doctors
          (
            user_id,
            specialization_id,
            area_id,
            qualification,
            experience,
            consultation_fee,
            clinic_name,
            address,
            bio,
            profile_image,
            is_verified,
            verification_status,
            verification_submitted_at,
            verified_at,
            verified_by
          )
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), $13, $14)
        RETURNING *
        `,
        [
          user.id,
          specialization_id,
          area_id,
          qualification || null,
          doctorExperience,
          doctorFee,
          clinic_name || null,
          address || null,
          bio || null,
          profile_image || null,
          is_verified === true,
          is_verified === true ? VERIFICATION_STATUSES.APPROVED : VERIFICATION_STATUSES.PENDING,
          is_verified === true ? new Date() : null,
          is_verified === true ? req.user.id : null,
        ]
      );

      const doctor = doctorResult.rows[0];

      await client.query("COMMIT");

      res.status(201).json({
        success: true,
        message: "Doctor added successfully",
        doctor: {
          id: doctor.id,
          user_id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          specialization_id: doctor.specialization_id,
          area_id: doctor.area_id,
          qualification: doctor.qualification,
          experience: doctor.experience,
          consultation_fee: doctor.consultation_fee,
          clinic_name: doctor.clinic_name,
          address: doctor.address,
          bio: doctor.bio,
          profile_image: doctor.profile_image,
          is_verified: doctor.is_verified,
        },
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { });
      return sendServerError(res, "Failed to add doctor", error);
    } finally {
      client.release();
    }
  }
);/* =========================
   ADMIN EDIT DOCTOR
========================= */

app.put(
  "/api/admin/doctors/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    const client = await pool.connect();
    let transactionStarted = false;

    try {
      const doctorId = Number(req.params.id);

      const {
        name,
        email,
        phone,
        specialization_id,
        area_id,
        qualification,
        experience,
        consultation_fee,
        clinic_name,
        address,
        bio,
        profile_image,
      } = req.body;

      if (
        !Number.isInteger(doctorId) ||
        doctorId <= 0
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid doctor ID",
        });
      }

      if (
        !name?.trim() ||
        !phone?.trim() ||
        !specialization_id ||
        !area_id
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Name, phone, specialization and area are required",
        });
      }

      const doctorResult = await client.query(
        `
        SELECT id, user_id
        FROM doctors
        WHERE id = $1
        `,
        [doctorId]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor not found",
        });
      }

      const doctorUserId = doctorResult.rows[0].user_id;

      const specializationResult = await client.query(
        `SELECT id FROM specializations WHERE id = $1`,
        [specialization_id]
      );

      if (specializationResult.rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid specialization",
        });
      }

      const areaResult = await client.query(
        `SELECT id FROM areas WHERE id = $1`,
        [area_id]
      );

      if (areaResult.rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid area",
        });
      }

      const existingUser = await client.query(
        `
        SELECT id
        FROM users
        WHERE id <> $1
          AND (
            phone = $2
            OR (
              $3::text IS NOT NULL
              AND email = $3
            )
          )
        `,
        [
          doctorUserId,
          phone.trim(),
          email?.trim() || null,
        ]
      );

      if (existingUser.rows.length > 0) {
        return res.status(409).json({
          success: false,
          message:
            "This phone number or email is already in use",
        });
      }

      const doctorExperience =
        experience === "" ||
          experience === undefined ||
          experience === null
          ? 0
          : Number(experience);

      if (
        !Number.isInteger(doctorExperience) ||
        doctorExperience < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Experience must be a non-negative whole number",
        });
      }

      const doctorFee =
        consultation_fee === "" ||
          consultation_fee === undefined ||
          consultation_fee === null
          ? 0
          : Number(consultation_fee);

      if (
        !Number.isFinite(doctorFee) ||
        doctorFee < 0
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Consultation fee must be a valid non-negative number",
        });
      }

      await client.query("BEGIN");
      transactionStarted = true;

      await client.query(
        `
        UPDATE users
        SET
          name = $1,
          phone = $2,
          email = $3
        WHERE id = $4
        `,
        [
          name.trim(),
          phone.trim(),
          email?.trim() || null,
          doctorUserId,
        ]
      );

      const updatedDoctor = await client.query(
        `
        UPDATE doctors
        SET
          specialization_id = $1,
          area_id = $2,
          qualification = $3,
          experience = $4,
          consultation_fee = $5,
          clinic_name = $6,
          address = $7,
          bio = $8,
          profile_image = $9
        WHERE id = $10
        RETURNING *
        `,
        [
          Number(specialization_id),
          Number(area_id),
          qualification?.trim() || null,
          doctorExperience,
          doctorFee,
          clinic_name?.trim() || null,
          address?.trim() || null,
          bio?.trim() || null,
          profile_image?.trim() || null,
          doctorId,
        ]
      );

      await client.query("COMMIT");
      transactionStarted = false;

      return res.json({
        success: true,
        message: "Doctor updated successfully",
        doctor: updatedDoctor.rows[0],
      });
    } catch (error) {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }

      console.error(
        "Admin edit doctor error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Failed to update doctor",
      });
    } finally {
      client.release();
    }
  }
);

/* =========================
   ADMIN VERIFY DOCTOR
========================= */

app.patch(
  "/api/admin/doctors/:id/verify",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const doctorId = Number(req.params.id);
      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid doctor ID." });
      }

      const prevRes = await pool.query(
        `SELECT id, verification_status FROM doctors WHERE id = $1 LIMIT 1`,
        [doctorId]
      );
      if (prevRes.rows.length === 0) {
        return res.status(404).json({ success: false, message: "Doctor not found" });
      }

      const result = await pool.query(
        `
        UPDATE doctors
        SET is_verified = TRUE,
            verification_status = 'approved',
            verified_at = COALESCE(verified_at, NOW()),
            verified_by = $2,
            rejection_reason = NULL,
            correction_notes = NULL,
            last_reviewed_at = NOW()
        WHERE id = $1
        RETURNING *
        `,
        [doctorId, req.user.id]
      );

      await recordVerificationAuditLog(pool, {
        doctorId,
        actorUserId: req.user.id,
        actorRole: "admin",
        action: "legacy_admin_verify",
        previousStatus: prevRes.rows[0].verification_status,
        newStatus: VERIFICATION_STATUSES.APPROVED,
        reason: "Verified via admin doctor management action.",
      });

      res.json({
        success: true,
        message: "Doctor verified successfully",
        doctor: result.rows[0],
      });
    } catch (error) {
      return sendServerError(res, "Failed to verify doctor", error);
    }
  }
);

/* =========================
   ADMIN UNVERIFY DOCTOR
========================= */

app.patch(
  "/api/admin/doctors/:id/unverify",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const doctorId = Number(req.params.id);
      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid doctor ID." });
      }

      const prevRes = await pool.query(
        `SELECT id, verification_status FROM doctors WHERE id = $1 LIMIT 1`,
        [doctorId]
      );
      if (prevRes.rows.length === 0) {
        return res.status(404).json({ success: false, message: "Doctor not found" });
      }

      const result = await pool.query(
        `
        UPDATE doctors
        SET is_verified = FALSE,
            verification_status = 'pending',
            supports_video = FALSE,
            last_reviewed_at = NOW()
        WHERE id = $1
        RETURNING *
        `,
        [doctorId]
      );

      await recordVerificationAuditLog(pool, {
        doctorId,
        actorUserId: req.user.id,
        actorRole: "admin",
        action: "legacy_admin_unverify",
        previousStatus: prevRes.rows[0].verification_status,
        newStatus: VERIFICATION_STATUSES.PENDING,
        reason: "Verification removed via admin doctor management action.",
      });

      res.json({
        success: true,
        message: "Doctor verification removed",
        doctor: result.rows[0],
      });
    } catch (error) {
      return sendServerError(res, "Failed to unverify doctor", error);
    }
  }
);

/* =========================
   ADMIN DEACTIVATE DOCTOR
   Preserves all records
========================= */

app.patch(
  "/api/admin/doctors/:id/deactivate",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const doctorId = Number(req.params.id);

      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid doctor ID.",
        });
      }

      const prevRes = await pool.query(
        `SELECT id, verification_status FROM doctors WHERE id = $1 LIMIT 1`,
        [doctorId]
      );
      if (prevRes.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
      }

      const result = await pool.query(
        `UPDATE doctors
         SET is_verified = FALSE,
             verification_status = 'suspended',
             supports_video = FALSE,
             last_reviewed_at = NOW()
         WHERE id = $1
         RETURNING id, is_verified, verification_status`,
        [doctorId]
      );

      await recordVerificationAuditLog(pool, {
        doctorId,
        actorUserId: req.user.id,
        actorRole: "admin",
        action: "suspended",
        previousStatus: prevRes.rows[0].verification_status,
        newStatus: VERIFICATION_STATUSES.SUSPENDED,
        reason: "Deactivated via admin doctor management action.",
      });

      return res.json({
        success: true,
        message:
          "Doctor deactivated. They are now hidden from public listings. " +
          "All appointment history and records are preserved.",
        doctor: result.rows[0],
      });
    } catch (error) {
      console.error("Deactivate doctor error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to deactivate doctor.",
      });
    }
  }
);

/* =========================
   ADMIN DELETE DOCTOR
   Only allowed when doctor has no appointments or reviews
========================= */

app.delete(
  "/api/admin/doctors/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    const client = await pool.connect();

    try {
      const doctorId = Number(req.params.id);

      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid doctor ID.",
        });
      }

      const doctorCheck = await client.query(
        `SELECT d.id, d.user_id, u.name
         FROM doctors d
         JOIN users u ON d.user_id = u.id
         WHERE d.id = $1`,
        [doctorId]
      );

      if (doctorCheck.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
      }

      const {
        user_id: userId,
        name: doctorName,
      } = doctorCheck.rows[0];

      const apptCount = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM appointments
         WHERE doctor_id = $1`,
        [doctorId]
      );

      const totalAppointments = apptCount.rows[0].count;

      if (totalAppointments > 0) {
        return res.status(409).json({
          success: false,
          message:
            `"${doctorName}" has ${totalAppointments} appointment record` +
            `${totalAppointments !== 1 ? "s" : ""} and cannot be permanently deleted. ` +
            `Use Deactivate to hide this doctor from public listings while preserving all records.`,
          appointment_count: totalAppointments,
        });
      }

      const reviewCount = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM reviews
         WHERE doctor_id = $1`,
        [doctorId]
      );

      const totalReviews = reviewCount.rows[0].count;

      if (totalReviews > 0) {
        return res.status(409).json({
          success: false,
          message:
            `"${doctorName}" has ${totalReviews} review record` +
            `${totalReviews !== 1 ? "s" : ""} and cannot be permanently deleted.`,
          review_count: totalReviews,
        });
      }

      await client.query("BEGIN");

      await client.query(
        `DELETE FROM doctor_availability WHERE doctor_id = $1`,
        [doctorId]
      );

      await client.query(
        `DELETE FROM doctors WHERE id = $1`,
        [doctorId]
      );

      await client.query(
        `DELETE FROM users WHERE id = $1`,
        [userId]
      );

      await client.query("COMMIT");

      return res.json({
        success: true,
        message: `Doctor "${doctorName}" has been permanently deleted.`,
        deleted_doctor_id: doctorId,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => { });

      console.error("Delete doctor error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to delete doctor.",
      });
    } finally {
      client.release();
    }
  }
);/* =========================
   ADMIN PATIENTS
========================= */

app.get(
  "/api/admin/patients",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          patients.id,
          patients.id AS patient_id,
          users.id AS user_id,
          users.name,
          users.email,
          users.phone,
          patients.date_of_birth,
          patients.gender,
          patients.address,
          patients.created_at
        FROM patients
        JOIN users
          ON patients.user_id = users.id
        ORDER BY patients.id DESC
      `);

      res.json({
        success: true,
        patients: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get patients", error);
    }
  }
);

/* =========================
   ADMIN APPOINTMENTS
========================= */

app.get(
  "/api/admin/appointments",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT
          appointments.id,
          appointments.patient_id,
          appointments.doctor_id,
          appointments.doctor_id,
          patient_users.name AS patient_name,
          patient_users.phone AS patient_phone,
          doctor_users.name AS doctor_name,
          appointments.appointment_date,
          appointments.appointment_time,
          appointments.status,
          appointments.queue_status,
          appointments.token_number,
          appointments.check_in_time,
          appointments.reason,
          appointments.created_at
        FROM appointments
        JOIN patients
          ON appointments.patient_id = patients.id
        JOIN users AS patient_users
          ON patients.user_id = patient_users.id
        JOIN doctors
          ON appointments.doctor_id = doctors.id
        JOIN users AS doctor_users
          ON doctors.user_id = doctor_users.id
        ORDER BY
          appointments.appointment_date DESC,
          appointments.appointment_time DESC
      `);

      res.json({
        success: true,
        video_feature_enabled: isVideoFeatureEnabled(),
        appointments: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get appointments", error);
    }
  }
);

/* =========================
   ADMIN UPDATE APPOINTMENT
========================= */

app.patch(
  "/api/admin/appointments/:id/status",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const { status } = req.body;

      const allowedStatuses = [
        "pending",
        "confirmed",
        "cancelled",
        "completed",
      ];

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment status",
        });
      }

      const result = await pool.query(
        `
        UPDATE appointments
        SET status = $1
        WHERE id = $2
        RETURNING *
        `,
        [status, req.params.id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
      }

      if (status === "confirmed" || status === "cancelled") {
        try {
          await notifyPatientOnStatusChange(pool, result.rows[0].id, status);
        } catch (notifError) {
          console.error("Admin status notification error:", notifError.message);
        }
      }

      res.json({
        success: true,
        message: "Appointment status updated",
        appointment: result.rows[0],
      });
    } catch (error) {
      return sendServerError(res, "Failed to update appointment", error);
    }
  }
);

/* =========================
   ADMIN SPECIALIZATIONS
========================= */

app.get(
  "/api/admin/specializations",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT *
        FROM specializations
        ORDER BY name ASC
      `);

      res.json({
        success: true,
        specializations: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get specializations", error);
    }
  }
);

/* =========================
   ADMIN AREAS
========================= */

app.get(
  "/api/admin/areas",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT *
        FROM areas
        ORDER BY name ASC
      `);

      res.json({
        success: true,
        areas: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get areas", error);
    }
  }
);

/* =========================
   ADMIN ADD SPECIALIZATION
========================= */

app.post(
  "/api/admin/specializations",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const { name } = req.body;

      if (!name || !name.trim()) {
        return res.status(400).json({
          success: false,
          message: "Specialization name is required.",
        });
      }

      const trimmed = name.trim();

      const result = await pool.query(
        `INSERT INTO specializations (name)
         VALUES ($1)
         RETURNING id, name, created_at`,
        [trimmed]
      );

      return res.status(201).json({
        success: true,
        message: "Specialization added successfully.",
        specialization: result.rows[0],
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "A specialization with this name already exists.",
        });
      }

      console.error("Add specialization error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to add specialization.",
      });
    }
  }
);

/* =========================
   ADMIN EDIT SPECIALIZATION
========================= */

app.put(
  "/api/admin/specializations/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const specId = Number(req.params.id);
      const { name } = req.body;

      if (!Number.isInteger(specId) || specId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid specialization ID.",
        });
      }

      if (!name || !name.trim()) {
        return res.status(400).json({
          success: false,
          message: "Specialization name is required.",
        });
      }

      const trimmed = name.trim();

      const result = await pool.query(
        `UPDATE specializations
         SET name = $1
         WHERE id = $2
         RETURNING id, name, created_at`,
        [trimmed, specId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Specialization not found.",
        });
      }

      return res.json({
        success: true,
        message: "Specialization updated successfully.",
        specialization: result.rows[0],
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "A specialization with this name already exists.",
        });
      }

      console.error("Edit specialization error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to update specialization.",
      });
    }
  }
);

/* =========================
   ADMIN DELETE SPECIALIZATION
   Blocked if any doctor uses it
========================= */

app.delete(
  "/api/admin/specializations/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const specId = Number(req.params.id);

      if (!Number.isInteger(specId) || specId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid specialization ID.",
        });
      }

      const usageCheck = await pool.query(
        `SELECT COUNT(*)::int AS count
         FROM doctors
         WHERE specialization_id = $1`,
        [specId]
      );

      const count = usageCheck.rows[0].count;

      if (count > 0) {
        return res.status(409).json({
          success: false,
          message:
            `Cannot delete — ${count} doctor${count !== 1 ? "s are" : " is"} using this specialization.`,
        });
      }

      const result = await pool.query(
        `DELETE FROM specializations
         WHERE id = $1
         RETURNING id, name`,
        [specId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Specialization not found.",
        });
      }

      return res.json({
        success: true,
        message:
          `Specialization "${result.rows[0].name}" deleted successfully.`,
      });
    } catch (error) {
      console.error("Delete specialization error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to delete specialization.",
      });
    }
  }
);

/* =========================
   ADMIN ADD AREA
========================= */

app.post(
  "/api/admin/areas",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const validated = validateAreaName(req.body?.name);
      if (!validated.ok) {
        return res.status(400).json({
          success: false,
          message: validated.message,
        });
      }

      const dupCheck = await pool.query(
        `SELECT id FROM areas WHERE LOWER(name) = LOWER($1) LIMIT 1`,
        [validated.name]
      );
      if (dupCheck.rows.length > 0) {
        return res.status(409).json({
          success: false,
          message: "An area with this name already exists.",
        });
      }

      const result = await pool.query(
        `INSERT INTO areas (name)
         VALUES ($1)
         RETURNING id, name, latitude, longitude, created_at`,
        [validated.name]
      );

      return res.status(201).json({
        success: true,
        message: "Area added successfully.",
        area: result.rows[0],
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "An area with this name already exists.",
        });
      }

      console.error("Add area error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to add area.",
      });
    }
  }
);

/* =========================
   ADMIN EDIT AREA
========================= */

app.put(
  "/api/admin/areas/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    try {
      const areaId = Number(req.params.id);
      if (!Number.isInteger(areaId) || areaId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid area ID.",
        });
      }

      const validated = validateAreaName(req.body?.name);
      if (!validated.ok) {
        return res.status(400).json({
          success: false,
          message: validated.message,
        });
      }

      const existing = await pool.query(
        `SELECT id FROM areas WHERE id = $1 LIMIT 1`,
        [areaId]
      );
      if (existing.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Area not found.",
        });
      }

      const dupCheck = await pool.query(
        `SELECT id FROM areas WHERE LOWER(name) = LOWER($1) AND id <> $2 LIMIT 1`,
        [validated.name, areaId]
      );
      if (dupCheck.rows.length > 0) {
        return res.status(409).json({
          success: false,
          message: "An area with this name already exists.",
        });
      }

      const result = await pool.query(
        `UPDATE areas
         SET name = $1
         WHERE id = $2
         RETURNING id, name, latitude, longitude, created_at`,
        [validated.name, areaId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Area not found.",
        });
      }

      return res.json({
        success: true,
        message: "Area updated successfully.",
        area: result.rows[0],
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "An area with this name already exists.",
        });
      }

      console.error("Edit area error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to update area.",
      });
    }
  }
);

/* =========================
   ADMIN DELETE AREA
   Blocked if any doctor or record references it
========================= */

app.delete(
  "/api/admin/areas/:id",
  authenticateToken,
  authenticateAdmin,
  async (req, res) => {
    let client;
    try {
      const areaId = Number(req.params.id);
      if (!Number.isInteger(areaId) || areaId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid area ID.",
        });
      }

      client = await pool.connect();
      await client.query("BEGIN");

      // Lock parent area FOR UPDATE so FK FOR KEY SHARE locks serialize concurrent doctor assignments.
      const areaRes = await client.query(
        `SELECT id, name
         FROM areas
         WHERE id = $1
         FOR UPDATE`,
        [areaId]
      );

      if (areaRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({
          success: false,
          message: "Area not found.",
        });
      }

      const usageRes = await client.query(
        `SELECT COUNT(*)::int AS count
         FROM doctors
         WHERE area_id = $1`,
        [areaId]
      );

      const count = usageRes.rows[0].count;
      if (count > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: `Cannot delete — ${count} doctor${count !== 1 ? "s are" : " is"} assigned to this area.`,
        });
      }

      const result = await client.query(
        `DELETE FROM areas
         WHERE id = $1
         RETURNING id, name`,
        [areaId]
      );

      if (result.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({
          success: false,
          message: "Area not found.",
        });
      }

      await client.query("COMMIT");

      return res.json({
        success: true,
        message: `Area "${result.rows[0].name}" deleted successfully.`,
      });
    } catch (error) {
      if (client) {
        await client.query("ROLLBACK").catch(() => {});
      }

      if (error.code === "23503") {
        return res.status(409).json({
          success: false,
          message: "Cannot delete — this area is currently referenced by existing records.",
        });
      }

      console.error("Delete area error:", error.message);

      return res.status(500).json({
        success: false,
        message: "Failed to delete area.",
      });
    } finally {
      if (client) {
        client.release();
      }
    }
  }
);/* =========================
   DOCTOR AVAILABILITY
========================= */

/*
  day_of_week:
  0 = Sunday
  1 = Monday
  2 = Tuesday
  3 = Wednesday
  4 = Thursday
  5 = Friday
  6 = Saturday
*/


/* =========================
   GET DOCTOR AVAILABILITY
   Doctor apna schedule dekh sakta hai
========================= */

app.get(
  "/api/doctor/availability",
  authenticateToken,
  async (req, res) => {
    try {
      if (req.user.role !== "doctor") {
        return res.status(403).json({
          success: false,
          message: "Doctor access required",
        });
      }

      const doctorResult = await pool.query(
        `
        SELECT id
        FROM doctors
        WHERE user_id = $1
        `,
        [req.user.id]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor profile not found",
        });
      }

      const doctorId = doctorResult.rows[0].id;

      const result = await pool.query(
        `
        SELECT
          id,
          doctor_id,
          day_of_week,
          start_time,
          end_time,
          is_available
        FROM doctor_availability
        WHERE doctor_id = $1
        ORDER BY day_of_week ASC, start_time ASC
        `,
        [doctorId]
      );

      res.json({
        success: true,
        availability: result.rows,
      });
    } catch (error) {
      return sendServerError(res, "Failed to get doctor availability", error);
    }
  }
);


/* =========================
   SAVE / UPDATE DOCTOR AVAILABILITY
========================= */

app.put(
  "/api/doctor/availability",
  authenticateToken,
  async (req, res) => {
    let client;
    let transactionStarted = false;

    try {
      client = await pool.connect();

      if (req.user.role !== "doctor") {
        return res.status(403).json({
          success: false,
          message: "Doctor access required",
        });
      }

      const { availability } = req.body;

      if (!Array.isArray(availability)) {
        return res.status(400).json({
          success: false,
          message: "Availability must be an array",
        });
      }

      const doctorResult = await client.query(
        `
        SELECT id
        FROM doctors
        WHERE user_id = $1
        `,
        [req.user.id]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor profile not found",
        });
      }

      const doctorId = doctorResult.rows[0].id;

      /*
        Validate all schedule entries
      */

      for (const item of availability) {
        const {
          day_of_week,
          start_time,
          end_time,
          is_available,
        } = item;

        if (
          day_of_week === undefined ||
          start_time === undefined ||
          end_time === undefined
        ) {
          return res.status(400).json({
            success: false,
            message:
              "Day, start time and end time are required",
          });
        }

        const day = Number(day_of_week);

        if (
          !Number.isInteger(day) ||
          day < 0 ||
          day > 6
        ) {
          return res.status(400).json({
            success: false,
            message:
              "day_of_week must be between 0 and 6",
          });
        }

        if (start_time >= end_time) {
          return res.status(400).json({
            success: false,
            message:
              "End time must be later than start time",
          });
        }

        if (typeof is_available !== "boolean") {
          return res.status(400).json({
            success: false,
            message:
              "is_available must be true or false",
          });
        }
      }

      await client.query("BEGIN");
      transactionStarted = true;

      /*
        Delete old schedule
        and replace it with new schedule
      */

      await client.query(
        `
        DELETE FROM doctor_availability
        WHERE doctor_id = $1
        `,
        [doctorId]
      );

      /*
        Insert new schedule
      */

      for (const item of availability) {
        await client.query(
          `
          INSERT INTO doctor_availability
          (
            doctor_id,
            day_of_week,
            start_time,
            end_time,
            is_available
          )
          VALUES
          ($1, $2, $3, $4, $5)
          `,
          [
            doctorId,
            Number(item.day_of_week),
            item.start_time,
            item.end_time,
            item.is_available,
          ]
        );
      }

      await client.query("COMMIT");
      transactionStarted = false;

      const result = await pool.query(
        `
        SELECT
          id,
          doctor_id,
          day_of_week,
          start_time,
          end_time,
          is_available
        FROM doctor_availability
        WHERE doctor_id = $1
        ORDER BY day_of_week ASC, start_time ASC
        `,
        [doctorId]
      );

      res.json({
        success: true,
        message:
          "Doctor availability saved successfully",
        availability: result.rows,
      });
    } catch (error) {
      if (client && transactionStarted) {
        await client.query("ROLLBACK").catch(() => { });
      }

      return sendServerError(res, "Failed to save doctor availability", error);
    } finally {
      if (client) client.release();
    }
  }
);

/* =========================
   PUBLIC DOCTOR AVAILABILITY
   Patients selected doctor ka
   weekly schedule dekh sakte hain
========================= */

app.get(
  "/api/doctors/:id/availability",
  async (req, res) => {
    try {
      const doctorId = Number(req.params.id);

      if (!Number.isInteger(doctorId) || doctorId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid doctor ID.",
        });
      }

      // Only verified doctors can be viewed publicly
      const doctorResult = await pool.query(
        `
        SELECT id
        FROM doctors
        WHERE id = $1
          AND is_verified = TRUE
          AND COALESCE(verification_status, 'approved') = 'approved'
        `,
        [doctorId]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
      }

      // Get this doctor's own available schedule
      const result = await pool.query(
        `
        SELECT
          id,
          doctor_id,
          day_of_week,
          start_time,
          end_time,
          is_available
        FROM doctor_availability
        WHERE doctor_id = $1
          AND is_available = TRUE
        ORDER BY day_of_week ASC, start_time ASC
        `,
        [doctorId]
      );

      return res.json({
        success: true,
        availability: result.rows,
      });
    } catch (error) {
      console.error(
        "Public doctor availability error:",
        error.message
      );

      return res.status(500).json({
        success: false,
        message: "Failed to get doctor availability.",
      });
    }
  }
);


/* =========================
   PUBLIC BOOKED SLOTS
   Patients already booked
   time slots dekh sakte hain
========================= */

app.get(
  "/api/doctors/:id/booked-slots",
  async (req, res) => {
    try {
      const doctorId = req.params.id;
      const { date } = req.query;

      if (!date) {
        return res.status(400).json({
          success: false,
          message: "Appointment date is required.",
        });
      }

      // Validate date
      const dateCheck = await pool.query(
        `
        SELECT $1::date AS appointment_date
        `,
        [date]
      );

      const appointmentDate =
        dateCheck.rows[0]?.appointment_date;

      if (!appointmentDate) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointment date.",
        });
      }

      // Check verified doctor
      const doctorResult = await pool.query(
        `
        SELECT id
        FROM doctors
        WHERE id = $1
          AND is_verified = TRUE
          AND COALESCE(verification_status, 'approved') = 'approved'
        `,
        [doctorId]
      );

      if (doctorResult.rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Doctor not found.",
        });
      }

      // Get already booked active slots
      const result = await pool.query(
        `
        SELECT
          TO_CHAR(appointment_time, 'HH24:MI') AS appointment_time
        FROM appointments
        WHERE doctor_id = $1
          AND appointment_date = $2::date
          AND status IN ('pending', 'confirmed')
        ORDER BY appointment_time ASC
        `,
        [doctorId, appointmentDate]
      );

      res.json({
        success: true,
        date: appointmentDate,
        booked_slots: result.rows.map(
          (row) => row.appointment_time
        ),
      });
    } catch (error) {
      console.error(
        "Booked slots error:",
        error.message
      );

      res.status(500).json({
        success: false,
        message: "Failed to get booked slots.",
      });
    }
  }
);

/* =========================
   PUBLIC ALTERNATIVE DOCTORS
   Recommend nearby verified doctors with the same specialization
   who have genuinely free slots on the requested date.
========================= */

app.get("/api/doctors/:id/alternatives", async (req, res) => {
  try {
    const doctorId = Number(req.params.id);
    const { date } = req.query;

    // 1. Validate Doctor ID
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid doctor ID. Must be a positive integer.",
      });
    }

    // 2. Validate Date Format (YYYY-MM-DD)
    if (!date || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      return res.status(400).json({
        success: false,
        message: "Appointment date is required in YYYY-MM-DD format.",
      });
    }

    const appointmentDate = date.trim();

    // 3. Validate Calendar Date (e.g. reject impossible dates like Feb 31)
    const [year, month, day] = appointmentDate.split("-").map(Number);
    const parsedDate = new Date(Date.UTC(year, month - 1, day));
    if (
      parsedDate.getUTCFullYear() !== year ||
      parsedDate.getUTCMonth() !== month - 1 ||
      parsedDate.getUTCDate() !== day
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid calendar date.",
      });
    }

    // 4. Reject Past Dates using Pakistan Time (Asia/Karachi)
    const dateCheck = await pool.query(
      `SELECT
        $1::date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS is_future_or_today,
        $1::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS is_today,
        TO_CHAR(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi', 'HH24:MI:SS') AS current_time_pkt,
        EXTRACT(DOW FROM $1::date)::integer AS day_of_week`,
      [appointmentDate]
    );

    if (!dateCheck.rows[0].is_future_or_today) {
      return res.status(400).json({
        success: false,
        message: "Please select today or a future date.",
      });
    }

    const { is_today, current_time_pkt, day_of_week } = dateCheck.rows[0];

    // 5. Find the Preferred Doctor
    const doctorResult = await pool.query(
      `SELECT
        d.id,
        u.name,
        d.specialization_id,
        s.name AS specialization,
        d.area_id,
        a.name AS area,
        a.latitude,
        a.longitude,
        d.is_verified,
        COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
      FROM doctors d
      JOIN users u ON d.user_id = u.id
      LEFT JOIN specializations s ON d.specialization_id = s.id
      LEFT JOIN areas a ON d.area_id = a.id
      WHERE d.id = $1`,
      [doctorId]
    );

    if (doctorResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Doctor not found.",
      });
    }

    const preferredDoctor = doctorResult.rows[0];

    if (!preferredDoctor.is_verified || preferredDoctor.verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(404).json({
        success: false,
        message: "Doctor is not verified.",
      });
    }

    if (!preferredDoctor.specialization_id) {
      return res.status(400).json({
        success: false,
        message: "Doctor does not have a specialization assigned.",
      });
    }

    if (preferredDoctor.latitude == null || preferredDoctor.longitude == null) {
      return res.status(400).json({
        success: false,
        message: "Doctor area coordinates are not configured.",
      });
    }

    // 6. Query Candidate Alternative Doctors with same specialization (excluding preferred doctor)
    // Haversine formula calculates area-centroid distance in kilometers
    const candidatesResult = await pool.query(
      `SELECT
        d.id,
        u.name,
        s.name AS specialization,
        a.name AS area,
        d.area_id,
        d.consultation_fee,
        d.profile_image,
        ROUND(
          (6371.0 * 2 * asin(
            sqrt(
              power(sin(radians((a.latitude - $2::numeric) / 2)), 2) +
              cos(radians($2::numeric)) * cos(radians(a.latitude)) *
              power(sin(radians((a.longitude - $3::numeric) / 2)), 2)
            )
          ))::numeric,
          1
        ) AS distance_km
      FROM doctors d
      JOIN users u ON d.user_id = u.id
      LEFT JOIN specializations s ON d.specialization_id = s.id
      LEFT JOIN areas a ON d.area_id = a.id
      WHERE d.id != $1
        AND d.specialization_id = $4
        AND d.is_verified = TRUE
        AND COALESCE(d.verification_status, 'approved') = 'approved'
        AND a.latitude IS NOT NULL
        AND a.longitude IS NOT NULL
      ORDER BY distance_km ASC, d.consultation_fee ASC, d.id ASC`,
      [
        preferredDoctor.id,
        preferredDoctor.latitude,
        preferredDoctor.longitude,
        preferredDoctor.specialization_id,
      ]
    );

    // 7. Check availability for each candidate on requested date
    const alternatives = [];

    for (const cand of candidatesResult.rows) {
      // Find active schedule for this day of the week
      const scheduleResult = await pool.query(
        `SELECT start_time, end_time, is_available
         FROM doctor_availability
         WHERE doctor_id = $1
           AND day_of_week = $2
           AND is_available = TRUE
         ORDER BY start_time ASC`,
        [cand.id, day_of_week]
      );

      if (scheduleResult.rows.length === 0) {
        // Not scheduled to work on this day of week
        continue;
      }

      // Generate all 30-minute slots across the doctor's schedule for this day
      const candidateSlots = [];
      for (const sched of scheduleResult.rows) {
        const [startH, startM] = sched.start_time.split(":").map(Number);
        const [endH, endM] = sched.end_time.split(":").map(Number);

        let currentMinutes = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;

        while (currentMinutes < endMinutes) {
          const hh = String(Math.floor(currentMinutes / 60)).padStart(2, "0");
          const mm = String(currentMinutes % 60).padStart(2, "0");
          candidateSlots.push(`${hh}:${mm}`);
          currentMinutes += 30;
        }
      }

      if (candidateSlots.length === 0) continue;

      // Query already booked slots on this date
      const bookedResult = await pool.query(
        `SELECT TO_CHAR(appointment_time, 'HH24:MI') AS appointment_time
         FROM appointments
         WHERE doctor_id = $1
           AND appointment_date = $2::date
           AND status IN ('pending', 'confirmed')`,
        [cand.id, appointmentDate]
      );

      const bookedSet = new Set(bookedResult.rows.map((r) => r.appointment_time));

      // Filter for genuinely free slots
      // If appointmentDate is today, slots at or before current Pakistan time cannot be booked
      const freeSlots = candidateSlots.filter((slot) => {
        if (bookedSet.has(slot)) return false;
        if (is_today && slot <= current_time_pkt.slice(0, 5)) return false;
        return true;
      });

      // Requirement 9: Only recommend doctors with at least one genuinely free 30-minute slot
      if (freeSlots.length === 0) {
        continue;
      }

      const isSameArea = Number(cand.area_id) === Number(preferredDoctor.area_id);
      const distNum = isSameArea ? 0 : Number(cand.distance_km);

      alternatives.push({
        id: cand.id,
        name: cand.name,
        specialization: cand.specialization,
        area: cand.area,
        consultation_fee: cand.consultation_fee,
        profile_image: cand.profile_image,
        distance_km: distNum,
        distance_display: isSameArea ? "Same Area" : `${cand.distance_km} km`,
        is_same_area: isSameArea,
        availability: {
          date: appointmentDate,
          day_of_week,
          start_time: scheduleResult.rows[0].start_time.slice(0, 5),
          end_time: scheduleResult.rows[scheduleResult.rows.length - 1].end_time.slice(0, 5),
          total_slots: candidateSlots.length,
          booked_slots_count: bookedSet.size,
          free_slots_count: freeSlots.length,
          next_available_slot: freeSlots[0],
          available_slots: freeSlots,
        },
      });
    }

    // Sort by: available doctors (all filtered are available), then distance ascending, then consultation fee ascending
    alternatives.sort((a, b) => {
      if (a.distance_km !== b.distance_km) {
        return a.distance_km - b.distance_km;
      }
      return Number(a.consultation_fee) - Number(b.consultation_fee);
    });

    // Requirement 12: Return a clear message when no matching alternative is available
    const message =
      alternatives.length > 0
        ? `Found ${alternatives.length} nearby alternative doctor${alternatives.length > 1 ? "s" : ""
        } with available slots.`
        : "No alternative doctors found with available slots for the selected date and specialization.";

    return res.json({
      success: true,
      message,
      preferred_doctor: {
        id: preferredDoctor.id,
        name: preferredDoctor.name,
        specialization: preferredDoctor.specialization,
        area: preferredDoctor.area,
      },
      date: appointmentDate,
      count: alternatives.length,
      alternatives,
    });
  } catch (error) {
    console.error("Alternative doctors error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Failed to find alternative doctors.",
    });
  }
});

/* =========================
   IMAGE UPLOAD HELPERS & ADMIN UPLOAD
========================= */

function guardCloudinaryConfigured(req, res, next) {
  if (isProduction && !hasCloudinary) {
    return res.status(503).json({
      success: false,
      message:
        "Image uploads are temporarily disabled in this production deployment.",
    });
  }
  next();
}

async function handleSingleImageUpload(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Please select an image.",
      });
    }

    let imageUrl;

    if (hasCloudinary) {
      // Production / Cloudinary mode: stream in-memory buffer directly to Cloudinary CDN
      const uploadResult = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: "doctor-markaz/doctors",
            resource_type: "image",
            transformation: [
              { width: 500, height: 500, crop: "limit", quality: "auto", fetch_format: "auto" },
            ],
          },
          (error, result) => {
            if (error) return reject(error);
            resolve(result);
          }
        );
        stream.end(req.file.buffer);
      });

      imageUrl = uploadResult.secure_url;
    } else {
      // Development mode: local disk storage URL
      imageUrl = `/uploads/${req.file.filename}`;
    }

    return res.json({
      success: true,
      message: "Image uploaded successfully.",
      imageUrl,
    });
  } catch (error) {
    return sendServerError(res, "Image upload failed.", error);
  }
}

app.post(
  "/api/admin/upload-image",
  authenticateToken,
  authenticateAdmin,
  guardCloudinaryConfigured,
  upload.single("image"),
  handleSingleImageUpload
);

/* ==========================================================================
   TASK 5: LIVE DOCTOR AVAILABILITY & CLINIC QUEUE SYSTEM
   ========================================================================== */

/* 1. Patient Self Check-In */
app.patch("/api/appointments/:id/check-in", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "patient") {
      return res.status(403).json({ success: false, message: "Only patients can check in." });
    }
    const appointmentId = Number(req.params.id);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }

    const patientRes = await pool.query(
      `SELECT id FROM patients WHERE user_id = $1`,
      [req.user.id]
    );
    if (patientRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Patient profile not found." });
    }
    const patientId = patientRes.rows[0].id;

    // Check appointment belongs to this patient and check if date is today
    const apptRes = await pool.query(
      `SELECT id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number,
              (appointment_date = CURRENT_DATE) AS is_today
       FROM appointments
       WHERE id = $1 AND patient_id = $2`,
      [appointmentId, patientId]
    );

    if (apptRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Appointment not found." });
    }

    const appt = apptRes.rows[0];

    if (!appt.is_today) {
      return res.status(400).json({
        success: false,
        message: "You can only check in on the day of your appointment.",
      });
    }

    if (appt.status === "cancelled" || appt.queue_status === "cancelled") {
      return res.status(400).json({ success: false, message: "Cannot check in for a cancelled appointment." });
    }
    if (appt.status === "completed" || appt.queue_status === "completed") {
      return res.status(400).json({ success: false, message: "Appointment is already completed." });
    }
    if (appt.queue_status === "skipped") {
      return res.status(400).json({
        success: false,
        message:
          "Your appointment was marked as skipped (no-show). Please speak with clinic staff to be checked in.",
      });
    }
    if (appt.queue_status === "waiting") {
      return res.json({
        success: true,
        message: "You are already checked in and waiting in the queue.",
        appointment: appt,
      });
    }

    const updateRes = await pool.query(
      `UPDATE appointments
       SET queue_status = 'waiting',
           check_in_time = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number, check_in_time`,
      [appointmentId]
    );

    return res.json({
      success: true,
      message: "Check-in successful! You have joined the clinic queue.",
      appointment: updateRes.rows[0],
    });
  } catch (error) {
    console.error("Patient check-in error:", error);
    return res.status(500).json({ success: false, message: "Failed to check in." });
  }
});

/* 2. Public Live Queue & Next Available Slot */
app.get("/api/doctors/:id/live-queue", async (req, res) => {
  try {
    const doctorId = Number(req.params.id);
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }

    // Verify verified doctor
    const docRes = await pool.query(
      `SELECT id FROM doctors WHERE id = $1 AND is_verified = TRUE AND COALESCE(verification_status, 'approved') = 'approved'`,
      [doctorId]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor not found or unverified." });
    }

    // Today's date and DOW
    const dateQuery = await pool.query(
      `SELECT CURRENT_DATE AS today, EXTRACT(DOW FROM CURRENT_DATE)::integer AS dow`
    );
    const today = dateQuery.rows[0].today;
    const dow = dateQuery.rows[0].dow;

    // Doctor availability today
    const availToday = await pool.query(
      `SELECT start_time, end_time, is_available
       FROM doctor_availability
       WHERE doctor_id = $1 AND day_of_week = $2 AND is_available = TRUE
       ORDER BY start_time ASC
       LIMIT 1`,
      [doctorId, dow]
    );
    const todaySchedule = availToday.rows[0] || null;

    // Daily queue record
    const queueRes = await pool.query(
      `SELECT is_clinic_open, current_serving_token, started_at, ended_at
       FROM doctor_daily_queues
       WHERE doctor_id = $1 AND queue_date = $2`,
      [doctorId, today]
    );
    const isClinicOpen = queueRes.rows[0]?.is_clinic_open || false;
    const currentServingToken = queueRes.rows[0]?.current_serving_token || null;

    // Checked-in waiting patients
    const waitingRes = await pool.query(
      `SELECT COUNT(*)::integer AS count
       FROM appointments
       WHERE doctor_id = $1
         AND appointment_date = $2
         AND status IN ('pending', 'confirmed')
         AND queue_status = 'waiting'
         AND check_in_time IS NOT NULL`,
      [doctorId, today]
    );
    const waitingCount = waitingRes.rows[0]?.count || 0;

    // Total booked today
    const totalBookedRes = await pool.query(
      `SELECT COUNT(*)::integer AS count
       FROM appointments
       WHERE doctor_id = $1
         AND appointment_date = $2
         AND status IN ('pending', 'confirmed')`,
      [doctorId, today]
    );
    const totalBooked = totalBookedRes.rows[0]?.count || 0;

    // Total completed today
    const completedRes = await pool.query(
      `SELECT COUNT(*)::integer AS count
       FROM appointments
       WHERE doctor_id = $1
         AND appointment_date = $2
         AND queue_status = 'completed'`,
      [doctorId, today]
    );
    const totalCompleted = completedRes.rows[0]?.count || 0;

    // Next Available Slot across upcoming 7 days
    const allAvail = await pool.query(
      `SELECT day_of_week, start_time, end_time
       FROM doctor_availability
       WHERE doctor_id = $1 AND is_available = TRUE
       ORDER BY day_of_week ASC, start_time ASC`,
      [doctorId]
    );

    let nextAvailableSlot = null;
    if (allAvail.rows.length > 0) {
      for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
        const targetDateRes = await pool.query(
          `SELECT (CURRENT_DATE + $1::integer) AS check_date,
                  EXTRACT(DOW FROM (CURRENT_DATE + $1::integer))::integer AS check_dow,
                  CURRENT_TIME AS now_time`,
          [dayOffset]
        );
        const { check_date, check_dow, now_time } = targetDateRes.rows[0];
        const dayAvail = allAvail.rows.find((a) => a.day_of_week === check_dow);

        if (!dayAvail) continue;

        const [startH, startM] = dayAvail.start_time.split(":").map(Number);
        const [endH, endM] = dayAvail.end_time.split(":").map(Number);
        let currM = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;

        const bookedSlotsRes = await pool.query(
          `SELECT TO_CHAR(appointment_time, 'HH24:MI') AS slot
           FROM appointments
           WHERE doctor_id = $1
             AND appointment_date = $2::date
             AND status IN ('pending', 'confirmed')`,
          [doctorId, check_date]
        );
        const bookedSet = new Set(bookedSlotsRes.rows.map((r) => r.slot));

        while (currM < endMinutes) {
          const h = Math.floor(currM / 60);
          const m = currM % 60;
          const slotStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

          let isPast = false;
          if (dayOffset === 0) {
            const [nowH, nowM] = now_time.split(":").map(Number);
            if (currM <= nowH * 60 + nowM) {
              isPast = true;
            }
          }

          if (!isPast && !bookedSet.has(slotStr)) {
            const formattedDate = new Date(check_date).toISOString().split("T")[0];
            nextAvailableSlot = {
              date: formattedDate,
              time: slotStr,
              day_of_week: check_dow,
            };
            break;
          }
          currM += 30;
        }

        if (nextAvailableSlot) break;
      }
    }

    return res.json({
      success: true,
      doctor_id: doctorId,
      date: new Date(today).toISOString().split("T")[0],
      is_clinic_open: isClinicOpen,
      current_serving_token: currentServingToken,
      waiting_count: waitingCount,
      total_booked: totalBooked,
      total_completed: totalCompleted,
      today_schedule: todaySchedule,
      next_available_slot: nextAvailableSlot,
    });
  } catch (error) {
    console.error("Live queue public error:", error);
    return res.status(500).json({ success: false, message: "Failed to get live queue data." });
  }
});

/* 3. Doctor Dashboard: Get Today's Queue */
app.get("/api/doctor/queue/today", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await pool.query(
      `SELECT id FROM doctors WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    const doctorId = docRes.rows[0].id;

    // Get today's queue session
    let queueSessionRes = await pool.query(
      `SELECT id, doctor_id, queue_date, is_clinic_open, current_serving_token, current_appointment_id, started_at, ended_at
       FROM doctor_daily_queues
       WHERE doctor_id = $1 AND queue_date = CURRENT_DATE`,
      [doctorId]
    );

    let queueSession = queueSessionRes.rows[0] || {
      doctor_id: doctorId,
      queue_date: new Date().toISOString().split("T")[0],
      is_clinic_open: false,
      current_serving_token: null,
      current_appointment_id: null,
      started_at: null,
      ended_at: null,
    };

    // Get today's appointments with patient names & phones
    const apptsRes = await pool.query(
      `SELECT
         appointments.id,
         appointments.patient_id,
         COALESCE(users.name, appointments.guest_name) AS patient_name,
         COALESCE(users.phone, appointments.guest_phone) AS patient_phone,
         appointments.appointment_date,
         appointments.appointment_time,
         appointments.status,
         appointments.queue_status,
         appointments.token_number,
         appointments.check_in_time,
         appointments.reason,
         COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
         COALESCE(appointments.video_call_status, 'not_started') AS video_call_status
       FROM appointments
       LEFT JOIN patients ON appointments.patient_id = patients.id
       LEFT JOIN users ON patients.user_id = users.id
       WHERE appointments.doctor_id = $1
         AND appointments.appointment_date = CURRENT_DATE
       ORDER BY appointments.appointment_time ASC, appointments.token_number ASC`,
      [doctorId]
    );

    // Get current serving patient details if active
    let currentServing = null;
    if (queueSession.current_appointment_id) {
      currentServing = apptsRes.rows.find((a) => a.id === queueSession.current_appointment_id) || null;
    }

    return res.json({
      success: true,
      queue_session: queueSession,
      current_serving: currentServing,
      appointments: apptsRes.rows,
    });
  } catch (error) {
    console.error("Doctor today queue error:", error);
    return res.status(500).json({ success: false, message: "Failed to get today queue." });
  }
});

/* 4. Doctor Dashboard: Start Clinic Session */
app.post("/api/doctor/queue/start", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await pool.query(
      `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
       FROM doctors
       WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    if (!docRes.rows[0].is_verified || docRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        message: "Only PMDC-verified doctors can start clinic queue sessions.",
      });
    }
    const doctorId = docRes.rows[0].id;

    const sessionRes = await pool.query(
      `INSERT INTO doctor_daily_queues (doctor_id, queue_date, is_clinic_open, started_at, updated_at)
       VALUES ($1, CURRENT_DATE, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (doctor_id, queue_date)
       DO UPDATE SET is_clinic_open = TRUE,
                     started_at = COALESCE(doctor_daily_queues.started_at, CURRENT_TIMESTAMP),
                     ended_at = NULL,
                     updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [doctorId]
    );

    return res.json({
      success: true,
      message: "Clinic session started successfully.",
      queue_session: sessionRes.rows[0],
    });
  } catch (error) {
    console.error("Doctor start queue error:", error);
    return res.status(500).json({ success: false, message: "Failed to start clinic session." });
  }
});

/* 5. Doctor Dashboard: End Clinic Session */
app.post("/api/doctor/queue/end", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await pool.query(
      `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
       FROM doctors
       WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    if (!docRes.rows[0].is_verified || docRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        message: "Only PMDC-verified doctors can start clinic queue sessions.",
      });
    }
    const doctorId = docRes.rows[0].id;

    // FIX 4: Reject session termination if a consultation is currently in progress
    const activeConsultation = await pool.query(
      `SELECT id, token_number
       FROM appointments
       WHERE doctor_id = $1
         AND appointment_date = CURRENT_DATE
         AND queue_status = 'in_consultation'
       LIMIT 1`,
      [doctorId]
    );

    if (activeConsultation.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: `Cannot end clinic session while a consultation is in progress (Token #${activeConsultation.rows[0].token_number}). Please complete or skip this patient first.`,
      });
    }

    const sessionRes = await pool.query(
      `UPDATE doctor_daily_queues
       SET is_clinic_open = FALSE,
           current_appointment_id = NULL,
           ended_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE doctor_id = $1 AND queue_date = CURRENT_DATE
       RETURNING *`,
      [doctorId]
    );

    return res.json({
      success: true,
      message: "Clinic session ended.",
      queue_session: sessionRes.rows[0] || null,
    });
  } catch (error) {
    console.error("Doctor end queue error:", error);
    return res.status(500).json({ success: false, message: "Failed to end clinic session." });
  }
});

/* 6. Doctor Dashboard: Call Next Patient */
app.patch("/api/doctor/queue/call-next", authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await client.query(`SELECT id FROM doctors WHERE user_id = $1`, [req.user.id]);
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    const doctorId = docRes.rows[0].id;

    await client.query("BEGIN");

    // Check clinic session is active
    const sessionRes = await client.query(
      `SELECT * FROM doctor_daily_queues
       WHERE doctor_id = $1 AND queue_date = CURRENT_DATE
       FOR UPDATE`,
      [doctorId]
    );

    if (sessionRes.rows.length === 0 || !sessionRes.rows[0].is_clinic_open) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Please start the clinic session before calling patients.",
      });
    }

    // FIX 2: Validate whether a consultation is currently active
    const activeConsultation = await client.query(
      `SELECT appointments.id, appointments.token_number, appointments.appointment_time,
              COALESCE(users.name, appointments.guest_name) AS patient_name
       FROM appointments
       LEFT JOIN patients ON appointments.patient_id = patients.id
       LEFT JOIN users ON patients.user_id = users.id
       WHERE appointments.doctor_id = $1 AND appointments.appointment_date = CURRENT_DATE AND appointments.queue_status = 'in_consultation'
       LIMIT 1`,
      [doctorId]
    );

    if (activeConsultation.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: `A consultation is already in progress for Token #${activeConsultation.rows[0].token_number} (${activeConsultation.rows[0].patient_name}). Please complete or skip this patient before calling the next patient.`,
        current_serving: activeConsultation.rows[0],
      });
    }

    // Find the next checked-in waiting patient ordered by scheduled appointment time and token
    const nextApptRes = await client.query(
      `SELECT
         appointments.id,
         appointments.patient_id,
         COALESCE(users.name, appointments.guest_name) AS patient_name,
         COALESCE(users.phone, appointments.guest_phone) AS patient_phone,
         appointments.appointment_date,
         appointments.appointment_time,
         appointments.status,
         appointments.queue_status,
         appointments.token_number,
         appointments.check_in_time,
         appointments.reason,
         COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
         COALESCE(appointments.video_call_status, 'not_started') AS video_call_status
       FROM appointments
       LEFT JOIN patients ON appointments.patient_id = patients.id
       LEFT JOIN users ON patients.user_id = users.id
       WHERE appointments.doctor_id = $1
         AND appointments.appointment_date = CURRENT_DATE
         AND appointments.status IN ('pending', 'confirmed')
         AND appointments.queue_status = 'waiting'
         AND appointments.check_in_time IS NOT NULL
       ORDER BY appointments.appointment_time ASC, appointments.token_number ASC
       LIMIT 1
       FOR UPDATE OF appointments`,
      [doctorId]
    );

    if (nextApptRes.rows.length === 0) {
      // No more waiting patients
      await client.query(
        `UPDATE doctor_daily_queues
         SET current_appointment_id = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE doctor_id = $1 AND queue_date = CURRENT_DATE`,
        [doctorId]
      );
      await client.query("COMMIT");

      return res.json({
        success: true,
        message: "No more checked-in patients waiting in queue.",
        current_serving: null,
      });
    }

    const nextPatient = nextApptRes.rows[0];

    // Set next patient to 'in_consultation'
    await client.query(
      `UPDATE appointments
       SET queue_status = 'in_consultation',
           status = 'confirmed'
       WHERE id = $1`,
      [nextPatient.id]
    );

    // Update queue session
    const updatedSessionRes = await client.query(
      `UPDATE doctor_daily_queues
       SET current_serving_token = $1,
           current_appointment_id = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE doctor_id = $3 AND queue_date = CURRENT_DATE
       RETURNING *`,
      [nextPatient.token_number, nextPatient.id, doctorId]
    );

    await client.query("COMMIT");

    nextPatient.queue_status = "in_consultation";
    nextPatient.status = "confirmed";

    return res.json({
      success: true,
      message: `Now serving Token #${nextPatient.token_number} (${nextPatient.patient_name})`,
      current_serving: nextPatient,
      queue_session: updatedSessionRes.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { });
    console.error("Call next patient error:", error);
    return res.status(500).json({ success: false, message: "Failed to call next patient." });
  } finally {
    client.release();
  }
});

/* 7. Doctor Dashboard: Mark Consultation Completed */
app.patch("/api/doctor/queue/complete-current", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await pool.query(
      `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
       FROM doctors
       WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    if (!docRes.rows[0].is_verified || docRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        message: "Only PMDC-verified doctors can start clinic queue sessions.",
      });
    }
    const doctorId = docRes.rows[0].id;

    // Complete in_consultation appointment
    const updateAppt = await pool.query(
      `UPDATE appointments
       SET queue_status = 'completed', status = 'completed'
       WHERE doctor_id = $1 AND appointment_date = CURRENT_DATE AND queue_status = 'in_consultation'
       RETURNING id, token_number`,
      [doctorId]
    );

    await pool.query(
      `UPDATE doctor_daily_queues
       SET current_appointment_id = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE doctor_id = $1 AND queue_date = CURRENT_DATE`,
      [doctorId]
    );

    return res.json({
      success: true,
      message: "Consultation marked as completed.",
      completed_appointment: updateAppt.rows[0] || null,
    });
  } catch (error) {
    console.error("Complete current consultation error:", error);
    return res.status(500).json({ success: false, message: "Failed to complete consultation." });
  }
});

/* 8. Doctor Dashboard: Skip Current Patient (No-Show) */
app.patch("/api/doctor/queue/skip-current", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const docRes = await pool.query(
      `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
       FROM doctors
       WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    if (!docRes.rows[0].is_verified || docRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        message: "Only PMDC-verified doctors can start clinic queue sessions.",
      });
    }
    const doctorId = docRes.rows[0].id;

    const updateAppt = await pool.query(
      `UPDATE appointments
       SET queue_status = 'skipped'
       WHERE doctor_id = $1 AND appointment_date = CURRENT_DATE AND queue_status = 'in_consultation'
       RETURNING id, token_number`,
      [doctorId]
    );

    await pool.query(
      `UPDATE doctor_daily_queues
       SET current_appointment_id = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE doctor_id = $1 AND queue_date = CURRENT_DATE`,
      [doctorId]
    );

    return res.json({
      success: true,
      message: "Patient marked as skipped (no-show).",
      skipped_appointment: updateAppt.rows[0] || null,
    });
  } catch (error) {
    console.error("Skip current patient error:", error);
    return res.status(500).json({ success: false, message: "Failed to skip patient." });
  }
});

/* 9. Doctor/Staff Manual Check-in for Arrived Patient */
app.patch("/api/doctor/appointments/:id/check-in", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "doctor") {
      return res.status(403).json({ success: false, message: "Doctor access required." });
    }

    const appointmentId = Number(req.params.id);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }

    const docRes = await pool.query(
      `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
       FROM doctors
       WHERE user_id = $1`,
      [req.user.id]
    );
    if (docRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Doctor profile not found." });
    }
    if (!docRes.rows[0].is_verified || docRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        message: "Only PMDC-verified doctors can start clinic queue sessions.",
      });
    }
    const doctorId = docRes.rows[0].id;

    const result = await pool.query(
      `UPDATE appointments
       SET queue_status = 'waiting',
           check_in_time = CURRENT_TIMESTAMP
       WHERE id = $1
         AND doctor_id = $2
         AND appointment_date = CURRENT_DATE
         AND status IN ('pending', 'confirmed')
       RETURNING id, doctor_id, token_number, queue_status, check_in_time`,
      [appointmentId, doctorId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Active appointment for today not found for this doctor.",
      });
    }

    return res.json({
      success: true,
      message: `Patient with Token #${result.rows[0].token_number} checked in successfully.`,
      appointment: result.rows[0],
    });
  } catch (error) {
    console.error("Doctor manual check-in error:", error);
    return res.status(500).json({ success: false, message: "Failed to check in patient." });
  }
});

/* =========================
   RESCHEDULE APPOINTMENTS
   Reuses slot validation, availability, advisory locks & token generation
========================= */

async function handleAppointmentReschedule(req, res, actorRole) {
  const appointmentId = Number(req.params.id);
  const { appointment_date, appointment_time } = req.body || {};

  if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
    return res.status(400).json({ success: false, message: "Invalid appointment ID." });
  }

  if (!appointment_date || !appointment_time) {
    return res.status(400).json({
      success: false,
      message: "New appointment date and time are required.",
    });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    let ownerColumn = "";
    let ownerId = null;

    if (actorRole === "patient") {
      const pRes = await client.query(`SELECT id FROM patients WHERE user_id = $1`, [req.user.id]);
      if (pRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, message: "Patient profile not found." });
      }
      ownerColumn = "patient_id";
      ownerId = pRes.rows[0].id;
    } else if (actorRole === "doctor") {
      const dRes = await client.query(`SELECT id FROM doctors WHERE user_id = $1`, [req.user.id]);
      if (dRes.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, message: "Doctor profile not found." });
      }
      ownerColumn = "doctor_id";
      ownerId = dRes.rows[0].id;
    }

    const apptRes = await client.query(
      `SELECT
         id,
         patient_id,
         doctor_id,
         TO_CHAR(appointment_date, 'YYYY-MM-DD') AS old_date,
         TO_CHAR(appointment_time, 'HH24:MI') AS old_time,
         status,
         queue_status,
         token_number
       FROM appointments
       WHERE id = $1 AND ${ownerColumn} = $2
       FOR UPDATE`,
      [appointmentId, ownerId]
    );

    if (apptRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Appointment not found or access denied.",
      });
    }

    const currentAppt = apptRes.rows[0];
    if (!["pending", "confirmed"].includes(currentAppt.status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Only pending or confirmed appointments can be rescheduled.",
      });
    }

    if (["in_consultation", "completed"].includes(currentAppt.queue_status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Cannot reschedule an appointment that is already in consultation or completed.",
      });
    }

    const normNewTime = String(appointment_time).slice(0, 5);
    if (currentAppt.old_date === appointment_date && currentAppt.old_time === normNewTime) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Appointment is already scheduled for this date and time.",
      });
    }

    const slotReservation = await validateAndReserveSlot(client, {
      doctorId: currentAppt.doctor_id,
      appointmentDate: appointment_date,
      appointmentTime: appointment_time,
      excludeAppointmentId: currentAppt.id,
      requireFutureTimePkt: true,
    });

    if (!slotReservation.ok) {
      await client.query("ROLLBACK");
      return res.status(slotReservation.status).json({
        success: false,
        message: slotReservation.message,
      });
    }

    const updateRes = await client.query(
      `UPDATE appointments
       SET appointment_date = $1::date,
           appointment_time = $2::time,
           token_number = $3,
           queue_status = 'booked',
           check_in_time = NULL
       WHERE id = $4
       RETURNING id, patient_id, doctor_id,
                 TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
                 appointment_time,
                 (appointment_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_today,
                 status, reason, token_number, queue_status, created_at`,
      [appointment_date, appointment_time, slotReservation.assignedToken, currentAppt.id]
    );

    await client.query(
      `UPDATE doctor_daily_queues
       SET current_appointment_id = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE doctor_id = $1 AND current_appointment_id = $2`,
      [currentAppt.doctor_id, currentAppt.id]
    );

    await client.query("COMMIT");

    try {
      await notifyOnReschedule(pool, {
        appointmentId: currentAppt.id,
        actorRole,
        oldDate: currentAppt.old_date,
        oldTime: currentAppt.old_time,
        newDate: appointment_date,
        newTime: appointment_time,
        newToken: slotReservation.assignedToken,
      });
    } catch (notifError) {
      console.error("Reschedule notification error:", notifError.message);
    }

    return res.json({
      success: true,
      message: "Appointment rescheduled successfully.",
      appointment: updateRes.rows[0],
    });
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }
    return sendServerError(res, "Failed to reschedule appointment.", error);
  } finally {
    if (client) {
      client.release();
    }
  }
}

app.patch("/api/appointments/:id/reschedule", authenticateToken, async (req, res) => {
  if (req.user.role !== "patient") {
    return res.status(403).json({ success: false, message: "Only patients can reschedule here." });
  }
  return handleAppointmentReschedule(req, res, "patient");
});

app.patch("/api/doctor/appointments/:id/reschedule", authenticateToken, async (req, res) => {
  if (req.user.role !== "doctor") {
    return res.status(403).json({ success: false, message: "Doctor access required." });
  }
  return handleAppointmentReschedule(req, res, "doctor");
});

/* =========================
   NOTIFICATIONS (ROLE-SCOPED)
========================= */

function ensurePatientOrDoctor(req, res, next) {
  if (!["patient", "doctor"].includes(req.user?.role)) {
    return res.status(403).json({
      success: false,
      message: "Notifications are available for patient and doctor accounts only.",
    });
  }
  next();
}

app.get("/api/notifications", authenticateToken, ensurePatientOrDoctor, async (req, res) => {
  try {
    if (req.user.role === "patient") {
      try {
        await generateDueAppointmentReminders(pool, { userId: req.user.id });
      } catch (reminderError) {
        console.error("Reminder sync error:", reminderError.message);
      }
    }

    const unreadOnly = req.query.unread_only === "true";
    const parsedLimit = Number(req.query.limit);
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 50;

    const listResult = await pool.query(
      `SELECT
         n.id,
         n.user_id,
         n.type,
         n.title,
         n.message,
         n.appointment_id,
         n.is_read,
         (n.created_at AT TIME ZONE 'UTC') AS created_at
       FROM public.notifications n
       JOIN public.users u ON n.user_id = u.id
       WHERE n.user_id = $1
         AND u.role = $2
         AND ($3::boolean = FALSE OR n.is_read = FALSE)
       ORDER BY n.created_at DESC, n.id DESC
       LIMIT $4`,
      [req.user.id, req.user.role, unreadOnly, limit]
    );

    const unreadRes = await pool.query(
      `SELECT COUNT(*)::integer AS unread_count
       FROM public.notifications n
       JOIN public.users u ON n.user_id = u.id
       WHERE n.user_id = $1
         AND u.role = $2
         AND n.is_read = FALSE`,
      [req.user.id, req.user.role]
    );

    return res.json({
      success: true,
      unread_count: unreadRes.rows[0]?.unread_count || 0,
      notifications: listResult.rows,
    });
  } catch (error) {
    return sendServerError(res, "Failed to load notifications.", error);
  }
});

app.patch("/api/notifications/read-all", authenticateToken, ensurePatientOrDoctor, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE public.notifications n
       SET is_read = TRUE
       FROM public.users u
       WHERE n.user_id = u.id
         AND n.user_id = $1
         AND u.role = $2
         AND n.is_read = FALSE
       RETURNING n.id`,
      [req.user.id, req.user.role]
    );

    return res.json({
      success: true,
      updated_count: result.rows.length,
      unread_count: 0,
    });
  } catch (error) {
    return sendServerError(res, "Failed to mark all notifications as read.", error);
  }
});

app.patch("/api/notifications/:id/read", authenticateToken, ensurePatientOrDoctor, async (req, res) => {
  try {
    const notificationId = Number(req.params.id);
    if (!Number.isInteger(notificationId) || notificationId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid notification ID." });
    }

    const result = await pool.query(
      `UPDATE public.notifications n
       SET is_read = TRUE
       FROM public.users u
       WHERE n.user_id = u.id
         AND n.id = $1
         AND n.user_id = $2
         AND u.role = $3
       RETURNING n.id, n.user_id, n.type, n.title, n.message, n.appointment_id, n.is_read,
                 (n.created_at AT TIME ZONE 'UTC') AS created_at`,
      [notificationId, req.user.id, req.user.role]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Notification not found or access denied.",
      });
    }

    const unreadRes = await pool.query(
      `SELECT COUNT(*)::integer AS unread_count
       FROM public.notifications n
       JOIN public.users u ON n.user_id = u.id
       WHERE n.user_id = $1
         AND u.role = $2
         AND n.is_read = FALSE`,
      [req.user.id, req.user.role]
    );

    return res.json({
      success: true,
      notification: result.rows[0],
      unread_count: unreadRes.rows[0]?.unread_count || 0,
    });
  } catch (error) {
    return sendServerError(res, "Failed to mark notification as read.", error);
  }
});

/* =========================
   SCHEDULED APPOINTMENT REMINDERS (VERCEL CRON COMPATIBLE)
========================= */

function verifyCronSecret(req, res) {
  const expectedSecret = process.env.CRON_SECRET ? process.env.CRON_SECRET.trim() : "";
  if (!expectedSecret) {
    res.status(503).json({
      success: false,
      message: "CRON_SECRET is not configured on the server.",
    });
    return false;
  }

  const authHeader = req.headers.authorization || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const headerSecret = typeof req.headers["x-cron-secret"] === "string" ? req.headers["x-cron-secret"].trim() : "";
  const providedSecret = bearerToken || headerSecret;

  const providedBuf = Buffer.from(providedSecret, "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const authorized =
    providedBuf.length > 0 &&
    providedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(providedBuf, expectedBuf);

  if (!authorized) {
    res.status(401).json({
      success: false,
      message: "Unauthorized cron request.",
    });
    return false;
  }

  return true;
}

async function handleAppointmentRemindersCron(req, res) {
  if (!verifyCronSecret(req, res)) return;

  try {
    const createdReminders = await generateDueAppointmentReminders(pool);
    return res.json({
      success: true,
      timezone: "Asia/Karachi",
      reminders_created: createdReminders.length,
      reminders: createdReminders,
    });
  } catch (error) {
    return sendServerError(res, "Failed to run appointment reminder job.", error);
  }
}

app.get("/api/cron/appointment-reminders", handleAppointmentRemindersCron);
app.post("/api/cron/appointment-reminders", handleAppointmentRemindersCron);

/* =========================
   PATIENT PROFILE MANAGEMENT
========================= */

function ensurePatientRole(req, res, next) {
  if (req.user?.role !== "patient") {
    return res.status(403).json({
      success: false,
      message: "Patient access required.",
    });
  }
  next();
}

app.get("/api/patient/profile", authenticateToken, ensurePatientRole, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT
         u.id,
         u.name,
         u.email,
         u.phone,
         u.role,
         u.created_at,
         TO_CHAR(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
         p.gender,
         p.address
       FROM public.users u
       LEFT JOIN public.patients p ON p.user_id = u.id
       WHERE u.id = $1 AND u.role = 'patient'
       LIMIT 1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Patient profile not found.",
      });
    }

    return res.json({
      success: true,
      profile: result.rows[0],
    });
  } catch (error) {
    return sendServerError(res, "Failed to load patient profile.", error);
  }
});

app.put("/api/patient/profile", authenticateToken, ensurePatientRole, async (req, res) => {
  const validated = validatePatientProfileInput(req.body || {});
  if (!validated.ok) {
    return res.status(400).json({
      success: false,
      message: validated.message,
    });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const currentRes = await client.query(
      `SELECT id
       FROM public.users
       WHERE id = $1 AND role = 'patient'
       FOR UPDATE`,
      [req.user.id]
    );

    if (currentRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Patient profile not found.",
      });
    }

    const dupPhone = await client.query(
      `SELECT id FROM public.users WHERE phone = ANY($1::text[]) AND id <> $2 LIMIT 1`,
      [validated.phoneCandidates, req.user.id]
    );
    if (dupPhone.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "This phone number is already registered to another account.",
      });
    }

    if (validated.email !== null) {
      const dupEmail = await client.query(
        `SELECT id FROM public.users WHERE email IS NOT NULL AND LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1`,
        [validated.email, req.user.id]
      );
      if (dupEmail.rows.length > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          success: false,
          message: "This email address is already registered to another account.",
        });
      }
    }

    const updateRes = await client.query(
      `UPDATE public.users
       SET name = $1,
           email = $2,
           phone = $3
       WHERE id = $4 AND role = 'patient'
       RETURNING id, name, email, phone, role, created_at`,
      [validated.name, validated.email, validated.phone, req.user.id]
    );

    const existingPatientRes = await client.query(
      `SELECT id,
              TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
              gender,
              address
       FROM public.patients
       WHERE user_id = $1
       FOR UPDATE`,
      [req.user.id]
    );

    const existingPatient = existingPatientRes.rows[0] || null;
    const nextDateOfBirth = validated.hasDateOfBirth
      ? validated.date_of_birth
      : (existingPatient ? existingPatient.date_of_birth : null);
    const nextGender = validated.hasGender
      ? validated.gender
      : (existingPatient ? existingPatient.gender : null);
    const nextAddress = validated.hasAddress
      ? validated.address
      : (existingPatient ? existingPatient.address : null);

    let patientFieldsRes;
    if (existingPatient) {
      patientFieldsRes = await client.query(
        `UPDATE public.patients
         SET date_of_birth = $1,
             gender = $2,
             address = $3
         WHERE user_id = $4
         RETURNING TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
                   gender,
                   address`,
        [nextDateOfBirth, nextGender, nextAddress, req.user.id]
      );
    } else {
      patientFieldsRes = await client.query(
        `INSERT INTO public.patients (user_id, date_of_birth, gender, address)
         VALUES ($1, $2, $3, $4)
         RETURNING TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
                   gender,
                   address`,
        [req.user.id, nextDateOfBirth, nextGender, nextAddress]
      );
    }

    await client.query("COMMIT");

    const updatedUser = updateRes.rows[0];
    const updatedPatientFields = patientFieldsRes.rows[0] || {
      date_of_birth: null,
      gender: null,
      address: null,
    };
    const token = jwt.sign(
      {
        id: updatedUser.id,
        name: updatedUser.name,
        phone: updatedUser.phone,
        role: updatedUser.role,
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    return res.json({
      success: true,
      message: "Profile updated successfully.",
      user: updatedUser,
      profile: {
        ...updatedUser,
        ...updatedPatientFields,
      },
      token,
    });
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    if (error && error.code === "23505") {
      const detail = String(error.constraint || error.detail || "").toLowerCase();
      return res.status(409).json({
        success: false,
        message: detail.includes("email")
          ? "This email address is already registered to another account."
          : "This phone number is already registered to another account.",
      });
    }

    return sendServerError(res, "Failed to update patient profile.", error);
  } finally {
    if (client) {
      client.release();
    }
  }
});

async function changeUserPassword(req, res, { expectedRole, notFoundMessage }) {
  try {
    const { current_password, new_password } = req.body || {};

    if (typeof current_password !== "string" || current_password.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Current password is required.",
      });
    }

    if (typeof new_password !== "string" || new_password.length < 6 || new_password.length > 128) {
      return res.status(400).json({
        success: false,
        message: "New password must be between 6 and 128 characters.",
      });
    }

    if (new_password === current_password) {
      return res.status(400).json({
        success: false,
        message: "New password must be different from your current password.",
      });
    }

    const userRes = await pool.query(
      `SELECT id, password
       FROM public.users
       WHERE id = $1 AND role = $2
       LIMIT 1`,
      [req.user.id, expectedRole]
    );

    if (userRes.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: notFoundMessage,
      });
    }

    const passwordMatch = await bcrypt.compare(current_password, userRes.rows[0].password);
    if (!passwordMatch) {
      return res.status(400).json({
        success: false,
        message: "Current password is incorrect.",
      });
    }

    const hashedPassword = await bcrypt.hash(new_password, 10);
    await pool.query(
      `UPDATE public.users
       SET password = $1
       WHERE id = $2 AND role = $3`,
      [hashedPassword, req.user.id, expectedRole]
    );

    return res.json({
      success: true,
      message: "Password updated successfully.",
    });
  } catch (error) {
    return sendServerError(res, "Failed to change password.", error);
  }
}

app.patch("/api/patient/password", authenticateToken, ensurePatientRole, (req, res) =>
  changeUserPassword(req, res, {
    expectedRole: "patient",
    notFoundMessage: "Patient account not found.",
  })
);

/* =========================
   DOCTOR PROFILE MANAGEMENT
========================= */

function ensureDoctorRole(req, res, next) {
  if (req.user?.role !== "doctor") {
    return res.status(403).json({
      success: false,
      message: "Doctor access required.",
    });
  }
  next();
}

function validateDoctorProfileInput(body = {}) {
  const {
    name,
    specialization_id,
    area_id,
    qualification,
    experience,
    consultation_fee,
    clinic_name,
    address,
    bio,
    profile_image,
    supports_video,
  } = body;

  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    return { ok: false, message: "Full name must be between 2 and 100 characters." };
  }

  const parsedSpecId = Number(specialization_id);
  if (!Number.isInteger(parsedSpecId) || parsedSpecId <= 0) {
    return { ok: false, message: "Please select a valid specialization." };
  }

  const parsedAreaId = Number(area_id);
  if (!Number.isInteger(parsedAreaId) || parsedAreaId <= 0) {
    return { ok: false, message: "Please select a valid practice area." };
  }

  const cleanQualification = qualification ? String(qualification).trim() : null;
  if (cleanQualification && cleanQualification.length > 200) {
    return { ok: false, message: "Qualification must be 200 characters or fewer." };
  }

  const parsedExp =
    experience === undefined || experience === null || experience === ""
      ? 0
      : Number(experience);
  if (!Number.isInteger(parsedExp) || parsedExp < 0 || parsedExp > 80) {
    return { ok: false, message: "Experience must be a whole number between 0 and 80 years." };
  }

  const parsedFee =
    consultation_fee === undefined || consultation_fee === null || consultation_fee === ""
      ? 0
      : Number(consultation_fee);
  if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 1000000) {
    return { ok: false, message: "Consultation fee must be a valid non-negative amount." };
  }

  const cleanClinicName = clinic_name ? String(clinic_name).trim() : null;
  if (cleanClinicName && cleanClinicName.length > 200) {
    return { ok: false, message: "Clinic name must be 200 characters or fewer." };
  }

  const cleanAddress = address ? String(address).trim() : null;
  if (cleanAddress && cleanAddress.length > 1000) {
    return { ok: false, message: "Clinic address must be 1000 characters or fewer." };
  }

  const cleanBio = bio ? String(bio).trim() : null;
  if (cleanBio && cleanBio.length > 2000) {
    return { ok: false, message: "Professional bio must be 2000 characters or fewer." };
  }

  let cleanProfileImage = null;
  if (profile_image !== undefined && profile_image !== null && String(profile_image).trim() !== "") {
    const rawImg = String(profile_image).trim();
    const isSafeUrl =
      rawImg.startsWith("/uploads/") ||
      rawImg.startsWith("https://") ||
      rawImg.startsWith("http://");
    if (!isSafeUrl || rawImg.length > 1000) {
      return { ok: false, message: "Invalid profile image URL." };
    }
    cleanProfileImage = rawImg;
  }

  let parsedSupportsVideo = null;
  if (supports_video !== undefined) {
    if (typeof supports_video !== "boolean") {
      return { ok: false, message: "Video availability setting must be true or false." };
    }
    parsedSupportsVideo = supports_video;
  }

  return {
    ok: true,
    data: {
      name: name.trim(),
      specialization_id: parsedSpecId,
      area_id: parsedAreaId,
      qualification: cleanQualification,
      experience: parsedExp,
      consultation_fee: parsedFee,
      clinic_name: cleanClinicName,
      address: cleanAddress,
      bio: cleanBio,
      profile_image: cleanProfileImage,
      supports_video: parsedSupportsVideo,
    },
  };
}

async function fetchDoctorProfileByUserId(db, userId) {
  const res = await db.query(
    `SELECT
       d.id,
       d.user_id,
       u.name,
       u.email,
       u.phone,
       u.role,
       d.specialization_id,
       s.name AS specialization,
       d.area_id,
       a.name AS area,
       d.qualification,
       d.experience,
       d.consultation_fee,
       d.clinic_name,
       d.address,
       d.bio,
       d.profile_image,
       d.is_verified,
       d.pmdc_number,
       TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status,
       d.rejection_reason,
       d.correction_notes,
       COALESCE(d.supports_video, FALSE) AS supports_video,
       d.created_at
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.areas a ON d.area_id = a.id
     WHERE d.user_id = $1 AND u.role = 'doctor'
     LIMIT 1`,
    [userId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...row,
    supports_video: Boolean(row.supports_video),
    video_feature_enabled: isVideoFeatureEnabled(),
  };
}

app.get("/api/doctor/profile", authenticateToken, ensureDoctorRole, async (req, res) => {
  try {
    const profile = await fetchDoctorProfileByUserId(pool, req.user.id);
    if (!profile) {
      return res.status(404).json({
        success: false,
        message: "Doctor profile not found.",
      });
    }

    return res.json({
      success: true,
      profile,
    });
  } catch (error) {
    return sendServerError(res, "Failed to load doctor profile.", error);
  }
});

app.put("/api/doctor/profile", authenticateToken, ensureDoctorRole, async (req, res) => {
  const validated = validateDoctorProfileInput(req.body || {});
  if (!validated.ok) {
    return res.status(400).json({
      success: false,
      message: validated.message,
    });
  }

  const d = validated.data;
  let client;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const existingDocRes = await client.query(
      `SELECT doc.id, doc.user_id, doc.is_verified,
              COALESCE(doc.verification_status, CASE WHEN doc.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
       FROM public.doctors doc
       JOIN public.users u ON doc.user_id = u.id
       WHERE doc.user_id = $1 AND u.role = 'doctor'
       FOR UPDATE`,
      [req.user.id]
    );

    if (existingDocRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        success: false,
        message: "Doctor profile not found.",
      });
    }

    if (d.supports_video === true) {
      if (!isVideoFeatureEnabled()) {
        await client.query("ROLLBACK");
        return res.status(403).json({
          success: false,
          message: "Online Video Consultations are currently disabled on this deployment.",
        });
      }
      if (
        !existingDocRes.rows[0].is_verified ||
        existingDocRes.rows[0].verification_status !== VERIFICATION_STATUSES.APPROVED
      ) {
        await client.query("ROLLBACK");
        return res.status(403).json({
          success: false,
          message: "Only PMDC-verified doctors can enable Online Video Consultations.",
        });
      }
    }

    const specCheck = await client.query(
      `SELECT id FROM public.specializations WHERE id = $1 LIMIT 1`,
      [d.specialization_id]
    );
    if (specCheck.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Invalid specialization selected.",
      });
    }

    const areaCheck = await client.query(
      `SELECT id FROM public.areas WHERE id = $1 LIMIT 1`,
      [d.area_id]
    );
    if (areaCheck.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Invalid practice area selected.",
      });
    }

    // Only allowlisted user field (`name`) updated; `role`, `phone`, `email` stay intact.
    await client.query(
      `UPDATE public.users
       SET name = $1
       WHERE id = $2 AND role = 'doctor'`,
      [d.name, req.user.id]
    );

    // Explicitly update only safe editable doctor profile fields; never modify `is_verified` or `user_id`.
    await client.query(
      `UPDATE public.doctors
       SET specialization_id = $1,
           area_id = $2,
           qualification = $3,
           experience = $4,
           consultation_fee = $5,
           clinic_name = $6,
           address = $7,
           bio = $8,
           profile_image = $9,
           supports_video = COALESCE($10, supports_video)
       WHERE user_id = $11`,
      [
        d.specialization_id,
        d.area_id,
        d.qualification,
        d.experience,
        d.consultation_fee,
        d.clinic_name,
        d.address,
        d.bio,
        d.profile_image,
        d.supports_video,
        req.user.id,
      ]
    );

    await client.query("COMMIT");

    const updatedProfile = await fetchDoctorProfileByUserId(pool, req.user.id);
    const token = jwt.sign(
      {
        id: updatedProfile.user_id,
        name: updatedProfile.name,
        phone: updatedProfile.phone,
        role: updatedProfile.role,
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    return res.json({
      success: true,
      message: "Doctor profile updated successfully.",
      profile: updatedProfile,
      token,
    });
  } catch (error) {
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }
    return sendServerError(res, "Failed to update doctor profile.", error);
  } finally {
    if (client) {
      client.release();
    }
  }
});

app.post(
  "/api/doctor/upload-image",
  authenticateToken,
  ensureDoctorRole,
  guardCloudinaryConfigured,
  upload.single("image"),
  handleSingleImageUpload
);

app.patch("/api/doctor/password", authenticateToken, ensureDoctorRole, (req, res) =>
  changeUserPassword(req, res, {
    expectedRole: "doctor",
    notFoundMessage: "Doctor account not found.",
  })
);

app.use(
  createDoctorVerificationRoutes({
    pool,
    authenticateToken,
    authenticateAdmin,
    ensureDoctorRole,
    authLimiter,
    verifyCronSecret,
    isProduction,
    hasCloudinary,
    cloudinary,
    sendServerError,
  })
);

/* =========================
   EMBEDDED VIDEO CONSULTATION ROUTES
========================= */

async function loadVideoAppointmentForActor(db, appointmentId, user) {
  const res = await db.query(
    `SELECT
       a.id,
       a.patient_id,
       a.doctor_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI:SS') AS appointment_time,
       (a.appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future,
       a.status,
       a.queue_status,
       a.token_number,
       a.reason,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(a.video_provider, 'jitsi_public') AS video_provider,
       a.video_room_name,
       COALESCE(a.video_call_status, 'not_started') AS video_call_status,
       a.video_started_at,
       a.video_ended_at,
       d.user_id AS doctor_user_id,
       d.is_verified AS doctor_is_verified,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS doctor_verification_status,
       du.name AS doctor_name,
       d.clinic_name,
       s.name AS specialization,
       p.user_id AS patient_user_id,
       pu.name AS patient_name
     FROM public.appointments a
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE a.id = $1
     LIMIT 1`,
    [appointmentId]
  );

  if (res.rows.length === 0) {
    return { ok: false, status: 404, message: "Appointment not found." };
  }

  const appt = res.rows[0];
  const isOwner =
    (user.role === "patient" && appt.patient_id !== null && appt.patient_user_id === user.id) ||
    (user.role === "doctor" && appt.doctor_user_id === user.id);

  if (!isOwner) {
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to access this video consultation.",
    };
  }

  return { ok: true, appointment: appt };
}

function validateEligibleVideoAppointment(appt) {
  if (appt.consultation_mode !== CONSULTATION_MODES.ONLINE_VIDEO) {
    return {
      ok: false,
      status: 400,
      code: "NOT_VIDEO_APPOINTMENT",
      message: "This appointment is an In-Person clinic visit and does not have a video room.",
    };
  }

  if (appt.status === "pending") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_PENDING",
      message: "Video consultation will unlock after the doctor confirms this appointment.",
    };
  }

  if (appt.status === "cancelled") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_CANCELLED",
      message: "Cancelled appointments cannot join a video consultation.",
    };
  }

  if (appt.status === "completed" || appt.video_call_status === VIDEO_CALL_STATUSES.ENDED) {
    return {
      ok: false,
      status: 403,
      code: "CONSULTATION_ENDED",
      message: "This video consultation has already ended.",
    };
  }

  if (appt.status !== "confirmed") {
    return {
      ok: false,
      status: 403,
      code: "APPOINTMENT_NOT_CONFIRMED",
      message: "Only confirmed Online Video appointments can join a call.",
    };
  }

  const windowCheck = evaluatePktJoinWindow(appt.appointment_date, appt.appointment_time, {
    videoCallStatus: appt.video_call_status,
  });

  if (!windowCheck.allowed) {
    return {
      ok: false,
      status: 403,
      code: windowCheck.code,
      message: windowCheck.message,
      joinWindow: {
        windowStartPkt: windowCheck.windowStartPkt,
        windowEndPkt: windowCheck.windowEndPkt,
        minutesUntilOpen: windowCheck.minutesUntilOpen || 0,
      },
    };
  }

  return {
    ok: true,
    joinWindow: {
      windowStartPkt: windowCheck.windowStartPkt,
      windowEndPkt: windowCheck.windowEndPkt,
    },
  };
}

async function ensureRoomNameForAppointment(db, appt) {
  if (appt.video_room_name) {
    return appt.video_room_name;
  }
  const generated = generateVideoRoomName(appt.id);
  const res = await db.query(
    `UPDATE public.appointments
     SET video_room_name = COALESCE(video_room_name, $1)
     WHERE id = $2
     RETURNING video_room_name`,
    [generated, appt.id]
  );
  return res.rows[0]?.video_room_name || generated;
}

app.get("/api/appointments/:id/video-session", authenticateToken, async (req, res) => {
  try {
    if (req.user.role !== "patient" && req.user.role !== "doctor") {
      return res.status(403).json({
        success: false,
        message: "Only the assigned doctor or patient can access video consultation rooms.",
      });
    }

    if (!isVideoFeatureEnabled()) {
      return res.status(503).json({
        success: false,
        code: "VIDEO_FEATURE_DISABLED",
        message: "Online video consultations are currently disabled on this deployment.",
      });
    }

    const appointmentId = Number(req.params.id);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment ID.",
      });
    }

    const loaded = await loadVideoAppointmentForActor(pool, appointmentId, req.user);
    if (!loaded.ok) {
      return res.status(loaded.status).json({
        success: false,
        message: loaded.message,
      });
    }

    const appt = loaded.appointment;
    if (!appt.doctor_is_verified || appt.doctor_verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        code: "DOCTOR_NOT_VERIFIED",
        message: "Doctor PMDC verification is not currently active.",
      });
    }

    const eligible = validateEligibleVideoAppointment(appt);
    if (!eligible.ok) {
      return res.status(eligible.status).json({
        success: false,
        code: eligible.code,
        message: eligible.message,
        joinWindow: eligible.joinWindow || null,
        appointment: {
          id: appt.id,
          appointment_date: appt.appointment_date,
          appointment_time: appt.appointment_time,
          status: appt.status,
          consultation_mode: appt.consultation_mode,
          video_call_status: appt.video_call_status,
          doctor_name: appt.doctor_name,
          patient_name: appt.patient_name,
          specialization: appt.specialization,
        },
      });
    }

    const roomName = await ensureRoomNameForAppointment(pool, appt);
    const displayName = req.user.role === "doctor" ? appt.doctor_name : appt.patient_name;

    return res.json({
      success: true,
      appointment: {
        id: appt.id,
        doctor_id: appt.doctor_id,
        appointment_date: appt.appointment_date,
        appointment_time: appt.appointment_time,
        status: appt.status,
        queue_status: appt.queue_status,
        token_number: appt.token_number,
        reason: appt.reason,
        consultation_mode: appt.consultation_mode,
        video_call_status: appt.video_call_status,
        video_started_at: appt.video_started_at,
        video_ended_at: appt.video_ended_at,
        doctor_name: appt.doctor_name,
        clinic_name: appt.clinic_name,
        specialization: appt.specialization,
        patient_name: appt.patient_name,
        can_complete: req.user.role === "doctor",
        doctor_has_joined: appt.video_call_status === VIDEO_CALL_STATUSES.IN_PROGRESS,
      },
      session: buildVideoSessionPayload({
        roomName,
        displayName,
        userRole: req.user.role,
        providerOverride: appt.video_provider,
      }),
      joinWindow: eligible.joinWindow,
    });
  } catch (error) {
    return sendServerError(res, "Failed to load video consultation session.", error);
  }
});

app.post("/api/doctor/appointments/:id/video/start", authenticateToken, ensureDoctorRole, async (req, res) => {
  try {
    if (!isVideoFeatureEnabled()) {
      return res.status(503).json({
        success: false,
        code: "VIDEO_FEATURE_DISABLED",
        message: "Online video consultations are currently disabled on this deployment.",
      });
    }

    const appointmentId = Number(req.params.id);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }

    const loaded = await loadVideoAppointmentForActor(pool, appointmentId, req.user);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }

    const appt = loaded.appointment;
    if (!appt.doctor_is_verified || appt.doctor_verification_status !== VERIFICATION_STATUSES.APPROVED) {
      return res.status(403).json({
        success: false,
        code: "DOCTOR_NOT_VERIFIED",
        message: "Doctor PMDC verification is not currently active.",
      });
    }

    const eligible = validateEligibleVideoAppointment(appt);
    if (!eligible.ok) {
      return res.status(eligible.status).json({
        success: false,
        code: eligible.code,
        message: eligible.message,
      });
    }

    const roomName = await ensureRoomNameForAppointment(pool, appt);

    const updateRes = await pool.query(
      `UPDATE public.appointments
       SET video_call_status = 'in_progress',
           video_started_at = COALESCE(video_started_at, NOW()),
           queue_status = CASE
             WHEN queue_status IN ('booked', 'waiting') THEN 'in_consultation'
             ELSE queue_status
           END
       WHERE id = $1 AND doctor_id = $2
       RETURNING id, status, queue_status,
                 COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                 COALESCE(video_provider, 'jitsi_public') AS video_provider,
                 video_call_status, video_started_at, video_ended_at`,
      [appointmentId, appt.doctor_id]
    );

    try {
      await notifyPatientVideoStarted(pool, appointmentId);
    } catch (notifError) {
      console.error("Video started notification error:", notifError.message);
    }

    return res.json({
      success: true,
      message: "Video consultation started. Patient has been notified.",
      appointment: updateRes.rows[0],
      session: buildVideoSessionPayload({
        roomName,
        displayName: appt.doctor_name,
        userRole: "doctor",
        providerOverride: appt.video_provider,
      }),
    });
  } catch (error) {
    return sendServerError(res, "Failed to start video consultation.", error);
  }
});

app.post("/api/doctor/appointments/:id/video/end", authenticateToken, ensureDoctorRole, async (req, res) => {
  try {
    if (!isVideoFeatureEnabled()) {
      return res.status(503).json({
        success: false,
        code: "VIDEO_FEATURE_DISABLED",
        message: "Online video consultations are currently disabled on this deployment.",
      });
    }

    const appointmentId = Number(req.params.id);
    if (!Number.isInteger(appointmentId) || appointmentId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }

    const loaded = await loadVideoAppointmentForActor(pool, appointmentId, req.user);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }

    const appt = loaded.appointment;
    if (appt.consultation_mode !== CONSULTATION_MODES.ONLINE_VIDEO) {
      return res.status(400).json({
        success: false,
        message: "This is not an Online Video Consultation.",
      });
    }

    if (appt.status === "cancelled") {
      return res.status(400).json({
        success: false,
        message: "Cancelled appointments cannot be completed.",
      });
    }

    const shouldComplete = req.body?.complete !== false;
    if (shouldComplete && appt.is_future) {
      return res.status(400).json({
        success: false,
        message: "Cannot mark a future appointment as completed before its appointment date.",
      });
    }

    const updateRes = await pool.query(
      `UPDATE public.appointments
       SET video_call_status = 'ended',
           video_ended_at = COALESCE(video_ended_at, NOW()),
           status = CASE WHEN $2::boolean THEN 'completed' ELSE status END,
           queue_status = CASE WHEN $2::boolean THEN 'completed' ELSE queue_status END
       WHERE id = $1 AND doctor_id = $3
       RETURNING id, status, queue_status,
                 COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                 COALESCE(video_provider, 'jitsi_public') AS video_provider,
                 video_call_status, video_started_at, video_ended_at`,
      [appointmentId, shouldComplete, appt.doctor_id]
    );

    if (shouldComplete) {
      await pool.query(
        `UPDATE public.doctor_daily_queues
         SET current_appointment_id = NULL
         WHERE doctor_id = $1 AND current_appointment_id = $2`,
        [appt.doctor_id, appointmentId]
      );
    }

    return res.json({
      success: true,
      message: shouldComplete
        ? "Video consultation ended and appointment marked completed."
        : "Video call ended.",
      appointment: updateRes.rows[0],
    });
  } catch (error) {
    return sendServerError(res, "Failed to end video consultation.", error);
  }
});

/* =========================
   START SERVER
========================= */

const PORT = process.env.PORT || 5000;

if (process.env.DISABLE_SERVER_LISTEN !== "true") {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Doctor Markaz Backend running on port ${PORT}`);
  });
}

module.exports = { app, pool };