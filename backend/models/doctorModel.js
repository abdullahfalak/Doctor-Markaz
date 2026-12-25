const defaultDb = require("../config/db");
const { resolveBoundedPagination, buildPaginatedResult } = require("../middleware/validationMiddleware");
const { LEGACY_NON_PESHAWAR_AREAS } = require("../utils/locationUtils");

const PKT_TODAY_SQL = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date";

const PUBLIC_DOCTOR_BASE_SELECT = `
      doctors.id,
      users.name,
      specializations.name AS specialization,
      areas.name AS area,
      doctors.qualification,
      doctors.experience,
      doctors.consultation_fee,
      doctors.clinic_name,
      doctors.address,
      doctors.bio,
      doctors.profile_image,
      doctors.is_verified,
      COALESCE(to_jsonb(doctors)->>'verification_status', CASE WHEN doctors.is_verified THEN 'approved' ELSE 'not_submitted' END) AS verification_status,
      (to_jsonb(doctors)->>'verified_at')::timestamptz AS verified_at,
      COALESCE(doctors.supports_video, FALSE) AS supports_video,
      COALESCE((to_jsonb(doctors)->>'accepting_appointments')::boolean, TRUE) AS accepting_appointments,
      COALESCE((to_jsonb(doctors)->>'avg_consultation_minutes')::integer, 15) AS avg_consultation_minutes
`;

const PUBLIC_DOCTOR_LIVE_EXTRA_SELECT = `,
      COALESCE(ddq.is_clinic_open, FALSE) AS is_clinic_open,
      ddq.current_serving_token,
      (
        SELECT COUNT(*)::integer
        FROM appointments a
        WHERE a.doctor_id = doctors.id
          AND a.appointment_date = ${PKT_TODAY_SQL}
          AND a.status IN ('pending', 'confirmed')
          AND a.queue_status = 'waiting'
          AND a.check_in_time IS NOT NULL
      ) AS waiting_count,
      (
        SELECT COUNT(*)::integer
        FROM appointments a2
        WHERE a2.doctor_id = doctors.id
          AND a2.appointment_date = ${PKT_TODAY_SQL}
          AND a2.status IN ('pending', 'confirmed')
          AND a2.queue_status = 'in_consultation'
      ) AS in_consultation_count
`;

const PUBLIC_DOCTOR_BASE_JOINS = `
    FROM doctors
    JOIN users
      ON doctors.user_id = users.id
    LEFT JOIN specializations
      ON doctors.specialization_id = specializations.id
    LEFT JOIN areas
      ON doctors.area_id = areas.id
`;

const PUBLIC_DOCTOR_LIVE_JOINS = `
${PUBLIC_DOCTOR_BASE_JOINS}
    LEFT JOIN doctor_daily_queues ddq
      ON ddq.doctor_id = doctors.id
     AND ddq.queue_date = ${PKT_TODAY_SQL}
`;

async function queryPublicDoctorsWithFallback(buildSql, values = [], db = defaultDb) {
  try {
    const res = await db.query(buildSql(true), values);
    return res.rows;
  } catch (error) {
    if (error && error.code === "42P01") {
      const res = await db.query(buildSql(false), values);
      return res.rows;
    }
    throw error;
  }
}

