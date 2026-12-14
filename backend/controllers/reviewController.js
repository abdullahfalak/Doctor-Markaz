const reviewService = require("../services/reviewService");
const { parsePositiveId } = require("../middleware/validationMiddleware");

async function getDoctorReviews(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id);
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const data = await reviewService.getDoctorReviews(doctorId);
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
    const appointmentId = parsePositiveId(req.params.appointmentId);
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
    const appointmentId = parsePositiveId(req.params.appointmentId);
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
