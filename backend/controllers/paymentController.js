const paymentService = require("../services/paymentService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { parsePaginationParams } = require("../utils/clinicalHelpers");

async function getPaymentConfig(req, res, next) {
  try {
    const config = paymentService.getPaymentGatewayConfig();
    return res.json({ success: true, ...config });
  } catch (error) {
    return next(error);
  }
}

async function getMyPayments(req, res, next) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await paymentService.getPatientPayments(req.user.id, pagination);
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function initiateOnlinePayment(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.body?.appointment_id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Valid appointment_id is required." });
    }
    const session = await paymentService.initiateOnlinePayment({
      userId: req.user.id,
      appointmentId,
    });
    return res.json({ success: true, ...session });
  } catch (error) {
    return next(error);
  }
}

async function handleWebhook(req, res, next) {
  try {
    const signatureHeader =
      req.headers["x-payment-signature"] ||
      req.headers["x-webhook-signature"] ||
      req.headers["stripe-signature"];

    const result = await paymentService.handleVerifiedWebhook({
      rawBody: req.rawBody,
      signatureHeader,
      body: req.body,
    });

    return res.json({
      success: true,
      message: result.already_processed
        ? "Webhook event already processed."
        : "Payment webhook verified and applied.",
      ...result,
    });
  } catch (error) {
    return next(error);
  }
}

async function getAppointmentTransactionHistory(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.appointmentId, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const history = await paymentService.getAppointmentTransactionHistory({
      actorUserId: req.user.id,
      actorRole: req.user.role,
      appointmentId,
      pagination,
    });
    return res.json({ success: true, ...history });
  } catch (error) {
    return next(error);
  }
}

// Doctor endpoints
async function updateDoctorConsultationFee(req, res, next) {
  try {
    const updated = await paymentService.updateDoctorConsultationFee({
      userId: req.user.id,
      consultationFee: req.body?.consultation_fee,
    });
    return res.json({
      success: true,
      message: "Consultation fee updated successfully.",
      ...updated,
    });
  } catch (error) {
    return next(error);
  }
}

async function getDoctorPayments(req, res, next) {
  try {
    const data = await paymentService.getDoctorPaymentsOverview(req.user.id, req.query || {});
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function markDoctorCashPaid(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.appointmentId, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const payment = await paymentService.markCashPaymentPaid({
      actorUserId: req.user.id,
      actorRole: "doctor",
      appointmentId,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Cash payment marked as paid.",
      payment,
    });
  } catch (error) {
    return next(error);
  }
}

// Admin endpoints
async function listAdminPayments(req, res, next) {
  try {
    const data = await paymentService.listAdminPayments(req.query || {});
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function markAdminCashPaid(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.appointmentId, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const payment = await paymentService.markCashPaymentPaid({
      actorUserId: req.user.id,
      actorRole: "admin",
      appointmentId,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Cash payment confirmed by admin.",
      payment,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getPaymentConfig,
  getMyPayments,
  initiateOnlinePayment,
  handleWebhook,
  getAppointmentTransactionHistory,
  updateDoctorConsultationFee,
  getDoctorPayments,
  markDoctorCashPaid,
  listAdminPayments,
  markAdminCashPaid,
};
