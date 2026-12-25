const defaultDb = require("../config/db");
const patientModel = require("../models/patientModel");
const familyMemberModel = require("../models/familyMemberModel");
const doctorModel = require("../models/doctorModel");
const appointmentModel = require("../models/appointmentModel");
const {
  notifyOnBooking,
  notifyDoctorOnPatientCancel,
  notifyPatientOnStatusChange,
  notifyDoctorOnPaymentRecorded,
  notifyOnReschedule,
  notifyQueueTurnApproaching,
  notifyQueueCallNext,
} = require("./notificationService");
const paymentService = require("./paymentService");
const { VERIFICATION_STATUSES } = require("./verificationService");
const {
  CONSULTATION_MODES,
  isVideoFeatureEnabled,
  getVideoProviderConfig,
  generateVideoRoomName,
  getDashboardVideoEligibility,
} = require("./videoService");
const { getTodayPktDateString } = require("../utils/dateUtils");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { validateBookingPaymentMethod } = require("../utils/validationUtils");
const { AppError } = require("../utils/responseUtils");

async function validateAndReserveSlot(
  client,
  { doctorId, appointmentDate, appointmentTime, excludeAppointmentId = null, requireFutureTimePkt = false }
) {
  if (
    typeof appointmentDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate) ||
    typeof appointmentTime !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(appointmentTime)
  ) {
    return {
      ok: false,
      status: 400,
      message: "Invalid appointment date or time format.",
    };
  }

  const [y, m, d] = appointmentDate.split("-").map(Number);
  const utcCheck = new Date(Date.UTC(y, m - 1, d));
  if (
    utcCheck.getUTCFullYear() !== y ||
    utcCheck.getUTCMonth() !== m - 1 ||
    utcCheck.getUTCDate() !== d
  ) {
    return { ok: false, status: 400, message: "Invalid calendar date." };
  }

  const clock = await appointmentModel.checkSlotClock(
    { appointmentDate, appointmentTime, requireFutureTimePkt },
    client
  );

  if (requireFutureTimePkt && !clock.isFutureSlot) {
    return {
      ok: false,
      status: 400,
      message: "Please select a future date and time in Pakistan Standard Time.",
    };
  }
  if (!requireFutureTimePkt && !clock.isFutureOrToday) {
    return { ok: false, status: 400, message: "Please select today or a future date." };
  }

  const docEligibility = await doctorModel.findDoctorVerificationById(doctorId, client, {
    forShare: true,
  });
  if (
    !docEligibility ||
    !docEligibility.is_verified ||
    docEligibility.verification_status !== VERIFICATION_STATUSES.APPROVED
  ) {
    return {
      ok: false,
      status: 400,
      message: "Doctor is not currently PMDC-verified and approved for appointments.",
    };
  }

  // Enforce appointment pause for new bookings while preserving rescheduling of existing appointments
  if (!excludeAppointmentId && docEligibility.accepting_appointments === false) {
    return {
      ok: false,
      status: 409,
      message: "This doctor is currently not accepting new appointments. Please check back later.",
    };
  }

  await appointmentModel.acquireDoctorDateSlotLock(doctorId, appointmentDate, client);

  const availSlot = await doctorModel.findAvailabilitySlotCover(
    { doctorId, appointmentDate, appointmentTime },
    client
  );
  if (!availSlot) {
    return {
      ok: false,
      status: 400,
      message: "Doctor is not available on this day or at this time. Please select another slot.",
    };
  }

  const conflicting = await appointmentModel.findConflictingBookedSlot(
    { doctorId, appointmentDate, appointmentTime, excludeAppointmentId },
    client
  );
  if (conflicting) {
    return {
      ok: false,
      status: 409,
      message: "This time slot is already booked. Please select another time.",
    };
  }

  const [startH, startM] = availSlot.start_time.split(":").map(Number);
  const [appH, appM] = appointmentTime.split(":").map(Number);
  const slotIndex = Math.max(1, Math.floor((appH * 60 + appM - (startH * 60 + startM)) / 30) + 1);

  const existingTokensList = await appointmentModel.findMatchingTokens(
    { doctorId, appointmentDate, baseToken: slotIndex, excludeAppointmentId },
    client
  );

  const existingTokens = new Set(existingTokensList);
  let assignedToken = String(slotIndex);

  if (existingTokens.has(assignedToken)) {
    let suffixIndex = 0;
    let candidateToken = "";
    do {
      let letters = "";
      let n = suffixIndex;
      while (n >= 0) {
        letters = String.fromCharCode(65 + (n % 26)) + letters;
        n = Math.floor(n / 26) - 1;
      }
      candidateToken = `${slotIndex}-${letters}`;
      suffixIndex++;
    } while (existingTokens.has(candidateToken));
    assignedToken = candidateToken;
  }

  return {
    ok: true,
    assignedToken,
    hasFeeSchema: Object.prototype.hasOwnProperty.call(docEligibility, "consultation_fee"),
    feeSnapshot: Number(Number(docEligibility.consultation_fee || 0).toFixed(2)),
  };
}

