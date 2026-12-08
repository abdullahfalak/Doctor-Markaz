const { createNotification, NOTIFICATION_TYPES } = require("./notificationService");
const { getTodayPktDateString } = require("./validation");

const VERIFICATION_STATUSES = {
  PENDING: "pending",
  UNDER_REVIEW: "under_review",
  APPROVED: "approved",
  REJECTED: "rejected",
  SUSPENDED: "suspended",
};

const VALID_ADMIN_TARGET_STATUSES = new Set([
  VERIFICATION_STATUSES.UNDER_REVIEW,
  VERIFICATION_STATUSES.APPROVED,
  VERIFICATION_STATUSES.REJECTED,
  VERIFICATION_STATUSES.SUSPENDED,
]);

const VERIFICATION_NOTIFICATION_TYPES = {
  SUBMITTED: "doctor_verification_submitted",
  UNDER_REVIEW: "doctor_verification_under_review",
  APPROVED: "doctor_verification_approved",
  REJECTED: "doctor_verification_rejected",
  SUSPENDED: "doctor_verification_suspended",
  EXPIRING: "pmdc_expiring",
  EXPIRED: "pmdc_expired",
};

/**
 * Append-only insert into public.doctor_verification_audit_logs.
 */
async function recordVerificationAuditLog(
  db,
  {
    doctorId,
    actorUserId = null,
    actorRole,
    action,
    previousStatus = null,
    newStatus,
    reason = null,
    metadata = {},
    ipAddress = null,
  }
) {
  const res = await db.query(
    `INSERT INTO public.doctor_verification_audit_logs (
       doctor_id,
       actor_user_id,
       actor_role,
       action,
       previous_status,
       new_status,
       reason,
       metadata,
       ip_address
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     RETURNING id, doctor_id, actor_user_id, actor_role, action, previous_status, new_status, reason, metadata, created_at`,
    [
      doctorId,
      actorUserId,
      String(actorRole || "system").slice(0, 24),
      String(action).slice(0, 40),
      previousStatus,
      newStatus,
      reason || null,
      JSON.stringify(metadata || {}),
      ipAddress ? String(ipAddress).slice(0, 64) : null,
    ]
  );
  return res.rows[0] || null;
}

/**
 * Send deduplicated in-app notification for verification lifecycle events.
 * Gracefully falls back when optional notification columns haven't been migrated locally.
 */
async function notifyVerificationEvent(db, { userId, type, title, message, dedupKey }) {
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    return null;
  }

  try {
    return await createNotification(db, {
      userId: numericUserId,
      type: type || NOTIFICATION_NOTIFICATION_SAFE(type),
      title,
      message,
      appointmentId: null,
      dedupKey,
    });
  } catch (err) {
    // Fallback for local DBs before add_notification_system_columns.sql has been applied
    if (err && err.code === "42703") {
      const existing = await db.query(
        `SELECT id FROM public.notifications
         WHERE user_id = $1 AND title = $2 AND message = $3
         LIMIT 1`,
        [numericUserId, String(title).slice(0, 200), String(message)]
      );
      if (existing.rows.length > 0) return null;

      const ins = await db.query(
        `INSERT INTO public.notifications (user_id, title, message)
         VALUES ($1, $2, $3)
         RETURNING id, user_id, title, message, is_read, created_at`,
        [numericUserId, String(title).slice(0, 200), String(message)]
      );
      return ins.rows[0] || null;
    }
    throw err;
  }
}

function NOTIFICATION_NOTIFICATION_SAFE(type) {
  return type || NOTIFICATION_TYPES.GENERAL;
}

/**
 * Compute days until PMDC registration expiry (negative if already expired) relative to PKT today.
 */
function calculateDaysUntilExpiry(pmdcExpiryDate, todayDateStr = getTodayPktDateString()) {
  if (!pmdcExpiryDate) return null;
  const expiryStr = String(pmdcExpiryDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryStr) || !/^\d{4}-\d{2}-\d{2}$/.test(todayDateStr)) {
    return null;
  }
  const [ey, em, ed] = expiryStr.split("-").map(Number);
  const [ty, tm, td] = todayDateStr.split("-").map(Number);
  const expMs = Date.UTC(ey, em - 1, ed);
  const todayMs = Date.UTC(ty, tm - 1, td);
  return Math.round((expMs - todayMs) / (24 * 60 * 60 * 1000));
}

/**
 * Daily/periodic sweep for PMDC expiry enforcement and 30d/7d warning notifications.
 * Safe and idempotent across repeated cron executions.
 */
