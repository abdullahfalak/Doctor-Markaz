const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const defaultDb = require("../config/db");
const { isDeployedEnvironment } = require("../config/env");
const { cloudinary, hasCloudinary } = require("../config/cloudinary");
const userModel = require("../models/userModel");
const areaModel = require("../models/areaModel");
const familyMemberModel = require("../models/familyMemberModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const marketplaceModel = require("../models/marketplaceModel");
const {
  validateUploadedVerificationFile,
  storePrivateDocumentFile,
  deleteStoredPrivateFile,
} = require("./privateStorage");
const {
  emitDeliveryTrackingEvent,
  closeDeliveryTrackingRoom,
  notifyDeliveryTrackingReassigned,
} = require("./deliveryTrackingService");
const { createNotification, NOTIFICATION_TYPES } = require("./notificationService");
const { signAuthToken } = require("../utils/jwtUtils");
const { parsePositiveId } = require("../middleware/validationMiddleware");
const { requirePatientIdByUserId, safeInsertAuditLog } = require("../utils/clinicalHelpers");
const { AppError } = require("../utils/responseUtils");
const {
  VERIFICATION_STATUSES,
  PHARMACY_ORDER_STATUSES,
  LAB_BOOKING_STATUSES,
  RIDER_ASSIGNMENT_STATUSES,
  normalizeOptionalString,
  normalizeRequiredString,
  validateCoordinatesPair,
  validatePharmacyRegistration,
  validateLaboratoryRegistration,
  validateRiderRegistration,
  validateMedicineUpsert,
  validatePharmacyOrderInput,
  validateLabTestUpsert,
  validateLabBookingInput,
  validateLocationPreferenceInput,
} = require("../utils/marketplaceValidation");

function buildReference(prefix) {
  return `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

const TERMINAL_PHARMACY_ORDER_REASSIGN_STATUSES = new Set([
  "delivered",
  "cancelled",
  "rejected",
]);

const TERMINAL_LAB_BOOKING_COLLECTOR_STATUSES = new Set([
  "sample_collected",
  "processing",
  "report_uploaded",
  "completed",
  "cancelled",
  "rejected",
]);

const TERMINAL_LAB_BOOKING_STATUSES = new Set(["completed", "cancelled", "rejected"]);

const PHARMACY_ORDER_TRANSITIONS = {
  pending: new Set(["accepted", "preparing", "rider_assigned", "rejected", "cancelled"]),
  accepted: new Set([
    "preparing",
    "rider_assigned",
    "out_for_delivery",
    "delivered",
    "rejected",
    "cancelled",
  ]),
  preparing: new Set([
    "rider_assigned",
    "out_for_delivery",
    "delivered",
    "rejected",
    "cancelled",
  ]),
  rider_assigned: new Set(["out_for_delivery", "delivered", "cancelled"]),
  out_for_delivery: new Set(["delivered", "cancelled"]),
};

const LAB_BOOKING_TRANSITIONS = {
  pending: new Set([
    "accepted",
    "collector_assigned",
    "sample_collected",
    "processing",
    "completed",
    "rejected",
    "cancelled",
  ]),
  accepted: new Set([
    "collector_assigned",
    "sample_collected",
    "processing",
    "completed",
    "rejected",
    "cancelled",
  ]),
  collector_assigned: new Set([
    "sample_collected",
    "processing",
    "completed",
    "rejected",
    "cancelled",
  ]),
  sample_collected: new Set(["processing", "report_uploaded", "completed", "cancelled"]),
  processing: new Set(["report_uploaded", "completed", "cancelled"]),
  report_uploaded: new Set(["completed"]),
};

const RIDER_ASSIGNMENT_TRANSITIONS = {
  pending_acceptance: new Set(["accepted", "cancelled"]),
  accepted: new Set(["picking_up", "in_transit", "arrived", "completed", "cancelled"]),
  picking_up: new Set(["in_transit", "arrived", "completed", "cancelled"]),
  in_transit: new Set(["arrived", "completed", "cancelled"]),
  arrived: new Set(["completed", "cancelled"]),
};

function assertForwardTransition(
  currentStatus,
  nextStatus,
  {
    transitionMap,
    terminalSet,
    hasStatusInput,
    hasPartnerReassignment = false,
    entityLabel,
  }
) {
  if (terminalSet.has(currentStatus)) {
    throw new AppError(
      409,
      `This ${entityLabel} is already ${currentStatus} and cannot be modified or reopened.`
    );
  }
  if (nextStatus === currentStatus) {
    if (!hasStatusInput || hasPartnerReassignment) return;
    return;
  }
  const allowedNext = transitionMap[currentStatus];
  if (!allowedNext || !allowedNext.has(nextStatus)) {
    throw new AppError(
      409,
      `Cannot transition ${entityLabel} from ${currentStatus} to ${nextStatus}.`
    );
  }
}

function normalizeMedMatchTerm(val) {
  return String(val || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isMedicineCoveredByPrescription(orderedMed, rxItems) {
  const ordName = normalizeMedMatchTerm(orderedMed.medicine_name);
  const ordGeneric = normalizeMedMatchTerm(orderedMed.generic_name);
  return rxItems.some((rxItem) => {
    const rxName = normalizeMedMatchTerm(rxItem.medicine_name);
    if (!rxName) return false;
    if (ordName && (ordName === rxName || ordName.includes(rxName) || rxName.includes(ordName))) {
      return true;
    }
    if (
      ordGeneric &&
      (ordGeneric === rxName || ordGeneric.includes(rxName) || rxName.includes(ordGeneric))
    ) {
      return true;
    }
    return false;
  });
}

async function restorePharmacyOrderStockOnceInTx(client, orderId) {
  const itemsRes = await client.query(
    `SELECT medicine_listing_id, quantity
     FROM public.pharmacy_order_items
     WHERE order_id = $1
     ORDER BY medicine_listing_id ASC`,
    [orderId]
  );
  for (const row of itemsRes.rows) {
    await client.query(
      `UPDATE public.pharmacy_medicines
       SET stock_quantity = stock_quantity + $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [row.medicine_listing_id, Number(row.quantity)]
    );
  }
}

async function closeActiveAssignmentForReferenceInTx(
  client,
  { assignmentType, referenceId, assignStatus }
) {
  const stoppedRes = await client.query(
    `UPDATE public.delivery_assignments
     SET status = $2,
         patient_location_shared = FALSE,
         destination_latitude = NULL,
         destination_longitude = NULL,
         rider_latitude = NULL,
         rider_longitude = NULL,
         tracking_stopped_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE assignment_type = $1
       AND reference_id = $3
       AND status NOT IN ('completed', 'cancelled')
     RETURNING id`,
    [assignmentType, assignStatus, referenceId]
  );
  return stoppedRes.rows[0]?.id ? Number(stoppedRes.rows[0].id) : null;
}

async function assertAssignmentReassignableForOrder(
  client,
  {
    assignmentType,
    referenceId,
    currentOrderStatus,
    nextOrderStatus,
    terminalStatuses,
    entityLabel,
  }
) {
  if (terminalStatuses.has(currentOrderStatus)) {
    throw new AppError(
      409,
      `Cannot assign or reassign a delivery partner on a ${currentOrderStatus} ${entityLabel}.`
    );
  }
  if (terminalStatuses.has(nextOrderStatus)) {
    throw new AppError(
      409,
      `Cannot assign a delivery partner while moving a ${entityLabel} to ${nextOrderStatus}.`
    );
  }

  const assignRes = await client.query(
    `SELECT id, status, rider_id
     FROM public.delivery_assignments
     WHERE assignment_type = $1 AND reference_id = $2
     FOR UPDATE`,
    [assignmentType, referenceId]
  );
  const existingAssignment = assignRes.rows[0] || null;
  if (
    existingAssignment &&
    (existingAssignment.status === "completed" || existingAssignment.status === "cancelled")
  ) {
    throw new AppError(
      409,
      `Cannot reassign a ${existingAssignment.status} delivery assignment.`
    );
  }
  return existingAssignment;
}

async function revokePatientLocationInTx(client, { patientId, address = null }) {
  await client.query(
    `INSERT INTO public.patient_location_preferences (
       patient_id, address, latitude, longitude, consent_granted, revoked_at, updated_at
     )
     VALUES ($1, $2, NULL, NULL, FALSE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT (patient_id) DO UPDATE SET
       address = COALESCE(EXCLUDED.address, patient_location_preferences.address),
       latitude = NULL,
       longitude = NULL,
       consent_granted = FALSE,
       revoked_at = CURRENT_TIMESTAMP,
       updated_at = CURRENT_TIMESTAMP`,
    [patientId, address]
  );

  await client.query(
    `UPDATE public.pharmacy_orders
     SET location_sharing_enabled = FALSE,
         delivery_latitude = NULL,
         delivery_longitude = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE patient_id = $1
       AND status NOT IN ('delivered', 'cancelled', 'rejected')
       AND (
         location_sharing_enabled IS TRUE
         OR delivery_latitude IS NOT NULL
         OR delivery_longitude IS NOT NULL
       )`,
    [patientId]
  );

  await client.query(
    `UPDATE public.laboratory_bookings
     SET location_sharing_enabled = FALSE,
         collection_latitude = NULL,
         collection_longitude = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE patient_id = $1
       AND status NOT IN ('completed', 'cancelled', 'rejected')
       AND (
         location_sharing_enabled IS TRUE
         OR collection_latitude IS NOT NULL
         OR collection_longitude IS NOT NULL
       )`,
    [patientId]
  );

  const updRes = await client.query(
    `UPDATE public.delivery_assignments
     SET patient_location_shared = FALSE,
         destination_latitude = NULL,
         destination_longitude = NULL,
         updated_at = CURRENT_TIMESTAMP
     WHERE patient_id = $1
       AND status NOT IN ('completed', 'cancelled')
     RETURNING id`,
    [patientId]
  );

  return updRes.rows.map((r) => Number(r.id)).filter((id) => id > 0);
}

async function emitConsentRevokedEvents(activeAssignmentIds) {
  for (const assignmentId of activeAssignmentIds || []) {
    await emitDeliveryTrackingEvent(assignmentId, "tracking:consent_revoked", {
      assignmentId,
      patient_location_shared: false,
    });
  }
}

async function resolveAssignmentConsentStateInTx(
  client,
  {
    patientId,
    orderCreatedAt,
    orderSharingEnabled,
    orderLatitude,
    orderLongitude,
  }
) {
  const hasOrderCoords =
    orderSharingEnabled === true &&
    orderLatitude !== null &&
    orderLatitude !== undefined &&
    orderLongitude !== null &&
    orderLongitude !== undefined;

  if (!hasOrderCoords) {
    return {
      patientLocationShared: false,
      destinationLatitude: null,
      destinationLongitude: null,
      shouldClearOrderCoords: Boolean(
        orderSharingEnabled || orderLatitude !== null || orderLongitude !== null
      ),
    };
  }

  const prefRes = await client.query(
    `SELECT consent_granted, revoked_at
     FROM public.patient_location_preferences
     WHERE patient_id = $1
     LIMIT 1`,
    [patientId]
  );
  const pref = prefRes.rows[0] || null;
  const orderCreatedMs = orderCreatedAt ? new Date(orderCreatedAt).getTime() : 0;
  const prefRevokedMs = pref?.revoked_at ? new Date(pref.revoked_at).getTime() : null;
  const revokedByPreference = Boolean(
    pref &&
      pref.consent_granted === false &&
      (!prefRevokedMs || !orderCreatedMs || prefRevokedMs >= orderCreatedMs)
  );

  if (revokedByPreference) {
    return {
      patientLocationShared: false,
      destinationLatitude: null,
      destinationLongitude: null,
      shouldClearOrderCoords: true,
    };
  }

  return {
    patientLocationShared: true,
    destinationLatitude: orderLatitude,
    destinationLongitude: orderLongitude,
    shouldClearOrderCoords: false,
  };
}

