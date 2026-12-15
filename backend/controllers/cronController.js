const db = require("../config/db");
const { isDeployedEnvironment } = require("../config/env");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const { generateDueAppointmentReminders } = require("../services/notificationService");
const { processPmdcExpirySweep } = require("../services/verificationService");

const READINESS_TIMEOUT_MS = 2500;

function healthCheck(req, res) {
  return res.json({
    success: true,
    message: "Doctor Markaz Backend is running!",
  });
}

function livenessCheck(req, res) {
  return res.status(200).json({
    success: true,
    status: "ok",
    service: "doctor-markaz-backend",
    uptime_seconds: Math.floor(process.uptime()),
  });
}

async function readinessCheck(req, res) {
  if (req.app?.locals?.isShuttingDown === true) {
    return res.status(503).json({
      success: false,
      status: "not_ready",
      ready: false,
      database: "unavailable",
      message: "Service is shutting down.",
    });
  }

  let timeoutId = null;
  try {
    const queryPromise = Promise.resolve(db.query("SELECT 1 AS ok"));
    // Prevent late unhandled rejection if the driver rejects after readiness timeout triggers.
    queryPromise.catch(() => {});
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error("Readiness database check timed out"));
      }, READINESS_TIMEOUT_MS);
    });

    await Promise.race([queryPromise, timeoutPromise]);

    return res.status(200).json({
      success: true,
      status: "ready",
      ready: true,
      database: "connected",
    });
  } catch (error) {
    console.error("Readiness check failed:", error?.message || error);
    return res.status(503).json({
      success: false,
      status: "not_ready",
      ready: false,
      database: "unavailable",
      message: "Service is temporarily unavailable.",
    });
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function dbTest(req, res, next) {
  if (isDeployedEnvironment()) {
    return res.status(404).json({
      success: false,
      message: "Not found",
    });
  }

  try {
    const result = await db.query("SELECT NOW() as now, current_database() as db");
    return res.json({
      success: true,
      message: "Doctor Markaz database connected successfully!",
      configSource: db.getConfigSource(),
      database: result.rows[0].db,
      time: result.rows[0].now,
    });
  } catch (error) {
    error.clientMessage = "Database connection failed";
    return next(error);
  }
}

async function listPublicSpecializations(req, res, next) {
  try {
    const specializations = await specializationModel.listPublicSpecializations();
    return res.json({
      success: true,
      specializations,
    });
  } catch (error) {
    return next(error);
  }
}

async function listPublicAreas(req, res, next) {
  try {
    const areas = await areaModel.listPublicAreas();
    return res.json({
      success: true,
      areas,
    });
  } catch (error) {
    return next(error);
  }
}

async function runAppointmentReminders(req, res, next) {
  if (req.app?.locals?.isShuttingDown === true) {
    return res.status(503).json({
      success: false,
      message: "Server is shutting down; new scheduled jobs are paused.",
    });
  }

  try {
    const createdReminders = await generateDueAppointmentReminders(db);
    return res.json({
      success: true,
      timezone: "Asia/Karachi",
      reminders_created: createdReminders.length,
      reminders: createdReminders,
    });
  } catch (error) {
    return next(error);
  }
}

async function runPmdcExpiry(req, res, next) {
  if (req.app?.locals?.isShuttingDown === true) {
    return res.status(503).json({
      success: false,
      message: "Server is shutting down; new scheduled jobs are paused.",
    });
  }

  try {
    const summary = await processPmdcExpirySweep(db);
    return res.json({
      success: true,
      ...summary,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  healthCheck,
  livenessCheck,
  readinessCheck,
  dbTest,
  listPublicSpecializations,
  listPublicAreas,
  runAppointmentReminders,
  runPmdcExpiry,
};