async function processPmdcExpirySweep(pool, { todayDateStr = getTodayPktDateString() } = {}) {
  const client = await pool.connect();
  const summary = {
    today_pkt: todayDateStr,
    revoked_expired_count: 0,
    warnings_30d_sent: 0,
    warnings_7d_sent: 0,
    revoked_doctor_ids: [],
  };

  try {
    const adminsRes = await client.query(
      `SELECT id FROM public.users WHERE role = 'admin'`
    );
    const adminIds = adminsRes.rows.map((r) => r.id);

    const doctorsRes = await client.query(
      `SELECT d.id, d.user_id, d.pmdc_number,
              TO_CHAR(d.pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date,
              d.verification_status, d.is_verified,
              u.name AS doctor_name
       FROM public.doctors d
       JOIN public.users u ON d.user_id = u.id
       WHERE d.verification_status = 'approved'
         AND d.pmdc_expiry_date IS NOT NULL
       ORDER BY d.id ASC`
    );

    for (const doc of doctorsRes.rows) {
      const daysRemaining = calculateDaysUntilExpiry(doc.pmdc_expiry_date, todayDateStr);
      if (daysRemaining === null) continue;

      if (daysRemaining < 0) {
        await client.query("BEGIN");
        const locked = await client.query(
          `SELECT id, verification_status, is_verified,
                  TO_CHAR(pmdc_expiry_date, 'YYYY-MM-DD') AS pmdc_expiry_date
           FROM public.doctors
           WHERE id = $1
           FOR UPDATE`,
          [doc.id]
        );
        const current = locked.rows[0];
        if (!current || current.verification_status !== VERIFICATION_STATUSES.APPROVED) {
          await client.query("ROLLBACK");
          continue;
        }

        const expiredMessage =
          "PMDC registration expired on " +
          doc.pmdc_expiry_date +
          ". Verified practice access has been suspended until you upload a renewed PMDC certificate and expiry date.";

        await client.query(
          `UPDATE public.doctors
           SET verification_status = 'suspended',
               is_verified = FALSE,
               supports_video = FALSE,
               rejection_reason = $2,
               last_reviewed_at = NOW()
           WHERE id = $1`,
          [doc.id, expiredMessage]
        );

        const existingAudit = await client.query(
          `SELECT id FROM public.doctor_verification_audit_logs
           WHERE doctor_id = $1
             AND action = 'expired'
             AND metadata->>'pmdc_expiry_date' = $2
           LIMIT 1`,
          [doc.id, doc.pmdc_expiry_date]
        );

        if (existingAudit.rows.length === 0) {
          await recordVerificationAuditLog(client, {
            doctorId: doc.id,
            actorUserId: null,
            actorRole: "system_cron",
            action: "expired",
            previousStatus: current.verification_status,
            newStatus: VERIFICATION_STATUSES.SUSPENDED,
            reason: expiredMessage,
            metadata: {
              pmdc_number: doc.pmdc_number,
              pmdc_expiry_date: doc.pmdc_expiry_date,
            },
          });
        }

        await client.query("COMMIT");

        await notifyVerificationEvent(pool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRED,
          title: "PMDC Registration Expired — Re-verification Required",
          message: `${expiredMessage}`,
          dedupKey: `pmdc_expired:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });

        for (const adminId of adminIds) {
          await notifyVerificationEvent(pool, {
            userId: adminId,
            type: VERIFICATION_NOTIFICATION_TYPES.EXPIRED,
            title: `PMDC Expired: Dr. ${doc.doctor_name}`,
            message: `Dr. ${doc.doctor_name} (${doc.pmdc_number || "No PMDC"}) registration expired on ${doc.pmdc_expiry_date} and was automatically suspended.`,
            dedupKey: `pmdc_expired:admin:${adminId}:doc:${doc.id}:${doc.pmdc_expiry_date}`,
          });
        }

        summary.revoked_expired_count += 1;
        summary.revoked_doctor_ids.push(doc.id);
      } else if (daysRemaining <= 7) {
        const msg = `Urgent: Your PMDC registration (${doc.pmdc_number || "N/A"}) expires in ${daysRemaining} day${daysRemaining === 1 ? "" : "s"} (${doc.pmdc_expiry_date}). Update your renewed certificate in Doctor Dashboard to avoid automatic suspension.`;
        const notif = await notifyVerificationEvent(pool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRING,
          title: "PMDC Registration Expiring Within 7 Days",
          message: msg,
          dedupKey: `pmdc_expiring_7d:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });
        if (notif) summary.warnings_7d_sent += 1;
      } else if (daysRemaining <= 30) {
        const msg = `Reminder: Your PMDC registration (${doc.pmdc_number || "N/A"}) will expire on ${doc.pmdc_expiry_date} (${daysRemaining} days remaining). Please prepare your renewal certificate.`;
        const notif = await notifyVerificationEvent(pool, {
          userId: doc.user_id,
          type: VERIFICATION_NOTIFICATION_TYPES.EXPIRING,
          title: "PMDC Registration Expiring Within 30 Days",
          message: msg,
          dedupKey: `pmdc_expiring_30d:doctor:${doc.id}:${doc.pmdc_expiry_date}`,
        });
        if (notif) summary.warnings_30d_sent += 1;
      }
    }

    return summary;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  VERIFICATION_STATUSES,
  VALID_ADMIN_TARGET_STATUSES,
  VERIFICATION_NOTIFICATION_TYPES,
  recordVerificationAuditLog,
  notifyVerificationEvent,
  calculateDaysUntilExpiry,
  processPmdcExpirySweep,
};
