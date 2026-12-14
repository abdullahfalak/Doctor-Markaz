const defaultDb = require("../config/db");

async function insertNotification(
  { userId, type = "general", title, message, appointmentId = null, dedupKey = null },
  db = defaultDb
) {
  if (dedupKey) {
    const res = await db.query(
      `INSERT INTO public.notifications (
         user_id, type, title, message, appointment_id, dedup_key
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
       RETURNING id, user_id, type, title, message, appointment_id, is_read, created_at`,
      [userId, type, title, message, appointmentId, dedupKey]
    );
    return res.rows[0] || null;
  }

  const res = await db.query(
    `INSERT INTO public.notifications (
       user_id, type, title, message, appointment_id
     )
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, user_id, type, title, message, appointment_id, is_read, created_at`,
    [userId, type, title, message, appointmentId]
  );
  return res.rows[0] || null;
}

async function insertLegacyNotificationFallback({ userId, title, message }, db = defaultDb) {
  const existing = await db.query(
    `SELECT id FROM public.notifications
     WHERE user_id = $1 AND title = $2 AND message = $3
     LIMIT 1`,
    [userId, title, message]
  );
  if (existing.rows.length > 0) return null;

  const ins = await db.query(
    `INSERT INTO public.notifications (user_id, title, message)
     VALUES ($1, $2, $3)
     RETURNING id, user_id, title, message, is_read, created_at`,
    [userId, title, message]
  );
  return ins.rows[0] || null;
}