async function createAppointment({ userId, body }) {
  const {
    doctor_id,
    appointment_date,
    appointment_time,
    reason,
    consultation_mode,
    payment_method,
    family_member_id,
  } = body || {};

  let requestedFamilyMemberId = null;
  if (
    family_member_id !== undefined &&
    family_member_id !== null &&
    family_member_id !== ""
  ) {
    const parsedMemberId = parsePositiveId(family_member_id);
    if (!parsedMemberId) {
      throw new AppError(400, "Invalid family member ID.");
    }
    requestedFamilyMemberId = parsedMemberId;
  }

  const paymentMethodCheck = validateBookingPaymentMethod(payment_method);
  if (!paymentMethodCheck.ok) {
    throw new AppError(400, paymentMethodCheck.message);
  }
  const selectedPaymentMethod = paymentMethodCheck.paymentMethod;
  if (
    selectedPaymentMethod === "online" &&
    !paymentService.getPaymentGatewayConfig().online_payment_enabled
  ) {
    throw new AppError(
      503,
      "Online payment gateway is not configured in this environment. Please select Cash at Clinic."
    );
  }

  const requestedMode =
    consultation_mode === undefined || consultation_mode === null || consultation_mode === ""
      ? CONSULTATION_MODES.IN_PERSON
      : String(consultation_mode).trim();

  if (
    requestedMode !== CONSULTATION_MODES.IN_PERSON &&
    requestedMode !== CONSULTATION_MODES.ONLINE_VIDEO
  ) {
    throw new AppError(400, "Invalid consultation mode. Choose 'in_person' or 'online_video'.");
  }

  if (requestedMode === CONSULTATION_MODES.ONLINE_VIDEO && !isVideoFeatureEnabled()) {
    throw new AppError(403, "Online video consultations are currently disabled.");
  }

  const parsedDoctorId = parsePositiveId(doctor_id, { max: MAX_PG_INT4 });
  if (
    !parsedDoctorId ||
    !appointment_date ||
    !appointment_time
  ) {
    throw new AppError(400, "Doctor, date and time are required.");
  }

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(appointment_date) ||
    !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(appointment_time)
  ) {
    throw new AppError(400, "Invalid appointment date or time format.");
  }

  let normalizedReason = null;
  if (reason !== undefined && reason !== null && reason !== "") {
    if (typeof reason !== "string") {
      throw new AppError(400, "Visit reason must be text.");
    }
    const trimmedReason = reason.trim();
    if (trimmedReason.length > 500) {
      throw new AppError(400, "Visit reason must be 500 characters or fewer.");
    }
    normalizedReason = trimmedReason || null;
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const patientId = await patientModel.findPatientIdByUserId(userId, client);
    if (!patientId) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Patient profile not found.");
    }

    if (requestedFamilyMemberId !== null) {
      const familyMember = await familyMemberModel.findOwnedById(
        { memberId: requestedFamilyMemberId, patientId, activeOnly: false },
        client
      );
      if (!familyMember) {
        await client.query("ROLLBACK");
        throw new AppError(404, "Family member profile not found.");
      }
      if (!familyMember.is_active) {
        await client.query("ROLLBACK");
        throw new AppError(
          400,
          "Inactive family member profiles cannot be used for new appointments."
        );
      }
      if (!familyMember.can_book_appointments) {
        await client.query("ROLLBACK");
        throw new AppError(
          403,
          "Appointment booking is disabled for this family member profile."
        );
      }
      if (familyMember.consent_confirmed !== true) {
        await client.query("ROLLBACK");
        throw new AppError(
          403,
          "Guardian or family member consent confirmation is required before booking an appointment."
        );
      }
    }

    const doctorId = Number(doctor_id);
    const doctor = await doctorModel.findApprovedWithVideoFlag(doctorId, client);
    if (!doctor) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Verified doctor not found.");
    }

    if (requestedMode === CONSULTATION_MODES.ONLINE_VIDEO && !doctor.supports_video) {
      await client.query("ROLLBACK");
      throw new AppError(400, "This doctor is not currently accepting Online Video Consultations.");
    }

    const slotReservation = await validateAndReserveSlot(client, {
      doctorId,
      appointmentDate: appointment_date,
      appointmentTime: appointment_time,
      requireFutureTimePkt: true,
    });

    if (!slotReservation.ok) {
      await client.query("ROLLBACK");
      throw new AppError(slotReservation.status, slotReservation.message);
    }

    const videoConfig = getVideoProviderConfig();
    const appointment = await appointmentModel.createAppointment(
      {
        patientId,
        doctorId,
        familyMemberId: requestedFamilyMemberId,
        appointmentDate: appointment_date,
        appointmentTime: appointment_time,
        reason: normalizedReason,
        assignedToken: slotReservation.assignedToken,
        consultationMode: requestedMode,
        videoProvider: videoConfig.provider,
        consultationFee: slotReservation.feeSnapshot,
        includeConsultationFee: slotReservation.hasFeeSchema,
      },
      client
    );

    if (requestedMode === CONSULTATION_MODES.ONLINE_VIDEO) {
      await appointmentModel.setVideoRoomName(
        appointment.id,
        generateVideoRoomName(appointment.id),
        client
      );
    }

    let createdPayment = null;
    if (slotReservation.hasFeeSchema) {
      await client.query("SAVEPOINT appt_payment_sp");
      try {
        createdPayment = await paymentService.createInitialPaymentForAppointmentInTx(client, {
          appointmentId: appointment.id,
          doctorId,
          actorUserId: userId,
          paymentMethod: selectedPaymentMethod,
          amount: slotReservation.feeSnapshot,
        });
        await client.query("RELEASE SAVEPOINT appt_payment_sp");
      } catch (payError) {
        await client.query("ROLLBACK TO SAVEPOINT appt_payment_sp").catch(() => {});
        await client.query("RELEASE SAVEPOINT appt_payment_sp").catch(() => {});
        if (!payError || payError.code !== "42P01") {
          throw payError;
        }
      }
    }

    await client.query("COMMIT");

    try {
      await notifyOnBooking(defaultDb, appointment.id);
    } catch (notifError) {
      console.error("Booking notification error:", notifError.message);
    }

    if (createdPayment) {
      try {
        const payCtx = await defaultDb.query(
          `SELECT d.user_id AS doctor_user_id, COALESCE(pu.name, a.guest_name) AS patient_name
           FROM public.appointments a
           JOIN public.doctors d ON a.doctor_id = d.id
           LEFT JOIN public.patients p ON a.patient_id = p.id
           LEFT JOIN public.users pu ON p.user_id = pu.id
           WHERE a.id = $1
           LIMIT 1`,
          [appointment.id]
        );
        const docUserRow = payCtx.rows[0];
        if (docUserRow && docUserRow.doctor_user_id) {
          await notifyDoctorOnPaymentRecorded(defaultDb, {
            appointmentId: appointment.id,
            paymentId: createdPayment.id,
            doctorUserId: docUserRow.doctor_user_id,
            patientName: docUserRow.patient_name,
            amount: createdPayment.amount,
            paymentMethod: createdPayment.payment_method,
          });
        }
      } catch (payNotifError) {
        console.error("Payment recorded notification error:", payNotifError.message);
      }
    }

    return {
      ...appointment,
      consultation_fee:
        appointment.consultation_fee !== undefined
          ? Number(appointment.consultation_fee)
          : slotReservation.feeSnapshot,
      payment_method: createdPayment ? createdPayment.payment_method : selectedPaymentMethod,
      payment_status: createdPayment ? createdPayment.status : "pending",
      payment_reference: createdPayment ? createdPayment.transaction_reference : null,
      payment: createdPayment || null,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function computeEstimatedWaitMinutes({
  avgConsultationMinutes,
  peopleAheadCount,
  hasActiveConsultation = false,
}) {
  const duration = Math.max(5, Math.min(120, Math.round(Number(avgConsultationMinutes) || 15)));
  const ahead = Math.max(0, Math.round(Number(peopleAheadCount) || 0));
  const activeBuffer = hasActiveConsultation ? 1 : 0;
  return Math.max(0, (ahead + activeBuffer) * duration);
}

async function getPatientAppointments(userId, pagination = {}) {
  const { appointments: rows, ...meta } = await appointmentModel.listByPatientUserId(userId, {
    ...pagination,
    withMeta: true,
  });
  const appointments = rows.map((row) => {
    const avgConsultationMinutes = Math.max(
      5,
      Math.min(120, Math.round(Number(row.avg_consultation_minutes) || 15))
    );
    const isTerminalOrInRoom =
      row.status === "cancelled" ||
      row.status === "completed" ||
      ["completed", "cancelled", "skipped", "in_consultation"].includes(row.queue_status);

    let patientsAhead = 0;
    let estimatedWaitMinutes = 0;

    if (!isTerminalOrInRoom) {
      if (row.queue_status === "waiting") {
        patientsAhead = Math.max(0, Number(row.patients_ahead) || 0);
        estimatedWaitMinutes = computeEstimatedWaitMinutes({
          avgConsultationMinutes,
          peopleAheadCount: patientsAhead,
          hasActiveConsultation: Boolean(row.has_active_consultation),
        });
      } else if (row.queue_status === "booked" && row.is_today) {
        estimatedWaitMinutes = computeEstimatedWaitMinutes({
          avgConsultationMinutes,
          peopleAheadCount: Math.max(0, Number(row.today_waiting_count) || 0),
          hasActiveConsultation: Boolean(row.has_active_consultation),
        });
      }
    }

    const { today_waiting_count, has_active_consultation, ...rest } = row;
    return {
      ...rest,
      ...getDashboardVideoEligibility(row),
      avg_consultation_minutes: avgConsultationMinutes,
      patients_ahead: patientsAhead,
      estimated_wait_minutes: estimatedWaitMinutes,
    };
  });

  return {
    video_feature_enabled: isVideoFeatureEnabled(),
    ...meta,
    appointments,
  };
}

async function cancelPatientAppointment({ userId, appointmentId }) {
  const patientId = await patientModel.findPatientIdByUserId(userId);
  if (!patientId) {
    throw new AppError(404, "Patient profile not found.");
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const lockedAppt = await appointmentModel.lockOwnedAppointmentForReschedule(
      { appointmentId, ownerColumn: "patient_id", ownerId: patientId },
      client
    );
    if (!lockedAppt) {
      await client.query("ROLLBACK");
      throw new AppError(
        404,
        "Appointment not found or cannot be cancelled (already completed or cancelled)."
      );
    }

    if (lockedAppt.queue_status === "in_consultation") {
      await client.query("ROLLBACK");
      throw new AppError(409, "Cannot cancel an appointment that is currently in consultation.");
    }

    const cancelled = await appointmentModel.cancelByPatient(
      { appointmentId, patientId },
      client
    );
    if (!cancelled) {
      await client.query("ROLLBACK");
      throw new AppError(
        404,
        "Appointment not found or cannot be cancelled (already completed or cancelled)."
      );
    }

    await appointmentModel.clearDailyQueueCurrentReference(
      { doctorId: cancelled.doctor_id, appointmentId: cancelled.id },
      client
    );

    await client.query("SAVEPOINT cancel_payment_sp");
    try {
      await paymentService.cancelPendingPaymentForAppointmentInTx(client, {
        appointmentId: cancelled.id,
        actorUserId: userId,
        actorRole: "patient",
        notes: "Pending payment cancelled due to patient appointment cancellation.",
      });
      await client.query("RELEASE SAVEPOINT cancel_payment_sp");
    } catch (payCancelError) {
      await client.query("ROLLBACK TO SAVEPOINT cancel_payment_sp").catch(() => {});
      await client.query("RELEASE SAVEPOINT cancel_payment_sp").catch(() => {});
      if (!payCancelError || payCancelError.code !== "42P01") {
        throw payCancelError;
      }
    }

    await client.query("COMMIT");

    try {
      await notifyDoctorOnPatientCancel(defaultDb, cancelled.id);
    } catch (notifError) {
      console.error("Cancel notification error:", notifError.message);
    }

    return cancelled;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getDoctorAppointments(userId, pagination = {}) {
  const doc = await doctorModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found");
  }
  const { appointments: rows, ...meta } = await appointmentModel.listByDoctorId(doc.id, {
    ...pagination,
    withMeta: true,
  });
  const appointments = rows.map((row) => ({
    ...row,
    ...getDashboardVideoEligibility(row),
  }));
  return {
    video_feature_enabled: isVideoFeatureEnabled(),
    ...meta,
    appointments,
  };
}

async function updateDoctorAppointmentStatus({ userId, appointmentId, status }) {
  const allowedStatuses = ["confirmed", "cancelled", "completed"];
  if (!allowedStatuses.includes(status)) {
    throw new AppError(400, "Invalid appointment status");
  }

  const doc = await doctorModel.findVerificationStatusByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found");
  }

  if (
    status === "confirmed" &&
    (!doc.is_verified || doc.verification_status !== VERIFICATION_STATUSES.APPROVED)
  ) {
    throw new AppError(
      403,
      "Your account must be PMDC-verified and approved before confirming appointments."
    );
  }

  if (status === "completed") {
    const check = await appointmentModel.findDoctorFutureFlag({
      appointmentId,
      doctorId: doc.id,
    });
    if (!check) {
      throw new AppError(404, "Appointment not found for this doctor");
    }
    if (check.is_future) {
      throw new AppError(
        400,
        "Cannot mark a future appointment as completed before its appointment date."
      );
    }
  }

  const updated = await appointmentModel.updateStatusByDoctor({
    status,
    appointmentId,
    doctorId: doc.id,
    generatedRoomName: generateVideoRoomName(appointmentId),
  });
  if (!updated) {
    throw new AppError(404, "Appointment not found for this doctor");
  }

  if (status === "completed" || status === "cancelled") {
    await appointmentModel.clearDailyQueueCurrentReference({
      doctorId: doc.id,
      appointmentId,
    });
  }

  if (status === "cancelled") {
    const payClient = await defaultDb.connect();
    try {
      await payClient.query("BEGIN");
      await paymentService.cancelPendingPaymentForAppointmentInTx(payClient, {
        appointmentId: updated.id,
        actorUserId: userId,
        actorRole: "doctor",
        notes: "Pending payment cancelled due to doctor appointment cancellation.",
      });
      await payClient.query("COMMIT");
    } catch (payCancelError) {
      await payClient.query("ROLLBACK").catch(() => {});
      if (!payCancelError || payCancelError.code !== "42P01") {
        console.error("Doctor cancel payment cleanup error:", payCancelError.message);
      }
    } finally {
      payClient.release();
    }
  }

  if (status === "confirmed" || status === "cancelled") {
    try {
      await notifyPatientOnStatusChange(defaultDb, updated.id, status);
    } catch (notifError) {
      console.error("Status notification error:", notifError.message);
    }
  }

  return updated;
}

async function rescheduleAppointment({ userId, actorRole, appointmentId, body }) {
  const { appointment_date, appointment_time } = body || {};
  if (!appointment_date || !appointment_time) {
    throw new AppError(400, "New appointment date and time are required.");
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    let ownerColumn = "";
    let ownerId = null;

    if (actorRole === "patient") {
      ownerId = await patientModel.findPatientIdByUserId(userId, client);
      if (!ownerId) {
        await client.query("ROLLBACK");
        throw new AppError(404, "Patient profile not found.");
      }
      ownerColumn = "patient_id";
    } else if (actorRole === "doctor") {
      const doc = await doctorModel.findByUserId(userId, client);
      if (!doc) {
        await client.query("ROLLBACK");
        throw new AppError(404, "Doctor profile not found.");
      }
      ownerId = doc.id;
      ownerColumn = "doctor_id";
    }

    const currentAppt = await appointmentModel.lockOwnedAppointmentForReschedule(
      { appointmentId, ownerColumn, ownerId },
      client
    );
    if (!currentAppt) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Appointment not found or access denied.");
    }

    if (!["pending", "confirmed"].includes(currentAppt.status)) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Only pending or confirmed appointments can be rescheduled.");
    }

    if (["in_consultation", "completed"].includes(currentAppt.queue_status)) {
      await client.query("ROLLBACK");
      throw new AppError(
        400,
        "Cannot reschedule an appointment that is already in consultation or completed."
      );
    }

    const normNewTime = String(appointment_time).slice(0, 5);
    if (currentAppt.old_date === appointment_date && currentAppt.old_time === normNewTime) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Appointment is already scheduled for this date and time.");
    }

    const slotReservation = await validateAndReserveSlot(client, {
      doctorId: currentAppt.doctor_id,
      appointmentDate: appointment_date,
      appointmentTime: appointment_time,
      excludeAppointmentId: currentAppt.id,
      requireFutureTimePkt: true,
    });

    if (!slotReservation.ok) {
      await client.query("ROLLBACK");
      throw new AppError(slotReservation.status, slotReservation.message);
    }

    const updated = await appointmentModel.updateRescheduledAppointment(
      {
        appointmentId: currentAppt.id,
        appointmentDate: appointment_date,
        appointmentTime: appointment_time,
        tokenNumber: slotReservation.assignedToken,
      },
      client
    );

    await appointmentModel.clearDailyQueueCurrentReference(
      { doctorId: currentAppt.doctor_id, appointmentId: currentAppt.id },
      client
    );

    await client.query("COMMIT");

    try {
      await notifyOnReschedule(defaultDb, {
        appointmentId: currentAppt.id,
        actorRole,
        oldDate: currentAppt.old_date,
        oldTime: currentAppt.old_time,
        newDate: updated.appointment_date,
        newTime: updated.appointment_time,
        newToken: updated.token_number,
      });
    } catch (notifError) {
      console.error("Reschedule notification error:", notifError.message);
    }

    return updated;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function patientCheckIn({ userId, appointmentId }) {
  const patientId = await patientModel.findPatientIdByUserId(userId);
  if (!patientId) {
    throw new AppError(404, "Patient profile not found.");
  }

  const appt = await appointmentModel.findForPatientCheckIn({ appointmentId, patientId });
  if (!appt) {
    throw new AppError(404, "Appointment not found.");
  }

  if (!appt.is_today) {
    throw new AppError(400, "You can only check in on the day of your appointment.");
  }
  if (appt.status === "cancelled" || appt.queue_status === "cancelled") {
    throw new AppError(400, "Cannot check in for a cancelled appointment.");
  }
  if (appt.status === "completed" || appt.queue_status === "completed") {
    throw new AppError(400, "Appointment is already completed.");
  }
  if (appt.queue_status === "in_consultation") {
    throw new AppError(400, "Your consultation is already in progress with the doctor.");
  }
  if (appt.queue_status === "skipped") {
    throw new AppError(
      400,
      "Your appointment was marked as skipped (no-show). Please speak with clinic staff to be checked in."
    );
  }
  if (appt.queue_status === "waiting") {
    return {
      message: "You are already checked in and waiting in the queue.",
      appointment: appt,
    };
  }

  const updated = await appointmentModel.markCheckedInWaiting(appointmentId);
  if (!updated) {
    throw new AppError(409, "Unable to check in because the appointment state changed. Please refresh.");
  }
  return {
    message: "Check-in successful! You have joined the clinic queue.",
    appointment: updated,
  };
}

