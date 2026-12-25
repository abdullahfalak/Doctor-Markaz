const crypto = require("crypto");
const defaultDb = require("../config/db");
const doctorModel = require("../models/doctorModel");
const paymentModel = require("../models/paymentModel");
const {
  validateConsultationFee,
  validateCashMarkPaidInput,
  validateCalendarDate,
  ALLOWED_PAYMENT_STATUSES,
  ALLOWED_PAYMENT_METHODS,
} = require("../utils/validationUtils");
const {
  notifyDoctorOnPaymentRecorded,
  notifyPatientOnPaymentStatus,
} = require("./notificationService");
const { AppError } = require("../utils/responseUtils");

function getPaymentGatewayConfig() {
  if (process.env.ONLINE_PAYMENT_ENABLED === "false") {
    return {
      online_payment_enabled: false,
      provider: null,
      currency: "PKR",
      cash_enabled: true,
      message:
        "Online payment gateway is disabled. Please select Cash at Clinic when booking.",
    };
  }

  const provider = String(process.env.ONLINE_PAYMENT_PROVIDER || "").trim();
  const secretKey = String(process.env.ONLINE_PAYMENT_SECRET_KEY || "").trim();
  const webhookSecret = String(process.env.ONLINE_PAYMENT_WEBHOOK_SECRET || "").trim();
  const enabled = Boolean(provider && secretKey && webhookSecret);

  return {
    online_payment_enabled: enabled,
    provider: enabled ? provider : null,
    currency: "PKR",
    cash_enabled: true,
    message: enabled
      ? `Online payment gateway (${provider}) is available.`
      : "Online payment gateway is not configured in this environment. Please choose Cash at Clinic.",
  };
}

function buildPaymentReference(appointmentId) {
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `DM-${appointmentId}-${suffix}`;
}

async function createInitialPaymentForAppointmentInTx(
  client,
  { appointmentId, doctorId, actorUserId, paymentMethod = "cash", amount }
) {
  const gatewayConfig = getPaymentGatewayConfig();
  if (paymentMethod === "online" && !gatewayConfig.online_payment_enabled) {
    throw new AppError(
      503,
      "Online payment gateway is not configured in this environment. Please select Cash at Clinic."
    );
  }

  const normalizedAmount = Number(Number(amount || 0).toFixed(2));
  const transactionReference = buildPaymentReference(appointmentId);
  const doctorMethod =
    paymentMethod !== "online"
      ? await paymentModel.findDoctorPaymentMethodByMethod(
          { doctorId, method: paymentMethod },
          client
        )
      : null;

  const payment = await paymentModel.createAppointmentPayment(
    {
      appointmentId,
      doctorPaymentMethodId: doctorMethod ? doctorMethod.id : null,
      paymentMethod,
      accountTitleSnapshot: doctorMethod ? doctorMethod.account_title : null,
      accountNumberSnapshot: doctorMethod ? doctorMethod.account_number : null,
      bankNameSnapshot: doctorMethod ? doctorMethod.bank_name : null,
      amount: normalizedAmount,
      currency: "PKR",
      transactionReference,
      status: "pending",
      provider: paymentMethod === "online" ? gatewayConfig.provider : null,
      createdBy: actorUserId || null,
    },
    client
  );

  await paymentModel.insertPaymentTransaction(
    {
      appointmentPaymentId: payment.id,
      appointmentId,
      eventType: "payment_created",
      paymentMethod,
      previousStatus: null,
      newStatus: "pending",
      amount: normalizedAmount,
      currency: "PKR",
      transactionReference: payment.transaction_reference,
      provider: payment.provider,
      actorUserId: actorUserId || null,
      actorRole: actorUserId ? "patient" : "system",
      notes:
        paymentMethod === "cash"
          ? "Cash at clinic payment selected at appointment booking."
          : "Payment record initialized at appointment booking.",
    },
    client
  );

  return payment;
}

