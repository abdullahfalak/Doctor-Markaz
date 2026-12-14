const notificationModel = require("../models/notificationModel");
const { formatPktDate, formatPktTime } = require("../utils/dateUtils");

const NOTIFICATION_TYPES = {
  APPOINTMENT_BOOKED: "appointment_booked",
  APPOINTMENT_CONFIRMED: "appointment_confirmed",
  APPOINTMENT_CANCELLED: "appointment_cancelled",
  APPOINTMENT_RESCHEDULED: "appointment_rescheduled",
  QUEUE_TURN_APPROACHING: "queue_turn_approaching",
  QUEUE_CALLED: "queue_called",
  REMINDER_24H: "reminder_24h",
  REMINDER_1H: "reminder_1h",
  VIDEO_PATIENT_WAITING: "video_patient_waiting",
  VIDEO_CALL_STARTED: "video_call_started",
  VIDEO_CALL_ENDED: "video_call_ended",
  VIDEO_CONNECTION_FAILED: "video_connection_failed",
  PAYMENT_RECORDED: "payment_recorded",
  PAYMENT_CONFIRMED: "payment_confirmed",
  PAYMENT_FAILED: "payment_failed",
  GENERAL: "general",
};

function getConsultationModeLabel(mode) {
  return mode === "online_video" ? "Online Video Consultation" : "In-Person Clinic Visit";
}

async function createNotification(
  db,
  { userId, type = NOTIFICATION_TYPES.GENERAL, title, message, appointmentId = null, dedupKey = null }
) {
  if (!userId || !title || !message) {
    return null;
  }

  return notificationModel.insertNotification(
    {
      userId,
      type,
      title: String(title).slice(0, 200),
      message: String(message),
      appointmentId: appointmentId || null,
      dedupKey: dedupKey ? String(dedupKey).slice(0, 160) : null,
    },
    db && typeof db.query === "function" ? db : undefined
  );
}

async function notifyDoctorOnBooking(db, appointmentId, preloadedCtx = null) {
  const ctx = preloadedCtx || (await notificationModel.fetchAppointmentNotificationContext(appointmentId, db));
  if (!ctx || !ctx.doctor_user_id) return null;

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);
  const tokenText = ctx.token_number ? ` (Token #${ctx.token_number})` : "";
  const modeLabel = getConsultationModeLabel(ctx.consultation_mode);

  return createNotification(db, {
    userId: ctx.doctor_user_id,
    type: NOTIFICATION_TYPES.APPOINTMENT_BOOKED,
    title:
      ctx.consultation_mode === "online_video"
        ? "New Online Video Appointment Request"
        : "New Appointment Request",
    message: `${ctx.patient_name} booked an ${modeLabel} appointment for ${dateLabel} at ${timeLabel}${tokenText}.`,
    appointmentId: ctx.id,
    dedupKey: `appointment_booked:appt:${ctx.id}`,
  });
}

async function notifyPatientOnBooking(db, appointmentId, preloadedCtx = null) {
  const ctx = preloadedCtx || (await notificationModel.fetchAppointmentNotificationContext(appointmentId, db));
  if (!ctx || !ctx.patient_user_id) return null;

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);
  const tokenText = ctx.token_number ? ` (Token #${ctx.token_number})` : "";
  const modeLabel = getConsultationModeLabel(ctx.consultation_mode);

  return createNotification(db, {
    userId: ctx.patient_user_id,
    type: NOTIFICATION_TYPES.APPOINTMENT_BOOKED,
    title: "Appointment Request Submitted",
    message: `Your ${modeLabel} appointment request with ${ctx.doctor_name} (${ctx.clinic_name}) for ${dateLabel} at ${timeLabel}${tokenText} has been submitted and is awaiting confirmation.`,
    appointmentId: ctx.id,
    dedupKey: `appointment_booked_patient:appt:${ctx.id}`,
  });
}

