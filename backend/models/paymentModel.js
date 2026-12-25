const defaultDb = require("../config/db");
const { resolveBoundedPagination, buildPaginatedResult } = require("../middleware/validationMiddleware");

async function findDoctorPaymentMethodByMethod({ doctorId, method }, db = defaultDb) {
  const res = await db.query(
    `SELECT id, doctor_id, method, account_title, account_number, iban, bank_name, instructions, is_enabled
     FROM public.doctor_payment_methods
     WHERE doctor_id = $1 AND method = $2
     LIMIT 1`,
    [doctorId, method]
  );
  return res.rows[0] || null;
}

async function createAppointmentPayment(
  {
    appointmentId,
    doctorPaymentMethodId = null,
    paymentMethod,
    accountTitleSnapshot = null,
    accountNumberSnapshot = null,
    bankNameSnapshot = null,
    amount,
    currency = "PKR",
    transactionReference = null,
    status = "pending",
    provider = null,
    createdBy = null,
  },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO public.appointment_payments (
       appointment_id,
       doctor_payment_method_id,
       payment_method,
       account_title_snapshot,
       account_number_snapshot,
       bank_name_snapshot,
       amount,
       currency,
       transaction_reference,
       status,
       provider,
       created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::numeric(10,2), $8, $9, $10, $11, $12)
     RETURNING id, appointment_id, doctor_payment_method_id, payment_method,
               amount::float8 AS amount, currency, transaction_reference,
               status, provider, created_at, updated_at`,
    [
      appointmentId,
      doctorPaymentMethodId,
      paymentMethod,
      accountTitleSnapshot,
      accountNumberSnapshot,
      bankNameSnapshot,
      amount,
      currency,
      transactionReference,
      status,
      provider,
      createdBy,
    ]
  );
  return res.rows[0];
}

async function insertPaymentTransaction(
  {
    appointmentPaymentId,
    appointmentId,
    eventType,
    paymentMethod,
    previousStatus = null,
    newStatus,
    amount,
    currency = "PKR",
    transactionReference = null,
    provider = null,
    providerEventId = null,
    actorUserId = null,
    actorRole = null,
    notes = null,
    metadata = {},
  },
  db = defaultDb
) {
  const res = await db.query(
    `INSERT INTO public.payment_transactions (
       appointment_payment_id,
       appointment_id,
       event_type,
       payment_method,
       previous_status,
       new_status,
       amount,
       currency,
       transaction_reference,
       provider,
       provider_event_id,
       actor_user_id,
       actor_role,
       notes,
       metadata
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7::numeric(10,2), $8,
       $9, $10, $11, $12, $13, $14, $15::jsonb
     )
     RETURNING id, appointment_payment_id, appointment_id, event_type, payment_method,
               previous_status, new_status, amount::float8 AS amount, currency,
               transaction_reference, provider, provider_event_id, actor_user_id,
               actor_role, notes, created_at`,
    [
      appointmentPaymentId,
      appointmentId,
      eventType,
      paymentMethod,
      previousStatus,
      newStatus,
      amount,
      currency,
      transactionReference,
      provider,
      providerEventId,
      actorUserId,
      actorRole,
      notes,
      JSON.stringify(metadata || {}),
    ]
  );
  return res.rows[0];
}

const PAYMENT_CONTEXT_BY_APPOINTMENT_SELECT = `SELECT
       ap.id,
       ap.appointment_id,
       ap.payment_method,
       ap.amount::float8 AS amount,
       ap.currency,
       ap.transaction_reference,
       ap.status,
       ap.provider,
       ap.provider_payment_id,
       ap.provider_event_id,
       ap.verified_by,
       ap.verified_at,
       ap.paid_at,
       ap.cancelled_at,
       ap.refunded_at,
       ap.created_at,
       a.status AS appointment_status,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       a.token_number,
       a.doctor_id,
       a.patient_id,
       COALESCE(a.consultation_fee, ap.amount)::float8 AS consultation_fee,
       d.user_id AS doctor_user_id,
       du.name AS doctor_name,
       p.user_id AS patient_user_id,
       COALESCE(pu.name, a.guest_name) AS patient_name
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE ap.appointment_id = $1`;

async function findPaymentContextByAppointmentId(appointmentId, db = defaultDb) {
  const res = await db.query(PAYMENT_CONTEXT_BY_APPOINTMENT_SELECT, [appointmentId]);
  return res.rows[0] || null;
}

async function lockPaymentContextByAppointmentId(appointmentId, db = defaultDb) {
  const res = await db.query(
    `${PAYMENT_CONTEXT_BY_APPOINTMENT_SELECT}
     FOR UPDATE OF ap, a`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function lockAppointmentWithoutPaymentContext(appointmentId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       a.id AS appointment_id,
       a.status AS appointment_status,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       a.token_number,
       a.doctor_id,
       a.patient_id,
       COALESCE(a.consultation_fee, d.consultation_fee, 0)::float8 AS consultation_fee,
       d.user_id AS doctor_user_id,
       du.name AS doctor_name,
       p.user_id AS patient_user_id,
       COALESCE(pu.name, a.guest_name) AS patient_name
     FROM public.appointments a
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     WHERE a.id = $1
     FOR UPDATE OF a`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function markCashPaymentPaid(
  { paymentId, verifiedBy, transactionReference = null },
  db = defaultDb
) {
  const res = await db.query(
    `UPDATE public.appointment_payments
     SET status = 'paid',
         verified_by = $2,
         verified_at = CURRENT_TIMESTAMP,
         paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
         transaction_reference = COALESCE($3, transaction_reference),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING id, appointment_id, payment_method, amount::float8 AS amount, currency,
               transaction_reference, status, verified_by, verified_at, paid_at, updated_at`,
    [paymentId, verifiedBy, transactionReference]
  );
  return res.rows[0] || null;
}

async function updatePaymentFromVerifiedWebhook(
  {
    paymentId,
    status,
    provider,
    providerPaymentId = null,
    providerEventId = null,
    transactionReference = null,
    failureReason = null,
    refundReference = null,
  },
  db = defaultDb
) {
  const res = await db.query(
    `UPDATE public.appointment_payments
     SET status = $2::varchar(24),
         provider = COALESCE($3::varchar(64), provider),
         provider_payment_id = COALESCE($4::varchar(160), provider_payment_id),
         provider_event_id = COALESCE($5::varchar(160), provider_event_id),
         transaction_reference = COALESCE($6::varchar(120), transaction_reference),
         failure_reason = CASE WHEN $2::text = 'failed' THEN $7::text ELSE failure_reason END,
         paid_at = CASE WHEN $2::text = 'paid' THEN COALESCE(paid_at, CURRENT_TIMESTAMP) ELSE paid_at END,
         refunded_at = CASE WHEN $2::text = 'refunded' THEN COALESCE(refunded_at, CURRENT_TIMESTAMP) ELSE refunded_at END,
         refund_reference = CASE WHEN $2::text = 'refunded' THEN COALESCE($8::varchar(160), refund_reference) ELSE refund_reference END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING id, appointment_id, payment_method, amount::float8 AS amount, currency,
               transaction_reference, status, provider, provider_payment_id, provider_event_id,
               failure_reason, paid_at, refunded_at, refund_reference, updated_at`,
    [
      paymentId,
      status,
      provider,
      providerPaymentId,
      providerEventId,
      transactionReference,
      failureReason,
      refundReference,
    ]
  );
  return res.rows[0] || null;
}

async function cancelPendingPaymentByAppointmentId(appointmentId, db = defaultDb) {
  const res = await db.query(
    `UPDATE public.appointment_payments
     SET status = 'cancelled',
         cancelled_at = COALESCE(cancelled_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE appointment_id = $1
       AND status IN ('pending', 'submitted', 'failed')
     RETURNING id, appointment_id, payment_method, amount::float8 AS amount, currency,
               transaction_reference, status, cancelled_at`,
    [appointmentId]
  );
  return res.rows[0] || null;
}

async function findPaymentTransactionByProviderEventId(providerEventId, db = defaultDb) {
  const res = await db.query(
    `SELECT id, appointment_payment_id, appointment_id, event_type, new_status, provider_event_id, created_at
     FROM public.payment_transactions
     WHERE provider_event_id = $1
     LIMIT 1`,
    [providerEventId]
  );
  return res.rows[0] || null;
}

async function getPatientPaymentSummary(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT
       COALESCE(
         SUM(CASE WHEN ap.status = 'paid' THEN ap.amount ELSE 0 END),
         0
       )::numeric(12,2)::float8 AS paid_total,
       COALESCE(
         SUM(
           CASE
             WHEN ap.status IN ('pending', 'submitted') AND a.status <> 'cancelled'
             THEN ap.amount
             ELSE 0
           END
         ),
         0
       )::numeric(12,2)::float8 AS pending_total,
       COALESCE(
         SUM(CASE WHEN ap.status = 'refunded' THEN ap.amount ELSE 0 END),
         0
       )::numeric(12,2)::float8 AS refunded_total,
       COUNT(*)::int AS total_records
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     JOIN public.patients p ON a.patient_id = p.id
     WHERE p.user_id = $1`,
    [userId]
  );
  return (
    res.rows[0] || {
      paid_total: 0,
      pending_total: 0,
      refunded_total: 0,
      total_records: 0,
    }
  );
}

async function listPaymentsForPatientUser(userId, optionsOrDb, maybeDb = defaultDb) {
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
    `SELECT
       ap.id AS payment_id,
       a.id AS appointment_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       a.status AS appointment_status,
       a.token_number,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       d.id AS doctor_id,
       du.name AS doctor_name,
       s.name AS specialization,
       d.clinic_name,
       COALESCE(a.consultation_fee, ap.amount)::float8 AS consultation_fee,
       ap.amount::float8 AS amount,
       ap.currency,
       ap.payment_method,
       ap.status AS payment_status,
       ap.transaction_reference,
       ap.provider,
       ap.failure_reason,
       ap.paid_at,
       ap.verified_at,
       ap.cancelled_at,
       ap.refunded_at,
       ap.created_at,
       ap.updated_at
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     JOIN public.patients p ON a.patient_id = p.id
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.specializations s ON d.specialization_id = s.id
     WHERE p.user_id = $1
     ORDER BY a.appointment_date DESC, a.appointment_time DESC, ap.id DESC
     LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );

  if (!withMeta) {
    const res = await rowsPromise;
    return res.rows;
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     JOIN public.patients p ON a.patient_id = p.id
     WHERE p.user_id = $1`,
    [userId]
  );

  const [res, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("payments", res.rows, countRes.rows[0]?.total, { limit, offset });
}

async function getDoctorPaymentsDashboard(
  doctorId,
  { status = null, paymentMethod = null, dateFrom = null, dateTo = null } = {},
  db = defaultDb
) {
  const summaryRes = await db.query(
    `SELECT
       COALESCE(SUM(CASE WHEN ap.status = 'paid' THEN ap.amount ELSE 0 END), 0)::float8 AS collected_paid_total,
       COALESCE(
         SUM(
           CASE
             WHEN ap.payment_method IN ('cash', 'easypaisa', 'jazzcash', 'bank_transfer')
              AND ap.status IN ('pending', 'submitted')
              AND a.status <> 'cancelled'
             THEN ap.amount
             ELSE 0
           END
         ),
         0
       )::float8 AS pending_cash_total,
       COALESCE(
         SUM(
           CASE
             WHEN ap.payment_method = 'online'
              AND ap.status = 'pending'
              AND a.status <> 'cancelled'
             THEN ap.amount
             ELSE 0
           END
         ),
         0
       )::float8 AS pending_online_total,
       COALESCE(SUM(CASE WHEN ap.status = 'refunded' THEN ap.amount ELSE 0 END), 0)::float8 AS refunded_total,
       COALESCE(
         SUM(
           CASE
             WHEN a.status <> 'cancelled'
              AND ap.status IN ('pending', 'submitted', 'paid')
             THEN COALESCE(a.consultation_fee, ap.amount)
             ELSE 0
           END
         ),
         0
       )::float8 AS gross_active_fees_total,
       COUNT(*) FILTER (WHERE ap.status = 'paid')::int AS paid_appointments_count,
       COUNT(*) FILTER (
         WHERE ap.payment_method IN ('cash', 'easypaisa', 'jazzcash', 'bank_transfer')
           AND ap.status IN ('pending', 'submitted')
           AND a.status <> 'cancelled'
       )::int AS pending_cash_count,
       COUNT(*) FILTER (WHERE ap.status IN ('cancelled', 'failed'))::int AS cancelled_or_failed_count,
       COUNT(*)::int AS total_payment_records
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     WHERE a.doctor_id = $1`,
    [doctorId]
  );

  const dailyRes = await db.query(
    `SELECT
       TO_CHAR(
         COALESCE((ap.paid_at AT TIME ZONE 'Asia/Karachi')::date, a.appointment_date),
         'YYYY-MM-DD'
       ) AS earning_date,
       COUNT(*)::int AS paid_count,
       COALESCE(SUM(ap.amount), 0)::float8 AS collected_amount
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     WHERE a.doctor_id = $1
       AND ap.status = 'paid'
     GROUP BY COALESCE((ap.paid_at AT TIME ZONE 'Asia/Karachi')::date, a.appointment_date)
     ORDER BY earning_date DESC
     LIMIT 31`,
    [doctorId]
  );

  const params = [doctorId];
  const conditions = ["a.doctor_id = $1"];
  if (status) {
    params.push(status);
    conditions.push(`ap.status = $${params.length}`);
  }
  if (paymentMethod) {
    params.push(paymentMethod);
    conditions.push(`ap.payment_method = $${params.length}`);
  }
  if (dateFrom) {
    params.push(dateFrom);
    conditions.push(`a.appointment_date >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    conditions.push(`a.appointment_date <= $${params.length}::date`);
  }

  const listRes = await db.query(
    `SELECT
       ap.id AS payment_id,
       a.id AS appointment_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       a.status AS appointment_status,
       a.token_number,
       COALESCE(a.consultation_mode, 'in_person') AS consultation_mode,
       COALESCE(pu.name, a.guest_name) AS patient_name,
       COALESCE(a.consultation_fee, ap.amount)::float8 AS consultation_fee,
       ap.amount::float8 AS amount,
       ap.currency,
       ap.payment_method,
       ap.status AS payment_status,
       ap.transaction_reference,
       ap.verified_at,
       vu.name AS verified_by_name,
       ap.paid_at,
       ap.cancelled_at,
       ap.refunded_at,
       ap.created_at
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     LEFT JOIN public.users vu ON ap.verified_by = vu.id
     WHERE ${conditions.join(" AND ")}
     ORDER BY a.appointment_date DESC, a.appointment_time DESC, ap.id DESC
     LIMIT 200`,
    params
  );

  return {
    summary: summaryRes.rows[0],
    daily_earnings: dailyRes.rows,
    payments: listRes.rows,
  };
}

