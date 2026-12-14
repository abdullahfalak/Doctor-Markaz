const defaultDb = require("../config/db");

async function findByPhoneOrEmailCandidates({ phoneCandidates, email }, db = defaultDb) {
  const res = await db.query(
    `SELECT id, phone, email
     FROM users
     WHERE phone = ANY($1::text[])
        OR ($2::text IS NOT NULL AND email IS NOT NULL AND LOWER(email::text) = LOWER($2::text))
     LIMIT 1`,
    [phoneCandidates, email]
  );
  return res.rows[0] || null;
}

async function findConflictExcludingUser({ userId, phoneCandidates, email }, db = defaultDb) {
  const phoneDup = await db.query(
    `SELECT id FROM public.users WHERE phone = ANY($1::text[]) AND id <> $2 LIMIT 1`,
    [phoneCandidates, userId]
  );
  if (phoneDup.rows.length > 0) {
    return { field: "phone", row: phoneDup.rows[0] };
  }

  if (email !== null) {
    const emailDup = await db.query(
      `SELECT id FROM public.users WHERE email IS NOT NULL AND LOWER(email) = LOWER($1) AND id <> $2 LIMIT 1`,
      [email, userId]
    );
    if (emailDup.rows.length > 0) {
      return { field: "email", row: emailDup.rows[0] };
    }
  }

  return null;
}

async function findCombinedConflictExcludingUser({ userId, phoneCandidates, email }, db = defaultDb) {
  const res = await db.query(
    `SELECT id
     FROM users
     WHERE id <> $1
       AND (
         phone = ANY($2::text[])
         OR (
           $3::text IS NOT NULL
           AND email IS NOT NULL
           AND LOWER(email::text) = LOWER($3::text)
         )
       )
     LIMIT 1`,
    [userId, phoneCandidates, email]
  );
  return res.rows[0] || null;
}

async function findForLogin(lookupCandidates, db = defaultDb) {
  const res = await db.query(
    `SELECT id, name, email, phone, password, role
     FROM users
     WHERE phone = ANY($1::text[])`,
    [lookupCandidates]
  );
  return res.rows;
}

async function createUser({ name, email, phone, hashedPassword, role }, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, email, phone, role, created_at`,
    [name, email, phone, hashedPassword, role]
  );
  return res.rows[0];
}

async function lockByIdAndRole(userId, role, db = defaultDb) {
  const res =
    role === "patient"
      ? await db.query(
          `SELECT id, password
           FROM public.users
           WHERE id = $1 AND role = 'patient'
           FOR UPDATE`,
          [userId]
        )
      : await db.query(
          `SELECT id, password
           FROM public.users
           WHERE id = $1 AND role = $2
           FOR UPDATE`,
          [userId, role]
        );
  return res.rows[0] || null;
}

async function findSessionStateById(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       u.id,
       u.role,
       to_jsonb(u)->>'password' AS password_hash,
       to_jsonb(u)->>'token_version' AS token_version,
       COALESCE(
         to_jsonb(d)->>'verification_status',
         CASE
           WHEN (to_jsonb(d)->>'is_verified')::boolean IS TRUE THEN 'approved'
           ELSE NULL
         END
       ) AS doctor_verification_status
     FROM public.users u
     LEFT JOIN public.doctors d ON d.user_id = u.id
     WHERE u.id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function findByIdForAdminReset(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, name, role
     FROM public.users
     WHERE id = $1
     FOR UPDATE`,
    [userId]
  );
  return res.rows[0] || null;
}

async function resetPasswordByAdmin(userId, hashedPassword, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.users
     SET password = $1
     WHERE id = $2
     RETURNING id, name, role`,
    [hashedPassword, userId]
  );
  return res.rows[0] || null;
}

async function findCredentialsByIdAndRole(userId, role, db = defaultDb) {
  const res = await db.query(
    `SELECT id, password
     FROM public.users
     WHERE id = $1 AND role = $2
     LIMIT 1`,
    [userId, role]
  );
  return res.rows[0] || null;
}

async function updatePasswordByIdAndRole(userId, role, hashedPassword, db = defaultDb) {
  await db.query(
    `UPDATE public.users
     SET password = $1
     WHERE id = $2 AND role = $3`,
    [hashedPassword, userId, role]
  );
}

async function updateNameByIdAndRole(userId, role, name, db = defaultDb) {
  await db.query(
    `UPDATE public.users SET name = $1 WHERE id = $2 AND role = $3`,
    [name, userId, role]
  );
}

async function updateIdentityById({ userId, name, email, phone, role = null }, db = defaultDb) {
  if (role === "patient") {
    const res = await db.query(
      `UPDATE public.users
       SET name = $1, email = $2, phone = $3
       WHERE id = $4 AND role = 'patient'
       RETURNING id, name, email, phone, role, created_at`,
      [name, email, phone, userId]
    );
    return res.rows[0] || null;
  }

  if (role) {
    const res = await db.query(
      `UPDATE public.users
       SET name = $1, email = $2, phone = $3
       WHERE id = $4 AND role = $5
       RETURNING id, name, email, phone, role, created_at`,
      [name, email, phone, userId, role]
    );
    return res.rows[0] || null;
  }

  const res = await db.query(
    `UPDATE users
     SET name = $1, phone = $2, email = $3
     WHERE id = $4
     RETURNING id, name, email, phone, role, created_at`,
    [name, phone, email, userId]
  );
  return res.rows[0] || null;
}

async function deleteUserById(userId, db = defaultDb) {
  await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
}

async function findAdminIds(db = defaultDb) {
  const res = await db.query(`SELECT id FROM public.users WHERE role = 'admin'`);
  return res.rows.map((r) => r.id);
}

async function countPatients(db = defaultDb) {
  const res = await db.query(`SELECT COUNT(*)::int AS count FROM users WHERE role = 'patient'`);
  return res.rows[0].count;
}

module.exports = {
  findByPhoneOrEmailCandidates,
  findConflictExcludingUser,
  findCombinedConflictExcludingUser,
  findForLogin,
  createUser,
  lockByIdAndRole,
  findSessionStateById,
  findByIdForAdminReset,
  resetPasswordByAdmin,
  findCredentialsByIdAndRole,
  updatePasswordByIdAndRole,
  updateNameByIdAndRole,
  updateIdentityById,
  deleteUserById,
  findAdminIds,
  countPatients,
};