async function assertUniqueUserAccount(client, { phoneCandidates, email }) {
  const dupUser = await userModel.findByPhoneOrEmailCandidates(
    { phoneCandidates, email },
    client
  );
  if (!dupUser) return;
  const emailConflict =
    email &&
    dupUser.email &&
    String(dupUser.email).toLowerCase() === email.toLowerCase();
  throw new AppError(
    409,
    emailConflict
      ? "An account with this email address already exists."
      : "An account with this phone number already exists."
  );
}

async function notifyAdminsSafely({ title, message, dedupKey }) {
  try {
    const adminIds = await userModel.findAdminIds(defaultDb);
    for (const adminId of adminIds) {
      await createNotification(defaultDb, {
        userId: adminId,
        type: NOTIFICATION_TYPES.GENERAL,
        title,
        message,
        dedupKey: dedupKey ? `${dedupKey}:admin:${adminId}` : null,
      });
    }
  } catch (err) {
    console.warn("Marketplace admin notification warning:", err?.message || err);
  }
}

async function registerPharmacy({ body, clientIp }) {
  const validated = validatePharmacyRegistration(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");
    if (d.areaId) {
      const area = await areaModel.findById(d.areaId, client);
      if (!area) throw new AppError(400, "Selected Peshawar area does not exist.");
    }
    await assertUniqueUserAccount(client, d);

    const dupLicense = await client.query(
      `SELECT id FROM public.pharmacies WHERE UPPER(license_number) = UPPER($1) LIMIT 1`,
      [d.license_number]
    );
    if (dupLicense.rows.length > 0) {
      throw new AppError(409, "A pharmacy with this Drug Sale License number already exists.");
    }

    const hashedPassword = await bcrypt.hash(d.password, 10);
    const user = await userModel.createUser(
      {
        name: d.pharmacy_name,
        email: d.email,
        phone: d.phone,
        hashedPassword,
        role: "pharmacy",
      },
      client
    );
    const pharmacy = await marketplaceModel.createPharmacyPartner(
      { ...d, userId: user.id },
      client
    );
    await marketplaceModel.insertPartnerAuditLog(
      {
        partnerType: "pharmacy",
        partnerId: pharmacy.id,
        actorUserId: user.id,
        actorRole: "pharmacy",
        action: "submitted",
        previousStatus: null,
        newStatus: "pending",
        reason: "Self-registered pharmacy awaiting admin license verification.",
        ipAddress: clientIp,
      },
      client
    );
    await client.query("COMMIT");

    const token = signAuthToken({ ...user, password: hashedPassword });
    await notifyAdminsSafely({
      title: `New Pharmacy Pending Verification: ${pharmacy.pharmacy_name}`,
      message: `${pharmacy.pharmacy_name} (License: ${pharmacy.license_number}) registered and awaits review.`,
      dedupKey: `pharmacy_reg:${pharmacy.id}`,
    });
    return { token, user, pharmacy };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err?.code === "23505") {
      throw new AppError(409, "Phone, email, or pharmacy license is already registered.");
    }
    throw err;
  } finally {
    client.release();
  }
}

async function registerLaboratory({ body, clientIp }) {
  const validated = validateLaboratoryRegistration(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");
    if (d.areaId) {
      const area = await areaModel.findById(d.areaId, client);
      if (!area) throw new AppError(400, "Selected Peshawar area does not exist.");
    }
    await assertUniqueUserAccount(client, d);

    const dupReg = await client.query(
      `SELECT id FROM public.laboratories WHERE UPPER(registration_number) = UPPER($1) LIMIT 1`,
      [d.registration_number]
    );
    if (dupReg.rows.length > 0) {
      throw new AppError(409, "A laboratory with this registration number already exists.");
    }

    const hashedPassword = await bcrypt.hash(d.password, 10);
    const user = await userModel.createUser(
      {
        name: d.laboratory_name,
        email: d.email,
        phone: d.phone,
        hashedPassword,
        role: "laboratory",
      },
      client
    );
    const laboratory = await marketplaceModel.createLaboratoryPartner(
      { ...d, userId: user.id },
      client
    );
    await marketplaceModel.insertPartnerAuditLog(
      {
        partnerType: "laboratory",
        partnerId: laboratory.id,
        actorUserId: user.id,
        actorRole: "laboratory",
        action: "submitted",
        previousStatus: null,
        newStatus: "pending",
        reason: "Self-registered diagnostic laboratory awaiting admin verification.",
        ipAddress: clientIp,
      },
      client
    );
    await client.query("COMMIT");

    const token = signAuthToken({ ...user, password: hashedPassword });
    await notifyAdminsSafely({
      title: `New Laboratory Pending Verification: ${laboratory.laboratory_name}`,
      message: `${laboratory.laboratory_name} (Reg: ${laboratory.registration_number}) registered and awaits review.`,
      dedupKey: `lab_reg:${laboratory.id}`,
    });
    return { token, user, laboratory };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err?.code === "23505") {
      throw new AppError(409, "Phone, email, or laboratory registration number already exists.");
    }
    throw err;
  } finally {
    client.release();
  }
}

async function registerRider({ body, clientIp }) {
  const validated = validateRiderRegistration(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");
    if (d.areaId) {
      const area = await areaModel.findById(d.areaId, client);
      if (!area) throw new AppError(400, "Selected Peshawar area does not exist.");
    }
    await assertUniqueUserAccount(client, d);

    const dupCnic = await client.query(
      `SELECT id FROM public.delivery_riders WHERE cnic_number = $1 LIMIT 1`,
      [d.cnic_number]
    );
    if (dupCnic.rows.length > 0) {
      throw new AppError(409, "A delivery partner with this CNIC number already exists.");
    }

    const hashedPassword = await bcrypt.hash(d.password, 10);
    const user = await userModel.createUser(
      {
        name: d.full_name,
        email: d.email,
        phone: d.phone,
        hashedPassword,
        role: "rider",
      },
      client
    );
    const rider = await marketplaceModel.createRiderPartner({ ...d, userId: user.id }, client);
    await marketplaceModel.insertPartnerAuditLog(
      {
        partnerType: "rider",
        partnerId: rider.id,
        actorUserId: user.id,
        actorRole: "rider",
        action: "submitted",
        previousStatus: null,
        newStatus: "pending",
        reason: "Self-registered delivery rider awaiting admin verification.",
        ipAddress: clientIp,
      },
      client
    );
    await client.query("COMMIT");

    const token = signAuthToken({ ...user, password: hashedPassword });
    await notifyAdminsSafely({
      title: `New Delivery Rider Pending Verification: ${rider.full_name}`,
      message: `${rider.full_name} (${rider.vehicle_type}) registered and awaits admin review.`,
      dedupKey: `rider_reg:${rider.id}`,
    });
    return { token, user, rider };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    if (err?.code === "23505") {
      throw new AppError(409, "Phone, email, or CNIC is already registered.");
    }
    throw err;
  } finally {
    client.release();
  }
}

async function listPublicPharmacies(query = {}) {
  return marketplaceModel.listPublicPharmaciesAndMedicines({
    area: query.area || null,
    search: query.search || null,
  });
}

async function listPublicLaboratories(query = {}) {
  return marketplaceModel.listPublicLaboratoriesAndTests({
    area: query.area || null,
    search: query.search || null,
    homeCollectionOnly: query.home_collection === "true",
  });
}

async function requireApprovedPharmacyByUserId(userId, db = defaultDb) {
  const pharmacy = await marketplaceModel.findPharmacyByUserId(userId, db);
  if (!pharmacy) throw new AppError(404, "Pharmacy profile not found.");
  return pharmacy;
}

async function requireApprovedLaboratoryByUserId(userId, db = defaultDb) {
  const lab = await marketplaceModel.findLaboratoryByUserId(userId, db);
  if (!lab) throw new AppError(404, "Laboratory profile not found.");
  return lab;
}

async function requireRiderByUserId(userId, db = defaultDb) {
  const rider = await marketplaceModel.findRiderByUserId(userId, db);
  if (!rider) throw new AppError(404, "Delivery rider profile not found.");
  return rider;
}

