const defaultDb = require("../config/db");
const { LEGACY_NON_PESHAWAR_AREAS } = require("../utils/locationUtils");

async function listPublicAreas(db = defaultDb) {
  const res = await db.query(
    `SELECT id, name
     FROM areas
     WHERE LOWER(TRIM(name)) <> ALL($1::text[])
     ORDER BY name ASC`,
    [LEGACY_NON_PESHAWAR_AREAS]
  );
  return res.rows;
}

async function listAdminAreas(db = defaultDb) {
  const res = await db.query(`SELECT * FROM areas ORDER BY name ASC`);
  return res.rows;
}

async function findById(areaId, db = defaultDb) {
  const res = await db.query(`SELECT id, name FROM areas WHERE id = $1 LIMIT 1`, [areaId]);
  return res.rows[0] || null;
}

async function lockForUpdate(areaId, db = defaultDb) {
  const res = await db.query(`SELECT id, name FROM areas WHERE id = $1 FOR UPDATE`, [areaId]);
  return res.rows[0] || null;
}

async function findByNameCaseInsensitive(name, excludeId = null, db = defaultDb) {
  if (excludeId !== null) {
    const res = await db.query(
      `SELECT id FROM areas WHERE LOWER(name) = LOWER($1) AND id <> $2 LIMIT 1`,
      [name, excludeId]
    );
    return res.rows[0] || null;
  }
  const res = await db.query(
    `SELECT id FROM areas WHERE LOWER(name) = LOWER($1) LIMIT 1`,
    [name]
  );
  return res.rows[0] || null;
}

async function createArea(name, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO areas (name)
     VALUES ($1)
     RETURNING id, name, latitude, longitude, created_at`,
    [name]
  );
  return res.rows[0];
}

async function updateArea(areaId, name, db = defaultDb) {
  const res = await db.query(
    `UPDATE areas
     SET name = $1
     WHERE id = $2
     RETURNING id, name, latitude, longitude, created_at`,
    [name, areaId]
  );
  return res.rows[0] || null;
}

async function countDoctorReferences(areaId, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::int AS count FROM doctors WHERE area_id = $1`,
    [areaId]
  );
  return res.rows[0].count;
}

async function deleteArea(areaId, db = defaultDb) {
  const res = await db.query(
    `DELETE FROM areas WHERE id = $1 RETURNING id, name`,
    [areaId]
  );
  return res.rows[0] || null;
}

module.exports = {
  listPublicAreas,
  listAdminAreas,
  findById,
  lockForUpdate,
  findByNameCaseInsensitive,
  createArea,
  updateArea,
  countDoctorReferences,
  deleteArea,
};