async function notifyOnBooking(db, appointmentId) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx) return null;

  const [doctorNotification, patientNotification] = await Promise.all([
    notifyDoctorOnBooking(db, appointmentId, ctx).catch(() => null),
    notifyPatientOnBooking(db, appointmentId, ctx).catch(() => null),
  ]);

  return { doctorNotification, patientNotification };
}

async function notifyDoctorOnPatientCancel(db, appointmentId) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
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

async function generateDueAppointmentReminders(
  db,
  { userId = null, appointmentId = null, referenceNow = null } = {}
) {
  const refIso = referenceNow ? new Date(referenceNow).toISOString() : null;
  return notificationModel.insertDueAppointmentReminders(
    {
      refIso,
      userId: userId ? Number(userId) : null,
      appointmentId: appointmentId ? Number(appointmentId) : null,
    },
    db && typeof db.query === "function" ? db : undefined
  );
}

async function notifyPatientOnStatusChange(
  db,
  appointmentId,
  newStatus,
  { actorRole = "doctor" } = {}
) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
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

    await generateDueAppointmentReminders(db, { appointmentId: ctx.id }).catch(() => {});
    return created;
  }

  if (newStatus === "cancelled") {
    const isByAdmin = actorRole === "admin";
    const patientTitle = isByAdmin
      ? "Appointment Cancelled by Admin"
      : "Appointment Cancelled by Doctor";
    const actorPhrase = isByAdmin ? "by clinic administration" : "by the doctor";

    const patientNotice = await createNotification(db, {
      userId: ctx.patient_user_id,
      type: NOTIFICATION_TYPES.APPOINTMENT_CANCELLED,
      title: patientTitle,
      message: `Your appointment with ${ctx.doctor_name} (${ctx.clinic_name}) on ${dateLabel} at ${timeLabel} was cancelled ${actorPhrase}.`,
      appointmentId: ctx.id,
      dedupKey: `appointment_cancelled_by_${isByAdmin ? "admin" : "clinic"}:appt:${ctx.id}`,
    });

    if (isByAdmin && ctx.doctor_user_id) {
      await createNotification(db, {
        userId: ctx.doctor_user_id,
        type: NOTIFICATION_TYPES.APPOINTMENT_CANCELLED,
        title: "Appointment Cancelled by Admin",
        message: `${ctx.patient_name}'s appointment on ${dateLabel} at ${timeLabel} was cancelled by clinic administration.`,
        appointmentId: ctx.id,
        dedupKey: `appointment_cancelled_by_admin_doctor:appt:${ctx.id}`,
      }).catch(() => {});
    }

    return patientNotice;
  }

  return null;
}

