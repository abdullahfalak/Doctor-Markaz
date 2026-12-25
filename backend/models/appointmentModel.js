const defaultDb = require("../config/db");
const { resolveBoundedPagination, buildPaginatedResult } = require("../middleware/validationMiddleware");

const PKT_TODAY_SQL = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date";
const ACTIVE_FIRST_APPOINTMENT_ORDER_SQL = `
  CASE
    WHEN appointments.appointment_date >= ${PKT_TODAY_SQL}
     AND appointments.status IN ('pending', 'confirmed') THEN 0
    ELSE 1
  END ASC,
  CASE
    WHEN appointments.appointment_date >= ${PKT_TODAY_SQL}
     AND appointments.status IN ('pending', 'confirmed')
    THEN appointments.appointment_date
    ELSE NULL
  END ASC NULLS LAST,
  CASE
    WHEN appointments.appointment_date >= ${PKT_TODAY_SQL}
     AND appointments.status IN ('pending', 'confirmed')
    THEN appointments.appointment_time
    ELSE NULL
  END ASC NULLS LAST,
  CASE
    WHEN appointments.appointment_date >= ${PKT_TODAY_SQL}
     AND appointments.status IN ('pending', 'confirmed')
    THEN appointments.id
    ELSE NULL
  END ASC NULLS LAST,
  appointments.appointment_date DESC,
  appointments.appointment_time DESC,
  appointments.id DESC
`;

function resolveAppointmentScopeFilterSql(optionsOrDb) {
  if (!optionsOrDb || typeof optionsOrDb.query === "function") {
    return "";
  }
  const scope = String(optionsOrDb.scope || "all").trim().toLowerCase();
  if (scope === "upcoming") {
    return ` AND appointments.appointment_date >= ${PKT_TODAY_SQL} AND appointments.status IN ('pending', 'confirmed')`;
  }
  if (scope === "history") {
    return ` AND NOT (appointments.appointment_date >= ${PKT_TODAY_SQL} AND appointments.status IN ('pending', 'confirmed'))`;
  }
  return "";
}
const PKT_NOW_TIME_SQL = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::time";

// Deterministic numeric + suffix ordering for tokens like "1", "2", "10", "1-A", "1-AA"
const TOKEN_ORDER_SQL = (alias = "appointments") =>
  `COALESCE(NULLIF(substring(${alias}.token_number from '^[0-9]+'), ''), '0')::integer ASC, ` +
  `LENGTH(COALESCE(substring(${alias}.token_number from '^[0-9]+-(.+)$'), '')) ASC, ` +
  `COALESCE(substring(${alias}.token_number from '^[0-9]+-(.+)$'), '') ASC, ` +
  `${alias}.id ASC`;

const TOKEN_TUPLE_SQL = (alias) =>
  `(COALESCE(NULLIF(substring(${alias}.token_number from '^[0-9]+'), ''), '0')::integer, ` +
  `LENGTH(COALESCE(substring(${alias}.token_number from '^[0-9]+-(.+)$'), '')), ` +
  `COALESCE(substring(${alias}.token_number from '^[0-9]+-(.+)$'), ''), ` +
  `${alias}.id)`;

async function checkSlotClock({ appointmentDate, appointmentTime, requireFutureTimePkt }, db = defaultDb) {
  if (requireFutureTimePkt) {
    const res = await db.query(
      `SELECT (
         ($1::date + $2::time) > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')
       ) AS is_future_slot`,
      [appointmentDate, appointmentTime]
    );
    return { isFutureSlot: Boolean(res.rows[0]?.is_future_slot) };
  }

  const res = await db.query(
    `SELECT $1::date >= ${PKT_TODAY_SQL} AS is_future_or_today`,
    [appointmentDate]
  );
  return { isFutureOrToday: Boolean(res.rows[0]?.is_future_or_today) };
}

async function acquireDoctorDateSlotLock(doctorId, appointmentDate, db = defaultDb) {
  await db.query(
    `SELECT pg_advisory_xact_lock($1::integer, hashtext($2::text))`,
    [doctorId, appointmentDate]
  );
}

async function findConflictingBookedSlot({ doctorId, appointmentDate, appointmentTime, excludeAppointmentId = null }, db = defaultDb) {
  const res = await db.query(
    `SELECT id
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND appointment_time = $3::time
       AND status IN ('pending', 'confirmed')
       AND ($4::integer IS NULL OR id <> $4::integer)
     LIMIT 1`,
    [doctorId, appointmentDate, appointmentTime, excludeAppointmentId]
  );
  return res.rows[0] || null;
}

async function findMatchingTokens({ doctorId, appointmentDate, baseToken, excludeAppointmentId = null }, db = defaultDb) {
  const res = await db.query(
    `SELECT token_number FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND ($5::integer IS NULL OR id <> $5::integer)
       AND (token_number = $3 OR token_number LIKE $4)`,
    [doctorId, appointmentDate, String(baseToken), `${baseToken}-%`, excludeAppointmentId]
  );
  return res.rows.map((r) => r.token_number);
}