async function cancelPendingPaymentForAppointmentInTx(
  client,
  { appointmentId, actorUserId = null, actorRole = "system", notes = "Appointment cancelled." }
) {
  const existing = await paymentModel.lockPaymentContextByAppointmentId(appointmentId, client);
  if (!existing) {
    return null;
  }

  // Never erase or fake-refund an already paid/refunded financial record on appointment cancellation
  if (existing.status === "paid" || existing.status === "refunded" || existing.status === "cancelled") {
    return existing;
  }

  const updated = await paymentModel.cancelPendingPaymentByAppointmentId(appointmentId, client);
  if (updated) {
    await paymentModel.insertPaymentTransaction(
      {
        appointmentPaymentId: updated.id,
        appointmentId,
        eventType: "payment_cancelled",
        paymentMethod: updated.payment_method,
        previousStatus: existing.status,
        newStatus: "cancelled",
        amount: updated.amount,
        currency: updated.currency,
        transactionReference: updated.transaction_reference,
        actorUserId,
        actorRole,
        notes,
      },
      client
    );
  }
  return updated || existing;
}

async function updateDoctorConsultationFee({ userId, consultationFee }) {
  const feeCheck = validateConsultationFee(consultationFee, { defaultZero: false });
  if (!feeCheck.ok) {
    throw new AppError(400, feeCheck.message);
  }

  const updated = await doctorModel.updateConsultationFeeByUserId(userId, feeCheck.fee);
  if (!updated) {
    throw new AppError(404, "Doctor profile not found.");
  }

  return {
    doctor_id: updated.id,
    consultation_fee: Number(updated.consultation_fee),
  };
}

async function getPatientPayments(userId, pagination = {}) {
  const [summaryRow, paginated] = await Promise.all([
    paymentModel.getPatientPaymentSummary(userId),
    paymentModel.listPaymentsForPatientUser(userId, { ...pagination, withMeta: true }),
  ]);

  return {
    currency: "PKR",
    summary: {
      paid_total: Number(Number(summaryRow?.paid_total || 0).toFixed(2)),
      pending_total: Number(Number(summaryRow?.pending_total || 0).toFixed(2)),
      refunded_total: Number(Number(summaryRow?.refunded_total || 0).toFixed(2)),
      total_records: Number(summaryRow?.total_records ?? paginated.total ?? 0),
    },
    ...paginated,
  };
}

async function getDoctorPaymentsOverview(userId, query = {}) {
  const doc = await doctorModel.getOwnProfileByUserId(userId);
  if (!doc) {
    throw new AppError(404, "Doctor profile not found.");
  }

  const filterStatus =
    query.status && ALLOWED_PAYMENT_STATUSES.includes(String(query.status).trim())
      ? String(query.status).trim()
      : null;
  const filterMethod =
    query.payment_method && ALLOWED_PAYMENT_METHODS.includes(String(query.payment_method).trim())
      ? String(query.payment_method).trim()
      : null;
  const dateFrom =
    query.date_from && validateCalendarDate(String(query.date_from)).ok
      ? String(query.date_from).trim()
      : null;
  const dateTo =
    query.date_to && validateCalendarDate(String(query.date_to)).ok
      ? String(query.date_to).trim()
      : null;

  const data = await paymentModel.getDoctorPaymentsDashboard(doc.id, {
    status: filterStatus,
    paymentMethod: filterMethod,
    dateFrom,
    dateTo,
  });

  return {
    currency: "PKR",
    consultation_fee: Number(doc.consultation_fee || 0),
    ...data,
  };
}

