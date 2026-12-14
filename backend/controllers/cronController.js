const db = require("../config/db");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const { generateDueAppointmentReminders } = require("../services/notificationService");
const { processPmdcExpirySweep } = require("../services/verificationService");

function healthCheck(req, res) {
  return res.json({
    success: true,
    message: "Doctor Markaz Backend is running!",
  });
}

async function dbTest(req, res, next) {
  if (process.env.NODE_ENV === "production") {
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
  dbTest,
  listPublicSpecializations,
  listPublicAreas,
  runAppointmentReminders,
  runPmdcExpiry,
};