async function createAppointment(fields, db = defaultDb) {
  const hasFamilyMember =
    fields.familyMemberId !== undefined && fields.familyMemberId !== null;
  const parsedFamilyMemberId = hasFamilyMember ? Number(fields.familyMemberId) : null;

  const params = [
    fields.patientId,
    fields.doctorId,
    fields.appointmentDate,
    fields.appointmentTime,
    fields.reason,
    fields.assignedToken,
    fields.consultationMode,
    fields.videoProvider,
  ];

  const fallbackInsert = async () => {
    const insertCols = [
      "patient_id",
      "doctor_id",
      "appointment_date",
      "appointment_time",
      "status",
      "reason",
      "token_number",
      "queue_status",
      "consultation_mode",
      "video_provider",
      "video_call_status",
      ...(hasFamilyMember ? ["family_member_id"] : []),
    ];
    const insertValues = [
      "$1",
      "$2",
      "$3::date",
      "$4::time",
      "'pending'",
      "$5",
      "$6",
      "'booked'",
      "$7",
      "$8",
      "'not_started'",
      ...(hasFamilyMember ? ["$9::bigint"] : []),
    ];
    const fallbackParams = hasFamilyMember ? [...params, parsedFamilyMemberId] : params;

    const fallback = await db.query(
      `INSERT INTO appointments (
         ${insertCols.join(",\n         ")}
       )
       VALUES (${insertValues.join(", ")})
       RETURNING id, patient_id, doctor_id,
                 ${hasFamilyMember ? "family_member_id," : ""}
                 TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
                 appointment_time,
                 (appointment_date = ${PKT_TODAY_SQL}) AS is_today,
                 status, reason, token_number, queue_status,
                 consultation_mode, video_provider, video_call_status, created_at`,
      fallbackParams
    );
    return fallback.rows[0];
  };

  if (!fields.includeConsultationFee) {
    return fallbackInsert();
  }

  const consultationFeeValue = Number(Number(fields.consultationFee || 0).toFixed(2));
  await db.query("SAVEPOINT appt_insert_sp");
  try {
    const insertCols = [
      "patient_id",
      "doctor_id",
      "appointment_date",
      "appointment_time",
      "status",
      "reason",
      "token_number",
      "queue_status",
      "consultation_mode",
      "video_provider",
      "video_call_status",
      "consultation_fee",
      ...(hasFamilyMember ? ["family_member_id"] : []),
    ];
    const insertValues = [
      "$1",
      "$2",
      "$3::date",
      "$4::time",
      "'pending'",
      "$5",
      "$6",
      "'booked'",
      "$7",
      "$8",
      "'not_started'",
      "$9::numeric(10,2)",
      ...(hasFamilyMember ? ["$10::bigint"] : []),
    ];
    const insertParams = hasFamilyMember
      ? [...params, consultationFeeValue, parsedFamilyMemberId]
      : [...params, consultationFeeValue];

    const res = await db.query(
      `INSERT INTO appointments (
         ${insertCols.join(",\n         ")}
       )
       VALUES (${insertValues.join(", ")})
       RETURNING id, patient_id, doctor_id,
                 ${hasFamilyMember ? "family_member_id," : ""}
                 TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
                 appointment_time,
                 (appointment_date = ${PKT_TODAY_SQL}) AS is_today,
                 status, reason, token_number, queue_status,
                 consultation_mode, video_provider, video_call_status,
                 consultation_fee::float8 AS consultation_fee, created_at`,
      insertParams
    );
    await db.query("RELEASE SAVEPOINT appt_insert_sp");
    return res.rows[0];
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT appt_insert_sp").catch(() => {});
    if (error && (error.code === "42703" || error.code === "25P02")) {
      await db.query("RELEASE SAVEPOINT appt_insert_sp").catch(() => {});
      return fallbackInsert();
    }
    throw error;
  }
}

async function setVideoRoomName(appointmentId, roomName, db = defaultDb) {
  await db.query(`UPDATE appointments SET video_room_name = $1 WHERE id = $2`, [
    roomName,
    appointmentId,
  ]);
}

async function listByPatientUserId(userId, optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 100,
      maxLimit: 200,
    }
  );
  const scopeFilterSql = resolveAppointmentScopeFilterSql(optionsOrDb);
  const targetDb = db || defaultDb;
  const buildQuery = (avgConsultExpr, includePayments) => `SELECT
       appointments.id,
       appointments.doctor_id,
       (to_jsonb(appointments)->>'family_member_id')::bigint AS family_member_id,
       doctors.is_verified AS doctor_is_verified,
       COALESCE(doctors.verification_status, 'approved') AS doctor_verification_status,
       users.name AS doctor_name,
       specializations.name AS specialization,
       areas.name AS area,
       doctors.clinic_name,
       doctors.address,
       doctors.profile_image,
       ${includePayments
         ? "COALESCE(appointments.consultation_fee, doctors.consultation_fee, 0)::float8"
         : "COALESCE(doctors.consultation_fee, 0)::float8"} AS consultation_fee,
       ${includePayments ? "ap.id AS payment_id," : "NULL::bigint AS payment_id,"}
       ${includePayments ? "COALESCE(ap.payment_method, 'cash') AS payment_method," : "'cash'::text AS payment_method,"}
       ${includePayments ? "COALESCE(ap.status, 'pending') AS payment_status," : "'pending'::text AS payment_status,"}
       ${includePayments ? "ap.transaction_reference AS payment_reference," : "NULL::text AS payment_reference,"}
       ${includePayments ? "ap.paid_at AS payment_paid_at," : "NULL::timestamptz AS payment_paid_at,"}
       ${includePayments ? "ap.verified_at AS payment_verified_at," : "NULL::timestamptz AS payment_verified_at,"}
       ${avgConsultExpr} AS avg_consultation_minutes,
       TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       appointments.appointment_time,
       (appointments.appointment_date = ${PKT_TODAY_SQL}) AS is_today,
       appointments.status,
       appointments.reason,
       appointments.token_number,
       appointments.queue_status,
       appointments.check_in_time,
       COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(appointments.video_provider, 'webrtc_p2p') AS video_provider,
       COALESCE(appointments.video_call_status, 'not_started') AS video_call_status,
       appointments.video_started_at,
       appointments.video_ended_at,
       (to_jsonb(appointments)->>'video_patient_waiting_at')::timestamptz AS video_patient_waiting_at,
       (to_jsonb(appointments)->>'video_doctor_ready_at')::timestamptz AS video_doctor_ready_at,
       appointments.created_at,
       COALESCE(ddq.is_clinic_open, FALSE) AS is_clinic_open,
       ddq.current_serving_token,
       (
         SELECT COUNT(*)::integer
         FROM appointments a2
         WHERE a2.doctor_id = appointments.doctor_id
           AND a2.appointment_date = appointments.appointment_date
           AND a2.status IN ('pending', 'confirmed')
           AND a2.queue_status = 'waiting'
           AND a2.check_in_time IS NOT NULL
           AND (
             a2.appointment_time < appointments.appointment_time
             OR (
               a2.appointment_time = appointments.appointment_time
               AND ${TOKEN_TUPLE_SQL("a2")} < ${TOKEN_TUPLE_SQL("appointments")}
             )
           )
       ) AS patients_ahead,
       (
         SELECT COUNT(*)::integer
         FROM appointments a3
         WHERE a3.doctor_id = appointments.doctor_id
           AND a3.appointment_date = appointments.appointment_date
           AND a3.status IN ('pending', 'confirmed')
           AND a3.queue_status = 'waiting'
           AND a3.check_in_time IS NOT NULL
       ) AS today_waiting_count,
       EXISTS (
         SELECT 1
         FROM appointments a4
         WHERE a4.doctor_id = appointments.doctor_id
           AND a4.appointment_date = appointments.appointment_date
           AND a4.status IN ('pending', 'confirmed')
           AND a4.queue_status = 'in_consultation'
           AND a4.id <> appointments.id
       ) AS has_active_consultation
     FROM appointments
     JOIN patients
       ON appointments.patient_id = patients.id
     JOIN doctors
       ON appointments.doctor_id = doctors.id
     JOIN users
       ON doctors.user_id = users.id
     LEFT JOIN specializations
       ON doctors.specialization_id = specializations.id
     LEFT JOIN areas
       ON doctors.area_id = areas.id
     LEFT JOIN doctor_daily_queues ddq
       ON ddq.doctor_id = appointments.doctor_id
      AND ddq.queue_date = appointments.appointment_date
     ${includePayments ? "LEFT JOIN appointment_payments ap ON ap.appointment_id = appointments.id" : ""}
     WHERE patients.user_id = $1${scopeFilterSql}
     ORDER BY
${ACTIVE_FIRST_APPOINTMENT_ORDER_SQL}
     LIMIT $2 OFFSET $3`;

  const fetchRows = async () => {
    try {
      const res = await targetDb.query(
        buildQuery("COALESCE(doctors.avg_consultation_minutes, 15)::integer", true),
        [userId, limit, offset]
      );
      return res.rows;
    } catch (error) {
      if (error && (error.code === "42703" || error.code === "42P01")) {
        try {
          const resNoPayments = await targetDb.query(
            buildQuery("COALESCE(doctors.avg_consultation_minutes, 15)::integer", false),
            [userId, limit, offset]
          );
          return resNoPayments.rows;
        } catch (innerError) {
          if (innerError && innerError.code === "42703") {
            const resLegacy = await targetDb.query(buildQuery("15", false), [userId, limit, offset]);
            return resLegacy.rows;
          }
          throw innerError;
        }
      }
      throw error;
    }
  };

  if (!withMeta) {
    return fetchRows();
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM appointments
     JOIN patients ON appointments.patient_id = patients.id
     JOIN doctors ON appointments.doctor_id = doctors.id
     JOIN users ON doctors.user_id = users.id
     WHERE patients.user_id = $1${scopeFilterSql}`,
    [userId]
  );
  const [rows, countRes] = await Promise.all([fetchRows(), countPromise]);
  return buildPaginatedResult("appointments", rows, countRes.rows[0]?.total, { limit, offset });
}

async function cancelByPatient({ appointmentId, patientId }, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET status = 'cancelled',
         queue_status = 'cancelled'
     WHERE id = $1
       AND patient_id = $2
       AND status IN ('pending', 'confirmed')
       AND COALESCE(queue_status, 'booked') NOT IN ('in_consultation', 'completed')
     RETURNING *`,
    [appointmentId, patientId]
  );
  return res.rows[0] || null;
}

