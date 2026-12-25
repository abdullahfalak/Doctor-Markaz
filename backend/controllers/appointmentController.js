const appointmentService = require("../services/appointmentService");
const videoService = require("../services/videoService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { parsePaginationParams } = require("../utils/clinicalHelpers");

async function createAppointment(req, res, next) {
  try {
    const appointment = await appointmentService.createAppointment({
      userId: req.user.id,
      body: req.body,
    });
    return res.status(201).json({
      success: true,
      message: "Appointment booked successfully.",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

const ALLOWED_APPOINTMENT_SCOPES = new Set(["all", "upcoming", "history"]);

function parseAppointmentScopeParam(rawScope) {
  if (rawScope === undefined || rawScope === "") {
    return "all";
  }
  const normalized = String(rawScope).trim().toLowerCase();
  if (!ALLOWED_APPOINTMENT_SCOPES.has(normalized)) {
    return null;
  }
  return normalized;
}

async function getMyAppointments(req, res, next) {
  try {
    const scope = parseAppointmentScopeParam(req.query?.scope);
    if (!scope) {
      return res.status(400).json({ success: false, message: "scope must be all, upcoming, or history." });
    }
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await appointmentService.getPatientAppointments(req.user.id, {
      ...pagination,
      scope,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function cancelAppointment(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const appointment = await appointmentService.cancelPatientAppointment({
      userId: req.user.id,
      appointmentId,
    });
    return res.json({
      success: true,
      message: "Appointment cancelled successfully.",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function getDoctorAppointments(req, res, next) {
  try {
    const scope = parseAppointmentScopeParam(req.query?.scope);
    if (!scope) {
      return res.status(400).json({ success: false, message: "scope must be all, upcoming, or history." });
    }
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await appointmentService.getDoctorAppointments(req.user.id, {
      ...pagination,
      scope,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateDoctorAppointmentStatus(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID" });
    }
    const appointment = await appointmentService.updateDoctorAppointmentStatus({
      userId: req.user.id,
      appointmentId,
      status: req.body?.status,
    });
    return res.json({
      success: true,
      message: "Appointment status updated successfully",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function rescheduleByPatient(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const appointment = await appointmentService.rescheduleAppointment({
      userId: req.user.id,
      actorRole: "patient",
      appointmentId,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Appointment rescheduled successfully.",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function rescheduleByDoctor(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const appointment = await appointmentService.rescheduleAppointment({
      userId: req.user.id,
      actorRole: "doctor",
      appointmentId,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Appointment rescheduled successfully.",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function patientCheckIn(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await appointmentService.patientCheckIn({
      userId: req.user.id,
      appointmentId,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function getPublicLiveQueue(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const data = await appointmentService.getPublicLiveQueue(doctorId);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function getDoctorTodayQueue(req, res, next) {
  try {
    const data = await appointmentService.getDoctorTodayQueue(req.user.id);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function startClinicSession(req, res, next) {
  try {
    const queue_session = await appointmentService.startClinicSession(req.user.id);
    return res.json({
      success: true,
      message: "Clinic session started successfully.",
      queue_session,
    });
  } catch (error) {
    return next(error);
  }
}

async function endClinicSession(req, res, next) {
  try {
    const queue_session = await appointmentService.endClinicSession(req.user.id);
    return res.json({
      success: true,
      message: "Clinic session ended.",
      queue_session,
    });
  } catch (error) {
    return next(error);
  }
}

async function callNextPatient(req, res, next) {
  try {
    const data = await appointmentService.callNextPatient(req.user.id);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function completeCurrentConsultation(req, res, next) {
  try {
    const completed_appointment = await appointmentService.completeCurrentConsultation(req.user.id);
    return res.json({
      success: true,
      message: "Consultation marked as completed.",
      completed_appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function skipCurrentPatient(req, res, next) {
  try {
    const skipped_appointment = await appointmentService.skipCurrentPatient(req.user.id);
    return res.json({
      success: true,
      message: "Patient marked as skipped (no-show).",
      skipped_appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function doctorManualCheckIn(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const appointment = await appointmentService.doctorManualCheckIn({
      userId: req.user.id,
      appointmentId,
    });
    return res.json({
      success: true,
      message: `Patient with Token #${appointment.token_number} checked in successfully.`,
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function getVideoSession(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await videoService.getVideoSession({ appointmentId, user: req.user });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function startVideoCall(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await videoService.startVideoConsultation({ appointmentId, user: req.user });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function patientEnterVideoWaiting(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await videoService.enterPatientWaitingRoom({ appointmentId, user: req.user });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateVideoConnectionState(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await videoService.reportVideoConnectionState({
      appointmentId,
      user: req.user,
      state: String(req.body?.state || "").trim(),
      reason: req.body?.reason,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function endVideoCall(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const shouldComplete = req.body?.complete !== false;
    const data = await videoService.endVideoConsultation({
      appointmentId,
      user: req.user,
      shouldComplete,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createAppointment,
  getMyAppointments,
  cancelAppointment,
  getDoctorAppointments,
  updateDoctorAppointmentStatus,
  rescheduleByPatient,
  rescheduleByDoctor,
  patientCheckIn,
  getPublicLiveQueue,
  getDoctorTodayQueue,
  startClinicSession,
  endClinicSession,
  callNextPatient,
  completeCurrentConsultation,
  skipCurrentPatient,
  doctorManualCheckIn,
  getVideoSession,
  patientEnterVideoWaiting,
  updateVideoConnectionState,
  startVideoCall,
  endVideoCall,
};