async function getPublicLiveQueue(doctorId) {
  const queueConfig = await doctorModel.findPublicQueueConfigById(doctorId);
  if (!queueConfig) {
    throw new AppError(404, "Doctor not found or unverified.");
  }

  const { today, dow } = await appointmentModel.getCurrentDateInfo();
  const availTodayRows = await doctorModel.getAvailabilityForDay(doctorId, dow);
  const todaySchedule = availTodayRows[0] || null;

  const queueRow = await appointmentModel.getQueueSessionByDate({ doctorId, queueDate: today });
  const isClinicOpen = queueRow?.is_clinic_open || false;
  const currentServingToken = queueRow?.current_serving_token || null;

  const counts = await appointmentModel.getTodayQueueCounts({ doctorId, today });
  const allAvail = await doctorModel.getAvailabilityActive(doctorId);

  let nextAvailableSlot = null;
  if (allAvail.length > 0) {
    for (let dayOffset = 0; dayOffset < 7; dayOffset++) {
      const { check_date, check_dow, now_time } = await appointmentModel.getDateOffsetInfo(
        dayOffset
      );
      const dayAvail = allAvail.find((a) => a.day_of_week === check_dow);
      if (!dayAvail) continue;

      const [startH, startM] = dayAvail.start_time.split(":").map(Number);
      const [endH, endM] = dayAvail.end_time.split(":").map(Number);
      let currM = startH * 60 + startM;
      const endMinutes = endH * 60 + endM;

      const bookedSet = await appointmentModel.listBookedTimesSet({
        doctorId,
        appointmentDate: check_date,
      });

      while (currM < endMinutes) {
        const h = Math.floor(currM / 60);
        const m = currM % 60;
        const slotStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

        let isPast = false;
        if (dayOffset === 0) {
          const [nowH, nowM] = now_time.split(":").map(Number);
          if (currM <= nowH * 60 + nowM) isPast = true;
        }

        if (!isPast && !bookedSet.has(slotStr)) {
          nextAvailableSlot = {
            date: String(check_date).slice(0, 10),
            time: slotStr,
            day_of_week: check_dow,
          };
          break;
        }
        currM += 30;
      }

      if (nextAvailableSlot) break;
    }
  }

  const avgConsultationMinutes = Math.max(
    5,
    Math.min(120, Math.round(Number(queueConfig.avg_consultation_minutes) || 15))
  );
  const waitingCount = Math.max(0, Number(counts.waiting_count) || 0);
  const inConsultationCount = Math.max(0, Number(counts.in_consultation_count) || 0);
  const estimatedWaitMinutes = computeEstimatedWaitMinutes({
    avgConsultationMinutes,
    peopleAheadCount: waitingCount,
    hasActiveConsultation: inConsultationCount > 0,
  });

  return {
    doctor_id: doctorId,
    date: String(today).slice(0, 10),
    is_clinic_open: isClinicOpen,
    accepting_appointments: Boolean(queueConfig.accepting_appointments),
    avg_consultation_minutes: avgConsultationMinutes,
    current_serving_token: currentServingToken,
    waiting_count: waitingCount,
    in_consultation_count: inConsultationCount,
    estimated_wait_minutes: estimatedWaitMinutes,
    total_booked: counts.total_booked,
    total_completed: counts.total_completed,
    today_schedule: todaySchedule,
    next_available_slot: nextAvailableSlot,
  };
}

