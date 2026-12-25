const defaultDb = require("../config/db");
const { resolveBoundedPagination, buildPaginatedResult } = require("../middleware/validationMiddleware");

async function listByDoctorId(doctorId, optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 50,
      maxLimit: 100,
    }
  );
  const targetDb = db || defaultDb;
  const rowsPromise = targetDb.query(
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
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $2 OFFSET $3`,
    [doctorId, limit, offset]
  );

  if (!withMeta) {
    const res = await rowsPromise;
    return res.rows;
  }

  const [res, total] = await Promise.all([rowsPromise, countByDoctorId(doctorId, targetDb)]);
  return buildPaginatedResult("reviews", res.rows, total, { limit, offset });
}

async function getDoctorReviewSummary(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       COUNT(*)::int AS total_reviews,
       COALESCE(AVG(rating), 0)::numeric(3,1) AS average_rating
     FROM reviews
     WHERE doctor_id = $1`,
    [doctorId]
  );
  return res.rows[0];
}

async function countByDoctorId(doctorId, db = defaultDb) {
  const res = await db.query(`SELECT COUNT(*)::int AS count FROM reviews WHERE doctor_id = $1`, [
    doctorId,
  ]);
  return res.rows[0].count;
}

async function findByAppointmentId(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, rating, comment, created_at FROM reviews WHERE appointment_id = $1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function findExistingIdByAppointmentId(appointmentId, db = defaultDb) {
  const res = await db.query(`SELECT id FROM reviews WHERE appointment_id = $1`, [appointmentId]);
  return res.rows[0] || null;
}

async function createReview({ patientId, doctorId, appointmentId, rating, comment }, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO reviews
       (patient_id, doctor_id, appointment_id, rating, comment)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, patient_id, doctor_id, appointment_id, rating, comment, created_at`,
    [patientId, doctorId, appointmentId, rating, comment]
  );
  return res.rows[0];
}

module.exports = {
  listByDoctorId,
  getDoctorReviewSummary,
  countByDoctorId,
  findByAppointmentId,
  findExistingIdByAppointmentId,
  createReview,
};
