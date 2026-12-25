const prescriptionService = require("../services/prescriptionService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { getClientIp, parsePaginationParams } = require("../utils/clinicalHelpers");

async function createPrescription(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment ID.",
      });
    }

    const prescription = await prescriptionService.createPrescription({
      userId: req.user.id,
      appointmentId,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message: "Prescription issued successfully.",
      prescription,
    });
  } catch (err) {
    return next(err);
  }
}

async function getDoctorAppointmentPrescription(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment ID.",
      });
    }

    const prescription = await prescriptionService.getDoctorAppointmentPrescription({
      userId: req.user.id,
      appointmentId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      prescription,
    });
  } catch (err) {
    return next(err);
  }
}

async function amendPrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveId(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json({
        success: false,
        message: "Invalid prescription ID.",
      });
    }

    const prescription = await prescriptionService.amendPrescription({
      userId: req.user.id,
      prescriptionId,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Prescription amended successfully.",
      prescription,
    });
  } catch (err) {
    return next(err);
  }
}

async function listPatientPrescriptions(req, res, next) {
  try {
    const { limit, offset } = parsePaginationParams(req.query, {
      defaultLimit: 25,
      maxLimit: 100,
    });
    const result = await prescriptionService.listPatientPrescriptions({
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

async function getPatientPrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveId(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json({
        success: false,
        message: "Invalid prescription ID.",
      });
    }

    const prescription = await prescriptionService.getPatientPrescription({
      userId: req.user.id,
      prescriptionId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      prescription,
    });
  } catch (err) {
    return next(err);
  }
}

async function getDoctorPrescriptionVersions(req, res, next) {
  try {
    const prescriptionId = parsePositiveId(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json({
        success: false,
        message: "Invalid prescription ID.",
      });
    }

    const history = await prescriptionService.getDoctorPrescriptionVersions({
      userId: req.user.id,
      prescriptionId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      ...history,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPatientPrescriptionVersions(req, res, next) {
  try {
    const prescriptionId = parsePositiveId(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json({
        success: false,
        message: "Invalid prescription ID.",
      });
    }

    const history = await prescriptionService.getPatientPrescriptionVersions({
      userId: req.user.id,
      prescriptionId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      ...history,
    });
  } catch (err) {
    return next(err);
  }
}

async function voidPrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveId(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json({
        success: false,
        message: "Invalid prescription ID.",
      });
    }

    const prescription = await prescriptionService.voidPrescription({
      userId: req.user.id,
      prescriptionId,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Prescription voided successfully.",
      prescription,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  createPrescription,
  getDoctorAppointmentPrescription,
  amendPrescription,
  voidPrescription,
  listPatientPrescriptions,
  getPatientPrescription,
  getDoctorPrescriptionVersions,
  getPatientPrescriptionVersions,
};
