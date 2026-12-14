const defaultDb = require("../config/db");

async function listPublicSpecializations(db = defaultDb) {
  const res = await db.query(`SELECT id, name FROM specializations ORDER BY name ASC`);
  return res.rows;
}

async function listAdminSpecializations(db = defaultDb) {
  const res = await db.query(`SELECT * FROM specializations ORDER BY name ASC`);
  return res.rows;
}

async function findById(specId, db = defaultDb) {
  const res = await db.query(`SELECT id FROM specializations WHERE id = $1 LIMIT 1`, [specId]);
  return res.rows[0] || null;
}

async function createSpecialization(name, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO specializations (name)
     VALUES ($1)
     RETURNING id, name, created_at`,
    [name]
  );
  return res.rows[0];
}

async function updateSpecialization(specId, name, db = defaultDb) {
  const res = await db.query(
    `UPDATE specializations
     SET name = $1
     WHERE id = $2
     RETURNING id, name, created_at`,
    [name, specId]
  );
  return res.rows[0] || null;
}

async function countDoctorReferences(specId, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::int AS count FROM doctors WHERE specialization_id = $1`,
    [specId]
  );
  return res.rows[0].count;
}

async function deleteSpecialization(specId, db = defaultDb) {
  const res = await db.query(
    `DELETE FROM specializations WHERE id = $1 RETURNING id, name`,
    [specId]
  );
  return res.rows[0] || null;
}

module.exports = {
  listPublicSpecializations,
  listAdminSpecializations,
  findById,
  createSpecialization,
  updateSpecialization,
  countDoctorReferences,
  deleteSpecialization,
};
