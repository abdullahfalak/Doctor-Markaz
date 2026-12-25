const doctorModel = require("../models/doctorModel");
const appointmentModel = require("../models/appointmentModel");
const reviewModel = require("../models/reviewModel");
const { AppError } = require("../utils/responseUtils");

async function getDoctorReviews(doctorId, pagination = {}) {
  const approved = await doctorModel.isPublicApprovedById(doctorId);
  if (!approved) {
    throw new AppError(404, "Doctor not found.");
  }

  const [paginated, summary] = await Promise.all([
    reviewModel.listByDoctorId(doctorId, { ...pagination, withMeta: true }),
    reviewModel.getDoctorReviewSummary(doctorId),
  ]);

  return {
    total_reviews: summary.total_reviews,
    average_rating: parseFloat(summary.average_rating),
    ...paginated,
  };
}

async function submitAppointmentReview({ appointmentId, userId, rating, comment }) {
  const parsedRating = Number(rating);
  if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
    throw new AppError(400, "Rating must be a whole number between 1 and 5.");
  }

  if (comment !== undefined && comment !== null) {
    if (typeof comment !== "string") {
      throw new AppError(400, "Comment must be text.");
    }
    if (comment.trim().length > 1000) {
      throw new AppError(400, "Comment must be 1000 characters or fewer.");
    }
  }

  const appointment = await appointmentModel.findOwnedForReview({ appointmentId, userId });
  if (!appointment) {
    throw new AppError(404, "Appointment not found or does not belong to you.");
  }

  if (appointment.status !== "completed") {
    throw new AppError(400, "You can only review completed appointments.");
  }

  const existing = await reviewModel.findExistingIdByAppointmentId(appointmentId);
  if (existing) {
    throw new AppError(409, "You have already submitted a review for this appointment.");
  }

  try {
    return await reviewModel.createReview({
      patientId: appointment.patient_id,
      doctorId: appointment.doctor_id,
      appointmentId,
      rating: parsedRating,
      comment: comment ? comment.trim() : null,
    });
  } catch (error) {
    if (error && error.code === "23505") {
      throw new AppError(409, "You have already submitted a review for this appointment.");
    }
    throw error;
  }
}

async function getAppointmentReview({ appointmentId, userId }) {
  const appt = await appointmentModel.findOwnedForReview({ appointmentId, userId });
  if (!appt) {
    throw new AppError(404, "Appointment not found or does not belong to you.");
  }

  const review = await reviewModel.findByAppointmentId(appointmentId);
  if (!review) {
    return { reviewed: false, review: null };
  }
  return { reviewed: true, review };
}

module.exports = {
  getDoctorReviews,
  submitAppointmentReview,
  getAppointmentReview,
};