async function listByDoctorId(doctorId, optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 100,
      maxLimit: 200,
    }
  );
  const scopeFilterSql = resolveAppointmentScopeFilterSql(optionsOrDb);
  const targetDb = db || defaultDb;
  const buildQuery = (includePayments, includeFamilyMembers = includePayments) => `SELECT
       appointments.id,
       appointments.patient_id,
       appointments.doctor_id,
       (to_jsonb(appointments)->>'family_member_id')::bigint AS family_member_id,
       ${includeFamilyMembers ? "fm.full_name AS family_member_name," : "NULL::text AS family_member_name,"}
       ${includeFamilyMembers ? "fm.relationship AS family_member_relationship," : "NULL::text AS family_member_relationship,"}
       doctors.is_verified AS doctor_is_verified,
       COALESCE(doctors.verification_status, 'approved') AS doctor_verification_status,
       COALESCE(users.name, appointments.guest_name) AS patient_name,
       COALESCE(users.phone, appointments.guest_phone) AS patient_phone,
       TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       appointments.appointment_time,
       (appointments.appointment_date > ${PKT_TODAY_SQL}) AS is_future,
       (appointments.appointment_date = ${PKT_TODAY_SQL}) AS is_today,
       appointments.status,
       appointments.reason,
       appointments.token_number,
       appointments.queue_status,
       appointments.check_in_time,
       COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(appointments.video_provider, 'webrtc_p2p') AS video_provider,
       COALESCE(appointments.video_call_status, 'not_started') AS video_call_status,
       appointments.video_started_at,
       appointments.video_ended_at,
       (to_jsonb(appointments)->>'video_patient_waiting_at')::timestamptz AS video_patient_waiting_at,
       (to_jsonb(appointments)->>'video_doctor_ready_at')::timestamptz AS video_doctor_ready_at,
       ${includePayments
         ? "COALESCE(appointments.consultation_fee, doctors.consultation_fee, 0)::float8 AS consultation_fee,"
         : "0::float8 AS consultation_fee,"}
       ${includePayments ? "ap.id AS payment_id," : "NULL::bigint AS payment_id,"}
       ${includePayments ? "COALESCE(ap.payment_method, 'cash') AS payment_method," : "'cash'::text AS payment_method,"}
       ${includePayments ? "COALESCE(ap.status, 'pending') AS payment_status," : "'pending'::text AS payment_status,"}
       ${includePayments ? "ap.transaction_reference AS payment_reference," : "NULL::text AS payment_reference,"}
       ${includePayments ? "ap.paid_at AS payment_paid_at," : "NULL::timestamptz AS payment_paid_at,"}
       appointments.created_at
     FROM appointments
     JOIN doctors
       ON appointments.doctor_id = doctors.id
     LEFT JOIN patients
       ON appointments.patient_id = patients.id
     LEFT JOIN users
       ON patients.user_id = users.id
     ${includeFamilyMembers
       ? "LEFT JOIN public.patient_family_members fm ON fm.id = (to_jsonb(appointments)->>'family_member_id')::bigint AND fm.patient_id = appointments.patient_id"
       : ""}
     ${includePayments ? "LEFT JOIN appointment_payments ap ON ap.appointment_id = appointments.id" : ""}
     WHERE appointments.doctor_id = $1${scopeFilterSql}
     ORDER BY
${ACTIVE_FIRST_APPOINTMENT_ORDER_SQL}
     LIMIT $2 OFFSET $3`;

  const fetchRows = async () => {
    try {
      const res = await targetDb.query(buildQuery(true, true), [doctorId, limit, offset]);
      return res.rows;
    } catch (error) {
      if (error && (error.code === "42703" || error.code === "42P01")) {
        const res = await targetDb.query(buildQuery(false, false), [doctorId, limit, offset]);
        return res.rows;
      }
      throw error;
    }
  };

  if (!withMeta) {
    return fetchRows();
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM appointments
     JOIN doctors ON appointments.doctor_id = doctors.id
     WHERE appointments.doctor_id = $1${scopeFilterSql}`,
    [doctorId]
  );
  const [rows, countRes] = await Promise.all([fetchRows(), countPromise]);
  return buildPaginatedResult("appointments", rows, countRes.rows[0]?.total, { limit, offset });
}

async function findDoctorFutureFlag({ appointmentId, doctorId }, db = defaultDb) {
  const res = await db.query(
    `SELECT
       id,
       appointment_date,
       (appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future
     FROM appointments
     WHERE id = $1 AND doctor_id = $2`,
    [appointmentId, doctorId]
  );
  return res.rows[0] || null;
}

async function updateStatusByDoctor({ status, appointmentId, doctorId, generatedRoomName }, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET status = $1,
         queue_status = CASE
           WHEN $1::varchar = 'completed' THEN 'completed'
           WHEN $1::varchar = 'cancelled' THEN 'cancelled'
           ELSE queue_status
         END,
         video_room_name = CASE
           WHEN $1::varchar = 'confirmed'
            AND COALESCE(consultation_mode, 'in_person') = 'online_video'
            AND video_room_name IS NULL
           THEN $4
           ELSE video_room_name
         END,
         video_call_status = CASE
           WHEN COALESCE(consultation_mode, 'in_person') = 'online_video'
            AND $1::varchar IN ('completed', 'cancelled')
            AND COALESCE(video_call_status, 'not_started') <> 'ended'
           THEN 'ended'
           ELSE COALESCE(video_call_status, 'not_started')
         END,
         video_ended_at = CASE
           WHEN COALESCE(consultation_mode, 'in_person') = 'online_video'
            AND $1::varchar = 'completed'
            AND video_ended_at IS NULL
           THEN NOW()
           ELSE video_ended_at
         END
     WHERE id = $2
       AND doctor_id = $3
     RETURNING id, patient_id, doctor_id,
               TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
               appointment_time, status, queue_status, token_number,
               check_in_time, reason,
               COALESCE(consultation_mode, 'in_person') AS consultation_mode,
               COALESCE(video_provider, 'webrtc_p2p') AS video_provider,
               COALESCE(video_call_status, 'not_started') AS video_call_status,
               video_started_at, video_ended_at, created_at`,
    [status, appointmentId, doctorId, generatedRoomName]
  );
  return res.rows[0] || null;
}