async function listPublicApproved(optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 100,
      maxLimit: 200,
    }
  );
  const targetDb = db || defaultDb;
  const rowsPromise = queryPublicDoctorsWithFallback(
    (includeLive) => `
      SELECT
${PUBLIC_DOCTOR_BASE_SELECT}${includeLive ? PUBLIC_DOCTOR_LIVE_EXTRA_SELECT : ""}
${includeLive ? PUBLIC_DOCTOR_LIVE_JOINS : PUBLIC_DOCTOR_BASE_JOINS}
      WHERE doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
        AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($1::text[]))
      ORDER BY doctors.id DESC
      LIMIT $2 OFFSET $3
    `,
    [LEGACY_NON_PESHAWAR_AREAS, limit, offset],
    targetDb
  );

  if (!withMeta) {
    return rowsPromise;
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM doctors
     JOIN users ON doctors.user_id = users.id
     LEFT JOIN areas ON doctors.area_id = areas.id
     WHERE doctors.is_verified = TRUE
       AND COALESCE(doctors.verification_status, 'approved') = 'approved'
       AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($1::text[]))`,
    [LEGACY_NON_PESHAWAR_AREAS]
  );

  const [rows, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("doctors", rows, countRes.rows[0]?.total, { limit, offset });
}

async function searchPublicApproved(
  { area, specialization, name, limit, offset, withMeta } = {},
  db = defaultDb
) {
  const { limit: safeLimit, offset: safeOffset } = resolveBoundedPagination(
    { limit, offset },
    db,
    { defaultLimit: 100, maxLimit: 200 }
  );
  const targetDb = db || defaultDb;
  const values = [LEGACY_NON_PESHAWAR_AREAS];
  let filterSql = "";

  if (typeof name === "string" && name.trim() !== "") {
    values.push(`%${name.trim()}%`);
    filterSql += ` AND users.name ILIKE $${values.length}`;
  }

  if (typeof area === "string" && area.trim() !== "") {
    values.push(area.trim());
    filterSql += ` AND areas.name = $${values.length}`;
  }

  if (typeof specialization === "string" && specialization.trim() !== "") {
    values.push(specialization.trim());
    filterSql += ` AND specializations.name = $${values.length}`;
  }

  const countValues = [...values];
  values.push(safeLimit, safeOffset);
  const limitParam = values.length - 1;
  const offsetParam = values.length;

  const rowsPromise = queryPublicDoctorsWithFallback(
    (includeLive) => `
      SELECT
${PUBLIC_DOCTOR_BASE_SELECT}${includeLive ? PUBLIC_DOCTOR_LIVE_EXTRA_SELECT : ""}
${includeLive ? PUBLIC_DOCTOR_LIVE_JOINS : PUBLIC_DOCTOR_BASE_JOINS}
      WHERE doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
        AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($1::text[]))${filterSql}
      ORDER BY doctors.id DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `,
    values,
    targetDb
  );

  if (!withMeta) {
    return rowsPromise;
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
${PUBLIC_DOCTOR_BASE_JOINS}
     WHERE doctors.is_verified = TRUE
       AND COALESCE(doctors.verification_status, 'approved') = 'approved'
       AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($1::text[]))${filterSql}`,
    countValues
  );

  const [rows, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("doctors", rows, countRes.rows[0]?.total, {
    limit: safeLimit,
    offset: safeOffset,
  });
}

async function findPublicApprovedById(doctorId, db = defaultDb) {
  const rows = await queryPublicDoctorsWithFallback(
    (includeLive) => `
      SELECT
${PUBLIC_DOCTOR_BASE_SELECT}${includeLive ? PUBLIC_DOCTOR_LIVE_EXTRA_SELECT : ""}
${includeLive ? PUBLIC_DOCTOR_LIVE_JOINS : PUBLIC_DOCTOR_BASE_JOINS}
      WHERE doctors.id = $1
        AND doctors.is_verified = TRUE
        AND COALESCE(doctors.verification_status, 'approved') = 'approved'
        AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($2::text[]))
    `,
    [doctorId, LEGACY_NON_PESHAWAR_AREAS],
    db
  );
  return rows[0] || null;
}

async function listBatchAvailabilityActive(doctorIds, db = defaultDb) {
  if (!Array.isArray(doctorIds) || doctorIds.length === 0) return [];
  const res = await db.query(
    `SELECT doctor_id, day_of_week, start_time, end_time
     FROM doctor_availability
     WHERE doctor_id = ANY($1::integer[])
       AND is_available = TRUE
     ORDER BY doctor_id ASC, day_of_week ASC, start_time ASC`,
    [doctorIds]
  );
  return res.rows;
}

