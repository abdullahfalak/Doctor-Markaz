const medicalRecordService = require("../services/medicalRecordService");
const { sendPrivateFileResponse } = require("../services/privateStorage");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { getClientIp, parsePaginationParams } = require("../utils/clinicalHelpers");

function sendPrivateFileBuffer(res, { buffer, descriptor }) {
  return sendPrivateFileResponse(res, {
    buffer,
    mimeType: descriptor.mime_type,
    originalFilename: descriptor.original_filename,
    defaultFilename: "medical-record",
  });
}

async function listPatientRecords(req, res, next) {
  try {
    const { limit, offset } = parsePaginationParams(req.query, {
      defaultLimit: 25,
      maxLimit: 100,
    });
    const result = await medicalRecordService.listPatientRecords({
      userId: req.user.id,
      query: req.query,
      limit,
      offset,
    });
    return res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

async function createPatientRecord(req, res, next) {
  try {
    const record = await medicalRecordService.createPatientRecord({
      userId: req.user.id,
      body: req.body || {},
      file: req.file || null,
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message: "Medical record saved successfully.",
      record,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPatientRecord(req, res, next) {
  try {
    const recordId = parsePositiveId(req.params.id);
    if (!recordId) {
      return res.status(400).json({
        success: false,
        message: "Invalid medical record ID.",
      });
    }

    const record = await medicalRecordService.getPatientRecord({
      userId: req.user.id,
      recordId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      record,
    });
  } catch (err) {
    return next(err);
  }
}

async function updatePatientRecord(req, res, next) {
  try {
    const recordId = parsePositiveId(req.params.id);
    if (!recordId) {
      return res.status(400).json({
        success: false,
        message: "Invalid medical record ID.",
      });
    }

    const record = await medicalRecordService.updatePatientRecord({
      userId: req.user.id,
      recordId,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Medical record updated successfully.",
      record,
    });
  } catch (err) {
    return next(err);
  }
}

async function deletePatientRecord(req, res, next) {
  try {
    const recordId = parsePositiveId(req.params.id);
    if (!recordId) {
      return res.status(400).json({
        success: false,
        message: "Invalid medical record ID.",
      });
    }

    const record = await medicalRecordService.deletePatientRecord({
      userId: req.user.id,
      recordId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Medical record removed successfully.",
      record,
    });
  } catch (err) {
    return next(err);
  }
}

async function streamPatientRecordFile(req, res, next) {
  try {
    const recordId = parsePositiveId(req.params.id);
    if (!recordId) {
      return res.status(400).json({
        success: false,
        message: "Invalid medical record ID.",
      });
    }

    const result = await medicalRecordService.streamPatientRecordFile({
      userId: req.user.id,
      recordId,
      clientIp: getClientIp(req),
    });
    return sendPrivateFileBuffer(res, result);
  } catch (err) {
    return next(err);
  }
}

async function getDoctorAppointmentMedicalContext(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment ID.",
      });
    }

    const { limit, offset } = parsePaginationParams(req.query, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const context = await medicalRecordService.getDoctorAppointmentMedicalContext({
      userId: req.user.id,
      appointmentId,
      limit,
      offset,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      ...context,
    });
  } catch (err) {
    return next(err);
  }
}

async function streamDoctorAppointmentRecordFile(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    const recordId = parsePositiveId(req.params.recordId);
    if (!appointmentId || !recordId) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment or medical record ID.",
      });
    }

    const result = await medicalRecordService.streamDoctorAppointmentRecordFile({
      userId: req.user.id,
      appointmentId,
      recordId,
      clientIp: getClientIp(req),
    });
    return sendPrivateFileBuffer(res, result);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listPatientRecords,
  createPatientRecord,
  getPatientRecord,
  updatePatientRecord,
  deletePatientRecord,
  streamPatientRecordFile,
  getDoctorAppointmentMedicalContext,
  streamDoctorAppointmentRecordFile,
};