async function notifyOnReschedule(
  db,
  { appointmentId, actorRole, oldDate, oldTime, newDate, newTime, newToken }
) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx) return null;

  const oldLabel = `${formatPktDate(oldDate)} at ${formatPktTime(oldTime)}`;
  const newLabel = `${formatPktDate(newDate)} at ${formatPktTime(newTime)}`;
  const tokenText = newToken ? ` (New Token #${newToken})` : "";
  const dedupSuffix = `${appointmentId}:${newDate}:${String(newTime).slice(0, 5)}`;

  if (actorRole === "patient") {
    const doctorPromise = ctx.doctor_user_id
      ? createNotification(db, {
          userId: ctx.doctor_user_id,
          type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
          title: "Appointment Rescheduled by Patient",
          message: `${ctx.patient_name} moved their appointment from ${oldLabel} to ${newLabel}${tokenText}.`,
          appointmentId: ctx.id,
          dedupKey: `rescheduled_by_patient:${dedupSuffix}`,
        }).catch(() => null)
      : Promise.resolve(null);

    const patientPromise = ctx.patient_user_id
      ? createNotification(db, {
          userId: ctx.patient_user_id,
          type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
          title: "Appointment Rescheduled",
          message: `Your appointment with ${ctx.doctor_name} (${ctx.clinic_name}) has been rescheduled from ${oldLabel} to ${newLabel}${tokenText}.`,
          appointmentId: ctx.id,
          dedupKey: `rescheduled_patient_confirm:${dedupSuffix}`,
        }).catch(() => null)
      : Promise.resolve(null);

    const [doctorNotice] = await Promise.all([doctorPromise, patientPromise]);
    if (ctx.status === "confirmed") {
      await generateDueAppointmentReminders(db, { appointmentId: ctx.id }).catch(() => {});
    }
    return doctorNotice;
  }

  if (actorRole === "doctor") {
    const patientPromise = ctx.patient_user_id
      ? createNotification(db, {
          userId: ctx.patient_user_id,
          type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
          title: "Appointment Rescheduled by Doctor",
          message: `${ctx.doctor_name} (${ctx.clinic_name}) rescheduled your appointment from ${oldLabel} to ${newLabel}${tokenText}.`,
          appointmentId: ctx.id,
          dedupKey: `rescheduled_by_doctor:${dedupSuffix}`,
        }).catch(() => null)
      : Promise.resolve(null);

    const doctorPromise = ctx.doctor_user_id
      ? createNotification(db, {
          userId: ctx.doctor_user_id,
          type: NOTIFICATION_TYPES.APPOINTMENT_RESCHEDULED,
          title: "Appointment Rescheduled",
          message: `You rescheduled ${ctx.patient_name}'s appointment from ${oldLabel} to ${newLabel}${tokenText}.`,
          appointmentId: ctx.id,
          dedupKey: `rescheduled_doctor_confirm:${dedupSuffix}`,
        }).catch(() => null)
      : Promise.resolve(null);

    const [patientNotice] = await Promise.all([patientPromise, doctorPromise]);
    if (ctx.status === "confirmed") {
      await generateDueAppointmentReminders(db, { appointmentId: ctx.id }).catch(() => {});
    }
    return patientNotice;
  }

  return null;
}

async function notifyQueueTurnApproaching(db, doctorId) {
  const nextWaiting = await notificationModel.findFirstWaitingPatientToday(doctorId, db);
  if (!nextWaiting || !nextWaiting.patient_user_id) return null;

  const tokenText = nextWaiting.token_number ? `Token #${nextWaiting.token_number}` : "your token";
  return createNotification(db, {
    userId: nextWaiting.patient_user_id,
    type: NOTIFICATION_TYPES.QUEUE_TURN_APPROACHING,
    title: "Your Turn Is Approaching",
    message: `Please be ready near ${nextWaiting.clinic_name} — you are next in line to see ${nextWaiting.doctor_name} (${tokenText}).`,
    appointmentId: nextWaiting.id,
    dedupKey: `queue_approaching:appt:${nextWaiting.id}:${nextWaiting.appointment_date}:${nextWaiting.check_in_marker}`,
  });
}

async function notifyQueueCallNext(db, { doctorId, calledAppointmentId }) {
  let calledNotification = null;
  if (calledAppointmentId) {
    const ctx = await notificationModel.fetchAppointmentNotificationContext(calledAppointmentId, db);
    if (ctx && ctx.patient_user_id) {
      const tokenText = ctx.token_number ? `Token #${ctx.token_number}` : "Your turn";
      calledNotification = await createNotification(db, {
        userId: ctx.patient_user_id,
        type: NOTIFICATION_TYPES.QUEUE_CALLED,
        title: ctx.token_number ? `Now Calling Token #${ctx.token_number}` : "Your Turn Now",
        message: `${ctx.doctor_name} (${ctx.clinic_name}) is now calling ${tokenText}. Please proceed to the consultation room.`,
        appointmentId: ctx.id,
        dedupKey: `queue_called:appt:${ctx.id}:${ctx.appointment_date}:${ctx.check_in_marker}`,
      }).catch(() => null);
    }
  }

  const approachingNotification = await notifyQueueTurnApproaching(db, doctorId).catch(() => null);
  return { calledNotification, approachingNotification };
}