async function listBatchBookedWindowPkt(doctorIds, daysAhead = 7, db = defaultDb) {
  if (!Array.isArray(doctorIds) || doctorIds.length === 0) return { clock: null, booked: [] };
  const clockRes = await db.query(
    `SELECT TO_CHAR(${PKT_TODAY_SQL}, 'YYYY-MM-DD') AS today_pkt,
            TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::time, 'HH24:MI:SS') AS now_time_pkt,
            EXTRACT(DOW FROM ${PKT_TODAY_SQL})::integer AS today_dow,
            ARRAY(
              SELECT json_build_object(
                'date', TO_CHAR((${PKT_TODAY_SQL} + g), 'YYYY-MM-DD'),
                'dow', EXTRACT(DOW FROM (${PKT_TODAY_SQL} + g))::integer
              )
              FROM generate_series(0, $1::integer - 1) AS g
            ) AS window_days`,
    [daysAhead]
  );
  const bookedRes = await db.query(
    `SELECT doctor_id,
            TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
            TO_CHAR(appointment_time, 'HH24:MI') AS appointment_time
     FROM appointments
     WHERE doctor_id = ANY($1::integer[])
       AND appointment_date >= ${PKT_TODAY_SQL}
       AND appointment_date < (${PKT_TODAY_SQL} + $2::integer)
       AND status IN ('pending', 'confirmed')`,
    [doctorIds, daysAhead]
  );
  return {
    windowDays: clockRes.rows[0]?.window_days || [],
    nowTimePkt: clockRes.rows[0]?.now_time_pkt || "00:00:00",
    booked: bookedRes.rows,
  };
}