async function listAdminPayments(
  { status = null, paymentMethod = null, dateFrom = null, dateTo = null, search = null } = {},
  db = defaultDb
) {
  const params = [];
  const conditions = [];

  if (status) {
    params.push(status);
    conditions.push(`ap.status = $${params.length}`);
  }
  if (paymentMethod) {
    params.push(paymentMethod);
    conditions.push(`ap.payment_method = $${params.length}`);
  }
  if (dateFrom) {
    params.push(dateFrom);
    conditions.push(`a.appointment_date >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    conditions.push(`a.appointment_date <= $${params.length}::date`);
  }
  if (search) {
    params.push(`%${search}%`);
    const pIdx = `$${params.length}`;
    conditions.push(
      `(CAST(a.id AS TEXT) = ${pIdx} OR CAST(a.id AS TEXT) ILIKE ${pIdx} OR COALESCE(ap.transaction_reference, '') ILIKE ${pIdx} OR COALESCE(du.name, '') ILIKE ${pIdx} OR COALESCE(pu.name, a.guest_name, '') ILIKE ${pIdx})`
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const res = await db.query(
    `SELECT
       ap.id AS payment_id,
       a.id AS appointment_id,
       TO_CHAR(a.appointment_date, 'YYYY-MM-DD') AS appointment_date,
       a.appointment_time,
       a.status AS appointment_status,
       a.token_number,
       d.id AS doctor_id,
       du.name AS doctor_name,
       COALESCE(pu.name, a.guest_name) AS patient_name,
       COALESCE(a.consultation_fee, ap.amount)::float8 AS consultation_fee,
       ap.amount::float8 AS amount,
       ap.currency,
       ap.payment_method,
       ap.status AS payment_status,
       ap.transaction_reference,
       ap.provider,
       ap.failure_reason,
       ap.verified_by,
       vu.name AS verified_by_name,
       ap.verified_at,
       ap.paid_at,
       ap.cancelled_at,
       ap.refunded_at,
       ap.created_at
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id
     JOIN public.doctors d ON a.doctor_id = d.id
     JOIN public.users du ON d.user_id = du.id
     LEFT JOIN public.patients p ON a.patient_id = p.id
     LEFT JOIN public.users pu ON p.user_id = pu.id
     LEFT JOIN public.users vu ON ap.verified_by = vu.id
     ${whereClause}
     ORDER BY ap.created_at DESC, a.appointment_date DESC
     LIMIT 300`,
    params
  );

  const summaryRes = await db.query(
    `SELECT
       COALESCE(SUM(CASE WHEN ap.status = 'paid' THEN ap.amount ELSE 0 END), 0)::float8 AS collected_paid_total,
       COALESCE(SUM(CASE WHEN ap.status IN ('pending', 'submitted') AND a.status <> 'cancelled' THEN ap.amount ELSE 0 END), 0)::float8 AS pending_total,
       COALESCE(SUM(CASE WHEN ap.status = 'refunded' THEN ap.amount ELSE 0 END), 0)::float8 AS refunded_total,
       COUNT(*) FILTER (WHERE ap.status = 'paid')::int AS paid_count,
       COUNT(*) FILTER (WHERE ap.status IN ('pending', 'submitted') AND a.status <> 'cancelled')::int AS pending_count,
       COUNT(*) FILTER (WHERE ap.status IN ('failed', 'cancelled'))::int AS failed_or_cancelled_count,
       COUNT(*)::int AS total_count
     FROM public.appointment_payments ap
     JOIN public.appointments a ON ap.appointment_id = a.id`
  );

  return {
    summary: summaryRes.rows[0],
    payments: res.rows,
  };
}

async function listTransactionHistoryForAppointment(appointmentId, optionsOrDb, maybeDb = defaultDb) {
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
    `SELECT
       pt.id,
       pt.appointment_payment_id,
       pt.appointment_id,
       pt.event_type,
       pt.payment_method,
       pt.previous_status,
       pt.new_status,
       pt.amount::float8 AS amount,
       pt.currency,
       pt.transaction_reference,
       pt.provider,
       pt.actor_role,
       u.name AS actor_name,
       pt.notes,
       pt.created_at
     FROM public.payment_transactions pt
     LEFT JOIN public.users u ON pt.actor_user_id = u.id
     WHERE pt.appointment_id = $1
     ORDER BY pt.created_at DESC, pt.id DESC
     LIMIT $2 OFFSET $3`,
    [appointmentId, limit, offset]
  );

  if (!withMeta) {
    const res = await rowsPromise;
    return res.rows;
  }

  const countPromise = targetDb.query(
    `SELECT COUNT(*)::int AS total
     FROM public.payment_transactions pt
     WHERE pt.appointment_id = $1`,
    [appointmentId]
  );
  const [res, countRes] = await Promise.all([rowsPromise, countPromise]);
  return buildPaginatedResult("transactions", res.rows, countRes.rows[0]?.total, {
    limit,
    offset,
  });
}

module.exports = {
  findDoctorPaymentMethodByMethod,
  createAppointmentPayment,
  insertPaymentTransaction,
  findPaymentContextByAppointmentId,
  lockPaymentContextByAppointmentId,
  lockAppointmentWithoutPaymentContext,
  markCashPaymentPaid,
  updatePaymentFromVerifiedWebhook,
  cancelPendingPaymentByAppointmentId,
  findPaymentTransactionByProviderEventId,
  getPatientPaymentSummary,
  listPaymentsForPatientUser,
  getDoctorPaymentsDashboard,
  listAdminPayments,
  listTransactionHistoryForAppointment,
};