async function placePatientPharmacyOrder({ userId, body }) {
  const validated = validatePharmacyOrderInput(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;

  const patientId = await requirePatientIdByUserId(userId);

  return marketplaceModel.withTransaction(defaultDb, async (client) => {
    const pharmRes = await client.query(
      `SELECT id, pharmacy_name, verification_status, is_active, delivery_available, delivery_fee_pkr
       FROM public.pharmacies
       WHERE id = $1
       LIMIT 1`,
      [d.pharmacy_id]
    );
    const pharmacy = pharmRes.rows[0];
    if (!pharmacy || pharmacy.verification_status !== "approved" || !pharmacy.is_active) {
      throw new AppError(404, "Approved pharmacy not found.");
    }
    if (d.fulfillment_mode === "home_delivery" && !pharmacy.delivery_available) {
      throw new AppError(400, "Selected pharmacy currently supports pickup only.");
    }

    const listingIds = d.items.map((item) => item.medicine_listing_id);
    const medRes = await client.query(
      `SELECT id, pharmacy_id, medicine_name, generic_name, strength, unit_price_pkr,
              stock_quantity, requires_prescription, is_active
       FROM public.pharmacy_medicines
       WHERE id = ANY($1::bigint[])
         AND pharmacy_id = $2
       FOR UPDATE`,
      [listingIds, d.pharmacy_id]
    );

    const medMap = new Map(medRes.rows.map((row) => [Number(row.id), row]));
    const orderedRows = [];
    for (const reqItem of d.items) {
      const row = medMap.get(Number(reqItem.medicine_listing_id));
      if (!row || !row.is_active) {
        throw new AppError(404, "One or more selected medicines are unavailable at this pharmacy.");
      }
      orderedRows.push(row);
    }

    const rxRequiredRows = orderedRows.filter((row) => Boolean(row.requires_prescription));
    if (d.prescription_id !== null) {
      const rxRes = await client.query(
        `SELECT id, patient_id, status FROM public.prescriptions WHERE id = $1 LIMIT 1`,
        [d.prescription_id]
      );
      const rx = rxRes.rows[0];
      if (!rx || Number(rx.patient_id) !== Number(patientId)) {
        throw new AppError(404, "Linked prescription not found.");
      }
      if (rx.status === "voided") {
        throw new AppError(409, "Cannot link an order to a voided prescription.");
      }
      if (rx.status !== "issued" && rx.status !== "amended") {
        throw new AppError(400, "Attached prescription must be issued or amended.");
      }
      if (rxRequiredRows.length > 0) {
        const rxItemsRes = await client.query(
          `SELECT medicine_name, strength
           FROM public.prescription_items
           WHERE prescription_id = $1 AND is_current = TRUE`,
          [rx.id]
        );
        for (const reqMed of rxRequiredRows) {
          if (!isMedicineCoveredByPrescription(reqMed, rxItemsRes.rows)) {
            throw new AppError(
              400,
              `Medicine "${reqMed.medicine_name}" requires a prescription covering that medicine.`
            );
          }
        }
      }
    } else if (rxRequiredRows.length > 0) {
      throw new AppError(
        400,
        `A valid doctor prescription is required for: ${rxRequiredRows
          .map((m) => m.medicine_name)
          .join(", ")}.`
      );
    }

    let subtotal = 0;
    const itemSnapshots = [];

    for (const reqItem of d.items) {
      const row = medMap.get(Number(reqItem.medicine_listing_id));
      if (Number(row.stock_quantity) < reqItem.quantity) {
        throw new AppError(
          409,
          `Insufficient stock for ${row.medicine_name} (available: ${row.stock_quantity}).`
        );
      }

      const unitPrice = Number(row.unit_price_pkr);
      const lineTotal = Number((unitPrice * reqItem.quantity).toFixed(2));
      subtotal += lineTotal;

      await client.query(
        `UPDATE public.pharmacy_medicines
         SET stock_quantity = stock_quantity - $2,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [row.id, reqItem.quantity]
      );

      itemSnapshots.push({
        medicine_listing_id: row.id,
        medicine_name_snapshot: row.medicine_name,
        strength_snapshot: row.strength || null,
        quantity: reqItem.quantity,
        unit_price_pkr: unitPrice,
        line_total_pkr: lineTotal,
      });
    }

    const deliveryFee =
      d.fulfillment_mode === "home_delivery" ? Number(pharmacy.delivery_fee_pkr || 0) : 0;
    const totalPkr = Number((subtotal + deliveryFee).toFixed(2));
    const orderRef = buildReference("RXORD");

    const orderRes = await client.query(
      `INSERT INTO public.pharmacy_orders (
         order_reference, patient_id, pharmacy_id, prescription_id,
         fulfillment_mode, delivery_address, delivery_latitude, delivery_longitude,
         location_sharing_enabled, subtotal_pkr, delivery_fee_pkr, total_pkr,
         payment_method, payment_status, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending', 'pending')
       RETURNING *`,
      [
        orderRef,
        patientId,
        d.pharmacy_id,
        d.prescription_id,
        d.fulfillment_mode,
        d.delivery_address,
        d.delivery_latitude,
        d.delivery_longitude,
        d.location_sharing_enabled,
        subtotal.toFixed(2),
        deliveryFee,
        totalPkr.toFixed(2),
        d.payment_method,
      ]
    );

    const order = orderRes.rows[0];
    for (const snap of itemSnapshots) {
      await client.query(
        `INSERT INTO public.pharmacy_order_items (
           order_id, medicine_listing_id, medicine_name_snapshot, strength_snapshot,
           quantity, unit_price_pkr, line_total_pkr
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          order.id,
          snap.medicine_listing_id,
          snap.medicine_name_snapshot,
          snap.strength_snapshot,
          snap.quantity,
          snap.unit_price_pkr,
          snap.line_total_pkr,
        ]
      );
    }

    return {
      ...order,
      pharmacy_name: pharmacy.pharmacy_name,
      items: itemSnapshots,
    };
  });
}

async function listPatientPharmacyOrders({ userId }) {
  const patientId = await requirePatientIdByUserId(userId);
  const orders = await marketplaceModel.listPharmacyOrdersByPatient(patientId);
  return { orders, total: orders.length };
}

async function createPatientLabBooking({ userId, body }) {
  const validated = validateLabBookingInput(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;

  const patientId = await requirePatientIdByUserId(userId);

  return marketplaceModel.withTransaction(defaultDb, async (client) => {
    const labRes = await client.query(
      `SELECT id, laboratory_name, verification_status, is_active,
              home_collection_available, home_collection_fee_pkr
       FROM public.laboratories
       WHERE id = $1
       LIMIT 1`,
      [d.laboratory_id]
    );
    const lab = labRes.rows[0];
    if (!lab || lab.verification_status !== "approved" || !lab.is_active) {
      throw new AppError(404, "Approved diagnostic laboratory not found.");
    }
    if (d.collection_mode === "home_sample_collection" && !lab.home_collection_available) {
      throw new AppError(400, "Selected laboratory does not support home sample collection.");
    }

    if (d.branch_id !== null) {
      const brRes = await client.query(
        `SELECT id FROM public.laboratory_branches
         WHERE id = $1 AND laboratory_id = $2 AND is_active = TRUE LIMIT 1`,
        [d.branch_id, d.laboratory_id]
      );
      if (brRes.rows.length === 0) {
        throw new AppError(404, "Selected laboratory branch not found.");
      }
    }

    if (d.family_member_id !== null) {
      const familyMember = await familyMemberModel.findOwnedById(
        { memberId: d.family_member_id, patientId, activeOnly: false },
        client
      );
      if (!familyMember) {
        throw new AppError(404, "Family member profile not found.");
      }
      if (!familyMember.is_active) {
        throw new AppError(
          400,
          "Inactive family member profiles cannot be used for new laboratory bookings."
        );
      }
      if (!familyMember.can_book_appointments) {
        throw new AppError(
          403,
          "Booking is disabled for this family member profile."
        );
      }
      if (familyMember.consent_confirmed !== true) {
        throw new AppError(
          403,
          "Guardian or family member consent confirmation is required before booking a test."
        );
      }
    }

    if (d.prescription_id !== null) {
      const rxRes = await client.query(
        `SELECT id, patient_id, status FROM public.prescriptions WHERE id = $1 LIMIT 1`,
        [d.prescription_id]
      );
      const rx = rxRes.rows[0];
      if (!rx || Number(rx.patient_id) !== Number(patientId)) {
        throw new AppError(404, "Linked prescription not found.");
      }
      if (rx.status === "voided") {
        throw new AppError(409, "Cannot link a laboratory booking to a voided prescription.");
      }
    }

    const testRes = await client.query(
      `SELECT id, test_name, price_pkr
       FROM public.laboratory_tests
       WHERE id = ANY($1::bigint[])
         AND laboratory_id = $2
         AND is_available = TRUE`,
      [d.test_listing_ids, d.laboratory_id]
    );
    if (testRes.rows.length !== d.test_listing_ids.length) {
      throw new AppError(404, "One or more selected diagnostic tests are unavailable.");
    }

    const testsSubtotal = testRes.rows.reduce((sum, row) => sum + Number(row.price_pkr), 0);
    const collectionFee =
      d.collection_mode === "home_sample_collection"
        ? Number(lab.home_collection_fee_pkr || 0)
        : 0;
    const totalPkr = Number((testsSubtotal + collectionFee).toFixed(2));
    const bookingRef = buildReference("LABBK");

    const bookingRes = await client.query(
      `INSERT INTO public.laboratory_bookings (
         booking_reference, patient_id, family_member_id, laboratory_id, branch_id, prescription_id,
         collection_mode, preferred_date, preferred_time_slot, collection_address,
         collection_latitude, collection_longitude, location_sharing_enabled,
         collection_fee_pkr, total_pkr, status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14, $15, 'pending')
       RETURNING *`,
      [
        bookingRef,
        patientId,
        d.family_member_id,
        d.laboratory_id,
        d.branch_id,
        d.prescription_id,
        d.collection_mode,
        d.preferred_date,
        d.preferred_time_slot,
        d.collection_address,
        d.collection_latitude,
        d.collection_longitude,
        d.location_sharing_enabled,
        collectionFee,
        totalPkr.toFixed(2),
      ]
    );

    const booking = bookingRes.rows[0];
    for (const row of testRes.rows) {
      await client.query(
        `INSERT INTO public.laboratory_booking_items (
           booking_id, test_listing_id, test_name_snapshot, price_pkr
         )
         VALUES ($1, $2, $3, $4)`,
        [booking.id, row.id, row.test_name, Number(row.price_pkr)]
      );
    }

    return {
      ...booking,
      laboratory_name: lab.laboratory_name,
      tests: testRes.rows.map((r) => ({
        test_listing_id: r.id,
        test_name: r.test_name,
        price_pkr: Number(r.price_pkr),
      })),
    };
  });
}

async function listPatientLabBookings({ userId }) {
  const patientId = await requirePatientIdByUserId(userId);
  const bookings = await marketplaceModel.listLabBookingsByPatient(patientId);
  return { bookings, total: bookings.length };
}

async function getPharmacyDashboard({ userId }) {
  const pharmacy = await requireApprovedPharmacyByUserId(userId);
  const [medRes, ordRes, ridersRes] = await Promise.all([
    defaultDb.query(
      `SELECT *, unit_price_pkr::float8 AS unit_price_pkr
       FROM public.pharmacy_medicines
       WHERE pharmacy_id = $1
       ORDER BY is_active DESC, created_at DESC`,
      [pharmacy.id]
    ),
    defaultDb.query(
      `SELECT o.id, o.order_reference, o.patient_id, o.pharmacy_id, o.prescription_id,
              o.fulfillment_mode,
              CASE WHEN o.fulfillment_mode = 'home_delivery' THEN o.delivery_address ELSE NULL END AS delivery_address,
              CASE WHEN o.fulfillment_mode = 'home_delivery' AND o.location_sharing_enabled IS TRUE AND o.status NOT IN ('delivered', 'cancelled', 'rejected') THEN o.delivery_latitude::float8 ELSE NULL END AS delivery_latitude,
              CASE WHEN o.fulfillment_mode = 'home_delivery' AND o.location_sharing_enabled IS TRUE AND o.status NOT IN ('delivered', 'cancelled', 'rejected') THEN o.delivery_longitude::float8 ELSE NULL END AS delivery_longitude,
              (o.location_sharing_enabled AND o.status NOT IN ('delivered', 'cancelled', 'rejected')) AS location_sharing_enabled,
              o.subtotal_pkr::float8 AS subtotal_pkr,
              o.delivery_fee_pkr,
              o.total_pkr::float8 AS total_pkr,
              o.payment_method, o.payment_status, o.status,
              o.assigned_rider_id, o.partner_note, o.created_at, o.updated_at,
              u.name AS patient_name,
              r.full_name AS assigned_rider_name, r.phone AS assigned_rider_phone
       FROM public.pharmacy_orders o
       INNER JOIN public.patients pt ON pt.id = o.patient_id
       INNER JOIN public.users u ON u.id = pt.user_id
       LEFT JOIN public.delivery_riders r ON r.id = o.assigned_rider_id
       WHERE o.pharmacy_id = $1
       ORDER BY o.created_at DESC
       LIMIT 50`,
      [pharmacy.id]
    ),
    defaultDb.query(
      `SELECT id, full_name, phone, vehicle_type, service_type, verification_status, is_available
       FROM public.delivery_riders
       WHERE verification_status = 'approved'
         AND is_available = TRUE
         AND service_type IN ('pharmacy_delivery', 'both')
       ORDER BY full_name ASC`
    ),
  ]);

  const enrichedOrders = await marketplaceModel.attachPharmacyOrderItems(ordRes.rows);

  return {
    pharmacy,
    medicines: medRes.rows,
    orders: enrichedOrders,
    riders: ridersRes.rows,
  };
}

async function upsertPharmacyMedicine({ userId, listingId = null, body }) {
  const pharmacy = await requireApprovedPharmacyByUserId(userId);
  if (pharmacy.verification_status !== "approved" || !pharmacy.is_active) {
    throw new AppError(
      403,
      "Only admin-verified and active pharmacies can publish or update medicine listings."
    );
  }
  const validated = validateMedicineUpsert(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);

  const medicine = await marketplaceModel.upsertPharmacyMedicineListing({
    pharmacyId: pharmacy.id,
    listingId,
    data: validated.data,
  });
  if (!medicine) throw new AppError(404, "Medicine listing not found.");
  return medicine;
}

async function updatePharmacyOrder({ userId, orderId, body }) {
  const pharmacy = await requireApprovedPharmacyByUserId(userId);
  if (pharmacy.verification_status !== "approved") {
    throw new AppError(403, "Only approved pharmacies can manage orders.");
  }

  let stoppedAssignment = null;
  let reassignedAssignment = null;
  const updatedOrder = await marketplaceModel.withTransaction(defaultDb, async (client) => {
    const orderRes = await client.query(
      `SELECT * FROM public.pharmacy_orders WHERE id = $1 AND pharmacy_id = $2 FOR UPDATE`,
      [orderId, pharmacy.id]
    );
    const existing = orderRes.rows[0];
    if (!existing) throw new AppError(404, "Pharmacy order not found.");

    const hasStatusInput = body.status !== undefined && body.status !== null && body.status !== "";
    const hasRiderInput =
      body.rider_id !== undefined && body.rider_id !== null && body.rider_id !== "";
    const nextStatus = hasStatusInput
      ? String(body.status).trim().toLowerCase()
      : hasRiderInput
        ? "rider_assigned"
        : existing.status;
    if (!PHARMACY_ORDER_STATUSES.has(nextStatus)) {
      throw new AppError(400, "Invalid pharmacy order status.");
    }

    assertForwardTransition(existing.status, nextStatus, {
      transitionMap: PHARMACY_ORDER_TRANSITIONS,
      terminalSet: TERMINAL_PHARMACY_ORDER_REASSIGN_STATUSES,
      hasStatusInput,
      hasPartnerReassignment: hasRiderInput,
      entityLabel: "pharmacy order",
    });

    if (
      existing.fulfillment_mode !== "home_delivery" &&
      (nextStatus === "rider_assigned" || nextStatus === "out_for_delivery")
    ) {
      throw new AppError(400, "Delivery-only statuses cannot be applied to a pickup order.");
    }

    let nextRiderId = existing.assigned_rider_id;
    let clearOrderLocation = false;
    if (hasRiderInput) {
      const parsedRiderId = Number(body.rider_id);
      if (!Number.isInteger(parsedRiderId) || parsedRiderId <= 0) {
        throw new AppError(400, "Invalid rider_id.");
      }
      if (existing.fulfillment_mode !== "home_delivery") {
        throw new AppError(400, "Cannot assign a rider to a pharmacy pickup order.");
      }
      const existingAssignment = await assertAssignmentReassignableForOrder(client, {
        assignmentType: "pharmacy_delivery",
        referenceId: existing.id,
        currentOrderStatus: existing.status,
        nextOrderStatus: nextStatus,
        terminalStatuses: TERMINAL_PHARMACY_ORDER_REASSIGN_STATUSES,
        entityLabel: "pharmacy order",
      });
      const riderRes = await client.query(
        `SELECT id, user_id FROM public.delivery_riders
         WHERE id = $1 AND verification_status = 'approved'
           AND is_available = TRUE AND service_type IN ('pharmacy_delivery', 'both')
         LIMIT 1`,
        [parsedRiderId]
      );
      if (riderRes.rows.length === 0) {
        throw new AppError(404, "Approved delivery rider not found.");
      }
      nextRiderId = parsedRiderId;
      const newRiderUserId = Number(riderRes.rows[0].user_id) || null;
      let previousRiderUserId = null;
      if (
        existingAssignment?.rider_id &&
        Number(existingAssignment.rider_id) !== Number(nextRiderId)
      ) {
        const prevRiderRes = await client.query(
          `SELECT user_id FROM public.delivery_riders WHERE id = $1 LIMIT 1`,
          [existingAssignment.rider_id]
        );
        previousRiderUserId = prevRiderRes.rows[0]?.user_id
          ? Number(prevRiderRes.rows[0].user_id)
          : null;
      }

      const consentState = await resolveAssignmentConsentStateInTx(client, {
        patientId: existing.patient_id,
        orderCreatedAt: existing.created_at,
        orderSharingEnabled: existing.location_sharing_enabled,
        orderLatitude: existing.delivery_latitude,
        orderLongitude: existing.delivery_longitude,
      });
      clearOrderLocation = consentState.shouldClearOrderCoords;

      const assignUpdRes = await client.query(
        `INSERT INTO public.delivery_assignments (
           assignment_type, reference_id, reference_code, rider_id, patient_id,
           partner_name, pickup_address, pickup_latitude, pickup_longitude,
           destination_address, destination_latitude, destination_longitude,
           patient_location_shared, status
         )
         VALUES (
           'pharmacy_delivery', $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, 'pending_acceptance'
         )
         ON CONFLICT (assignment_type, reference_id) DO UPDATE SET
           rider_id = EXCLUDED.rider_id,
           partner_name = EXCLUDED.partner_name,
           pickup_address = EXCLUDED.pickup_address,
           pickup_latitude = EXCLUDED.pickup_latitude,
           pickup_longitude = EXCLUDED.pickup_longitude,
           destination_address = EXCLUDED.destination_address,
           destination_latitude = EXCLUDED.destination_latitude,
           destination_longitude = EXCLUDED.destination_longitude,
           patient_location_shared = EXCLUDED.patient_location_shared,
           rider_latitude = NULL,
           rider_longitude = NULL,
           rider_location_updated_at = NULL,
           tracking_stopped_at = NULL,
           status = 'pending_acceptance',
           updated_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [
          existing.id,
          existing.order_reference,
          nextRiderId,
          existing.patient_id,
          pharmacy.pharmacy_name,
          pharmacy.address,
          pharmacy.latitude,
          pharmacy.longitude,
          existing.delivery_address,
          consentState.destinationLatitude,
          consentState.destinationLongitude,
          consentState.patientLocationShared,
        ]
      );
      if (existingAssignment && assignUpdRes.rows[0]?.id) {
        reassignedAssignment = {
          assignmentId: Number(assignUpdRes.rows[0].id),
          previousRiderUserId,
          newRiderUserId,
          status: "pending_acceptance",
          patientLocationShared: consentState.patientLocationShared,
          destinationLatitude: consentState.destinationLatitude,
          destinationLongitude: consentState.destinationLongitude,
        };
      }
    }

    const noteRes = normalizeOptionalString(body.note, "Order note", 500);
    if (!noteRes.ok) throw new AppError(400, noteRes.message);

    const updRes = await client.query(
      `UPDATE public.pharmacy_orders
       SET status = $3,
           assigned_rider_id = $4,
           partner_note = COALESCE($5, partner_note),
           location_sharing_enabled = CASE WHEN $6 IS TRUE THEN FALSE ELSE location_sharing_enabled END,
           delivery_latitude = CASE WHEN $6 IS TRUE THEN NULL ELSE delivery_latitude END,
           delivery_longitude = CASE WHEN $6 IS TRUE THEN NULL ELSE delivery_longitude END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND pharmacy_id = $2
       RETURNING *`,
      [existing.id, pharmacy.id, nextStatus, nextRiderId, noteRes.value, clearOrderLocation]
    );

    if (
      (nextStatus === "cancelled" || nextStatus === "rejected") &&
      !TERMINAL_PHARMACY_ORDER_REASSIGN_STATUSES.has(existing.status)
    ) {
      await restorePharmacyOrderStockOnceInTx(client, existing.id);
    }

    if (TERMINAL_PHARMACY_ORDER_REASSIGN_STATUSES.has(nextStatus)) {
      const assignStatus = nextStatus === "delivered" ? "completed" : "cancelled";
      const stoppedId = await closeActiveAssignmentForReferenceInTx(client, {
        assignmentType: "pharmacy_delivery",
        referenceId: existing.id,
        assignStatus,
      });
      if (stoppedId) {
        stoppedAssignment = { id: stoppedId, status: assignStatus };
      }
    }

    return updRes.rows[0];
  });

  if (stoppedAssignment) {
    await closeDeliveryTrackingRoom(stoppedAssignment.id, stoppedAssignment.status);
  }
  if (reassignedAssignment) {
    await notifyDeliveryTrackingReassigned(reassignedAssignment);
  }
  return updatedOrder;
}

async function cancelPatientPharmacyOrder({ userId, orderId }) {
  const patientId = await requirePatientIdByUserId(userId);
  let stoppedAssignment = null;

  const cancelledOrder = await marketplaceModel.withTransaction(defaultDb, async (client) => {
    const orderRes = await client.query(
      `SELECT * FROM public.pharmacy_orders WHERE id = $1 FOR UPDATE`,
      [orderId]
    );
    const existing = orderRes.rows[0];
    if (!existing || Number(existing.patient_id) !== Number(patientId)) {
      throw new AppError(404, "Pharmacy order not found.");
    }
    if (existing.status !== "pending") {
      throw new AppError(
        409,
        `Only pending pharmacy orders can be cancelled (current status: ${existing.status}).`
      );
    }

    const updRes = await client.query(
      `UPDATE public.pharmacy_orders
       SET status = 'cancelled',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [existing.id]
    );

    await restorePharmacyOrderStockOnceInTx(client, existing.id);
    const stoppedId = await closeActiveAssignmentForReferenceInTx(client, {
      assignmentType: "pharmacy_delivery",
      referenceId: existing.id,
      assignStatus: "cancelled",
    });
    if (stoppedId) {
      stoppedAssignment = { id: stoppedId, status: "cancelled" };
    }
    return updRes.rows[0];
  });

  if (stoppedAssignment) {
    await closeDeliveryTrackingRoom(stoppedAssignment.id, stoppedAssignment.status);
  }
  return cancelledOrder;
}

async function getLaboratoryDashboard({ userId }) {
  const lab = await requireApprovedLaboratoryByUserId(userId);
  const [branchRes, testRes, bookRes, collectorRes] = await Promise.all([
    defaultDb.query(
      `SELECT br.*, a.name AS area_name
       FROM public.laboratory_branches br
       LEFT JOIN public.areas a ON a.id = br.area_id
       WHERE br.laboratory_id = $1 AND br.is_active = TRUE
       ORDER BY br.branch_name ASC`,
      [lab.id]
    ),
    defaultDb.query(
      `SELECT *, price_pkr::float8 AS price_pkr
       FROM public.laboratory_tests
       WHERE laboratory_id = $1
       ORDER BY created_at DESC`,
      [lab.id]
    ),
    defaultDb.query(
      `SELECT b.id, b.booking_reference, b.patient_id, b.family_member_id, b.laboratory_id,
              b.branch_id, b.prescription_id, b.collection_mode,
              TO_CHAR(b.preferred_date, 'YYYY-MM-DD') AS preferred_date,
              b.preferred_time_slot,
              CASE WHEN b.collection_mode = 'home_sample_collection' THEN b.collection_address ELSE NULL END AS collection_address,
              CASE WHEN b.collection_mode = 'home_sample_collection' AND b.location_sharing_enabled IS TRUE AND b.status NOT IN ('sample_collected', 'processing', 'report_uploaded', 'completed', 'cancelled', 'rejected') THEN b.collection_latitude::float8 ELSE NULL END AS collection_latitude,
              CASE WHEN b.collection_mode = 'home_sample_collection' AND b.location_sharing_enabled IS TRUE AND b.status NOT IN ('sample_collected', 'processing', 'report_uploaded', 'completed', 'cancelled', 'rejected') THEN b.collection_longitude::float8 ELSE NULL END AS collection_longitude,
              (b.location_sharing_enabled AND b.status NOT IN ('sample_collected', 'processing', 'report_uploaded', 'completed', 'cancelled', 'rejected')) AS location_sharing_enabled,
              b.collection_fee_pkr, b.total_pkr::float8 AS total_pkr,
              b.status, b.assigned_collector_id, b.report_record_id, b.report_uploaded_at,
              b.partner_note, b.created_at, b.updated_at,
              u.name AS patient_name, br.branch_name,
              fm.full_name AS family_member_name,
              fm.relationship AS family_member_relationship,
              r.full_name AS assigned_collector_name, r.phone AS assigned_collector_phone
       FROM public.laboratory_bookings b
       INNER JOIN public.patients pt ON pt.id = b.patient_id
       INNER JOIN public.users u ON u.id = pt.user_id
       LEFT JOIN public.laboratory_branches br ON br.id = b.branch_id
       LEFT JOIN public.patient_family_members fm
         ON fm.id = b.family_member_id AND fm.patient_id = b.patient_id
       LEFT JOIN public.delivery_riders r ON r.id = b.assigned_collector_id
       WHERE b.laboratory_id = $1
       ORDER BY b.created_at DESC
       LIMIT 50`,
      [lab.id]
    ),
    defaultDb.query(
      `SELECT id, full_name, phone, vehicle_type, service_type, verification_status, is_available
       FROM public.delivery_riders
       WHERE verification_status = 'approved'
         AND is_available = TRUE
         AND service_type IN ('lab_collection', 'both')
       ORDER BY full_name ASC`
    ),
  ]);

  const enrichedBookings = await marketplaceModel.attachLabBookingItems(bookRes.rows);

  return {
    laboratory: lab,
    branches: branchRes.rows,
    tests: testRes.rows,
    bookings: enrichedBookings,
    collectors: collectorRes.rows,
  };
}

async function upsertLaboratoryTest({ userId, testId = null, body }) {
  const lab = await requireApprovedLaboratoryByUserId(userId);
  if (lab.verification_status !== "approved" || !lab.is_active) {
    throw new AppError(
      403,
      "Only admin-verified and active diagnostic laboratories can publish tests."
    );
  }
  const validated = validateLabTestUpsert(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);

  const testRow = await marketplaceModel.upsertLabTestListing({
    laboratoryId: lab.id,
    testId,
    data: validated.data,
  });
  if (!testRow) throw new AppError(404, "Laboratory test not found.");
  return testRow;
}

async function updateLaboratoryBooking({ userId, bookingId, body }) {
  const lab = await requireApprovedLaboratoryByUserId(userId);
  if (lab.verification_status !== "approved") {
    throw new AppError(403, "Only approved laboratories can manage bookings.");
  }

  let stoppedAssignment = null;
  let reassignedAssignment = null;
  const updatedBooking = await marketplaceModel.withTransaction(defaultDb, async (client) => {
    const bookRes = await client.query(
      `SELECT * FROM public.laboratory_bookings WHERE id = $1 AND laboratory_id = $2 FOR UPDATE`,
      [bookingId, lab.id]
    );
    const existing = bookRes.rows[0];
    if (!existing) throw new AppError(404, "Laboratory booking not found.");

    const hasStatusInput = body.status !== undefined && body.status !== null && body.status !== "";
    const hasCollectorInput =
      body.collector_id !== undefined && body.collector_id !== null && body.collector_id !== "";
    const nextStatus = hasStatusInput
      ? String(body.status).trim().toLowerCase()
      : hasCollectorInput
        ? "collector_assigned"
        : existing.status;
    if (!LAB_BOOKING_STATUSES.has(nextStatus)) {
      throw new AppError(400, "Invalid laboratory booking status.");
    }

    assertForwardTransition(existing.status, nextStatus, {
      transitionMap: LAB_BOOKING_TRANSITIONS,
      terminalSet: TERMINAL_LAB_BOOKING_STATUSES,
      hasStatusInput,
      hasPartnerReassignment: hasCollectorInput,
      entityLabel: "laboratory booking",
    });

    if (existing.collection_mode !== "home_sample_collection" && nextStatus === "collector_assigned") {
      throw new AppError(
        400,
        "Cannot set collector_assigned status on a walk-in laboratory booking."
      );
    }

    let nextCollectorId = existing.assigned_collector_id;
    let clearBookingLocation = false;
    if (hasCollectorInput) {
      const parsedCollectorId = Number(body.collector_id);
      if (!Number.isInteger(parsedCollectorId) || parsedCollectorId <= 0) {
        throw new AppError(400, "Invalid collector_id.");
      }
      if (existing.collection_mode !== "home_sample_collection") {
        throw new AppError(
          400,
          "Cannot assign a sample collector to a walk-in laboratory booking."
        );
      }
      const existingAssignment = await assertAssignmentReassignableForOrder(client, {
        assignmentType: "lab_sample_collection",
        referenceId: existing.id,
        currentOrderStatus: existing.status,
        nextOrderStatus: nextStatus,
        terminalStatuses: TERMINAL_LAB_BOOKING_COLLECTOR_STATUSES,
        entityLabel: "laboratory booking",
      });
      const colRes = await client.query(
        `SELECT id, user_id FROM public.delivery_riders
         WHERE id = $1 AND verification_status = 'approved'
           AND is_available = TRUE AND service_type IN ('lab_collection', 'both')
         LIMIT 1`,
        [parsedCollectorId]
      );
      if (colRes.rows.length === 0) {
        throw new AppError(404, "Approved sample collector not found.");
      }
      nextCollectorId = parsedCollectorId;
      const newRiderUserId = Number(colRes.rows[0].user_id) || null;
      let previousRiderUserId = null;
      if (
        existingAssignment?.rider_id &&
        Number(existingAssignment.rider_id) !== Number(nextCollectorId)
      ) {
        const prevColRes = await client.query(
          `SELECT user_id FROM public.delivery_riders WHERE id = $1 LIMIT 1`,
          [existingAssignment.rider_id]
        );
        previousRiderUserId = prevColRes.rows[0]?.user_id
          ? Number(prevColRes.rows[0].user_id)
          : null;
      }

      const consentState = await resolveAssignmentConsentStateInTx(client, {
        patientId: existing.patient_id,
        orderCreatedAt: existing.created_at,
        orderSharingEnabled: existing.location_sharing_enabled,
        orderLatitude: existing.collection_latitude,
        orderLongitude: existing.collection_longitude,
      });
      clearBookingLocation = consentState.shouldClearOrderCoords;

      const assignUpdRes = await client.query(
        `INSERT INTO public.delivery_assignments (
           assignment_type, reference_id, reference_code, rider_id, patient_id,
           partner_name, pickup_address, pickup_latitude, pickup_longitude,
           destination_address, destination_latitude, destination_longitude,
           patient_location_shared, status, scheduled_window
         )
         VALUES (
           'lab_sample_collection', $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, 'pending_acceptance', $13
         )
         ON CONFLICT (assignment_type, reference_id) DO UPDATE SET
           rider_id = EXCLUDED.rider_id,
           partner_name = EXCLUDED.partner_name,
           pickup_address = EXCLUDED.pickup_address,
           pickup_latitude = EXCLUDED.pickup_latitude,
           pickup_longitude = EXCLUDED.pickup_longitude,
           destination_address = EXCLUDED.destination_address,
           destination_latitude = EXCLUDED.destination_latitude,
           destination_longitude = EXCLUDED.destination_longitude,
           patient_location_shared = EXCLUDED.patient_location_shared,
           rider_latitude = NULL,
           rider_longitude = NULL,
           rider_location_updated_at = NULL,
           tracking_stopped_at = NULL,
           status = 'pending_acceptance',
           scheduled_window = EXCLUDED.scheduled_window,
           updated_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [
          existing.id,
          existing.booking_reference,
          nextCollectorId,
          existing.patient_id,
          lab.laboratory_name,
          lab.address,
          lab.latitude,
          lab.longitude,
          existing.collection_address,
          consentState.destinationLatitude,
          consentState.destinationLongitude,
          consentState.patientLocationShared,
          existing.preferred_time_slot,
        ]
      );
      if (existingAssignment && assignUpdRes.rows[0]?.id) {
        reassignedAssignment = {
          assignmentId: Number(assignUpdRes.rows[0].id),
          previousRiderUserId,
          newRiderUserId,
          status: "pending_acceptance",
          patientLocationShared: consentState.patientLocationShared,
          destinationLatitude: consentState.destinationLatitude,
          destinationLongitude: consentState.destinationLongitude,
        };
      }
    }

    const noteRes = normalizeOptionalString(body.note, "Booking note", 500);
    if (!noteRes.ok) throw new AppError(400, noteRes.message);

    const updRes = await client.query(
      `UPDATE public.laboratory_bookings
       SET status = $3,
           assigned_collector_id = $4,
           partner_note = COALESCE($5, partner_note),
           location_sharing_enabled = CASE WHEN $6 IS TRUE THEN FALSE ELSE location_sharing_enabled END,
           collection_latitude = CASE WHEN $6 IS TRUE THEN NULL ELSE collection_latitude END,
           collection_longitude = CASE WHEN $6 IS TRUE THEN NULL ELSE collection_longitude END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND laboratory_id = $2
       RETURNING *`,
      [existing.id, lab.id, nextStatus, nextCollectorId, noteRes.value, clearBookingLocation]
    );

    if (TERMINAL_LAB_BOOKING_COLLECTOR_STATUSES.has(nextStatus)) {
      const assignStatus =
        nextStatus === "cancelled" || nextStatus === "rejected" ? "cancelled" : "completed";
      const stoppedId = await closeActiveAssignmentForReferenceInTx(client, {
        assignmentType: "lab_sample_collection",
        referenceId: existing.id,
        assignStatus,
      });
      if (stoppedId) {
        stoppedAssignment = { id: stoppedId, status: assignStatus };
      }
    }

    return updRes.rows[0];
  });

  if (stoppedAssignment) {
    await closeDeliveryTrackingRoom(stoppedAssignment.id, stoppedAssignment.status);
  }
  if (reassignedAssignment) {
    await notifyDeliveryTrackingReassigned(reassignedAssignment);
  }
  return updatedBooking;
}

async function cancelPatientLabBooking({ userId, bookingId }) {
  const patientId = await requirePatientIdByUserId(userId);
  let stoppedAssignment = null;

  const cancelledBooking = await marketplaceModel.withTransaction(defaultDb, async (client) => {
    const bookRes = await client.query(
      `SELECT * FROM public.laboratory_bookings WHERE id = $1 FOR UPDATE`,
      [bookingId]
    );
    const existing = bookRes.rows[0];
    if (!existing || Number(existing.patient_id) !== Number(patientId)) {
      throw new AppError(404, "Laboratory booking not found.");
    }
    if (existing.status !== "pending") {
      throw new AppError(
        409,
        `Only pending laboratory bookings can be cancelled (current status: ${existing.status}).`
      );
    }

    const updRes = await client.query(
      `UPDATE public.laboratory_bookings
       SET status = 'cancelled',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [existing.id]
    );

    const stoppedId = await closeActiveAssignmentForReferenceInTx(client, {
      assignmentType: "lab_sample_collection",
      referenceId: existing.id,
      assignStatus: "cancelled",
    });
    if (stoppedId) {
      stoppedAssignment = { id: stoppedId, status: "cancelled" };
    }
    return updRes.rows[0];
  });

  if (stoppedAssignment) {
    await closeDeliveryTrackingRoom(stoppedAssignment.id, stoppedAssignment.status);
  }
  return cancelledBooking;
}

async function createLaboratoryBranch({ userId, body }) {
  const lab = await requireApprovedLaboratoryByUserId(userId);
  if (lab.verification_status !== "approved" || !lab.is_active) {
    throw new AppError(403, "Only approved diagnostic laboratories can add branches.");
  }

  const branchNameRes = normalizeRequiredString(body?.branch_name, "Branch name", 2, 160);
  if (!branchNameRes.ok) throw new AppError(400, branchNameRes.message);
  const addrRes = normalizeRequiredString(body?.address, "Branch address", 5, 500);
  if (!addrRes.ok) throw new AppError(400, addrRes.message);
  const phoneRes = normalizeOptionalString(body?.phone, "Branch phone", 25);
  if (!phoneRes.ok) throw new AppError(400, phoneRes.message);

  let areaId = null;
  if (body?.area_id !== undefined && body?.area_id !== null && body?.area_id !== "") {
    areaId = Number(body.area_id);
    if (!Number.isInteger(areaId) || areaId <= 0) {
      throw new AppError(400, "Invalid area_id.");
    }
    const area = await areaModel.findById(areaId);
    if (!area) throw new AppError(400, "Selected Peshawar locality does not exist.");
  }

  const coords = validateCoordinatesPair(body?.latitude, body?.longitude);
  if (!coords.ok) throw new AppError(400, coords.message);

  const res = await defaultDb.query(
    `INSERT INTO public.laboratory_branches (
       laboratory_id, branch_name, area_id, address, phone,
       home_collection_available, latitude, longitude
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      lab.id,
      branchNameRes.value,
      areaId,
      addrRes.value,
      phoneRes.value,
      Boolean(body?.home_collection_available ?? true),
      coords.latitude,
      coords.longitude,
    ]
  );
  return res.rows[0];
}

async function uploadLabBookingReport({ userId, bookingId, file, body, clientIp }) {
  const lab = await requireApprovedLaboratoryByUserId(userId);
  if (lab.verification_status !== "approved") {
    throw new AppError(403, "Only approved laboratories can upload patient reports.");
  }

  const fileCheck = validateUploadedVerificationFile(file, {
    oversizedStatus: 413,
    unsupportedMediaStatus: 415,
  });
  if (!fileCheck.ok) {
    throw new AppError(fileCheck.status, fileCheck.message);
  }

  const bookRes = await defaultDb.query(
    `SELECT b.*, pt.user_id AS patient_user_id
     FROM public.laboratory_bookings b
     INNER JOIN public.patients pt ON pt.id = b.patient_id
     WHERE b.id = $1 AND b.laboratory_id = $2
     LIMIT 1`,
    [bookingId, lab.id]
  );
  const booking = bookRes.rows[0];
  if (!booking) throw new AppError(404, "Laboratory booking not found.");
  if (booking.status === "cancelled" || booking.status === "rejected") {
    throw new AppError(409, "Cannot upload a report for a cancelled or rejected booking.");
  }

  const notesRes = normalizeOptionalString(body?.notes, "Report notes", 1000);
  if (!notesRes.ok) throw new AppError(400, notesRes.message);

  const storedFile = await storePrivateDocumentFile({
    file,
    validatedFile: fileCheck,
    ownerId: booking.patient_id,
    bucket: "medical_record",
    filePrefix: "labrep",
    isProduction: isDeployedEnvironment(),
    hasCloudinary,
    cloudinary,
  });

  let supersededRecord = null;
  let stoppedAssignmentId = null;

  try {
    const updatedBooking = await marketplaceModel.withTransaction(defaultDb, async (client) => {
      const lockedRes = await client.query(
        `SELECT id, status, patient_id, family_member_id, booking_reference, report_record_id
         FROM public.laboratory_bookings
         WHERE id = $1 AND laboratory_id = $2
         FOR UPDATE`,
        [bookingId, lab.id]
      );
      const lockedBooking = lockedRes.rows[0];
      if (!lockedBooking) throw new AppError(404, "Laboratory booking not found.");
      if (lockedBooking.status === "cancelled" || lockedBooking.status === "rejected") {
        throw new AppError(409, "Cannot upload a report for a cancelled or rejected booking.");
      }

      if (lockedBooking.report_record_id) {
        const prevRes = await client.query(
          `SELECT id, storage_provider, storage_key, resource_type
           FROM public.medical_records
           WHERE id = $1 AND patient_id = $2 AND is_deleted = FALSE
           FOR UPDATE`,
          [lockedBooking.report_record_id, lockedBooking.patient_id]
        );
        supersededRecord = prevRes.rows[0] || null;
      }

      const record = await medicalRecordModel.createRecord(
        {
          patientId: lockedBooking.patient_id,
          familyMemberId: lockedBooking.family_member_id || null,
          appointmentId: null,
          uploadedByUserId: userId,
          recordType: "lab_report",
          title: `Lab Report — ${lockedBooking.booking_reference}`,
          recordDate: null,
          facilityName: lab.laboratory_name,
          notes: notesRes.value || `Uploaded by ${lab.laboratory_name}`,
          storageProvider: storedFile.storage_provider,
          storageKey: storedFile.storage_key,
          resourceType: storedFile.resource_type,
          mimeType: fileCheck.canonicalMime,
          originalFilename: fileCheck.safeDisplayFilename,
          fileSizeBytes: file.size,
          shareWithDoctors: true,
          actorRole: "laboratory",
          ipAddress: clientIp,
        },
        client
      );

      await client.query(
        `INSERT INTO public.laboratory_reports (
           booking_id, laboratory_id, patient_id, medical_record_id, uploaded_by_user_id, notes
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (booking_id) DO UPDATE SET
           medical_record_id = EXCLUDED.medical_record_id,
           uploaded_by_user_id = EXCLUDED.uploaded_by_user_id,
           notes = EXCLUDED.notes`,
        [lockedBooking.id, lab.id, lockedBooking.patient_id, record.id, userId, notesRes.value]
      );

      const nextStatus = lockedBooking.status === "completed" ? "completed" : "report_uploaded";
      const upd = await client.query(
        `UPDATE public.laboratory_bookings
         SET report_record_id = $2,
             report_uploaded_at = CURRENT_TIMESTAMP,
             status = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING *`,
        [lockedBooking.id, record.id, nextStatus]
      );

      if (supersededRecord) {
        await medicalRecordModel.softDeleteOwnedRecord(
          {
            recordId: supersededRecord.id,
            patientId: lockedBooking.patient_id,
            actorUserId: userId,
            actorRole: "laboratory",
            ipAddress: clientIp,
          },
          client
        );
      }

      stoppedAssignmentId = await closeActiveAssignmentForReferenceInTx(client, {
        assignmentType: "lab_sample_collection",
        referenceId: lockedBooking.id,
        assignStatus: "completed",
      });

      return upd.rows[0];
    });

    if (stoppedAssignmentId) {
      await closeDeliveryTrackingRoom(stoppedAssignmentId, "completed");
    }

    if (supersededRecord?.storage_key) {
      await deleteStoredPrivateFile({
        storageProvider: supersededRecord.storage_provider,
        storageKey: supersededRecord.storage_key,
        resourceType: supersededRecord.resource_type,
        hasCloudinary,
        cloudinary,
      }).catch(() => {});
    }

    if (booking.patient_user_id) {
      await createNotification(defaultDb, {
        userId: booking.patient_user_id,
        type: NOTIFICATION_TYPES.GENERAL,
        title: "Laboratory Report Uploaded",
        message: `${lab.laboratory_name} uploaded your laboratory report for booking ${booking.booking_reference}. View it securely under Laboratory Reports.`,
        dedupKey: `lab_report_uploaded:booking:${booking.id}:rec:${updatedBooking.report_record_id}`,
      }).catch(() => null);
    }

    return updatedBooking;
  } catch (err) {
    await deleteStoredPrivateFile({
      storageProvider: storedFile.storage_provider,
      storageKey: storedFile.storage_key,
      resourceType: storedFile.resource_type,
      hasCloudinary,
      cloudinary,
    }).catch(() => {});
    throw err;
  }
}

async function getPatientLocationPreference({ userId }) {
  const patientId = await requirePatientIdByUserId(userId);
  const res = await defaultDb.query(
    `SELECT address, latitude, longitude, consent_granted,
            consent_granted_at, revoked_at, updated_at
     FROM public.patient_location_preferences
     WHERE patient_id = $1
     LIMIT 1`,
    [patientId]
  );
  const row = res.rows[0];
  if (!row) {
    return { preference: null };
  }
  const consentGranted = Boolean(row.consent_granted);
  return {
    preference: {
      address: row.address || null,
      latitude: consentGranted && row.latitude !== null ? Number(row.latitude) : null,
      longitude: consentGranted && row.longitude !== null ? Number(row.longitude) : null,
      consent_granted: consentGranted,
      consent_granted_at: row.consent_granted_at,
      revoked_at: row.revoked_at,
      updated_at: row.updated_at,
    },
  };
}

async function savePatientLocationPreference({ userId, body }) {
  const validated = validateLocationPreferenceInput(body || {});
  if (!validated.ok) throw new AppError(400, validated.message);
  const d = validated.data;
  const patientId = await requirePatientIdByUserId(userId);

  if (!d.consent_granted) {
    const activeAssignmentIds = await marketplaceModel.withTransaction(defaultDb, (client) =>
      revokePatientLocationInTx(client, { patientId, address: d.address })
    );
    await emitConsentRevokedEvents(activeAssignmentIds);
    return { success: true, message: "Delivery location preference saved." };
  }

  await defaultDb.query(
    `INSERT INTO public.patient_location_preferences (
       patient_id, address, latitude, longitude, consent_granted,
       consent_granted_at, revoked_at, updated_at
     )
     VALUES (
       $1, $2, $3, $4, TRUE, CURRENT_TIMESTAMP, NULL, CURRENT_TIMESTAMP
     )
     ON CONFLICT (patient_id) DO UPDATE SET
       address = COALESCE(EXCLUDED.address, patient_location_preferences.address),
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       consent_granted = TRUE,
       consent_granted_at = CURRENT_TIMESTAMP,
       revoked_at = NULL,
       updated_at = CURRENT_TIMESTAMP`,
    [patientId, d.address, d.latitude, d.longitude]
  );

  return { success: true, message: "Delivery location preference saved." };
}

async function revokePatientLocationSharing({ userId }) {
  const patientId = await requirePatientIdByUserId(userId);
  const activeAssignmentIds = await marketplaceModel.withTransaction(defaultDb, (client) =>
    revokePatientLocationInTx(client, { patientId, address: null })
  );

  await emitConsentRevokedEvents(activeAssignmentIds);

  return { success: true, message: "Location sharing revoked and active coordinates cleared." };
}

async function listPatientActiveTracking({ userId }) {
  const patientId = await requirePatientIdByUserId(userId);
  const res = await defaultDb.query(
    `SELECT id, assignment_type, reference_id, reference_code, partner_name,
            pickup_address, pickup_latitude::float8 AS pickup_latitude,
            pickup_longitude::float8 AS pickup_longitude,
            destination_address,
            CASE WHEN status IN ('completed', 'cancelled') OR patient_location_shared IS FALSE THEN NULL ELSE destination_latitude::float8 END AS destination_latitude,
            CASE WHEN status IN ('completed', 'cancelled') OR patient_location_shared IS FALSE THEN NULL ELSE destination_longitude::float8 END AS destination_longitude,
            patient_location_shared,
            CASE WHEN status IN ('completed', 'cancelled') THEN NULL ELSE rider_latitude::float8 END AS rider_latitude,
            CASE WHEN status IN ('completed', 'cancelled') THEN NULL ELSE rider_longitude::float8 END AS rider_longitude,
            rider_location_updated_at, tracking_stopped_at, status, scheduled_window, created_at, updated_at
     FROM public.delivery_assignments
     WHERE patient_id = $1
     ORDER BY updated_at DESC
     LIMIT 25`,
    [patientId]
  );
  return { assignments: res.rows };
}

async function getRiderDashboard({ userId }) {
  const rider = await requireRiderByUserId(userId);
  const res = await defaultDb.query(
    `SELECT da.id, da.assignment_type, da.reference_id, da.reference_code,
            da.partner_name, da.pickup_address,
            da.pickup_latitude::float8 AS pickup_latitude,
            da.pickup_longitude::float8 AS pickup_longitude,
            u.name AS patient_name,
            CASE WHEN da.status IN ('completed', 'cancelled') THEN NULL ELSE da.destination_address END AS destination_address,
            CASE WHEN da.status IN ('completed', 'cancelled') OR da.patient_location_shared IS FALSE THEN NULL ELSE da.destination_latitude::float8 END AS destination_latitude,
            CASE WHEN da.status IN ('completed', 'cancelled') OR da.patient_location_shared IS FALSE THEN NULL ELSE da.destination_longitude::float8 END AS destination_longitude,
            (da.patient_location_shared AND da.status NOT IN ('completed', 'cancelled')) AS patient_location_shared,
            CASE WHEN da.status IN ('completed', 'cancelled') THEN NULL ELSE da.rider_latitude::float8 END AS rider_latitude,
            CASE WHEN da.status IN ('completed', 'cancelled') THEN NULL ELSE da.rider_longitude::float8 END AS rider_longitude,
            da.rider_location_updated_at, da.status, da.scheduled_window, da.created_at, da.updated_at
     FROM public.delivery_assignments da
     INNER JOIN public.patients pt ON pt.id = da.patient_id
     INNER JOIN public.users u ON u.id = pt.user_id
     WHERE da.rider_id = $1
     ORDER BY da.updated_at DESC
     LIMIT 60`,
    [rider.id]
  );

  const active = [];
  const history = [];
  for (const row of res.rows) {
    if (row.status === "completed" || row.status === "cancelled") {
      history.push(row);
    } else {
      active.push(row);
    }
  }
  return { rider, active_assignments: active, history };
}

async function updateRiderAssignmentStatus({ userId, assignmentId, body }) {
  const rider = await requireRiderByUserId(userId);
  if (rider.verification_status !== "approved") {
    throw new AppError(403, "Only verified delivery riders can update assignment statuses.");
  }

  const nextStatus = String(body?.status || "").trim().toLowerCase();
  if (!RIDER_ASSIGNMENT_STATUSES.has(nextStatus)) {
    throw new AppError(400, "Invalid assignment status.");
  }

  let postCommitEvent = null;
  const updatedAssignment = await marketplaceModel.withTransaction(defaultDb, async (client) => {
    const res = await client.query(
      `SELECT * FROM public.delivery_assignments WHERE id = $1 AND rider_id = $2 FOR UPDATE`,
      [assignmentId, rider.id]
    );
    const assignment = res.rows[0];
    if (!assignment) throw new AppError(404, "Delivery assignment not found.");
    assertForwardTransition(assignment.status, nextStatus, {
      transitionMap: RIDER_ASSIGNMENT_TRANSITIONS,
      terminalSet: new Set(["completed", "cancelled"]),
      hasStatusInput: true,
      entityLabel: "delivery assignment",
    });

    const isTerminal = nextStatus === "completed" || nextStatus === "cancelled";
    const updRes = await client.query(
      `UPDATE public.delivery_assignments
       SET status = $3,
           patient_location_shared = CASE WHEN $4 IS TRUE THEN FALSE ELSE patient_location_shared END,
           destination_latitude = CASE WHEN $4 IS TRUE THEN NULL ELSE destination_latitude END,
           destination_longitude = CASE WHEN $4 IS TRUE THEN NULL ELSE destination_longitude END,
           rider_latitude = CASE WHEN $4 IS TRUE THEN NULL ELSE rider_latitude END,
           rider_longitude = CASE WHEN $4 IS TRUE THEN NULL ELSE rider_longitude END,
           tracking_stopped_at = CASE WHEN $4 IS TRUE THEN CURRENT_TIMESTAMP ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND rider_id = $2
       RETURNING *`,
      [assignment.id, rider.id, nextStatus, isTerminal]
    );

    if (assignment.assignment_type === "pharmacy_delivery") {
      const mappedOrderStatus =
        nextStatus === "in_transit" || nextStatus === "arrived"
          ? "out_for_delivery"
          : nextStatus === "completed"
            ? "delivered"
            : nextStatus === "cancelled"
              ? "cancelled"
              : null;
      if (mappedOrderStatus) {
        const ordUpd = await client.query(
          `UPDATE public.pharmacy_orders
           SET status = $2, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND status NOT IN ('delivered', 'cancelled', 'rejected')
           RETURNING id`,
          [assignment.reference_id, mappedOrderStatus]
        );
        if (mappedOrderStatus === "cancelled" && ordUpd.rowCount > 0) {
          await restorePharmacyOrderStockOnceInTx(client, assignment.reference_id);
        }
      }
    } else if (assignment.assignment_type === "lab_sample_collection") {
      const mappedBookingStatus =
        nextStatus === "completed"
          ? "sample_collected"
          : nextStatus === "cancelled"
            ? "cancelled"
            : null;
      if (mappedBookingStatus) {
        await client.query(
          `UPDATE public.laboratory_bookings
           SET status = $2, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND status NOT IN ('completed', 'cancelled', 'rejected')`,
          [assignment.reference_id, mappedBookingStatus]
        );
      }
    }

    postCommitEvent = {
      assignmentId: assignment.id,
      status: nextStatus,
      isTerminal,
    };

    return updRes.rows[0];
  });

  if (postCommitEvent) {
    if (postCommitEvent.isTerminal) {
      await closeDeliveryTrackingRoom(postCommitEvent.assignmentId, postCommitEvent.status);
    } else {
      await emitDeliveryTrackingEvent(postCommitEvent.assignmentId, "tracking:status", {
        assignmentId: postCommitEvent.assignmentId,
        status: postCommitEvent.status,
      });
    }
  }

  return updatedAssignment;
}

async function updateRiderAssignmentLocation({ userId, assignmentId, body }) {
  const rider = await requireRiderByUserId(userId);
  if (rider.verification_status !== "approved") {
    throw new AppError(403, "Only verified delivery riders can share live GPS updates.");
  }

  const coords = validateCoordinatesPair(body?.latitude, body?.longitude, { required: true });
  if (!coords.ok) throw new AppError(400, coords.message);

  const res = await defaultDb.query(
    `UPDATE public.delivery_assignments
     SET rider_latitude = $3,
         rider_longitude = $4,
         rider_location_updated_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
       AND rider_id = $2
       AND status IN ('accepted', 'picking_up', 'in_transit', 'arrived')
     RETURNING id, status, rider_location_updated_at`,
    [assignmentId, rider.id, coords.latitude, coords.longitude]
  );

  if (res.rows.length === 0) {
    throw new AppError(
      409,
      "Live location updates are only allowed for accepted/active assignments assigned to you."
    );
  }
  await emitDeliveryTrackingEvent(assignmentId, "tracking:location", {
    assignmentId: Number(assignmentId),
    latitude: coords.latitude,
    longitude: coords.longitude,
    updated_at: res.rows[0].rider_location_updated_at,
  });
  return res.rows[0];
}

async function assertComplaintTargetAuthorized(targetType, targetId, user) {
  if (targetId === null || targetId === undefined) {
    if (targetType === "order" || targetType === "booking") {
      throw new AppError(400, `target_id is required when target_type is '${targetType}'.`);
    }
    return;
  }
  const role = String(user?.role || "").toLowerCase();

  if (targetType === "pharmacy") {
    const res = await defaultDb.query(`SELECT id FROM public.pharmacies WHERE id = $1 LIMIT 1`, [
      targetId,
    ]);
    if (res.rows.length === 0) throw new AppError(404, "Referenced pharmacy not found.");
    return;
  }

  if (targetType === "laboratory") {
    const res = await defaultDb.query(`SELECT id FROM public.laboratories WHERE id = $1 LIMIT 1`, [
      targetId,
    ]);
    if (res.rows.length === 0) throw new AppError(404, "Referenced laboratory not found.");
    return;
  }

  if (targetType === "rider") {
    const res = await defaultDb.query(
      `SELECT id FROM public.delivery_riders WHERE id = $1 LIMIT 1`,
      [targetId]
    );
    if (res.rows.length === 0) throw new AppError(404, "Referenced delivery rider not found.");
    return;
  }

  if (targetType === "order") {
    const res = await defaultDb.query(
      `SELECT o.id, o.patient_id, o.pharmacy_id, o.assigned_rider_id
       FROM public.pharmacy_orders o
       WHERE o.id = $1
       LIMIT 1`,
      [targetId]
    );
    const order = res.rows[0];
    if (!order) throw new AppError(404, "Referenced pharmacy order not found.");
    if (role === "admin") return;
    if (role === "patient") {
      const patId = await requirePatientIdByUserId(user.id);
      if (Number(order.patient_id) === Number(patId)) return;
    } else if (role === "pharmacy") {
      const ph = await marketplaceModel.findPharmacyByUserId(user.id);
      if (ph && Number(order.pharmacy_id) === Number(ph.id)) return;
    } else if (role === "rider") {
      const rd = await marketplaceModel.findRiderByUserId(user.id);
      if (rd && Number(order.assigned_rider_id) === Number(rd.id)) return;
    }
    throw new AppError(403, "You are not authorized to file a complaint against this order.");
  }

  if (targetType === "booking") {
    const res = await defaultDb.query(
      `SELECT b.id, b.patient_id, b.laboratory_id, b.assigned_collector_id
       FROM public.laboratory_bookings b
       WHERE b.id = $1
       LIMIT 1`,
      [targetId]
    );
    const booking = res.rows[0];
    if (!booking) throw new AppError(404, "Referenced laboratory booking not found.");
    if (role === "admin") return;
    if (role === "patient") {
      const patId = await requirePatientIdByUserId(user.id);
      if (Number(booking.patient_id) === Number(patId)) return;
    } else if (role === "laboratory") {
      const lab = await marketplaceModel.findLaboratoryByUserId(user.id);
      if (lab && Number(booking.laboratory_id) === Number(lab.id)) return;
    } else if (role === "rider") {
      const rd = await marketplaceModel.findRiderByUserId(user.id);
      if (rd && Number(booking.assigned_collector_id) === Number(rd.id)) return;
    }
    throw new AppError(403, "You are not authorized to file a complaint against this booking.");
  }
}

async function createMarketplaceComplaint({ user, body }) {
  const allowedTargets = new Set(["pharmacy", "laboratory", "rider", "order", "booking"]);
  const targetType = String(body?.target_type || "").trim().toLowerCase();
  if (!allowedTargets.has(targetType)) {
    throw new AppError(400, "Invalid complaint target_type.");
  }

  const rawTargetId = body?.target_id;
  const hasTargetId =
    rawTargetId !== undefined &&
    rawTargetId !== null &&
    !(typeof rawTargetId === "string" && rawTargetId.trim() === "");

  let targetId = null;
  if (hasTargetId) {
    targetId = parsePositiveId(rawTargetId);
    if (!targetId) {
      throw new AppError(400, "Invalid target_id.");
    }
  } else if (targetType === "order" || targetType === "booking") {
    throw new AppError(400, `target_id is required when target_type is '${targetType}'.`);
  }

  const subjectRes = normalizeRequiredString(body?.subject, "Complaint subject", 3, 200);
  if (!subjectRes.ok) throw new AppError(400, subjectRes.message);
  const descRes = normalizeRequiredString(body?.description, "Complaint description", 5, 2000);
  if (!descRes.ok) throw new AppError(400, descRes.message);

  await assertComplaintTargetAuthorized(targetType, targetId, user);

  const userRow = await defaultDb.query(`SELECT name, role FROM public.users WHERE id = $1 LIMIT 1`, [
    user.id,
  ]);
  const actor = userRow.rows[0] || { name: "User", role: user.role };

  const res = await defaultDb.query(
    `INSERT INTO public.marketplace_complaints (
       reporter_user_id, reporter_role, reporter_name, target_type, target_id, subject, description
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      user.id,
      actor.role,
      actor.name,
      targetType,
      targetId,
      subjectRes.value,
      descRes.value,
    ]
  );
  return res.rows[0];
}

async function getAdminMarketplaceOverview() {
  const [
    pharmRes,
    labRes,
    riderRes,
    orderRes,
    bookRes,
    assignRes,
    compRes,
    medRes,
    testRes,
    auditRes,
  ] = await Promise.all([
    defaultDb.query(
      `SELECT ph.*, a.name AS area_name
       FROM public.pharmacies ph
       LEFT JOIN public.areas a ON a.id = ph.area_id
       ORDER BY ph.created_at DESC`
    ),
    defaultDb.query(
      `SELECT l.*, a.name AS area_name
       FROM public.laboratories l
       LEFT JOIN public.areas a ON a.id = l.area_id
       ORDER BY l.created_at DESC`
    ),
    defaultDb.query(
      `SELECT r.id, r.user_id, r.full_name, r.phone, r.email, r.cnic_last4,
              r.vehicle_type, r.vehicle_plate, r.service_type,
              a.name AS primary_area_name, r.verification_status, r.is_available, r.created_at
       FROM public.delivery_riders r
       LEFT JOIN public.areas a ON a.id = r.area_id
       ORDER BY r.created_at DESC`
    ),
    defaultDb.query(
      `SELECT o.*, ph.pharmacy_name,
              u.name AS patient_name
       FROM public.pharmacy_orders o
       INNER JOIN public.pharmacies ph ON ph.id = o.pharmacy_id
       INNER JOIN public.patients pt ON pt.id = o.patient_id
       INNER JOIN public.users u ON u.id = pt.user_id
       ORDER BY o.created_at DESC
       LIMIT 50`
    ),
    defaultDb.query(
      `SELECT b.*, l.laboratory_name, u.name AS patient_name
       FROM public.laboratory_bookings b
       INNER JOIN public.laboratories l ON l.id = b.laboratory_id
       INNER JOIN public.patients pt ON pt.id = b.patient_id
       INNER JOIN public.users u ON u.id = pt.user_id
       ORDER BY b.created_at DESC
       LIMIT 50`
    ),
    defaultDb.query(
      `SELECT id, assignment_type, reference_code, partner_name, status, created_at, updated_at
       FROM public.delivery_assignments
       ORDER BY updated_at DESC
       LIMIT 50`
    ),
    defaultDb.query(
      `SELECT * FROM public.marketplace_complaints ORDER BY created_at DESC LIMIT 50`
    ),
    defaultDb.query(
      `SELECT pm.id, pm.pharmacy_id, ph.pharmacy_name, pm.medicine_name, pm.strength,
              pm.unit_price_pkr::float8 AS unit_price_pkr, pm.stock_quantity, pm.is_active
       FROM public.pharmacy_medicines pm
       INNER JOIN public.pharmacies ph ON ph.id = pm.pharmacy_id
       ORDER BY pm.created_at DESC
       LIMIT 50`
    ),
    defaultDb.query(
      `SELECT lt.id, lt.laboratory_id, l.laboratory_name, lt.test_name,
              lt.price_pkr::float8 AS price_pkr, lt.is_available
       FROM public.laboratory_tests lt
       INNER JOIN public.laboratories l ON l.id = lt.laboratory_id
       ORDER BY lt.created_at DESC
       LIMIT 50`
    ),
    defaultDb.query(
      `SELECT a.id, a.partner_type, a.partner_id, a.actor_user_id, a.actor_role,
              COALESCE(u.name, 'System') AS actor_name,
              a.action, a.previous_status, a.new_status, a.reason, a.created_at
       FROM public.marketplace_partner_audit_logs a
       LEFT JOIN public.users u ON u.id = a.actor_user_id
       ORDER BY a.created_at DESC
       LIMIT 100`
    ),
  ]);

  return {
    pharmacies: pharmRes.rows,
    laboratories: labRes.rows,
    riders: riderRes.rows,
    orders: orderRes.rows,
    bookings: bookRes.rows,
    assignments: assignRes.rows,
    complaints: compRes.rows,
    medicine_listings: medRes.rows,
    test_listings: testRes.rows,
    audit_logs: auditRes.rows,
  };
}

async function updateAdminPartnerVerificationStatus({
  adminUserId,
  partnerType,
  partnerId,
  body,
  clientIp,
}) {
  const tableConfig = {
    pharmacies: { table: "public.pharmacies", auditType: "pharmacy" },
    laboratories: { table: "public.laboratories", auditType: "laboratory" },
    riders: { table: "public.delivery_riders", auditType: "rider" },
  }[partnerType];

  if (!tableConfig) throw new AppError(400, "Invalid marketplace partner category.");

  const nextStatus = String(body?.status || "").trim().toLowerCase();
  if (!VERIFICATION_STATUSES.has(nextStatus)) {
    throw new AppError(400, "Invalid verification status.");
  }
  const reasonRes = normalizeOptionalString(body?.reason, "Moderation reason", 500);
  if (!reasonRes.ok) throw new AppError(400, reasonRes.message);

  return marketplaceModel.withTransaction(defaultDb, async (client) => {
    const existingRes = await client.query(
      `SELECT id, user_id, verification_status FROM ${tableConfig.table} WHERE id = $1 FOR UPDATE`,
      [partnerId]
    );
    const existing = existingRes.rows[0];
    if (!existing) throw new AppError(404, "Marketplace partner not found.");

    await client.query(
      `UPDATE ${tableConfig.table}
       SET verification_status = $2::varchar,
           verification_reason = $3,
           verified_by = $4,
           verified_at = CASE WHEN $2::varchar = 'approved' THEN CURRENT_TIMESTAMP ELSE verified_at END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [partnerId, nextStatus, reasonRes.value, adminUserId]
    );

    await marketplaceModel.insertPartnerAuditLog(
      {
        partnerType: tableConfig.auditType,
        partnerId,
        actorUserId: adminUserId,
        actorRole: "admin",
        action: nextStatus,
        previousStatus: existing.verification_status,
        newStatus: nextStatus,
        reason: reasonRes.value,
        ipAddress: clientIp,
      },
      client
    );

    return {
      id: partnerId,
      partner_type: tableConfig.auditType,
      verification_status: nextStatus,
    };
  });
}

async function updateAdminComplaintStatus({ adminUserId, complaintId, body }) {
  const status = String(body?.status || "").trim().toLowerCase();
  if (!["open", "investigating", "resolved", "dismissed"].includes(status)) {
    throw new AppError(400, "Invalid complaint status.");
  }
  const noteRes = normalizeOptionalString(body?.resolution_note, "Resolution note", 1000);
  if (!noteRes.ok) throw new AppError(400, noteRes.message);

  const res = await defaultDb.query(
    `UPDATE public.marketplace_complaints
     SET status = $2,
         resolution_note = COALESCE($3, resolution_note),
         resolved_by = $4,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $1
     RETURNING *`,
    [complaintId, status, noteRes.value, adminUserId]
  );
  if (res.rows.length === 0) throw new AppError(404, "Complaint not found.");
  return res.rows[0];
}

module.exports = {
  registerPharmacy,
  registerLaboratory,
  registerRider,
  listPublicPharmacies,
  listPublicLaboratories,
  placePatientPharmacyOrder,
  listPatientPharmacyOrders,
  cancelPatientPharmacyOrder,
  createPatientLabBooking,
  listPatientLabBookings,
  cancelPatientLabBooking,
  getPharmacyDashboard,
  upsertPharmacyMedicine,
  updatePharmacyOrder,
  getLaboratoryDashboard,
  createLaboratoryBranch,
  upsertLaboratoryTest,
  updateLaboratoryBooking,
  uploadLabBookingReport,
  getPatientLocationPreference,
  savePatientLocationPreference,
  revokePatientLocationSharing,
  listPatientActiveTracking,
  getRiderDashboard,
  updateRiderAssignmentStatus,
  updateRiderAssignmentLocation,
  createMarketplaceComplaint,
  getAdminMarketplaceOverview,
  updateAdminPartnerVerificationStatus,
  updateAdminComplaintStatus,
};