async function isPublicApprovedById(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT doctors.id
     FROM doctors
     LEFT JOIN areas ON doctors.area_id = areas.id
     WHERE doctors.id = $1
       AND doctors.is_verified = TRUE
       AND COALESCE(doctors.verification_status, 'approved') = 'approved'
       AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($2::text[]))`,
    [doctorId, LEGACY_NON_PESHAWAR_AREAS]
  );
  return res.rows.length > 0;
}

async function findPublicQueueConfigById(doctorId, db = defaultDb) {
  try {
    const res = await db.query(
      `SELECT doctors.id,
              COALESCE(doctors.accepting_appointments, TRUE) AS accepting_appointments,
              COALESCE(doctors.avg_consultation_minutes, 15)::integer AS avg_consultation_minutes
       FROM doctors
       LEFT JOIN areas ON doctors.area_id = areas.id
       WHERE doctors.id = $1
         AND doctors.is_verified = TRUE
         AND COALESCE(doctors.verification_status, 'approved') = 'approved'
         AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($2::text[]))`,
      [doctorId, LEGACY_NON_PESHAWAR_AREAS]
    );
    return res.rows[0] || null;
  } catch (error) {
    if (error && error.code === "42703") {
      const fallbackRes = await db.query(
        `SELECT doctors.id,
                TRUE AS accepting_appointments,
                15 AS avg_consultation_minutes
         FROM doctors
         LEFT JOIN areas ON doctors.area_id = areas.id
         WHERE doctors.id = $1
           AND doctors.is_verified = TRUE
           AND COALESCE(doctors.verification_status, 'approved') = 'approved'
           AND (areas.name IS NULL OR LOWER(TRIM(areas.name)) <> ALL($2::text[]))`,
        [doctorId, LEGACY_NON_PESHAWAR_AREAS]
      );
      return fallbackRes.rows[0] || null;
    }
    throw error;
  }
}

async function findApprovedWithVideoFlag(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status,
            COALESCE(supports_video, FALSE) AS supports_video
     FROM doctors
     WHERE id = $1
       AND is_verified = TRUE
       AND COALESCE(verification_status, 'approved') = 'approved'`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function findDoctorVerificationById(doctorId, db = defaultDb, { forShare = false } = {}) {
  const lockSuffix = forShare ? " FOR SHARE" : "";
  const res = await db.query(
    `SELECT id, is_verified,
            COALESCE(verification_status, 'approved') AS verification_status,
            COALESCE((to_jsonb(doctors)->>'accepting_appointments')::boolean, TRUE) AS accepting_appointments,
            COALESCE(consultation_fee, 0)::numeric(10,2) AS consultation_fee
     FROM doctors WHERE id = $1${lockSuffix}`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function findByUserId(userId, db = defaultDb) {
  const res = await db.query(`SELECT id FROM doctors WHERE user_id = $1`, [userId]);
  return res.rows[0] || null;
}

async function findVerificationStatusByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, is_verified, COALESCE(verification_status, 'approved') AS verification_status
     FROM doctors
     WHERE user_id = $1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function lockProfileByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT doc.id, doc.user_id, doc.is_verified,
            COALESCE(doc.verification_status, CASE WHEN doc.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
     FROM public.doctors doc
     JOIN public.users u ON doc.user_id = u.id
     WHERE doc.user_id = $1 AND u.role = 'doctor'
     FOR UPDATE`,
    [userId]
  );
  return res.rows[0] || null;
}

async function getOwnProfileByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       d.id,
       d.user_id,
       u.name,
       u.email,
       u.phone,
       u.role,
       d.specialization_id,
       s.name AS specialization,
       d.area_id,
       a.name AS area,
       d.qualification,
       d.experience,
       d.consultation_fee,
       d.clinic_name,
       d.address,
       d.bio,
       d.profile_image,
       d.is_verified,
       d.pmdc_number,
       TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status,
       d.rejection_reason,
       d.correction_notes,
       COALESCE(d.supports_video, FALSE) AS supports_video,
       d.created_at
     FROM public.doctors d
     JOIN public.users u ON d.user_id = u.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.areas a ON d.area_id = a.id
     WHERE d.user_id = $1 AND u.role = 'doctor'
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function updateOwnProfile(userId, data, db = defaultDb) {
  await db.query(
    `UPDATE public.doctors
     SET specialization_id = $1,
         area_id = $2,
         qualification = $3,
         experience = $4,
         consultation_fee = $5,
         clinic_name = $6,
         address = $7,
         bio = $8,
         profile_image = $9,
         supports_video = COALESCE($10, supports_video)
     WHERE user_id = $11`,
    [
      data.specialization_id,
      data.area_id,
      data.qualification,
      data.experience,
      data.consultation_fee,
      data.clinic_name,
      data.address,
      data.bio,
      data.profile_image,
      data.supports_video,
      userId,
    ]
  );
}

async function findWithAreaForAlternatives(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       d.id,
       u.name,
       d.specialization_id,
       s.name AS specialization,
       d.area_id,
       a.name AS area,
       a.latitude,
       a.longitude,
       d.is_verified,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
     FROM doctors d
     JOIN users u ON d.user_id = u.id
     LEFT JOIN specializations s ON d.specialization_id = s.id
     LEFT JOIN areas a ON d.area_id = a.id
     WHERE d.id = $1
       AND (a.name IS NULL OR LOWER(TRIM(a.name)) <> ALL($2::text[]))`,
    [doctorId, LEGACY_NON_PESHAWAR_AREAS]
  );
  return res.rows[0] || null;
}

async function findAlternativeCandidates({ excludedDoctorId, lat, lng, specializationId }, db = defaultDb) {
  const res = await db.query(
    `SELECT
       d.id,
       u.name,
       s.name AS specialization,
       a.name AS area,
       d.area_id,
       d.consultation_fee,
       d.profile_image,
       ROUND(
         (6371.0 * 2 * asin(
           sqrt(
             power(sin(radians((a.latitude - $2::numeric) / 2)), 2) +
             cos(radians($2::numeric)) * cos(radians(a.latitude)) *
             power(sin(radians((a.longitude - $3::numeric) / 2)), 2)
           )
         ))::numeric,
         1
       ) AS distance_km
     FROM doctors d
     JOIN users u ON d.user_id = u.id
     LEFT JOIN specializations s ON d.specialization_id = s.id
     LEFT JOIN areas a ON d.area_id = a.id
     WHERE d.id != $1
       AND d.specialization_id = $4
       AND d.is_verified = TRUE
       AND COALESCE(d.verification_status, 'approved') = 'approved'
       AND a.latitude IS NOT NULL
       AND a.longitude IS NOT NULL
       AND LOWER(TRIM(a.name)) <> ALL($5::text[])
     ORDER BY distance_km ASC, d.consultation_fee ASC, d.id ASC`,
    [excludedDoctorId, lat, lng, specializationId, LEGACY_NON_PESHAWAR_AREAS]
  );
  return res.rows;
}

async function getAvailabilityAll(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, day_of_week, start_time, end_time, is_available
     FROM doctor_availability
     WHERE doctor_id = $1
     ORDER BY day_of_week ASC, start_time ASC`,
    [doctorId]
  );
  return res.rows;
}

async function getAvailabilityActive(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, day_of_week, start_time, end_time, is_available
     FROM doctor_availability
     WHERE doctor_id = $1 AND is_available = TRUE
     ORDER BY day_of_week ASC, start_time ASC`,
    [doctorId]
  );
  return res.rows;
}