async function getDoctorTodayQueue(userId) {
  const doc = await doctorModel.findByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found.");
  }

  const queueSessionRow = await appointmentModel.getTodayQueueSession(doc.id);
  const queue_session = queueSessionRow || {
    doctor_id: doc.id,
    queue_date: getTodayPktDateString(),
    is_clinic_open: false,
    current_serving_token: null,
    current_appointment_id: null,
    started_at: null,
    ended_at: null,
  };

  const rows = await appointmentModel.listTodayAppointmentsForDoctor(doc.id);
  const appointments = rows.map((row) => ({
    ...row,
    ...getDashboardVideoEligibility(row),
  }));
  const current_serving = queue_session.current_appointment_id
    ? appointments.find((a) => a.id === queue_session.current_appointment_id) || null
    : null;

  return {
    video_feature_enabled: isVideoFeatureEnabled(),
    queue_session,
    current_serving,
    appointments,
  };
}

async function assertApprovedDoctorForQueue(userId, db = defaultDb) {
  const doc = await doctorModel.findVerificationStatusByUserId(userId, db);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found.");
  }
  if (!doc.is_verified || doc.verification_status !== VERIFICATION_STATUSES.APPROVED) {
    throw new AppError(403, "Only PMDC-verified doctors can start clinic queue sessions.");
  }
  return doc;
}

