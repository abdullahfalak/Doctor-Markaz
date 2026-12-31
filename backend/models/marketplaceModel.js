const defaultDb = require("../config/db");
const { withTransaction } = require("./medicalRecordModel");

async function findPharmacyByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT ph.*, a.name AS area_name
     FROM public.pharmacies ph
     LEFT JOIN public.areas a ON a.id = ph.area_id
     WHERE ph.user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function findLaboratoryByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT l.*, a.name AS area_name
     FROM public.laboratories l
     LEFT JOIN public.areas a ON a.id = l.area_id
     WHERE l.user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function findRiderByUserId(userId, db = defaultDb) {
  const res = await db.query(
    `SELECT r.*, a.name AS primary_area_name
     FROM public.delivery_riders r
     LEFT JOIN public.areas a ON a.id = r.area_id
     WHERE r.user_id = $1
     LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function createPharmacyPartner(data, client) {
  const res = await client.query(
    `INSERT INTO public.pharmacies (
       user_id, pharmacy_name, license_number, area_id, address,
       phone, email, delivery_available, delivery_fee_pkr, verification_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
     RETURNING *`,
    [
      data.userId,
      data.pharmacy_name,
      data.license_number,
      data.areaId,
      data.address,
      data.phone,
      data.email,
      data.delivery_available,
      data.delivery_fee_pkr,
    ]
  );
  return res.rows[0];
}

async function createLaboratoryPartner(data, client) {
  const res = await client.query(
    `INSERT INTO public.laboratories (
       user_id, laboratory_name, registration_number, area_id, address,
       phone, email, home_collection_available, home_collection_fee_pkr, verification_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
     RETURNING *`,
    [
      data.userId,
      data.laboratory_name,
      data.registration_number,
      data.areaId,
      data.address,
      data.phone,
      data.email,
      data.home_collection_available,
      data.home_collection_fee_pkr,
    ]
  );
  return res.rows[0];
}

async function createRiderPartner(data, client) {
  const res = await client.query(
    `INSERT INTO public.delivery_riders (
       user_id, full_name, phone, email, cnic_number, cnic_last4,
       vehicle_type, vehicle_plate, service_type, area_id, verification_status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')
     RETURNING id, user_id, full_name, phone, email, cnic_last4,
               vehicle_type, vehicle_plate, service_type, area_id,
               verification_status, is_available, created_at`,
    [
      data.userId,
      data.full_name,
      data.phone,
      data.email,
      data.cnic_number,
      data.cnic_last4,
      data.vehicle_type,
      data.vehicle_plate,
      data.service_type,
      data.areaId,
    ]
  );
  return res.rows[0];
}

async function insertPartnerAuditLog(
  {
    partnerType,
    partnerId,
    actorUserId,
    actorRole,
    action,
    previousStatus = null,
    newStatus,
    reason = null,
    ipAddress = null,
  },
  db = defaultDb
) {
  await db.query(
    `INSERT INTO public.marketplace_partner_audit_logs (
       partner_type, partner_id, actor_user_id, actor_role, action,
       previous_status, new_status, reason, ip_address
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      partnerType,
      partnerId,
      actorUserId,
      actorRole,
      action,
      previousStatus,
      newStatus,
      reason,
      ipAddress,
    ]
  );
}

async function listPublicPharmaciesAndMedicines({ area = null, search = null }, db = defaultDb) {
  const areaTerm = area ? String(area).trim() : null;
  const searchTerm = search ? `%${String(search).trim().toLowerCase()}%` : null;

  const pharmRes = await db.query(
    `SELECT ph.id, ph.pharmacy_name, ph.license_number, ph.area_id,
            a.name AS area_name, ph.address, ph.phone,
            ph.delivery_available, ph.delivery_fee_pkr, ph.verification_status, ph.is_active
     FROM public.pharmacies ph
     LEFT JOIN public.areas a ON a.id = ph.area_id
     WHERE ph.verification_status = 'approved'
       AND ph.is_active = TRUE
       AND ($1::text IS NULL OR LOWER(COALESCE(a.name, '')) = LOWER($1::text))
     ORDER BY ph.pharmacy_name ASC`,
    [areaTerm]
  );

  const medRes = await db.query(
    `SELECT pm.id, pm.pharmacy_id, ph.pharmacy_name, a.name AS pharmacy_area,
            ph.address AS pharmacy_address,
            (ph.verification_status = 'approved') AS pharmacy_verified,
            pm.medicine_name, pm.generic_name, pm.strength, pm.dosage_form, pm.manufacturer,
            pm.unit_price_pkr::float8 AS unit_price_pkr,
            pm.stock_quantity, (pm.stock_quantity > 0) AS in_stock,
            pm.requires_prescription, ph.delivery_available, ph.delivery_fee_pkr, pm.updated_at
     FROM public.pharmacy_medicines pm
     INNER JOIN public.pharmacies ph ON ph.id = pm.pharmacy_id
     LEFT JOIN public.areas a ON a.id = ph.area_id
     WHERE ph.verification_status = 'approved'
       AND ph.is_active = TRUE
       AND pm.is_active = TRUE
       AND ($1::text IS NULL OR LOWER(COALESCE(a.name, '')) = LOWER($1::text))
       AND (
         $2::text IS NULL
         OR LOWER(pm.medicine_name) LIKE $2::text
         OR LOWER(COALESCE(pm.generic_name, '')) LIKE $2::text
       )
     ORDER BY pm.unit_price_pkr ASC, pm.medicine_name ASC
     LIMIT 100`,
    [areaTerm, searchTerm]
  );

  return { pharmacies: pharmRes.rows, medicines: medRes.rows };
}

async function listPublicLaboratoriesAndTests(
  { area = null, search = null, homeCollectionOnly = false },
  db = defaultDb
) {
  const areaTerm = area ? String(area).trim() : null;
  const searchTerm = search ? `%${String(search).trim().toLowerCase()}%` : null;

  const labRes = await db.query(
    `SELECT l.id, l.laboratory_name, l.registration_number, l.area_id,
            a.name AS area_name, l.address, l.phone,
            l.home_collection_available, l.home_collection_fee_pkr,
            l.verification_status, l.is_active
     FROM public.laboratories l
     LEFT JOIN public.areas a ON a.id = l.area_id
     WHERE l.verification_status = 'approved'
       AND l.is_active = TRUE
       AND ($1::text IS NULL OR LOWER(COALESCE(a.name, '')) = LOWER($1::text))
       AND ($2::boolean IS FALSE OR l.home_collection_available = TRUE)
     ORDER BY l.laboratory_name ASC`,
    [areaTerm, Boolean(homeCollectionOnly)]
  );

  const testRes = await db.query(
    `SELECT lt.id, lt.laboratory_id, l.laboratory_name, a.name AS laboratory_area,
            (l.verification_status = 'approved') AS laboratory_verified,
            lt.test_code, lt.test_name, lt.category, lt.sample_type, lt.turnaround_hours,
            lt.price_pkr::float8 AS price_pkr,
            l.home_collection_available, l.home_collection_fee_pkr,
            lt.preparation_notes, lt.is_available
     FROM public.laboratory_tests lt
     INNER JOIN public.laboratories l ON l.id = lt.laboratory_id
     LEFT JOIN public.areas a ON a.id = l.area_id
     WHERE l.verification_status = 'approved'
       AND l.is_active = TRUE
       AND lt.is_available = TRUE
       AND ($1::text IS NULL OR LOWER(COALESCE(a.name, '')) = LOWER($1::text))
       AND ($2::boolean IS FALSE OR l.home_collection_available = TRUE)
       AND (
         $3::text IS NULL
         OR LOWER(lt.test_name) LIKE $3::text
         OR LOWER(COALESCE(lt.test_code, '')) LIKE $3::text
         OR LOWER(COALESCE(lt.category, '')) LIKE $3::text
       )
     ORDER BY lt.price_pkr ASC, lt.test_name ASC
     LIMIT 100`,
    [areaTerm, Boolean(homeCollectionOnly), searchTerm]
  );

  const branchRes = await db.query(
    `SELECT br.*, a.name AS area_name
     FROM public.laboratory_branches br
     LEFT JOIN public.areas a ON a.id = br.area_id
     INNER JOIN public.laboratories l ON l.id = br.laboratory_id
     WHERE l.verification_status = 'approved'
       AND l.is_active = TRUE
       AND br.is_active = TRUE
     ORDER BY br.branch_name ASC`
  );
  const branchesByLab = new Map();
  for (const br of branchRes.rows) {
    if (!branchesByLab.has(Number(br.laboratory_id))) {
      branchesByLab.set(Number(br.laboratory_id), []);
    }
    branchesByLab.get(Number(br.laboratory_id)).push(br);
  }

  const enrichedLabs = labRes.rows.map((lab) => ({
    ...lab,
    branches: branchesByLab.get(Number(lab.id)) || [],
  }));
  const enrichedTests = testRes.rows.map((t) => ({
    ...t,
    branch_names: (branchesByLab.get(Number(t.laboratory_id)) || []).map(
      (br) => br.branch_name
    ),
  }));

  return { laboratories: enrichedLabs, tests: enrichedTests };
}

async function attachPharmacyOrderItems(orders, db = defaultDb) {
  if (!Array.isArray(orders) || orders.length === 0) return [];
  const orderIds = orders.map((o) => o.id);
  const itemsRes = await db.query(
    `SELECT id, order_id, medicine_listing_id, medicine_name_snapshot AS medicine_name,
            strength_snapshot AS strength, quantity,
            unit_price_pkr::float8 AS unit_price_pkr,
            line_total_pkr::float8 AS line_total_pkr
     FROM public.pharmacy_order_items
     WHERE order_id = ANY($1::bigint[])
     ORDER BY id ASC`,
    [orderIds]
  );
  const byOrder = new Map();
  for (const item of itemsRes.rows) {
    const key = Number(item.order_id);
    if (!byOrder.has(key)) byOrder.set(key, []);
    byOrder.get(key).push(item);
  }
  return orders.map((o) => ({ ...o, items: byOrder.get(Number(o.id)) || [] }));
}

async function attachLabBookingItems(bookings, db = defaultDb) {
  if (!Array.isArray(bookings) || bookings.length === 0) return [];
  const bookingIds = bookings.map((b) => b.id);
  const testsRes = await db.query(
    `SELECT booking_id, test_listing_id, test_name_snapshot AS test_name,
            price_pkr::float8 AS price_pkr
     FROM public.laboratory_booking_items
     WHERE booking_id = ANY($1::bigint[])
     ORDER BY id ASC`,
    [bookingIds]
  );
  const byBooking = new Map();
  for (const row of testsRes.rows) {
    const key = Number(row.booking_id);
    if (!byBooking.has(key)) byBooking.set(key, []);
    byBooking.get(key).push(row);
  }
  return bookings.map((b) => ({ ...b, tests: byBooking.get(Number(b.id)) || [] }));
}

async function listPharmacyOrdersByPatient(patientId, db = defaultDb) {
  const res = await db.query(
    `SELECT o.*, o.subtotal_pkr::float8 AS subtotal_pkr, o.total_pkr::float8 AS total_pkr,
            ph.pharmacy_name,
            r.full_name AS assigned_rider_name, r.phone AS assigned_rider_phone
     FROM public.pharmacy_orders o
     INNER JOIN public.pharmacies ph ON ph.id = o.pharmacy_id
     LEFT JOIN public.delivery_riders r ON r.id = o.assigned_rider_id
     WHERE o.patient_id = $1
     ORDER BY o.created_at DESC
     LIMIT 50`,
    [patientId]
  );
  return attachPharmacyOrderItems(res.rows, db);
}

async function listLabBookingsByPatient(patientId, db = defaultDb) {
  const res = await db.query(
    `SELECT b.*, b.total_pkr::float8 AS total_pkr,
            l.laboratory_name, br.branch_name,
            fm.full_name AS family_member_name,
            fm.relationship AS family_member_relationship,
            r.full_name AS assigned_collector_name, r.phone AS assigned_collector_phone
     FROM public.laboratory_bookings b
     INNER JOIN public.laboratories l ON l.id = b.laboratory_id
     LEFT JOIN public.laboratory_branches br ON br.id = b.branch_id
     LEFT JOIN public.patient_family_members fm
       ON fm.id = b.family_member_id AND fm.patient_id = b.patient_id
     LEFT JOIN public.delivery_riders r ON r.id = b.assigned_collector_id
     WHERE b.patient_id = $1
     ORDER BY b.created_at DESC
     LIMIT 50`,
    [patientId]
  );
  return attachLabBookingItems(res.rows, db);
}

async function upsertPharmacyMedicineListing({ pharmacyId, listingId = null, data }, db = defaultDb) {
  if (listingId) {
    const res = await db.query(
      `UPDATE public.pharmacy_medicines
       SET medicine_name = $3,
           generic_name = $4,
           strength = $5,
           dosage_form = $6,
           manufacturer = $7,
           unit_price_pkr = $8,
           stock_quantity = $9,
           requires_prescription = $10,
           is_active = $11,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND pharmacy_id = $2
       RETURNING *, unit_price_pkr::float8 AS unit_price_pkr`,
      [
        listingId,
        pharmacyId,
        data.medicine_name,
        data.generic_name,
        data.strength,
        data.dosage_form,
        data.manufacturer,
        data.unit_price_pkr,
        data.stock_quantity,
        data.requires_prescription,
        data.is_active,
      ]
    );
    return res.rows[0] || null;
  }

  const res = await db.query(
    `INSERT INTO public.pharmacy_medicines (
       pharmacy_id, medicine_name, generic_name, strength, dosage_form,
       manufacturer, unit_price_pkr, stock_quantity, requires_prescription, is_active
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *, unit_price_pkr::float8 AS unit_price_pkr`,
    [
      pharmacyId,
      data.medicine_name,
      data.generic_name,
      data.strength,
      data.dosage_form,
      data.manufacturer,
      data.unit_price_pkr,
      data.stock_quantity,
      data.requires_prescription,
      data.is_active,
    ]
  );
  return res.rows[0];
}

async function upsertLabTestListing({ laboratoryId, testId = null, data }, db = defaultDb) {
  if (testId) {
    const res = await db.query(
      `UPDATE public.laboratory_tests
       SET test_name = $3,
           test_code = $4,
           category = $5,
           sample_type = $6,
           turnaround_hours = $7,
           price_pkr = $8,
           preparation_notes = $9,
           is_available = $10,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND laboratory_id = $2
       RETURNING *, price_pkr::float8 AS price_pkr`,
      [
        testId,
        laboratoryId,
        data.test_name,
        data.test_code,
        data.category,
        data.sample_type,
        data.turnaround_hours,
        data.price_pkr,
        data.preparation_notes,
        data.is_available,
      ]
    );
    return res.rows[0] || null;
  }

  const res = await db.query(
    `INSERT INTO public.laboratory_tests (
       laboratory_id, test_name, test_code, category, sample_type,
       turnaround_hours, price_pkr, preparation_notes, is_available
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *, price_pkr::float8 AS price_pkr`,
    [
      laboratoryId,
      data.test_name,
      data.test_code,
      data.category,
      data.sample_type,
      data.turnaround_hours,
      data.price_pkr,
      data.preparation_notes,
      data.is_available,
    ]
  );
  return res.rows[0];
}

module.exports = {
  withTransaction,
  findPharmacyByUserId,
  findLaboratoryByUserId,
  findRiderByUserId,
  createPharmacyPartner,
  createLaboratoryPartner,
  createRiderPartner,
  insertPartnerAuditLog,
  listPublicPharmaciesAndMedicines,
  listPublicLaboratoriesAndTests,
  listPharmacyOrdersByPatient,
  listLabBookingsByPatient,
  attachPharmacyOrderItems,
  attachLabBookingItems,
  upsertPharmacyMedicineListing,
  upsertLabTestListing,
};