async function getAvailabilityForDay(doctorId, dow, db = defaultDb) {
  const res = await db.query(
    `SELECT start_time, end_time, is_available
     FROM doctor_availability
     WHERE doctor_id = $1 AND day_of_week = $2 AND is_available = TRUE
     ORDER BY start_time ASC`,
    [doctorId, dow]
  );
  return res.rows;
}

async function replaceAvailability(doctorId, items, db = defaultDb) {
  await db.query(`DELETE FROM doctor_availability WHERE doctor_id = $1`, [doctorId]);
  for (const item of items) {
    await db.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES ($1, $2, $3, $4, $5)`,
      [doctorId, Number(item.day_of_week), item.start_time, item.end_time, item.is_available]
    );
  }
}

async function getAvailabilitySettingsByUserId(userId, db = defaultDb) {
  try {
    const res = await db.query(
      `SELECT d.id,
              COALESCE(d.accepting_appointments, TRUE) AS accepting_appointments,
              COALESCE(d.avg_consultation_minutes, 15)::integer AS avg_consultation_minutes
       FROM public.doctors d
       JOIN public.users u ON d.user_id = u.id
       WHERE d.user_id = $1 AND u.role = 'doctor'
       LIMIT 1`,
      [userId]
    );
    return res.rows[0] || null;
  } catch (error) {
    if (error && error.code === "42703") {
      const fallback = await db.query(
        `SELECT d.id,
                TRUE AS accepting_appointments,
                15 AS avg_consultation_minutes
         FROM public.doctors d
         JOIN public.users u ON d.user_id = u.id
         WHERE d.user_id = $1 AND u.role = 'doctor'
         LIMIT 1`,
        [userId]
      );
      return fallback.rows[0] || null;
    }
    throw error;
  }
}

async function updateAvailabilitySettingsByDoctorId(
  { doctorId, acceptingAppointments = null, avgConsultationMinutes = null },
  db = defaultDb
) {
  const res = await db.query(
    `UPDATE public.doctors
     SET accepting_appointments = COALESCE($1::boolean, accepting_appointments),
         avg_consultation_minutes = COALESCE($2::smallint, avg_consultation_minutes)
     WHERE id = $3
     RETURNING accepting_appointments,
               avg_consultation_minutes::integer AS avg_consultation_minutes`,
    [acceptingAppointments, avgConsultationMinutes, doctorId]
  );
  return res.rows[0] || null;
}

async function findAvailabilitySlotCover({ doctorId, appointmentDate, appointmentTime }, db = defaultDb) {
  const res = await db.query(
    `SELECT id, start_time, end_time
     FROM doctor_availability
     WHERE doctor_id = $1
       AND day_of_week = EXTRACT(DOW FROM $2::date)::integer
       AND is_available = TRUE
       AND start_time <= $3::time
       AND end_time > $3::time
     LIMIT 1`,
    [doctorId, appointmentDate, appointmentTime]
  );
  return res.rows[0] || null;
}

// Admin doctor management queries
async function countStats(db = defaultDb) {
  const totalRes = await db.query(`SELECT COUNT(*)::int AS count FROM doctors`);
  const verifiedRes = await db.query(
    `SELECT COUNT(*)::int AS count FROM doctors WHERE is_verified = TRUE`
  );
  return {
    total_doctors: totalRes.rows[0].count,
    verified_doctors: verifiedRes.rows[0].count,
  };
}

async function listAdminDoctors(optionsOrDb, maybeDb = defaultDb) {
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
      doctors.id,
      doctors.user_id,
      users.name,
      users.email,
      users.phone,
      specializations.name AS specialization,
      doctors.specialization_id,
      areas.name AS area,
      doctors.area_id,
      doctors.qualification,
      doctors.experience,
      doctors.consultation_fee,
      doctors.clinic_name,
      doctors.address,
      doctors.bio,
      doctors.profile_image,
      doctors.is_verified,
      doctors.pmdc_number,
      TO_CHAR(doctors.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
      COALESCE(doctors.verification_status, CASE WHEN doctors.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status
    FROM doctors
    JOIN users
      ON doctors.user_id = users.id
    LEFT JOIN specializations
      ON doctors.specialization_id = specializations.id
    LEFT JOIN areas
      ON doctors.area_id = areas.id
    ORDER BY doctors.id DESC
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
     FROM doctors
     JOIN users ON doctors.user_id = users.id`
  );
  const [res, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("doctors", res.rows, countRes.rows[0]?.total, { limit, offset });
}

async function createAdminDoctor(fields, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO doctors (
       user_id, specialization_id, area_id, qualification, experience,
       consultation_fee, clinic_name, address, bio, profile_image,
       is_verified, verification_status, verification_submitted_at, verified_at, verified_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), $13, $14)
     RETURNING *`,
    [
      fields.userId,
      fields.specializationId,
      fields.areaId,
      fields.qualification,
      fields.experience,
      fields.consultationFee,
      fields.clinicName,
      fields.address,
      fields.bio,
      fields.profileImage,
      fields.isVerified,
      fields.verificationStatus,
      fields.verifiedAt,
      fields.verifiedBy,
    ]
  );
  return res.rows[0];
}

async function findWithUserDetailsById(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, d.specialization_id, d.area_id, d.qualification, d.clinic_name,
            COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS verification_status,
            u.name AS user_name, u.phone AS user_phone, u.email AS user_email
     FROM doctors d
     JOIN users u ON d.user_id = u.id
     WHERE d.id = $1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function updateAdminDoctorById(doctorId, fields, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctors
     SET specialization_id = $1,
         area_id = $2,
         qualification = $3,
         experience = $4,
         consultation_fee = $5,
         clinic_name = $6,
         address = $7,
         bio = $8,
         profile_image = $9
     WHERE id = $10
     RETURNING *`,
    [
      fields.specializationId,
      fields.areaId,
      fields.qualification,
      fields.experience,
      fields.consultationFee,
      fields.clinicName,
      fields.address,
      fields.bio,
      fields.profileImage,
      doctorId,
    ]
  );
  return res.rows[0] || null;
}