async function clearDailyQueueCurrentReference({ doctorId, appointmentId }, db = defaultDb) {
  await db.query(
    `UPDATE doctor_daily_queues
     SET current_appointment_id = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE doctor_id = $1 AND current_appointment_id = $2`,
    [doctorId, appointmentId]
  );
}

async function listBookedSlotsForDate({ doctorId, date }, db = defaultDb) {
  const dateCheck = await db.query(`SELECT TO_CHAR($1::date, 'YYYY-MM-DD') AS appointment_date`, [date]);
  const appointmentDate = dateCheck.rows[0]?.appointment_date;
  if (!appointmentDate) return null;

  const res = await db.query(
    `SELECT TO_CHAR(appointment_time, 'HH24:MI') AS appointment_time
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND status IN ('pending', 'confirmed')
     ORDER BY appointment_time ASC`,
    [doctorId, appointmentDate]
  );
  return {
    date: appointmentDate,
    booked_slots: res.rows.map((r) => r.appointment_time),
  };
}

async function checkCalendarDatePkt(appointmentDate, db = defaultDb) {
  const res = await db.query(
    `SELECT
       $1::date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS is_future_or_today,
       $1::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS is_today,
       TO_CHAR(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi', 'HH24:MI:SS') AS current_time_pkt,
       EXTRACT(DOW FROM $1::date)::integer AS day_of_week`,
    [appointmentDate]
  );
  return res.rows[0];
}

async function listBookedTimesSet({ doctorId, appointmentDate }, db = defaultDb) {
  const res = await db.query(
    `SELECT TO_CHAR(appointment_time, 'HH24:MI') AS appointment_time
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND status IN ('pending', 'confirmed')`,
    [doctorId, appointmentDate]
  );
  return new Set(res.rows.map((r) => r.appointment_time));
}