async function notifyDoctorVideoPatientWaiting(db, appointmentId) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx || !ctx.doctor_user_id || ctx.consultation_mode !== "online_video") {
    return null;
  }

  return createNotification(db, {
    userId: ctx.doctor_user_id,
    type: NOTIFICATION_TYPES.VIDEO_PATIENT_WAITING,
    title: "Patient Entered Video Waiting Room",
    message: `${ctx.patient_name || "Your patient"} has entered the video consultation waiting room for Appointment #${ctx.id}. Open your dashboard to admit and start the call.`,
    appointmentId: ctx.id,
    dedupKey: `video_patient_waiting:appt:${ctx.id}`,
  });
}

async function notifyPatientVideoStarted(db, appointmentId) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx || !ctx.patient_user_id || ctx.consultation_mode !== "online_video") {
    return null;
  }

  const dateLabel = formatPktDate(ctx.appointment_date);
  const timeLabel = formatPktTime(ctx.appointment_time);

  return createNotification(db, {
    userId: ctx.patient_user_id,
    type: NOTIFICATION_TYPES.VIDEO_CALL_STARTED,
    title: "Doctor Ready — Video Consultation Started",
    message: `${ctx.doctor_name} has joined and started your Online Video Consultation for ${dateLabel} at ${timeLabel}. Open your dashboard to join now.`,
    appointmentId: ctx.id,
    dedupKey: `video_call_started:appt:${ctx.id}`,
  });
}

async function notifyPatientVideoEnded(db, appointmentId, { completed = true } = {}) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx || !ctx.patient_user_id || ctx.consultation_mode !== "online_video") {
    return null;
  }

  return createNotification(db, {
    userId: ctx.patient_user_id,
    type: NOTIFICATION_TYPES.VIDEO_CALL_ENDED,
    title: completed ? "Video Consultation Completed" : "Video Consultation Ended",
    message: completed
      ? `${ctx.doctor_name} has ended and completed your video consultation (Appointment #${ctx.id}).`
      : `Your video call session with ${ctx.doctor_name} (Appointment #${ctx.id}) has ended.`,
    appointmentId: ctx.id,
    dedupKey: `video_call_ended:appt:${ctx.id}:${completed ? "completed" : "ended"}`,
  });
}

async function notifyVideoConnectionFailed(db, { appointmentId, actorRole }) {
  const ctx = await notificationModel.fetchAppointmentNotificationContext(appointmentId, db);
  if (!ctx || ctx.consultation_mode !== "online_video") {
    return null;
  }

  const targetUserId = actorRole === "doctor" ? ctx.patient_user_id : ctx.doctor_user_id;
  if (!targetUserId) return null;

  return createNotification(db, {
    userId: targetUserId,
    type: NOTIFICATION_TYPES.VIDEO_CONNECTION_FAILED,
    title: "Video Connection Issue Reported",
    message: `The other participant could not establish a peer-to-peer video connection for Appointment #${ctx.id}. Both participants can click Retry Connection in the consultation room.`,
    appointmentId: ctx.id,
    dedupKey: `video_connection_failed:appt:${ctx.id}:to:${targetUserId}`,
  });
}

async function notifyDoctorOnPaymentRecorded(
  db,
  { appointmentId, paymentId, doctorUserId, patientName, amount, paymentMethod }
) {
  if (!doctorUserId) return null;
  const formattedAmount = `Rs. ${Number(amount || 0).toLocaleString("en-PK")}`;
  const methodLabel =
    paymentMethod === "cash"
      ? "Cash at Clinic"
      : paymentMethod === "online"
        ? "Online Payment"
        : String(paymentMethod || "Payment").replace(/_/g, " ");

  return createNotification(db, {
    userId: doctorUserId,
    type: NOTIFICATION_TYPES.PAYMENT_RECORDED,
    title: "Payment Record Created",
    message: `${patientName || "A patient"} selected ${methodLabel} (${formattedAmount}) for Appointment #${appointmentId}.`,
    appointmentId,
    dedupKey: `payment_recorded:pay:${paymentId || appointmentId}:appt:${appointmentId}`,
  });
}