async function findStatusById(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, verification_status FROM doctors WHERE id = $1 LIMIT 1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function findUserInfoById(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, u.name
     FROM doctors d
     JOIN users u ON d.user_id = u.id
     WHERE d.id = $1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function legacyVerifyById(doctorId, adminUserId, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctors
     SET is_verified = TRUE,
         verification_status = 'approved',
         verified_at = COALESCE(verified_at, NOW()),
         verified_by = $2,
         rejection_reason = NULL,
         correction_notes = NULL,
         last_reviewed_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [doctorId, adminUserId]
  );
  return res.rows[0] || null;
}

async function legacyUnverifyById(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctors
     SET is_verified = FALSE,
         verification_status = 'pending',
         supports_video = FALSE,
         last_reviewed_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function deactivateById(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctors
     SET is_verified = FALSE,
         verification_status = 'suspended',
         supports_video = FALSE,
         last_reviewed_at = NOW()
     WHERE id = $1
     RETURNING id, is_verified, verification_status`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function lockUserInfoForDelete(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT d.id, d.user_id, u.name
     FROM doctors d
     JOIN users u ON d.user_id = u.id
     WHERE d.id = $1
     FOR UPDATE OF d`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function countFinancialReferencesForDoctor({ doctorId, userId }, db = defaultDb) {
  const regRes = await db.query(
    `SELECT
       to_regclass('public.appointment_payments') AS ap_tbl,
       to_regclass('public.doctor_payment_methods') AS dpm_tbl,
       to_regclass('public.payment_transactions') AS pt_tbl`
  );
  const regs = regRes.rows[0] || {};
  let total = 0;

  if (regs.ap_tbl && regs.dpm_tbl) {
    const res = await db.query(
      `SELECT COUNT(*)::int AS count
       FROM public.appointment_payments ap
       LEFT JOIN public.doctor_payment_methods dpm
         ON dpm.id = ap.doctor_payment_method_id
       WHERE dpm.doctor_id = $1
          OR ap.verified_by = $2
          OR ap.created_by = $2`,
      [doctorId, userId]
    );
    total += Number(res.rows[0]?.count || 0);
  } else if (regs.ap_tbl) {
    const res = await db.query(
      `SELECT COUNT(*)::int AS count
       FROM public.appointment_payments
       WHERE verified_by = $1 OR created_by = $1`,
      [userId]
    );
    total += Number(res.rows[0]?.count || 0);
  }

  if (regs.pt_tbl) {
    const res = await db.query(
      `SELECT COUNT(*)::int AS count
       FROM public.payment_transactions pt
       LEFT JOIN public.appointments a ON a.id = pt.appointment_id
       WHERE a.doctor_id = $1 OR pt.actor_user_id = $2`,
      [doctorId, userId]
    );
    total += Number(res.rows[0]?.count || 0);
  }

  return total;
}

async function countExternalVerificationDocsUploadedByUser(doctorId, userId, db = defaultDb) {
  const regRes = await db.query(
    `SELECT to_regclass('public.doctor_verification_documents') AS docs_tbl`
  );
  if (!regRes.rows[0]?.docs_tbl) return 0;

  const res = await db.query(
    `SELECT COUNT(*)::int AS count
     FROM public.doctor_verification_documents
     WHERE uploaded_by = $1 AND doctor_id <> $2`,
    [userId, doctorId]
  );
  return Number(res.rows[0]?.count || 0);
}

async function deleteUnusedPaymentMethodsByDoctorId(doctorId, db = defaultDb) {
  const regRes = await db.query(
    `SELECT to_regclass('public.doctor_payment_methods') AS dpm_tbl`
  );
  if (!regRes.rows[0]?.dpm_tbl) return;
  await db.query(`DELETE FROM public.doctor_payment_methods WHERE doctor_id = $1`, [doctorId]);
}

async function deleteDoctorAndAvailability(doctorId, db = defaultDb) {
  await db.query(`DELETE FROM doctor_availability WHERE doctor_id = $1`, [doctorId]);
  await deleteUnusedPaymentMethodsByDoctorId(doctorId, db);
  await db.query(`DELETE FROM doctors WHERE id = $1`, [doctorId]);
}

async function updateConsultationFeeByUserId(userId, consultationFee, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.doctors d
     SET consultation_fee = $1::numeric(10,2)
     FROM public.users u
     WHERE d.user_id = u.id
       AND d.user_id = $2
       AND u.role = 'doctor'
     RETURNING d.id, d.user_id, d.consultation_fee`,
    [consultationFee, userId]
  );
  return res.rows[0] || null;
}

module.exports = {
  listPublicApproved,
  searchPublicApproved,
  findPublicApprovedById,
  listBatchAvailabilityActive,
  listBatchBookedWindowPkt,
  isPublicApprovedById,
  findPublicQueueConfigById,
  findApprovedWithVideoFlag,
  findDoctorVerificationById,
  findByUserId,
  findVerificationStatusByUserId,
  lockProfileByUserId,
  getOwnProfileByUserId,
  updateOwnProfile,
  updateConsultationFeeByUserId,
  findWithAreaForAlternatives,
  findAlternativeCandidates,
  getAvailabilityAll,
  getAvailabilityActive,
  getAvailabilityForDay,
  replaceAvailability,
  getAvailabilitySettingsByUserId,
  updateAvailabilitySettingsByDoctorId,
  findAvailabilitySlotCover,
  countStats,
  listAdminDoctors,
  createAdminDoctor,
  findWithUserDetailsById,
  updateAdminDoctorById,
  findStatusById,
  findUserInfoById,
  lockUserInfoForDelete,
  countFinancialReferencesForDoctor,
  countExternalVerificationDocsUploadedByUser,
  deleteUnusedPaymentMethodsByDoctorId,
  legacyVerifyById,
  legacyUnverifyById,
  deactivateById,
  deleteDoctorAndAvailability,
};