// Patient check-in & queues
async function findForPatientCheckIn({ appointmentId, patientId }, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id,
            TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
            appointment_time, status, queue_status, token_number,
            (appointment_date = ${PKT_TODAY_SQL}) AS is_today
     FROM appointments
     WHERE id = $1 AND patient_id = $2`,
    [appointmentId, patientId]
  );
  return res.rows[0] || null;
}

async function markCheckedInWaiting(appointmentId, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET queue_status = 'waiting',
         check_in_time = CURRENT_TIMESTAMP
     WHERE id = $1
       AND status IN ('pending', 'confirmed')
       AND COALESCE(queue_status, 'booked') = 'booked'
     RETURNING id, doctor_id, TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
               appointment_time, status, queue_status, token_number, check_in_time`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function getCurrentDateInfo(db = defaultDb) {
  const res = await db.query(
    `SELECT TO_CHAR(${PKT_TODAY_SQL}, 'YYYY-MM-DD') AS today,
            EXTRACT(DOW FROM ${PKT_TODAY_SQL})::integer AS dow`
  );
  return res.rows[0];
}

async function getDateOffsetInfo(dayOffset, db = defaultDb) {
  const res = await db.query(
    `SELECT TO_CHAR((${PKT_TODAY_SQL} + $1::integer), 'YYYY-MM-DD') AS check_date,
            EXTRACT(DOW FROM (${PKT_TODAY_SQL} + $1::integer))::integer AS check_dow,
            TO_CHAR(${PKT_NOW_TIME_SQL}, 'HH24:MI:SS') AS now_time`,
    [dayOffset]
  );
  return res.rows[0];
}

async function getQueueSessionByDate({ doctorId, queueDate }, db = defaultDb) {
  const res = await db.query(
    `SELECT is_clinic_open, current_serving_token, started_at, ended_at
     FROM doctor_daily_queues
     WHERE doctor_id = $1 AND queue_date = $2::date`,
    [doctorId, queueDate]
  );
  return res.rows[0] || null;
}

async function getTodayQueueCounts({ doctorId, today }, db = defaultDb) {
  const waitingRes = await db.query(
    `SELECT COUNT(*)::integer AS count
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND status IN ('pending', 'confirmed')
       AND queue_status = 'waiting'
       AND check_in_time IS NOT NULL`,
    [doctorId, today]
  );
  const inConsultRes = await db.query(
    `SELECT COUNT(*)::integer AS count
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND status IN ('pending', 'confirmed')
       AND queue_status = 'in_consultation'`,
    [doctorId, today]
  );
  const bookedRes = await db.query(
    `SELECT COUNT(*)::integer AS count
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND status IN ('pending', 'confirmed')`,
    [doctorId, today]
  );
  const completedRes = await db.query(
    `SELECT COUNT(*)::integer AS count
     FROM appointments
     WHERE doctor_id = $1
       AND appointment_date = $2::date
       AND queue_status = 'completed'`,
    [doctorId, today]
  );
  return {
    waiting_count: waitingRes.rows[0]?.count || 0,
    in_consultation_count: inConsultRes.rows[0]?.count || 0,
    total_booked: bookedRes.rows[0]?.count || 0,
    total_completed: completedRes.rows[0]?.count || 0,
  };
}

async function getTodayQueueSession(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, TO_CHAR(queue_date, 'YYYY-MM-DD') AS queue_date,
            is_clinic_open, current_serving_token, current_appointment_id, started_at, ended_at
     FROM doctor_daily_queues
     WHERE doctor_id = $1 AND queue_date = ${PKT_TODAY_SQL}`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function listTodayAppointmentsForDoctor(doctorId, db = defaultDb) {
  const buildQuery = (includeFamilyMembers) => `SELECT
       appointments.id,
       appointments.patient_id,
       appointments.doctor_id,
       (to_jsonb(appointments)->>'family_member_id')::bigint AS family_member_id,
       ${includeFamilyMembers ? "fm.full_name AS family_member_name," : "NULL::text AS family_member_name,"}
       ${includeFamilyMembers ? "fm.relationship AS family_member_relationship," : "NULL::text AS family_member_relationship,"}
       doctors.is_verified AS doctor_is_verified,
       COALESCE(doctors.verification_status, 'approved') AS doctor_verification_status,
       COALESCE(users.name, appointments.guest_name) AS patient_name,
       COALESCE(users.phone, appointments.guest_phone) AS patient_phone,
       TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       appointments.appointment_time,
       appointments.status,
       appointments.queue_status,
       appointments.token_number,
       appointments.check_in_time,
       appointments.reason,
       COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(appointments.video_call_status, 'not_started') AS video_call_status,
       (to_jsonb(appointments)->>'video_patient_waiting_at')::timestamptz AS video_patient_waiting_at,
       (to_jsonb(appointments)->>'video_doctor_ready_at')::timestamptz AS video_doctor_ready_at
     FROM appointments
     JOIN doctors ON appointments.doctor_id = doctors.id
     LEFT JOIN patients ON appointments.patient_id = patients.id
     LEFT JOIN users ON patients.user_id = users.id
     ${includeFamilyMembers
       ? "LEFT JOIN public.patient_family_members fm ON fm.id = (to_jsonb(appointments)->>'family_member_id')::bigint AND fm.patient_id = appointments.patient_id"
       : ""}
     WHERE appointments.doctor_id = $1
       AND appointments.appointment_date = ${PKT_TODAY_SQL}
     ORDER BY appointments.appointment_time ASC, ${TOKEN_ORDER_SQL("appointments")}`;

  try {
    const res = await db.query(buildQuery(true), [doctorId]);
    return res.rows;
  } catch (error) {
    if (error && (error.code === "42703" || error.code === "42P01")) {
      const res = await db.query(buildQuery(false), [doctorId]);
      return res.rows;
    }
    throw error;
  }
}

async function upsertStartTodayQueueSession(doctorId, db = defaultDb) {
  const res = await db.query(
    `INSERT INTO doctor_daily_queues (doctor_id, queue_date, is_clinic_open, started_at, updated_at)
     VALUES ($1, ${PKT_TODAY_SQL}, TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT (doctor_id, queue_date)
     DO UPDATE SET is_clinic_open = TRUE,
                   started_at = COALESCE(doctor_daily_queues.started_at, CURRENT_TIMESTAMP),
                   ended_at = NULL,
                   updated_at = CURRENT_TIMESTAMP
     RETURNING id, doctor_id, TO_CHAR(queue_date, 'YYYY-MM-DD') AS queue_date,
               is_clinic_open, current_serving_token, current_appointment_id,
               started_at, ended_at, created_at, updated_at`,
    [doctorId]
  );
  return res.rows[0];
}

async function findActiveTodayConsultation(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT appointments.id, appointments.token_number, appointments.appointment_time,
            COALESCE(users.name, appointments.guest_name) AS patient_name
     FROM appointments
     LEFT JOIN patients ON appointments.patient_id = patients.id
     LEFT JOIN users ON patients.user_id = users.id
     WHERE appointments.doctor_id = $1
       AND appointments.appointment_date = ${PKT_TODAY_SQL}
       AND appointments.status IN ('pending', 'confirmed')
       AND appointments.queue_status = 'in_consultation'
     LIMIT 1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function endTodayQueueSession(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctor_daily_queues
     SET is_clinic_open = FALSE,
         current_appointment_id = NULL,
         ended_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE doctor_id = $1 AND queue_date = ${PKT_TODAY_SQL}
     RETURNING id, doctor_id, TO_CHAR(queue_date, 'YYYY-MM-DD') AS queue_date,
               is_clinic_open, current_serving_token, current_appointment_id,
               started_at, ended_at, created_at, updated_at`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function lockTodayQueueSession(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, TO_CHAR(queue_date, 'YYYY-MM-DD') AS queue_date,
            is_clinic_open, current_serving_token, current_appointment_id,
            started_at, ended_at, created_at, updated_at
     FROM doctor_daily_queues
     WHERE doctor_id = $1 AND queue_date = ${PKT_TODAY_SQL}
     FOR UPDATE`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function lockNextWaitingAppointment(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       appointments.id,
       appointments.patient_id,
       COALESCE(users.name, appointments.guest_name) AS patient_name,
       COALESCE(users.phone, appointments.guest_phone) AS patient_phone,
       TO_CHAR(appointments.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       appointments.appointment_time,
       appointments.status,
       appointments.queue_status,
       appointments.token_number,
       appointments.check_in_time,
       appointments.reason,
       COALESCE(appointments.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(appointments.video_call_status, 'not_started') AS video_call_status
     FROM appointments
     LEFT JOIN patients ON appointments.patient_id = patients.id
     LEFT JOIN users ON patients.user_id = users.id
     WHERE appointments.doctor_id = $1
       AND appointments.appointment_date = ${PKT_TODAY_SQL}
       AND appointments.status IN ('pending', 'confirmed')
       AND appointments.queue_status = 'waiting'
       AND appointments.check_in_time IS NOT NULL
     ORDER BY appointments.appointment_time ASC, ${TOKEN_ORDER_SQL("appointments")}
     LIMIT 1
     FOR UPDATE OF appointments`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function clearTodayQueueCurrentAppointment(doctorId, db = defaultDb) {
  await db.query(
    `UPDATE doctor_daily_queues
     SET current_appointment_id = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE doctor_id = $1 AND queue_date = ${PKT_TODAY_SQL}`,
    [doctorId]
  );
}

async function markAppointmentInConsultation(appointmentId, db = defaultDb) {
  await db.query(
    `UPDATE appointments
     SET queue_status = 'in_consultation',
         status = 'confirmed'
     WHERE id = $1`,
    [appointmentId]
  );
}

async function setTodayQueueServing({ tokenNumber, appointmentId, doctorId }, db = defaultDb) {
  const res = await db.query(
    `UPDATE doctor_daily_queues
     SET current_serving_token = $1,
         current_appointment_id = $2,
         updated_at = CURRENT_TIMESTAMP
     WHERE doctor_id = $3 AND queue_date = ${PKT_TODAY_SQL}
     RETURNING id, doctor_id, TO_CHAR(queue_date, 'YYYY-MM-DD') AS queue_date,
               is_clinic_open, current_serving_token, current_appointment_id,
               started_at, ended_at, created_at, updated_at`,
    [tokenNumber, appointmentId, doctorId]
  );
  return res.rows[0];
}

async function completeInConsultationToday(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET queue_status = 'completed', status = 'completed'
     WHERE doctor_id = $1
       AND appointment_date = ${PKT_TODAY_SQL}
       AND status IN ('pending', 'confirmed')
       AND queue_status = 'in_consultation'
     RETURNING id, token_number`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function skipInConsultationToday(doctorId, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET queue_status = 'skipped'
     WHERE doctor_id = $1
       AND appointment_date = ${PKT_TODAY_SQL}
       AND status IN ('pending', 'confirmed')
       AND queue_status = 'in_consultation'
     RETURNING id, token_number`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function doctorManualCheckIn({ appointmentId, doctorId }, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET queue_status = 'waiting',
         check_in_time = CURRENT_TIMESTAMP
     WHERE id = $1
       AND doctor_id = $2
       AND appointment_date = ${PKT_TODAY_SQL}
       AND status IN ('pending', 'confirmed')
       AND COALESCE(queue_status, 'booked') IN ('booked', 'waiting', 'skipped')
     RETURNING id, doctor_id, TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
               token_number, queue_status, check_in_time`,
    [appointmentId, doctorId]
  );
  return res.rows[0] || null;
}

async function lockOwnedAppointmentForReschedule({ appointmentId, ownerColumn, ownerId }, db = defaultDb) {
  const res = await db.query(
    `SELECT
       id,
       patient_id,
       doctor_id,
       TO_CHAR(appointment_date, 'YYYY-MM-DD') AS old_date,
       TO_CHAR(appointment_time, 'HH24:MI') AS old_time,
       status,
       queue_status,
       token_number
     FROM appointments
     WHERE id = $1 AND ${ownerColumn} = $2
     FOR UPDATE`,
    [appointmentId, ownerId]
  );
  return res.rows[0] || null;
}

async function updateRescheduledAppointment({ appointmentId, appointmentDate, appointmentTime, tokenNumber }, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET appointment_date = $1::date,
         appointment_time = $2::time,
         token_number = $3,
         queue_status = 'booked',
         check_in_time = NULL
     WHERE id = $4
     RETURNING id, patient_id, doctor_id,
               TO_CHAR(appointment_date, 'YYYY-MM-DD') AS appointment_date,
               appointment_time,
               (appointment_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_today,
               status, reason, token_number, queue_status, created_at`,
    [appointmentDate, appointmentTime, tokenNumber, appointmentId]
  );
  return res.rows[0];
}

// Review & Admin helpers
async function findOwnedForReview({ appointmentId, userId }, db = defaultDb) {
  const res = await db.query(
    `SELECT a.id, a.doctor_id, a.status, p.id AS patient_id
     FROM appointments a
     JOIN patients p ON a.patient_id = p.id
     WHERE a.id = $1 AND p.user_id = $2`,
    [appointmentId, userId]
  );
  return res.rows[0] || null;
}

async function countByDoctorId(doctorId, db = defaultDb) {
  const res = await db.query(`SELECT COUNT(*)::int AS count FROM appointments WHERE doctor_id = $1`, [
    doctorId,
  ]);
  return res.rows[0].count;
}

async function countAdminStats(db = defaultDb) {
  const total = await db.query(`SELECT COUNT(*)::int AS count FROM appointments`);
  const pending = await db.query(
    `SELECT COUNT(*)::int AS count FROM appointments WHERE status = 'pending'`
  );
  const confirmed = await db.query(
    `SELECT COUNT(*)::int AS count FROM appointments WHERE status = 'confirmed'`
  );
  return {
    total_appointments: total.rows[0].count,
    pending_appointments: pending.rows[0].count,
    confirmed_appointments: confirmed.rows[0].count,
  };
}

async function listAdminAppointments(optionsOrDb, maybeDb = defaultDb) {
  const { limit, offset, db, withMeta } = resolveBoundedPagination(
    optionsOrDb,
    maybeDb || defaultDb,
    {
      defaultLimit: 100,
      maxLimit: 200,
    }
  );
  const targetDb = db || defaultDb;
  const buildQuery = (includePayments) => `
    SELECT
      appointments.id,
      appointments.patient_id,
      appointments.doctor_id,
      patient_users.name AS patient_name,
      patient_users.phone AS patient_phone,
      doctor_users.name AS doctor_name,
      appointments.appointment_date,
      appointments.appointment_time,
      appointments.status,
      appointments.queue_status,
      appointments.token_number,
      appointments.check_in_time,
      appointments.reason,
      ${includePayments
        ? "COALESCE(appointments.consultation_fee, doctors.consultation_fee, 0)::float8 AS consultation_fee,"
        : "COALESCE(doctors.consultation_fee, 0)::float8 AS consultation_fee,"}
      ${includePayments ? "COALESCE(ap.payment_method, 'cash') AS payment_method," : "'cash'::text AS payment_method,"}
      ${includePayments ? "COALESCE(ap.status, 'pending') AS payment_status," : "'pending'::text AS payment_status,"}
      ${includePayments ? "ap.transaction_reference AS payment_reference," : "NULL::text AS payment_reference,"}
      appointments.created_at
    FROM appointments
    JOIN patients
      ON appointments.patient_id = patients.id
    JOIN users AS patient_users
      ON patients.user_id = patient_users.id
    JOIN doctors
      ON appointments.doctor_id = doctors.id
    JOIN users AS doctor_users
      ON doctors.user_id = doctor_users.id
    ${includePayments ? "LEFT JOIN appointment_payments ap ON ap.appointment_id = appointments.id" : ""}
    ORDER BY
      appointments.appointment_date DESC,
      appointments.appointment_time DESC,
      appointments.id DESC
    LIMIT $1 OFFSET $2
  `;

  const fetchRows = async () => {
    try {
      const res = await targetDb.query(buildQuery(true), [limit, offset]);
      return res.rows;
    } catch (error) {
      if (error && (error.code === "42703" || error.code === "42P01")) {
        const res = await targetDb.query(buildQuery(false), [limit, offset]);
        return res.rows;
      }
      throw error;
    }
  };

  if (!withMeta) {
    return fetchRows();
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM appointments
     JOIN patients ON appointments.patient_id = patients.id
     JOIN users AS patient_users ON patients.user_id = patient_users.id
     JOIN doctors ON appointments.doctor_id = doctors.id
     JOIN users AS doctor_users ON doctors.user_id = doctor_users.id`
  );
  const [rows, countRes] = await Promise.all([fetchRows(), countPromise]);
  return buildPaginatedResult("appointments", rows, countRes.rows[0]?.total, { limit, offset });
}

async function updateStatusByAdmin({ appointmentId, status }, db = defaultDb) {
  const res = await db.query(
    `UPDATE appointments
     SET status = $1
     WHERE id = $2
     RETURNING *`,
    [status, appointmentId]
  );
  return res.rows[0] || null;
}

// Video consultation queries
async function findVideoAppointmentContext(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       a.id,
       a.patient_id,
       a.doctor_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI:SS') AS appointment_time,
       (a.appointment_date > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date) AS is_future,
       a.status,
       a.queue_status,
       a.token_number,
       a.reason,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(a.video_provider, 'webrtc_p2p') AS video_provider,
       a.video_room_name,
       COALESCE(a.video_call_status, 'not_started') AS video_call_status,
       a.video_started_at,
       a.video_ended_at,
       (to_jsonb(a)->>'video_patient_waiting_at')::timestamptz AS video_patient_waiting_at,
       (to_jsonb(a)->>'video_doctor_ready_at')::timestamptz AS video_doctor_ready_at,
       to_jsonb(a)->>'video_last_connection_error' AS video_last_connection_error,
       d.user_id AS doctor_user_id,
       d.is_verified AS doctor_is_verified,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS doctor_verification_status,
       du.name AS doctor_name,
       d.clinic_name,
       s.name AS specialization,
       p.user_id AS patient_user_id,
       pu.name AS patient_name
     FROM public.appointments a
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE a.id = $1
     LIMIT 1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function ensureRoomName({ appointmentId, generatedRoomName }, db = defaultDb) {
  const client = typeof db.connect === "function" ? await db.connect() : db;
  const shouldManageTx = client !== db;
  try {
    if (shouldManageTx) await client.query("BEGIN");
    const locked = await client.query(
      `SELECT id, video_room_name FROM public.appointments WHERE id = $1 FOR UPDATE`,
      [appointmentId]
    );
    const existing = locked.rows[0]?.video_room_name;
    if (existing) {
      if (shouldManageTx) await client.query("COMMIT");
      return existing;
    }
    const res = await client.query(
      `UPDATE public.appointments
       SET video_room_name = COALESCE(video_room_name, $1),
           video_provider = 'webrtc_p2p'
       WHERE id = $2
       RETURNING video_room_name`,
      [generatedRoomName, appointmentId]
    );
    if (shouldManageTx) await client.query("COMMIT");
    return res.rows[0]?.video_room_name || generatedRoomName;
  } catch (err) {
    if (shouldManageTx) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (shouldManageTx && typeof client.release === "function") client.release();
  }
}

async function markPatientVideoWaiting({ appointmentId, patientId }, db = defaultDb) {
  try {
    const res = await db.query(
      `UPDATE public.appointments
       SET video_patient_waiting_at = COALESCE(video_patient_waiting_at, NOW()),
           video_call_status = CASE
             WHEN COALESCE(video_call_status, 'not_started') IN ('not_started', 'scheduled', 'connection_failed')
               THEN 'waiting'
             ELSE video_call_status
           END
       WHERE id = $1
         AND patient_id = $2
         AND status = 'confirmed'
         AND COALESCE(consultation_mode, 'in_person') = 'online_video'
       RETURNING id, status, queue_status,
                 COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                 COALESCE(video_provider, 'webrtc_p2p') AS video_provider,
                 video_call_status, video_patient_waiting_at, video_doctor_ready_at`,
      [appointmentId, patientId]
    );
    return res.rows[0] || null;
  } catch (err) {
    if (err && err.code === "42703") {
      const fallback = await db.query(
        `UPDATE public.appointments
         SET video_call_status = CASE
           WHEN COALESCE(video_call_status, 'not_started') IN ('not_started', 'scheduled', 'connection_failed')
             THEN 'waiting'
           ELSE video_call_status
         END
         WHERE id = $1 AND patient_id = $2
         RETURNING id, status, queue_status, consultation_mode, video_provider, video_call_status`,
        [appointmentId, patientId]
      );
      return fallback.rows[0] || null;
    }
    throw err;
  }
}

async function markVideoStarted({ appointmentId, doctorId }, db = defaultDb) {
  try {
    const res = await db.query(
      `UPDATE public.appointments
       SET video_call_status = 'in_progress',
           video_provider = 'webrtc_p2p',
           video_started_at = COALESCE(video_started_at, NOW()),
           video_doctor_ready_at = COALESCE(video_doctor_ready_at, NOW()),
           queue_status = CASE
             WHEN queue_status IN ('booked', 'waiting') THEN 'in_consultation'
             ELSE queue_status
           END
       WHERE id = $1 AND doctor_id = $2
         AND status = 'confirmed'
         AND COALESCE(video_call_status, 'not_started') NOT IN ('ended', 'completed')
       RETURNING id, status, queue_status,
                 COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                 COALESCE(video_provider, 'webrtc_p2p') AS video_provider,
                 video_call_status, video_started_at, video_ended_at,
                 video_doctor_ready_at, video_patient_waiting_at`,
      [appointmentId, doctorId]
    );
    return res.rows[0] || null;
  } catch (err) {
    if (err && err.code === "42703") {
      const fallback = await db.query(
        `UPDATE public.appointments
         SET video_call_status = 'in_progress',
             video_started_at = COALESCE(video_started_at, NOW()),
             queue_status = CASE
               WHEN queue_status IN ('booked', 'waiting') THEN 'in_consultation'
               ELSE queue_status
             END
         WHERE id = $1 AND doctor_id = $2
           AND status = 'confirmed'
           AND COALESCE(video_call_status, 'not_started') NOT IN ('ended', 'completed')
         RETURNING id, status, queue_status,
                   COALESCE(consultation_mode, 'in_person') AS consultation_mode,
                   COALESCE(video_provider, 'webrtc_p2p') AS video_provider,
                   video_call_status, video_started_at, video_ended_at`,
        [appointmentId, doctorId]
      );
      return fallback.rows[0] || null;
    }
    throw err;
  }
}

async function updateVideoConnectionOutcome({ appointmentId, status, errorMessage = null }, db = defaultDb) {
  try {
    const res = await db.query(
      `UPDATE public.appointments
       SET video_call_status = CASE
             WHEN $2::text = 'connecting' AND COALESCE(video_call_status, 'not_started') IN ('not_started', 'scheduled', 'waiting', 'connection_failed')
               THEN 'connecting'
             WHEN $2::text = 'in_consultation' AND COALESCE(video_call_status, 'not_started') NOT IN ('ended', 'completed', 'cancelled')
               THEN 'in_progress'
             WHEN $2::text = 'connection_failed' AND COALESCE(video_call_status, 'not_started') NOT IN ('ended', 'completed', 'cancelled')
               THEN 'connection_failed'
             ELSE video_call_status
           END,
           video_last_connection_error = CASE
             WHEN $2::text = 'connection_failed' THEN LEFT($3::text, 250)
             WHEN $2::text = 'in_consultation' THEN NULL
             ELSE video_last_connection_error
           END
       WHERE id = $1
         AND status = 'confirmed'
         AND COALESCE(consultation_mode, 'in_person') = 'online_video'
       RETURNING id, status, video_call_status, video_last_connection_error`,
      [appointmentId, status, errorMessage || "Peer-to-peer connection failed"]
    );
    return res.rows[0] || null;
  } catch (err) {
    if (err && err.code === "42703") {
      return null;
    }
    throw err;
  }
}

async function markVideoEnded({ appointmentId, shouldComplete, doctorId }, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.appointments
     SET video_call_status = 'ended',
         video_ended_at = COALESCE(video_ended_at, NOW()),
         status = CASE WHEN $2::boolean THEN 'completed' ELSE status END,
         queue_status = CASE WHEN $2::boolean THEN 'completed' ELSE queue_status END
     WHERE id = $1 AND doctor_id = $3
       AND status NOT IN ('cancelled', 'completed')
       AND COALESCE(video_call_status, 'not_started') NOT IN ('ended', 'completed')
     RETURNING id, status, queue_status,
               COALESCE(consultation_mode, 'in_person') AS consultation_mode,
               COALESCE(video_provider, 'webrtc_p2p') AS video_provider,
               video_call_status, video_started_at, video_ended_at`,
    [appointmentId, shouldComplete, doctorId]
  );
  return res.rows[0] || null;
}

async function findBasicScopeById(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, patient_id, doctor_id, family_member_id, status
     FROM public.appointments
     WHERE id = $1
     LIMIT 1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function findClinicalContextAppointment(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       a.id,
       a.patient_id,
       a.doctor_id,
       a.family_member_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI:SS') AS appointment_time,
       a.status,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       a.reason,
       a.token_number,
       du.name AS doctor_name,
       d.pmdc_number AS doctor_pmdc,
       d.qualification AS doctor_qualification,
       d.clinic_name,
       d.address AS clinic_address,
       d.is_verified AS doctor_is_verified,
       COALESCE(d.verification_status, CASE WHEN d.is_verified THEN 'approved' ELSE 'pending' END) AS doctor_verification_status,
       p.user_id AS patient_user_id,
       pu.name AS patient_self_name,
       TO_CHAR(p.date_of_birth, 'YYYY-MM-DD') AS patient_self_dob,
       p.gender AS patient_self_gender,
       fm.full_name AS family_member_name,
       fm.relationship AS family_member_relationship,
       TO_CHAR(fm.date_of_birth, 'YYYY-MM-DD') AS family_member_dob,
       fm.gender AS family_member_gender,
       fm.blood_group AS family_member_blood_group,
       fm.allergies_summary AS family_member_allergies_summary,
       fm.chronic_conditions_summary AS family_member_chronic_conditions_summary,
       fm.can_view_records AS family_member_can_view_records,
       fm.consent_confirmed AS family_member_consent_confirmed,
       fm.is_active AS family_member_is_active
     FROM public.appointments a
     JOIN public.doctors d ON d.id = a.doctor_id
     JOIN public.users du ON du.id = d.user_id
     JOIN public.patients p ON p.id = a.patient_id
     JOIN public.users pu ON pu.id = p.user_id
     LEFT JOIN public.patient_family_members fm
       ON fm.id = a.family_member_id
      AND fm.patient_id = a.patient_id
     WHERE a.id = $1
     LIMIT 1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

module.exports = {
  checkSlotClock,
  acquireDoctorDateSlotLock,
  findConflictingBookedSlot,
  findMatchingTokens,
  createAppointment,
  setVideoRoomName,
  listByPatientUserId,
  cancelByPatient,
  listByDoctorId,
  findDoctorFutureFlag,
  updateStatusByDoctor,
  clearDailyQueueCurrentReference,
  listBookedSlotsForDate,
  checkCalendarDatePkt,
  listBookedTimesSet,
  findForPatientCheckIn,
  markCheckedInWaiting,
  getCurrentDateInfo,
  getDateOffsetInfo,
  getQueueSessionByDate,
  getTodayQueueCounts,
  getTodayQueueSession,
  listTodayAppointmentsForDoctor,
  upsertStartTodayQueueSession,
  findActiveTodayConsultation,
  endTodayQueueSession,
  lockTodayQueueSession,
  lockNextWaitingAppointment,
  clearTodayQueueCurrentAppointment,
  markAppointmentInConsultation,
  setTodayQueueServing,
  completeInConsultationToday,
  skipInConsultationToday,
  doctorManualCheckIn,
  lockOwnedAppointmentForReschedule,
  updateRescheduledAppointment,
  findOwnedForReview,
  countByDoctorId,
  countAdminStats,
  listAdminAppointments,
  updateStatusByAdmin,
  findVideoAppointmentContext,
  ensureRoomName,
  markPatientVideoWaiting,
  markVideoStarted,
  updateVideoConnectionOutcome,
  markVideoEnded,
  findBasicScopeById,
  findClinicalContextAppointment,
};