async function notifyPatientOnPaymentStatus(
  db,
  { appointmentId, paymentId, patientUserId, doctorName, amount, paymentMethod, status, transactionReference }
) {
  if (!patientUserId) return null;
  const formattedAmount = `Rs. ${Number(amount || 0).toLocaleString("en-PK")}`;
  const refSuffix = transactionReference ? ` (Ref: ${transactionReference})` : "";

  if (status === "paid") {
    const methodLabel =
      paymentMethod === "cash"
        ? "Cash at Clinic"
        : paymentMethod === "online"
          ? "Online Payment"
          : String(paymentMethod || "payment").replace(/_/g, " ");
    return createNotification(db, {
      userId: patientUserId,
      type: NOTIFICATION_TYPES.PAYMENT_CONFIRMED,
      title: "Payment Confirmed",
      message: `Your ${methodLabel} of ${formattedAmount} for Dr. ${doctorName || "your doctor"} (Appointment #${appointmentId}) has been confirmed${refSuffix}.`,
      appointmentId,
      dedupKey: `payment_confirmed:pay:${paymentId || appointmentId}:status:paid`,
    });
  }

  if (status === "failed") {
    return createNotification(db, {
      userId: patientUserId,
      type: NOTIFICATION_TYPES.PAYMENT_FAILED,
      title: "Online Payment Failed",
      message: `Your online payment of ${formattedAmount} for Dr. ${doctorName || "your doctor"} (Appointment #${appointmentId}) did not complete. Please pay Cash at Clinic or retry when gateway is active${refSuffix}.`,
      appointmentId,
      dedupKey: `payment_failed:pay:${paymentId || appointmentId}:appt:${appointmentId}`,
    });
  }

  return null;
}

async function getUserNotifications({ userId, role, unreadOnly, limit, offset = 0 }) {
  if (role === "patient") {
    try {
      await generateDueAppointmentReminders(undefined, { userId });
    } catch (reminderError) {
      console.error("Reminder sync error:", reminderError.message);
    }
  }

  const [notifications, unread_count, total_count] = await Promise.all([
    notificationModel.listForUser({ userId, role, unreadOnly, limit, offset }),
    notificationModel.countUnreadForUser({ userId, role }),
    notificationModel.countTotalForUser({ userId, role, unreadOnly }),
  ]);

  return {
    unread_count,
    total_count,
    limit,
    offset,
    has_more: offset + notifications.length < total_count,
    notifications,
  };
}

async function markAllUserNotificationsRead({ userId, role }) {
  const updated_count = await notificationModel.markAllReadForUser({ userId, role });
  return { updated_count, unread_count: 0 };
}

async function markOneUserNotificationRead({ notificationId, userId, role }) {
  const notification = await notificationModel.markOneReadForUser({
    notificationId,
    userId,
    role,
  });
  if (!notification) {
    return null;
  }
  const unread_count = await notificationModel.countUnreadForUser({ userId, role });
  return { notification, unread_count };
}

module.exports = {
  NOTIFICATION_TYPES,
  createNotification,
  notifyOnBooking,
  notifyPatientOnBooking,
  notifyDoctorOnBooking,
  notifyDoctorOnPatientCancel,
  notifyPatientOnStatusChange,
  notifyDoctorVideoPatientWaiting,
  notifyPatientVideoStarted,
  notifyPatientVideoEnded,
  notifyVideoConnectionFailed,
  notifyDoctorOnPaymentRecorded,
  notifyPatientOnPaymentStatus,
  notifyOnReschedule,
  notifyQueueTurnApproaching,
  notifyQueueCallNext,
  generateDueAppointmentReminders,
  formatPktDate,
  formatPktTime,
  getUserNotifications,
  markAllUserNotificationsRead,
  markOneUserNotificationRead,
};
