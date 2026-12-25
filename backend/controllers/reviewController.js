const reviewService = require("../services/reviewService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { parsePaginationParams } = require("../utils/clinicalHelpers");

async function getDoctorReviews(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const pagination = parsePaginationParams(req.query, { defaultLimit: 50, maxLimit: 100 });
    const data = await reviewService.getDoctorReviews(doctorId, pagination);
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function submitReview(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.appointmentId, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const review = await reviewService.submitAppointmentReview({
      appointmentId,
      userId: req.user.id,
      rating: req.body?.rating,
      comment: req.body?.comment,
    });
    return res.status(201).json({
      success: true,
      message: "Review submitted successfully.",
      review,
    });
  } catch (error) {
    return next(error);
  }
}

async function getAppointmentReview(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.appointmentId, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const data = await reviewService.getAppointmentReview({
      appointmentId,
      userId: req.user.id,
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
  getDoctorReviews,
  submitReview,
  getAppointmentReview,
};