async function listAdminPayments(query = {}) {
  const filterStatus =
    query.status && ALLOWED_PAYMENT_STATUSES.includes(String(query.status).trim())
      ? String(query.status).trim()
      : null;
  const filterMethod =
    query.payment_method && ALLOWED_PAYMENT_METHODS.includes(String(query.payment_method).trim())
      ? String(query.payment_method).trim()
      : null;
  const dateFrom =
    query.date_from && validateCalendarDate(String(query.date_from)).ok
      ? String(query.date_from).trim()
      : null;
  const dateTo =
    query.date_to && validateCalendarDate(String(query.date_to)).ok
      ? String(query.date_to).trim()
      : null;
  const search = query.search ? String(query.search).trim().slice(0, 80) : null;

  const data = await paymentModel.listAdminPayments({
    status: filterStatus,
    paymentMethod: filterMethod,
    dateFrom,
    dateTo,
    search,
  });

  return {
    currency: "PKR",
    gateway_config: getPaymentGatewayConfig(),
    ...data,
  };
}

async function markCashPaymentPaid({ actorUserId, actorRole, appointmentId, body = {} }) {
  if (actorRole !== "doctor" && actorRole !== "admin") {
    throw new AppError(403, "Only authorized doctors or administrators can confirm payments.");
  }

  const parsedInput = validateCashMarkPaidInput(body);
  if (!parsedInput.ok) {
    throw new AppError(400, parsedInput.message);
  }

  let ownedDoctorId = null;
  if (actorRole === "doctor") {
    const doc = await doctorModel.findByUserId(actorUserId);
    if (!doc) {
      throw new AppError(404, "Doctor profile not found.");
    }
    ownedDoctorId = doc.id;
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    let ctx = await paymentModel.lockPaymentContextByAppointmentId(appointmentId, client);

    // Backfill legacy pre-Phase-3 cash appointment safely inside the same lock if missing payment row
    if (!ctx) {
      const apptCtx = await paymentModel.lockAppointmentWithoutPaymentContext(appointmentId, client);
      if (!apptCtx) {
        await client.query("ROLLBACK");
        throw new AppError(404, "Appointment not found.");
      }
      if (actorRole === "doctor" && Number(apptCtx.doctor_id) !== Number(ownedDoctorId)) {
        await client.query("ROLLBACK");
        throw new AppError(403, "You can only confirm payments for your own appointments.");
      }
      if (apptCtx.appointment_status === "cancelled") {
        await client.query("ROLLBACK");
        throw new AppError(409, "Cannot confirm payment for a cancelled appointment.");
      }

      const initialPayment = await createInitialPaymentForAppointmentInTx(client, {
        appointmentId,
        doctorId: apptCtx.doctor_id,
        actorUserId: apptCtx.patient_user_id || actorUserId,
        paymentMethod: "cash",
        amount: apptCtx.consultation_fee,
      });

      ctx = {
        id: initialPayment.id,
        appointment_id: appointmentId,
        payment_method: initialPayment.payment_method,
        amount: initialPayment.amount,
        currency: initialPayment.currency,
        transaction_reference: initialPayment.transaction_reference,
        status: initialPayment.status,
        appointment_status: apptCtx.appointment_status,
        doctor_id: apptCtx.doctor_id,
        doctor_user_id: apptCtx.doctor_user_id,
        doctor_name: apptCtx.doctor_name,
        patient_user_id: apptCtx.patient_user_id,
        patient_name: apptCtx.patient_name,
      };
    }

    if (actorRole === "doctor" && Number(ctx.doctor_id) !== Number(ownedDoctorId)) {
      await client.query("ROLLBACK");
      throw new AppError(403, "You can only confirm payments for your own appointments.");
    }

    if (ctx.appointment_status === "cancelled") {
      await client.query("ROLLBACK");
      throw new AppError(409, "Cannot confirm payment for a cancelled appointment.");
    }

    if (ctx.payment_method === "online") {
      await client.query("ROLLBACK");
      throw new AppError(
        403,
        "Online payments cannot be manually marked as paid. Verified gateway confirmation is required."
      );
    }

    if (ctx.status === "paid") {
      await client.query("ROLLBACK");
      throw new AppError(409, "This payment has already been marked as paid.");
    }

    if (!["pending", "submitted"].includes(ctx.status)) {
      await client.query("ROLLBACK");
      throw new AppError(409, `Cannot mark a ${ctx.status} payment as paid.`);
    }

    const finalRef = parsedInput.data.transaction_reference || ctx.transaction_reference;
    const updated = await paymentModel.markCashPaymentPaid(
      {
        paymentId: ctx.id,
        verifiedBy: actorUserId,
        transactionReference: finalRef,
      },
      client
    );

    await paymentModel.insertPaymentTransaction(
      {
        appointmentPaymentId: ctx.id,
        appointmentId: ctx.appointment_id,
        eventType: "cash_payment_confirmed",
        paymentMethod: ctx.payment_method,
        previousStatus: ctx.status,
        newStatus: "paid",
        amount: ctx.amount,
        currency: ctx.currency,
        transactionReference: updated.transaction_reference,
        actorUserId,
        actorRole,
        notes: parsedInput.data.notes || "Cash payment confirmed after receipt.",
      },
      client
    );

    await client.query("COMMIT");

    if (ctx.patient_user_id) {
      try {
        await notifyPatientOnPaymentStatus(defaultDb, {
          appointmentId: ctx.appointment_id,
          paymentId: ctx.id,
          patientUserId: ctx.patient_user_id,
          doctorName: ctx.doctor_name,
          amount: ctx.amount,
          paymentMethod: ctx.payment_method,
          status: "paid",
          transactionReference: updated.transaction_reference,
        });
      } catch (notifError) {
        console.error("Cash confirmation notification error:", notifError.message);
      }
    }

    return updated;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function initiateOnlinePayment({ userId, appointmentId }) {
  const gatewayConfig = getPaymentGatewayConfig();
  if (!gatewayConfig.online_payment_enabled) {
    throw new AppError(
      503,
      "Online payment gateway is not configured in this environment. Please use Cash at Clinic."
    );
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");
    const ctx = await paymentModel.lockPaymentContextByAppointmentId(appointmentId, client);
    if (!ctx) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Appointment payment record not found.");
    }
    if (Number(ctx.patient_user_id) !== Number(userId)) {
      await client.query("ROLLBACK");
      throw new AppError(403, "You can only initiate payment for your own appointment.");
    }
    if (ctx.appointment_status === "cancelled" || ctx.status === "cancelled") {
      await client.query("ROLLBACK");
      throw new AppError(409, "Cannot initiate payment for a cancelled appointment.");
    }
    if (ctx.status === "paid") {
      await client.query("ROLLBACK");
      throw new AppError(409, "This appointment payment has already been completed.");
    }
    if (ctx.payment_method !== "online") {
      await client.query("ROLLBACK");
      throw new AppError(400, "Appointment payment method is not set to online.");
    }

    await client.query("COMMIT");

    return {
      provider: gatewayConfig.provider,
      appointment_id: ctx.appointment_id,
      payment_id: ctx.id,
      amount: ctx.amount,
      currency: ctx.currency,
      transaction_reference: ctx.transaction_reference,
      status: ctx.status,
      verification_required: true,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function verifyWebhookHmacSignature({ rawBody, signatureHeader, secret }) {
  if (!secret || !signatureHeader || typeof rawBody !== "string") {
    return false;
  }

  const normalizedHeader = String(signatureHeader)
    .trim()
    .replace(/^sha256=/i, "")
    .toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(normalizedHeader)) {
    return false;
  }

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");

  const actualBuf = Buffer.from(normalizedHeader, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

async function handleVerifiedWebhook({ rawBody, signatureHeader, body }) {
  const webhookSecret = String(process.env.ONLINE_PAYMENT_WEBHOOK_SECRET || "").trim();
  if (!webhookSecret) {
    throw new AppError(503, "Online payment webhook is not configured in this environment.");
  }

  const payloadString = typeof rawBody === "string" ? rawBody : JSON.stringify(body || {});
  if (
    !verifyWebhookHmacSignature({
      rawBody: payloadString,
      signatureHeader,
      secret: webhookSecret,
    })
  ) {
    throw new AppError(401, "Invalid payment webhook signature.");
  }

  const {
    event_id,
    event_type,
    appointment_id,
    amount,
    currency = "PKR",
    provider = process.env.ONLINE_PAYMENT_PROVIDER || "configured_gateway",
    provider_payment_id = null,
    transaction_reference = null,
    failure_reason = null,
    refund_reference = null,
  } = body || {};

  const eventId = event_id ? String(event_id).trim() : "";
  if (!eventId || eventId.length > 120) {
    throw new AppError(400, "Valid webhook event_id is required.");
  }

  const allowedEvents = new Set(["payment.succeeded", "payment.failed", "payment.refunded"]);
  if (!allowedEvents.has(String(event_type || "").trim())) {
    throw new AppError(400, "Unsupported payment webhook event_type.");
  }

  const parsedAppointmentId = Number(appointment_id);
  if (!Number.isInteger(parsedAppointmentId) || parsedAppointmentId <= 0) {
    throw new AppError(400, "Valid appointment_id is required in webhook payload.");
  }

  const parsedAmount = Number(amount);
  if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
    throw new AppError(400, "Valid non-negative amount is required.");
  }

  if (String(currency).toUpperCase() !== "PKR") {
    throw new AppError(400, "Unsupported payment currency.");
  }

  const nextStatus =
    event_type === "payment.succeeded"
      ? "paid"
      : event_type === "payment.failed"
        ? "failed"
        : "refunded";

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const alreadyProcessed = await paymentModel.findPaymentTransactionByProviderEventId(
      eventId,
      client
    );
    if (alreadyProcessed) {
      await client.query("COMMIT");
      return {
        already_processed: true,
        appointment_id: alreadyProcessed.appointment_id,
        status: alreadyProcessed.new_status,
        provider_event_id: alreadyProcessed.provider_event_id,
      };
    }

    const ctx = await paymentModel.lockPaymentContextByAppointmentId(parsedAppointmentId, client);
    if (!ctx) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Appointment payment record not found.");
    }

    if (ctx.payment_method !== "online") {
      await client.query("ROLLBACK");
      throw new AppError(400, "Online webhook cannot modify a non-online payment record.");
    }

    if (Math.round(parsedAmount * 100) !== Math.round(Number(ctx.amount) * 100)) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Webhook payment amount does not match appointment fee.");
    }

    if (nextStatus === "paid") {
      if (ctx.appointment_status === "cancelled" || ctx.status === "cancelled") {
        await client.query("ROLLBACK");
        throw new AppError(409, "Cannot settle payment for a cancelled appointment.");
      }
      if (ctx.status === "paid") {
        await client.query("ROLLBACK");
        throw new AppError(409, "Duplicate payment rejected: appointment is already paid.");
      }
    } else if (nextStatus === "failed") {
      if (ctx.status === "paid" || ctx.status === "refunded") {
        await client.query("ROLLBACK");
        throw new AppError(409, `Cannot mark a ${ctx.status} payment as failed.`);
      }
    } else if (nextStatus === "refunded") {
      if (ctx.status !== "paid") {
        await client.query("ROLLBACK");
        throw new AppError(409, "Only paid transactions can be refunded.");
      }
    }

    const updated = await paymentModel.updatePaymentFromVerifiedWebhook(
      {
        paymentId: ctx.id,
        status: nextStatus,
        provider: String(provider).slice(0, 64),
        providerPaymentId: provider_payment_id ? String(provider_payment_id).slice(0, 160) : null,
        providerEventId: eventId,
        transactionReference: transaction_reference
          ? String(transaction_reference).slice(0, 120)
          : null,
        failureReason: failure_reason ? String(failure_reason).slice(0, 500) : null,
        refundReference: refund_reference ? String(refund_reference).slice(0, 160) : null,
      },
      client
    );

    await paymentModel.insertPaymentTransaction(
      {
        appointmentPaymentId: ctx.id,
        appointmentId: ctx.appointment_id,
        eventType: event_type,
        paymentMethod: "online",
        previousStatus: ctx.status,
        newStatus: nextStatus,
        amount: ctx.amount,
        currency: ctx.currency,
        transactionReference: updated.transaction_reference,
        provider: updated.provider,
        providerEventId: eventId,
        actorRole: "webhook",
        notes:
          nextStatus === "failed"
            ? failure_reason || "Verified gateway reported payment failure."
            : `Verified gateway webhook processed (${event_type}).`,
      },
      client
    );

    await client.query("COMMIT");

    if (ctx.patient_user_id && (nextStatus === "paid" || nextStatus === "failed")) {
      try {
        await notifyPatientOnPaymentStatus(defaultDb, {
          appointmentId: ctx.appointment_id,
          paymentId: ctx.id,
          patientUserId: ctx.patient_user_id,
          doctorName: ctx.doctor_name,
          amount: ctx.amount,
          paymentMethod: "online",
          status: nextStatus,
          transactionReference: updated.transaction_reference,
        });
      } catch (notifError) {
        console.error("Webhook patient notification error:", notifError.message);
      }
    }

    if (ctx.doctor_user_id && nextStatus === "paid") {
      try {
        await notifyDoctorOnPaymentRecorded(defaultDb, {
          appointmentId: ctx.appointment_id,
          paymentId: ctx.id,
          doctorUserId: ctx.doctor_user_id,
          patientName: ctx.patient_name,
          amount: ctx.amount,
          paymentMethod: "online",
        });
      } catch (notifError) {
        console.error("Webhook doctor notification error:", notifError.message);
      }
    }

    return {
      already_processed: false,
      appointment_id: updated.appointment_id,
      status: updated.status,
      provider_event_id: updated.provider_event_id,
      transaction_reference: updated.transaction_reference,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getAppointmentTransactionHistory({ actorUserId, actorRole, appointmentId, pagination = {} }) {
  const client = await defaultDb.connect();
  let txStarted = false;
  try {
    await client.query("BEGIN READ ONLY");
    txStarted = true;
    const ctx = await paymentModel.findPaymentContextByAppointmentId(appointmentId, client);
    if (!ctx) {
      throw new AppError(404, "Payment record not found.");
    }
    if (actorRole === "patient" && Number(ctx.patient_user_id) !== Number(actorUserId)) {
      throw new AppError(403, "You can only view your own payment history.");
    }
    if (actorRole === "doctor" && Number(ctx.doctor_user_id) !== Number(actorUserId)) {
      throw new AppError(403, "You can only view payment history for your own appointments.");
    }
    const paginated = await paymentModel.listTransactionHistoryForAppointment(
      appointmentId,
      {
        ...pagination,
        withMeta: true,
      },
      client
    );
    await client.query("COMMIT");
    txStarted = false;
    return {
      payment: {
        payment_id: ctx.id,
        appointment_id: ctx.appointment_id,
        amount: ctx.amount,
        currency: ctx.currency,
        payment_method: ctx.payment_method,
        status: ctx.status,
        transaction_reference: ctx.transaction_reference,
      },
      ...paginated,
    };
  } catch (error) {
    if (txStarted) {
      await client.query("ROLLBACK").catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getPaymentGatewayConfig,
  createInitialPaymentForAppointmentInTx,
  cancelPendingPaymentForAppointmentInTx,
  updateDoctorConsultationFee,
  getPatientPayments,
  getDoctorPaymentsOverview,
  listAdminPayments,
  markCashPaymentPaid,
  initiateOnlinePayment,
  verifyWebhookHmacSignature,
  handleVerifiedWebhook,
  getAppointmentTransactionHistory,
};
