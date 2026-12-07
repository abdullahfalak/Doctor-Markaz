/**
 * Notification & Appointment Reminder Service for Doctor Markaz.
 * Uses Pakistan Standard Time (Asia/Karachi, UTC+5) and atomic partial-unique
 * index deduplication (`ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING`).
 */

const NOTIFICATION_TYPES = {
  APPOINTMENT_BOOKED: "appointment_booked",
  APPOINTMENT_CONFIRMED: "appointment_confirmed",
  APPOINTMENT_CANCELLED: "appointment_cancelled",
  APPOINTMENT_RESCHEDULED: "appointment_rescheduled",
  VIDEO_CALL_STARTED: "video_call_started",
  REMINDER_24H: "reminder_24h",
  REMINDER_1H: "reminder_1h",
  GENERAL: "general",
};

function normalizeDateStr(value) {
  if (!value) return "";
  if (value instanceof Date) {
    const yyyy = value.getFullYear();
    const mm = String(value.getMonth() + 1).padStart(2, "0");
    const dd = String(value.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  return String(value).split("T")[0];
}

function normalizeTimeStr(value) {
  if (!value) return "";
  return String(value).slice(0, 5);
}

function formatPktDate(dateValue) {
  const clean = normalizeDateStr(dateValue);
  if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) return String(dateValue || "");
  const [y, m, d] = clean.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${String(d).padStart(2, "0")} ${months[m - 1] || ""} ${y}`;
}

function formatPktTime(timeValue) {
  const clean = normalizeTimeStr(timeValue);
  if (!clean || !clean.includes(":")) return String(timeValue || "");
  const [hStr, mStr] = clean.split(":");
  let h = Number(hStr);
  if (Number.isNaN(h)) return clean;
  const period = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${mStr} ${period}`;
}

/**
 * Insert a notification row with duplicate protection via dedup_key.
 */
async function createNotification(db, {
  userId,
  type = NOTIFICATION_TYPES.GENERAL,
  title,
  message,
  appointmentId = null,
  dedupKey = null,
}) {
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    return null;
  }

  const safeTitle = String(title || "Notification").trim().slice(0, 200);
  const safeMessage = String(message || "").trim();
  const safeType = String(type || NOTIFICATION_TYPES.GENERAL).trim().slice(0, 64);
  const safeApptId = appointmentId && Number.isInteger(Number(appointmentId)) ? Number(appointmentId) : null;
  const safeDedupKey = dedupKey ? String(dedupKey).trim().slice(0, 160) : null;

  const result = await db.query(
    `INSERT INTO public.notifications (
       user_id,
       type,
       title,
       message,
       appointment_id,
       dedup_key
     )
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
     RETURNING id, user_id, type, title, message, appointment_id, is_read, created_at`,
    [numericUserId, safeType, safeTitle, safeMessage, safeApptId, safeDedupKey]
  );

  return result.rows[0] || null;
}

/**
 * Fetch recipient user IDs and display metadata for an appointment.
 */
async function fetchAppointmentContext(db, appointmentId) {
  const res = await db.query(
    `SELECT
       a.id,
       a.patient_id,
       a.doctor_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       TO_CHAR(a.appointment_time, 'HH24:MI') AS appointment_time,
       a.status,
       a.queue_status,
       a.token_number,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       d.user_id AS doctor_user_id,
       du.name AS doctor_name,
       d.clinic_name,
       p.user_id AS patient_user_id,
       COALESCE(pu.name, a.guest_name, 'Patient') AS patient_name
     FROM public.appointments a
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE a.id = $1`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

function getConsultationModeLabel(mode) {
  return mode === "online_video" ? "Online Video Consultation" : "In-Person Visit";
}

async function notifyDoctorOnBooking(db, appointmentId) {
  const ctx = await fetchAppointmentContext(db, appointmentId);
  if (!ctx || !ctx.doctor_user_id) return null;

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);
  const tokenText = ctx.token_number ? ` (Token #${ctx.token_number})` : "";
  const modeLabel = getConsultationModeLabel(ctx.consultation_mode);

  return createNotification(db, {
    userId: ctx.doctor_user_id,
    type: NOTIFICATION_TYPES.APPOINTMENT_BOOKED,
    title: ctx.consultation_mode === "online_video" ? "New Online Video Appointment Request" : "New Appointment Request",
    message: `${ctx.patient_name} booked an ${modeLabel} appointment for ${dateLabel} at ${timeLabel}${tokenText}.`,
    appointmentId: ctx.id,
    dedupKey: `appointment_booked:appt:${ctx.id}`,
  });
}

async function notifyDoctorOnPatientCancel(db, appointmentId) {
  const ctx = await fetchAppointmentContext(db, appointmentId);
  if (!ctx || !ctx.doctor_user_id) return null;

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);

  return createNotification(db, {
    userId: ctx.doctor_user_id,
    type: NOTIFICATION_TYPES.APPOINTMENT_CANCELLED,
    title: "Appointment Cancelled by Patient",
    message: `${ctx.patient_name} cancelled their appointment scheduled for ${dateLabel} at ${timeLabel}.`,
    appointmentId: ctx.id,
    dedupKey: `appointment_cancelled_by_patient:appt:${ctx.id}`,
  });
}