async function fetchAppointmentNotificationContext(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       a.id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI') AS appointment_time,
       a.token_number,
       a.status,
       a.queue_status,
       COALESCE(TO_CHAR(a.check_in_time AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'), 'none') AS check_in_marker,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       p.user_id AS patient_user_id,
       COALESCE(pu.name, a.guest_name, 'Patient') AS patient_name,
       d.user_id AS doctor_user_id,
       COALESCE(du.name, 'Doctor') AS doctor_name,
       COALESCE(d.clinic_name, 'Clinic') AS clinic_name
     FROM public.appointments a
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     WHERE a.id = $1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function findFirstWaitingPatientToday(doctorId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       a.id,
       a.token_number,
       p.user_id AS patient_user_id,
       COALESCE(du.name, 'Doctor') AS doctor_name,
       COALESCE(d.clinic_name, 'Clinic') AS clinic_name,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       COALESCE(TO_CHAR(a.check_in_time AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS'), 'none') AS check_in_marker
     FROM public.appointments a
     JOIN public.patients p ON a.patient_id = p.id
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     WHERE a.doctor_id = $1
       AND a.appointment_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date
       AND a.status IN ('pending', 'confirmed')
       AND a.queue_status = 'waiting'
       AND a.check_in_time IS NOT NULL
     ORDER BY a.appointment_time ASC,
              COALESCE(NULLIF(substring(a.token_number from '^[0-9]+'), ''), '0')::integer ASC,
              LENGTH(COALESCE(substring(a.token_number from '^[0-9]+-(.+)$'), '')) ASC,
              COALESCE(substring(a.token_number from '^[0-9]+-(.+)$'), '') ASC,
              a.id ASC
     LIMIT 1`,
    [doctorId]
  );
  return res.rows[0] || null;
}

async function insertDueAppointmentReminders({ refIso, userId = null, appointmentId = null }, db = defaultDb) {
  const res = await db.query(
    `WITH now_ref AS (
       SELECT COALESCE($1::timestamptz, NOW()) AS ts
     ),
     reminder_candidates AS (
       SELECT
         a.id AS appointment_id,
         p.user_id AS recipient_user_id,
         du.name AS doctor_name,
         COALESCE(d.clinic_name, 'Clinic') AS clinic_name,
         a.token_number,
         TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS date_str,
         TO_CHAR(a.appointment_time, 'HH24:MI') AS time_str,
         TO_CHAR(a.appointment_date, 'DD Mon YYYY') AS pretty_date,
         TRIM(TO_CHAR(a.appointment_time, 'FMHH12:MI AM')) AS pretty_time,
         ((a.appointment_date + a.appointment_time) AT TIME ZONE 'Asia/Karachi') AS appt_ts,
         nr.ts AS current_ts
       FROM public.appointments a
       CROSS JOIN now_ref nr
       JOIN public.patients p ON a.patient_id = p.id
       JOIN public.doctors d ON a.doctor_id = d.id
       JOIN public.users du ON d.user_id = du.id
       WHERE a.status = 'confirmed'
         AND a.patient_id IS NOT NULL
         AND COALESCE(a.queue_status, 'booked') NOT IN ('completed', 'cancelled', 'skipped', 'in_consultation')
         AND ($2::integer IS NULL OR p.user_id = $2::integer)
         AND ($3::integer IS NULL OR a.id = $3::integer)
     ),
     due_reminders AS (
       SELECT
         rc.*,
         CASE
           WHEN rc.appt_ts > rc.current_ts
            AND rc.appt_ts <= (rc.current_ts + INTERVAL '1 hour')
           THEN 'reminder_1h'
           WHEN rc.appt_ts > (rc.current_ts + INTERVAL '1 hour')
            AND rc.appt_ts <= (rc.current_ts + INTERVAL '24 hours')
           THEN 'reminder_24h'
           ELSE NULL
         END AS reminder_type
       FROM reminder_candidates rc
     )
     INSERT INTO public.notifications (
       user_id,
       type,
       title,
       message,
       appointment_id,
       dedup_key
     )
     SELECT
       dr.recipient_user_id,
       dr.reminder_type,
       CASE
         WHEN dr.reminder_type = 'reminder_1h' THEN 'Appointment in 1 Hour'
         ELSE 'Appointment Reminder (24h)'
       END,
       CASE
         WHEN dr.reminder_type = 'reminder_1h' THEN
           'Reminder: Your confirmed consultation with ' || dr.doctor_name ||
           ' (' || dr.clinic_name || ') starts soon at ' || dr.pretty_time || ' PKT on ' || dr.pretty_date ||
           COALESCE(' (Token #' || dr.token_number || ')', '') || '.'
         ELSE
           'Reminder: You have a confirmed consultation with ' || dr.doctor_name ||
           ' (' || dr.clinic_name || ') on ' || dr.pretty_date || ' at ' || dr.pretty_time || ' PKT' ||
           COALESCE(' (Token #' || dr.token_number || ')', '') || '.'
       END,
       dr.appointment_id,
       dr.reminder_type || ':appt:' || dr.appointment_id || ':' || dr.date_str || ':' || dr.time_str
     FROM due_reminders dr
     WHERE dr.reminder_type IS NOT NULL
     ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
     RETURNING id, user_id, type, appointment_id, title`,
    [refIso, userId, appointmentId]
  );
  return res.rows;
}

async function listForUser({ userId, role, unreadOnly, limit, offset = 0 }, db = defaultDb) {
  const res = await db.query(
    `SELECT
       n.id,
       n.user_id,
       n.type,
       n.title,
       n.message,
       n.appointment_id,
       n.is_read,
       (n.created_at AT TIME ZONE 'UTC') AS created_at
     FROM public.notifications n
     JOIN public.users u ON n.user_id = u.id
     WHERE n.user_id = $1
       AND u.role = $2
       AND ($3::boolean = FALSE OR n.is_read = FALSE)
     ORDER BY n.created_at DESC, n.id DESC
     LIMIT $4 OFFSET $5`,
    [userId, role, unreadOnly, limit, offset]
  );
  return res.rows;
}

async function countTotalForUser({ userId, role, unreadOnly = false }, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::integer AS total_count
     FROM public.notifications n
     JOIN public.users u ON n.user_id = u.id
     WHERE n.user_id = $1
       AND u.role = $2
       AND ($3::boolean = FALSE OR n.is_read = FALSE)`,
    [userId, role, unreadOnly]
  );
  return res.rows[0]?.total_count || 0;
}

async function countUnreadForUser({ userId, role }, db = defaultDb) {
  const res = await db.query(
    `SELECT COUNT(*)::integer AS unread_count
     FROM public.notifications n
     JOIN public.users u ON n.user_id = u.id
     WHERE n.user_id = $1
       AND u.role = $2
       AND n.is_read = FALSE`,
    [userId, role]
  );
  return res.rows[0]?.unread_count || 0;
}

async function markAllReadForUser({ userId, role }, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.notifications n
     SET is_read = TRUE
     FROM public.users u
     WHERE n.user_id = u.id
       AND n.user_id = $1
       AND u.role = $2
       AND n.is_read = FALSE
     RETURNING n.id`,
    [userId, role]
  );
  return res.rows.length;
}

async function markOneReadForUser({ notificationId, userId, role }, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.notifications n
     SET is_read = TRUE
     FROM public.users u
     WHERE n.user_id = u.id
       AND n.id = $1
       AND n.user_id = $2
       AND u.role = $3
     RETURNING n.id, n.user_id, n.type, n.title, n.message, n.appointment_id, n.is_read,
               (n.created_at AT TIME ZONE 'UTC') AS created_at`,
    [notificationId, userId, role]
  );
  return res.rows[0] || null;
}

module.exports = {
  insertNotification,
  insertLegacyNotificationFallback,
  fetchAppointmentNotificationContext,
  findFirstWaitingPatientToday,
  insertDueAppointmentReminders,
  listForUser,
  countTotalForUser,
  countUnreadForUser,
  markAllReadForUser,
  markOneReadForUser,
};