async function startClinicSession(userId) {
  const doc = await assertApprovedDoctorForQueue(userId);
  const session = await appointmentModel.upsertStartTodayQueueSession(doc.id);
  try {
    await notifyQueueTurnApproaching(defaultDb, doc.id);
  } catch (notifError) {
    console.error("Queue start notification error:", notifError.message);
  }
  return session;
}

async function endClinicSession(userId) {
  const doc = await assertApprovedDoctorForQueue(userId);
  const active = await appointmentModel.findActiveTodayConsultation(doc.id);
  if (active) {
    throw new AppError(
      409,
      `Cannot end clinic session while a consultation is in progress (Token #${active.token_number}). Please complete or skip this patient first.`
    );
  }
  return appointmentModel.endTodayQueueSession(doc.id);
}

async function callNextPatient(userId) {
  const client = await defaultDb.connect();
  try {
    const doc = await assertApprovedDoctorForQueue(userId, client);

    await client.query("BEGIN");

    const session = await appointmentModel.lockTodayQueueSession(doc.id, client);
    if (!session || !session.is_clinic_open) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Please start the clinic session before calling patients.");
    }

    const activeConsultation = await appointmentModel.findActiveTodayConsultation(doc.id, client);
    if (activeConsultation) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        `A consultation is already in progress for Token #${activeConsultation.token_number} (${activeConsultation.patient_name}). Please complete or skip this patient before calling the next patient.`,
        { extra: { current_serving: activeConsultation } }
      );
    }

    const nextPatient = await appointmentModel.lockNextWaitingAppointment(doc.id, client);
    if (!nextPatient) {
      await appointmentModel.clearTodayQueueCurrentAppointment(doc.id, client);
      await client.query("COMMIT");
      return {
        message: "No more checked-in patients waiting in queue.",
        current_serving: null,
        queue_session: undefined,
      };
    }

    await appointmentModel.markAppointmentInConsultation(nextPatient.id, client);
    const updatedSession = await appointmentModel.setTodayQueueServing(
      { tokenNumber: nextPatient.token_number, appointmentId: nextPatient.id, doctorId: doc.id },
      client
    );

    await client.query("COMMIT");

    try {
      await notifyQueueCallNext(defaultDb, {
        doctorId: doc.id,
        calledAppointmentId: nextPatient.id,
      });
    } catch (notifError) {
      console.error("Queue call-next notification error:", notifError.message);
    }

    nextPatient.queue_status = "in_consultation";
    nextPatient.status = "confirmed";

    return {
      message: `Now serving Token #${nextPatient.token_number} (${nextPatient.patient_name})`,
      current_serving: nextPatient,
      queue_session: updatedSession,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function transitionCurrentConsultation(userId, transitionFn) {
  const client = await defaultDb.connect();
  try {
    const doc = await assertApprovedDoctorForQueue(userId, client);
    await client.query("BEGIN");
    await appointmentModel.lockTodayQueueSession(doc.id, client);

    const updated = await transitionFn(doc.id, client);
    if (!updated) {
      await client.query("ROLLBACK");
      throw new AppError(409, "No patient consultation is currently in progress.");
    }

    await appointmentModel.clearTodayQueueCurrentAppointment(doc.id, client);
    await client.query("COMMIT");

    try {
      await notifyQueueTurnApproaching(defaultDb, doc.id);
    } catch (notifError) {
      console.error("Queue transition notification error:", notifError.message);
    }

    return updated;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function completeCurrentConsultation(userId) {
  return transitionCurrentConsultation(userId, appointmentModel.completeInConsultationToday);
}

async function skipCurrentPatient(userId) {
  return transitionCurrentConsultation(userId, appointmentModel.skipInConsultationToday);
}

async function doctorManualCheckIn({ userId, appointmentId }) {
  const doc = await assertApprovedDoctorForQueue(userId);
  const appt = await appointmentModel.doctorManualCheckIn({
    appointmentId,
    doctorId: doc.id,
  });
  if (!appt) {
    throw new AppError(404, "Active appointment for today not found for this doctor.");
  }
  return appt;
}

module.exports = {
  validateAndReserveSlot,
  createAppointment,
  getPatientAppointments,
  cancelPatientAppointment,
  getDoctorAppointments,
  updateDoctorAppointmentStatus,
  rescheduleAppointment,
  patientCheckIn,
  getPublicLiveQueue,
  getDoctorTodayQueue,
  startClinicSession,
  endClinicSession,
  callNextPatient,
  completeCurrentConsultation,
  skipCurrentPatient,
  doctorManualCheckIn,
};