async function notifyPatientOnStatusChange(db, appointmentId, newStatus) {
  const ctx = await fetchAppointmentContext(db, appointmentId);
  if (!ctx || !ctx.patient_user_id) return null;

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);
  const tokenText = ctx.token_number ? ` (Token #${ctx.token_number})` : "";

  if (newStatus === "confirmed") {
    const modeLabel = getConsultationModeLabel(ctx.consultation_mode);
    const modeSuffix =
      ctx.consultation_mode === "online_video"
        ? " You can join the Online Video Consultation from your dashboard during your scheduled slot window."
        : "";
    const created = await createNotification(db, {
      userId: ctx.patient_user_id,
      type: NOTIFICATION_TYPES.APPOINTMENT_CONFIRMED,
      title: ctx.consultation_mode === "online_video" ? "Video Appointment Confirmed" : "Appointment Confirmed",
      message: `${ctx.doctor_name} confirmed your ${modeLabel} appointment for ${dateLabel} at ${timeLabel}${tokenText}.${modeSuffix}`,
      appointmentId: ctx.id,
      dedupKey: `appointment_confirmed:appt:${ctx.id}:${ctx.appointment_date}:${ctx.appointment_time}`,
    });

    // If the appointment is already inside the 24h or 1h PKT reminder window upon confirmation,
    // materialize the due reminder immediately without waiting for the next cron run.
    await generateDueAppointmentReminders(db, { appointmentId: ctx.id }).catch(() => {});
    return created;
  }

  if (newStatus === "cancelled") {
    return createNotification(db, {
      userId: ctx.patient_user_id,
      type: NOTIFICATION_TYPES.APPOINTMENT_CANCELLED,
      title: "Appointment Cancelled",
      message: `Your appointment with ${ctx.doctor_name} on ${dateLabel} at ${timeLabel} has been cancelled.`,
      appointmentId: ctx.id,
      dedupKey: `appointment_cancelled_by_clinic:appt:${ctx.id}`,
    });
  }

  return null;
}

async function notifyOnReschedule(db, {
  appointmentId,
  actorRole,
  oldDate,
  oldTime,
  newDate,
  newTime,
  newToken,
}) {
  const ctx = await fetchAppointmentContext(db, appointmentId);
  if (!ctx) return null;

  const oldLabel = `${formatPktDate(oldDate)} at ${formatPktTime(oldTime)}`;
  const newLabel = `${formatPktDate(newDate)} at ${formatPktTime(newTime)}`;
  const tokenText = newToken ? ` (Token #${newToken})` : "";
  const normNewDate = normalizeDateStr(newDate);
  const normNewTime = normalizeTimeStr(newTime);

  if (actorRole === "doctor" && ctx.patient_user_id) {
    const created = await createNotification(db, {
      userId: ctx.patient_user_id,
      type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
      title: "Appointment Rescheduled",
      message: `${ctx.doctor_name} rescheduled your appointment from ${oldLabel} to ${newLabel}${tokenText}.`,
      appointmentId: ctx.id,
      dedupKey: `appointment_rescheduled:to_patient:appt:${ctx.id}:${normNewDate}:${normNewTime}`,
    });

    if (ctx.status === "confirmed") {
      await generateDueAppointmentReminders(db, { appointmentId: ctx.id }).catch(() => {});
    }
    return created;
  }

  if (actorRole === "patient" && ctx.doctor_user_id) {
    return createNotification(db, {
      userId: ctx.doctor_user_id,
      type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
      title: "Appointment Rescheduled by Patient",
      message: `${ctx.patient_name} rescheduled their appointment from ${oldLabel} to ${newLabel}${tokenText}.`,
      appointmentId: ctx.id,
      dedupKey: `appointment_rescheduled:to_doctor:appt:${ctx.id}:${normNewDate}:${normNewTime}`,
    });
  }

  return null;
}

/**
 * Generate due 24-hour and 1-hour reminders for active confirmed appointments
 * using Pakistan Standard Time (Asia/Karachi).
 * Safe under concurrent execution via partial unique index on `dedup_key`.
 */
async function generateDueAppointmentReminders(db, { userId = null, appointmentId = null, referenceNow = null } = {}) {
  const params = [
    referenceNow ? new Date(referenceNow).toISOString() : null,
    userId ? Number(userId) : null,
    appointmentId ? Number(appointmentId) : null,
  ];

  const query = `
    WITH now_ref AS (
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
        AND COALESCE(a.queue_status, 'booked') NOT IN ('completed', 'cancelled', 'skipped')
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
    RETURNING id, user_id, type, appointment_id, title
  `;

  const res = await db.query(query, params);
  return res.rows;
}

async function notifyPatientVideoStarted(db, appointmentId) {
  const ctx = await fetchAppointmentContext(db, appointmentId);
  if (!ctx || !ctx.patient_user_id || ctx.consultation_mode !== "online_video") {
    return null;
  }

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);

  return createNotification(db, {
    userId: ctx.patient_user_id,
    type: NOTIFICATION_TYPES.VIDEO_CALL_STARTED,
    title: "Video Consultation Started",
    message: `${ctx.doctor_name} has started your Online Video Consultation for ${dateLabel} at ${timeLabel}. Open your dashboard to join the video room now.`,
    appointmentId: ctx.id,
    dedupKey: `video_call_started:appt:${ctx.id}`,
  });
}

module.exports = {
  NOTIFICATION_TYPES,
  createNotification,
  notifyDoctorOnBooking,
  notifyDoctorOnPatientCancel,
  notifyPatientOnStatusChange,
  notifyPatientVideoStarted,
  notifyOnReschedule,
  generateDueAppointmentReminders,
  formatPktDate,
  formatPktTime,
};
