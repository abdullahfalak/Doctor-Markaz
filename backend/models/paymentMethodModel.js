const defaultDb = require("../config/db");

async function listPublicEnabledForDoctor(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       dpm.id,
       dpm.method,
       dpm.account_title,
       dpm.account_number,
       dpm.iban,
       dpm.bank_name,
       dpm.instructions
     FROM doctor_payment_methods AS dpm
     JOIN doctors AS d
       ON d.id = dpm.doctor_id
     WHERE dpm.doctor_id = $1
       AND dpm.is_enabled = TRUE
       AND d.is_verified = TRUE
       AND COALESCE(d.verification_status, 'approved') = 'approved'
     ORDER BY dpm.id ASC`,
    [doctorId]
  );
  return res.rows;
}

async function listAllForDoctor(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       id,
       method,
       account_title,
       account_number,
       iban,
       bank_name,
       instructions,
       is_enabled,
       created_at,
       updated_at
     FROM doctor_payment_methods
     WHERE doctor_id = $1
     ORDER BY id ASC`,
    [doctorId]
  );
  return res.rows;
}

async function upsertForDoctor(
  { doctorId, method, accountTitle, accountNumber, iban, bankName, instructions, isEnabled },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO doctor_payment_methods (
       doctor_id,
       method,
       account_title,
       account_number,
       iban,
       bank_name,
       instructions,
       is_enabled,
       updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_TIMESTAMP)
     ON CONFLICT (doctor_id, method)
     DO UPDATE SET
       account_title = EXCLUDED.account_title,
       account_number = EXCLUDED.account_number,
       iban = EXCLUDED.iban,
       bank_name = EXCLUDED.bank_name,
       instructions = EXCLUDED.instructions,
       is_enabled = EXCLUDED.is_enabled,
       updated_at = CURRENT_TIMESTAMP
     RETURNING
       id,
       method,
       account_title,
       account_number,
       iban,
       bank_name,
       instructions,
       is_enabled,
       updated_at`,
    [doctorId, method, accountTitle, accountNumber, iban, bankName, instructions, isEnabled]
  );
  return res.rows[0];
}

module.exports = {
  listPublicEnabledForDoctor,
  listAllForDoctor,
  upsertForDoctor,
};
