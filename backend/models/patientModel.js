const defaultDb = require("../config/db");
const { resolveBoundedPagination, buildPaginatedResult } = require("../middleware/validationMiddleware");

async function findPatientIdByUserId(userId, db = defaultDb) {
  const res = await db.query(`SELECT id FROM patients WHERE user_id = $1`, [userId]);
  return res.rows[0]?.id || null;
}

async function createPatientProfile({ userId, dateOfBirth = null, gender = null, address = null }, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO public.patients (user_id, date_of_birth, gender, address)
     VALUES ($1, $2, $3, $4)
     RETURNING TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
               gender,
               address`,
    [userId, dateOfBirth, gender, address]
  );
  return res.rows[0];
}

async function getFullProfileByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       u.id,
       u.name,
       u.email,
       u.phone,
       u.role,
       u.created_at,
       TO_CHAR(p.date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
       p.gender,
       p.address
     FROM public.users u
     LEFT JOIN public.patients p ON p.user_id = u.id
     WHERE u.id = $1 AND u.role = 'patient'
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function lockPatientFieldsByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT id,
            TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
            gender,
            address
     FROM public.patients
     WHERE user_id = $1
     FOR UPDATE`,
    [userId]
  );
  return res.rows[0] || null;
}

async function updatePatientFieldsByUserId({ userId, dateOfBirth, gender, address }, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.patients
     SET date_of_birth = $1,
         gender = $2,
         address = $3
     WHERE user_id = $4
     RETURNING TO_CHAR(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
               gender,
               address`,
    [dateOfBirth, gender, address, userId]
  );
  return res.rows[0] || null;
}

async function listAdminPatients(optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 100,
      maxLimit: 200,
    }
  );
  const targetDb = db || defaultDb;
  const rowsPromise = targetDb.query(
    `
    SELECT
      patients.id,
      patients.id AS patient_id,
      users.id AS user_id,
      users.name,
      users.email,
      users.phone,
      patients.date_of_birth,
      patients.gender,
      patients.address,
      patients.created_at
    FROM patients
    JOIN users
      ON patients.user_id = users.id
    ORDER BY patients.id DESC
    LIMIT $1 OFFSET $2
  `,
    [limit, offset]
  );

  if (!withMeta) {
    const res = await rowsPromise;
    return res.rows;
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM patients
     JOIN users ON patients.user_id = users.id`
  );
  const [res, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("patients", res.rows, countRes.rows[0]?.total, { limit, offset });
}

module.exports = {
  findPatientIdByUserId,
  createPatientProfile,
  getFullProfileByUserId,
  lockPatientFieldsByUserId,
  updatePatientFieldsByUserId,
  listAdminPatients,
};
