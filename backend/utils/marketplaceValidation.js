const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const {
  getPhoneLookupCandidates,
  normalizeOptionalEmail,
  normalizePakistaniPhone,
  validateCalendarDate,
} = require("./validationUtils");

const VERIFICATION_STATUSES = new Set([
  "pending",
  "under_review",
  "approved",
  "rejected",
  "suspended",
]);

const PAYMENT_METHODS = new Set([
  "cash_on_delivery",
  "easypaisa",
  "jazzcash",
  "bank_transfer",
]);

const PHARMACY_ORDER_STATUSES = new Set([
  "pending",
  "accepted",
  "preparing",
  "rider_assigned",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "rejected",
]);

const LAB_BOOKING_STATUSES = new Set([
  "pending",
  "accepted",
  "collector_assigned",
  "sample_collected",
  "processing",
  "report_uploaded",
  "completed",
  "cancelled",
  "rejected",
]);

const RIDER_ASSIGNMENT_STATUSES = new Set([
  "pending_acceptance",
  "accepted",
  "picking_up",
  "in_transit",
  "arrived",
  "completed",
  "cancelled",
]);

const VEHICLE_TYPES = new Set(["motorcycle", "car", "bicycle", "van"]);
const RIDER_SERVICE_TYPES = new Set(["pharmacy_delivery", "lab_collection", "both"]);

function normalizeRequiredString(raw, label, minLen, maxLen) {
  if (typeof raw !== "string") {
    return { ok: false, message: `${label} is required.` };
  }
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length < minLen || clean.length > maxLen) {
    return {
      ok: false,
      message: `${label} must be between ${minLen} and ${maxLen} characters.`,
    };
  }
  return { ok: true, value: clean };
}

function normalizeOptionalString(raw, label, maxLen) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, message: `${label} must be a valid text value.` };
  }
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length > maxLen) {
    return { ok: false, message: `${label} cannot exceed ${maxLen} characters.` };
  }
  return { ok: true, value: clean };
}

function validateCoordinatesPair(rawLat, rawLng, { required = false } = {}) {
  const latEmpty = rawLat === undefined || rawLat === null || rawLat === "";
  const lngEmpty = rawLng === undefined || rawLng === null || rawLng === "";
  if (latEmpty && lngEmpty) {
    if (required) {
      return { ok: false, message: "Latitude and longitude coordinates are required." };
    }
    return { ok: true, latitude: null, longitude: null };
  }
  if (latEmpty || lngEmpty) {
    return { ok: false, message: "Both latitude and longitude must be provided together." };
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, message: "Latitude must be between -90 and 90." };
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, message: "Longitude must be between -180 and 180." };
  }
  return {
    ok: true,
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6)),
  };
}

function validatePassword(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, message: "Password is required." };
  }
  if (raw.length < 6 || raw.length > 128) {
    return { ok: false, message: "Password must be between 6 and 128 characters." };
  }
  return { ok: true, value: raw };
}

function validatePartnerBaseAccount(body, { entityName }) {
  const phoneRes = normalizePakistaniPhone(body.phone);
  if (!phoneRes.ok) return phoneRes;

  const emailRes = normalizeOptionalEmail(body.email);
  if (!emailRes.ok) return emailRes;

  const passRes = validatePassword(body.password);
  if (!passRes.ok) return passRes;

  const addressRes = normalizeRequiredString(body.address, `${entityName} address`, 5, 500);
  if (!addressRes.ok) return addressRes;

  let areaId = null;
  if (body.area_id !== undefined && body.area_id !== null && body.area_id !== "") {
    areaId = parsePositiveId(body.area_id, { max: MAX_PG_INT4 });
    if (!areaId) {
      return { ok: false, message: "Invalid Peshawar locality selection." };
    }
  }

  return {
    ok: true,
    phone: phoneRes.phone,
    phoneCandidates: getPhoneLookupCandidates(phoneRes.phone),
    email: emailRes.email,
    password: passRes.value,
    address: addressRes.value,
    areaId,
  };
}

function validatePharmacyRegistration(body = {}) {
  const nameRes = normalizeRequiredString(body.pharmacy_name, "Pharmacy name", 2, 160);
  if (!nameRes.ok) return nameRes;

  const licRes = normalizeRequiredString(body.license_number, "Drug Sale License number", 3, 80);
  if (!licRes.ok) return licRes;

  const base = validatePartnerBaseAccount(body, { entityName: "Pharmacy" });
  if (!base.ok) return base;

  const fee = body.delivery_fee_pkr !== undefined ? Number(body.delivery_fee_pkr) : 0;
  if (!Number.isFinite(fee) || fee < 0 || fee > 50000) {
    return { ok: false, message: "Delivery fee must be between 0 and 50,000 PKR." };
  }

  return {
    ok: true,
    data: {
      ...base,
      pharmacy_name: nameRes.value,
      license_number: licRes.value.toUpperCase(),
      delivery_available: Boolean(body.delivery_available ?? true),
      delivery_fee_pkr: Math.round(fee),
    },
  };
}

function validateLaboratoryRegistration(body = {}) {
  const nameRes = normalizeRequiredString(body.laboratory_name, "Laboratory name", 2, 160);
  if (!nameRes.ok) return nameRes;

  const regRes = normalizeRequiredString(
    body.registration_number,
    "Accreditation / Registration number",
    3,
    80
  );
  if (!regRes.ok) return regRes;

  const base = validatePartnerBaseAccount(body, { entityName: "Laboratory" });
  if (!base.ok) return base;

  const fee =
    body.home_collection_fee_pkr !== undefined ? Number(body.home_collection_fee_pkr) : 0;
  if (!Number.isFinite(fee) || fee < 0 || fee > 50000) {
    return { ok: false, message: "Home collection fee must be between 0 and 50,000 PKR." };
  }

  return {
    ok: true,
    data: {
      ...base,
      laboratory_name: nameRes.value,
      registration_number: regRes.value.toUpperCase(),
      home_collection_available: Boolean(body.home_collection_available ?? true),
      home_collection_fee_pkr: Math.round(fee),
    },
  };
}

function validateRiderRegistration(body = {}) {
  const nameRes = normalizeRequiredString(body.full_name, "Full name", 2, 120);
  if (!nameRes.ok) return nameRes;

  const phoneRes = normalizePakistaniPhone(body.phone);
  if (!phoneRes.ok) return phoneRes;

  const emailRes = normalizeOptionalEmail(body.email);
  if (!emailRes.ok) return emailRes;

  const passRes = validatePassword(body.password);
  if (!passRes.ok) return passRes;

  const digits = String(body.cnic_number || "").replace(/\D/g, "");
  if (digits.length !== 13) {
    return { ok: false, message: "CNIC number must contain exactly 13 digits." };
  }
  const normalizedCnic = `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;

  const vehicleType = String(body.vehicle_type || "motorcycle").trim().toLowerCase();
  if (!VEHICLE_TYPES.has(vehicleType)) {
    return { ok: false, message: "Invalid vehicle type." };
  }

  const serviceType = String(body.service_type || "both").trim().toLowerCase();
  if (!RIDER_SERVICE_TYPES.has(serviceType)) {
    return { ok: false, message: "Invalid rider assignment service type." };
  }

  const plateRes = normalizeOptionalString(body.vehicle_plate, "Vehicle plate", 30);
  if (!plateRes.ok) return plateRes;

  let areaId = null;
  if (body.area_id !== undefined && body.area_id !== null && body.area_id !== "") {
    areaId = parsePositiveId(body.area_id, { max: MAX_PG_INT4 });
    if (!areaId) {
      return { ok: false, message: "Invalid Peshawar locality selection." };
    }
  }

  return {
    ok: true,
    data: {
      full_name: nameRes.value,
      phone: phoneRes.phone,
      phoneCandidates: getPhoneLookupCandidates(phoneRes.phone),
      email: emailRes.email,
      password: passRes.value,
      cnic_number: normalizedCnic,
      cnic_last4: digits.slice(-4),
      vehicle_type: vehicleType,
      vehicle_plate: plateRes.value ? plateRes.value.toUpperCase() : null,
      service_type: serviceType,
      areaId,
    },
  };
}

function validateMedicineUpsert(body = {}) {
  const medRes = normalizeRequiredString(body.medicine_name, "Medicine name", 2, 160);
  if (!medRes.ok) return medRes;

  const genericRes = normalizeOptionalString(body.generic_name, "Generic name", 160);
  if (!genericRes.ok) return genericRes;
  const strengthRes = normalizeOptionalString(body.strength, "Strength", 80);
  if (!strengthRes.ok) return strengthRes;
  const formRes = normalizeOptionalString(body.dosage_form, "Dosage form", 60);
  if (!formRes.ok) return formRes;
  const mfgRes = normalizeOptionalString(body.manufacturer, "Manufacturer", 120);
  if (!mfgRes.ok) return mfgRes;

  const price = Number(body.unit_price_pkr);
  if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
    return { ok: false, message: "Unit price (PKR) must be greater than 0." };
  }

  const stock = Number(body.stock_quantity);
  if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) {
    return { ok: false, message: "Stock quantity must be a non-negative integer." };
  }

  return {
    ok: true,
    data: {
      medicine_name: medRes.value,
      generic_name: genericRes.value,
      strength: strengthRes.value,
      dosage_form: formRes.value,
      manufacturer: mfgRes.value,
      unit_price_pkr: Number(price.toFixed(2)),
      stock_quantity: stock,
      requires_prescription: Boolean(body.requires_prescription ?? true),
      is_active: body.is_active === undefined ? true : Boolean(body.is_active),
    },
  };
}

function validatePharmacyOrderInput(body = {}) {
  const pharmacyId = parsePositiveId(body.pharmacy_id);
  if (!pharmacyId) {
    return { ok: false, message: "Valid pharmacy_id is required." };
  }

  let prescriptionId = null;
  if (
    body.prescription_id !== undefined &&
    body.prescription_id !== null &&
    body.prescription_id !== ""
  ) {
    prescriptionId = parsePositiveId(body.prescription_id);
    if (!prescriptionId) {
      return { ok: false, message: "Invalid prescription_id." };
    }
  }

  const mode = String(body.fulfillment_mode || "home_delivery").trim().toLowerCase();
  if (mode !== "home_delivery" && mode !== "pickup") {
    return { ok: false, message: "fulfillment_mode must be 'home_delivery' or 'pickup'." };
  }

  const addrRes = normalizeOptionalString(body.delivery_address, "Delivery address", 500);
  if (!addrRes.ok) return addrRes;
  if (mode === "home_delivery" && (!addrRes.value || addrRes.value.length < 5)) {
    return { ok: false, message: "Delivery address (min 5 chars) is required for home delivery." };
  }

  const paymentMethod = String(body.payment_method || "cash_on_delivery").trim().toLowerCase();
  if (!PAYMENT_METHODS.has(paymentMethod)) {
    return { ok: false, message: "Invalid payment method." };
  }

  const coordsRes = validateCoordinatesPair(body.delivery_latitude, body.delivery_longitude);
  if (!coordsRes.ok) return coordsRes;

  const sharingEnabled = Boolean(body.location_sharing_enabled);
  if (sharingEnabled && (coordsRes.latitude === null || coordsRes.longitude === null)) {
    return {
      ok: false,
      message: "Coordinates are required when location sharing is enabled.",
    };
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
    return { ok: false, message: "Order must contain between 1 and 50 medicine items." };
  }

  const normalizedItems = [];
  const seenIds = new Set();
  for (let i = 0; i < body.items.length; i += 1) {
    const row = body.items[i];
    const listingId = parsePositiveId(row?.medicine_listing_id);
    const quantity = Number(row?.quantity);
    if (!listingId || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return { ok: false, message: `Order item #${i + 1} has an invalid listing or quantity.` };
    }
    if (seenIds.has(listingId)) {
      return { ok: false, message: "Duplicate medicine listing in order items." };
    }
    seenIds.add(listingId);
    normalizedItems.push({ medicine_listing_id: listingId, quantity });
  }

  return {
    ok: true,
    data: {
      pharmacy_id: pharmacyId,
      prescription_id: prescriptionId,
      fulfillment_mode: mode,
      delivery_address: mode === "home_delivery" ? addrRes.value : null,
      delivery_latitude:
        mode === "home_delivery" && sharingEnabled ? coordsRes.latitude : null,
      delivery_longitude:
        mode === "home_delivery" && sharingEnabled ? coordsRes.longitude : null,
      location_sharing_enabled: mode === "home_delivery" && sharingEnabled,
      payment_method: paymentMethod,
      items: normalizedItems,
    },
  };
}

function validateLabTestUpsert(body = {}) {
  const nameRes = normalizeRequiredString(body.test_name, "Test name", 2, 160);
  if (!nameRes.ok) return nameRes;
  const codeRes = normalizeOptionalString(body.test_code, "Test code", 40);
  if (!codeRes.ok) return codeRes;
  const catRes = normalizeOptionalString(body.category, "Category", 80);
  if (!catRes.ok) return catRes;
  const sampleRes = normalizeOptionalString(body.sample_type, "Sample type", 60);
  if (!sampleRes.ok) return sampleRes;
  const prepRes = normalizeOptionalString(body.preparation_notes, "Preparation notes", 1000);
  if (!prepRes.ok) return prepRes;

  let turnaroundHours = null;
  if (
    body.turnaround_hours !== undefined &&
    body.turnaround_hours !== null &&
    body.turnaround_hours !== ""
  ) {
    turnaroundHours = Number(body.turnaround_hours);
    if (!Number.isInteger(turnaroundHours) || turnaroundHours < 1 || turnaroundHours > 720) {
      return { ok: false, message: "Turnaround hours must be between 1 and 720." };
    }
  }

  const price = Number(body.price_pkr);
  if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
    return { ok: false, message: "Test price (PKR) must be greater than 0." };
  }

  return {
    ok: true,
    data: {
      test_name: nameRes.value,
      test_code: codeRes.value,
      category: catRes.value,
      sample_type: sampleRes.value,
      turnaround_hours: turnaroundHours,
      price_pkr: Number(price.toFixed(2)),
      preparation_notes: prepRes.value,
      is_available: Boolean(body.is_available ?? true),
    },
  };
}

function validateLabBookingInput(body = {}) {
  const labId = parsePositiveId(body.laboratory_id);
  if (!labId) {
    return { ok: false, message: "Valid laboratory_id is required." };
  }

  let branchId = null;
  if (body.branch_id !== undefined && body.branch_id !== null && body.branch_id !== "") {
    branchId = parsePositiveId(body.branch_id);
    if (!branchId) return { ok: false, message: "Invalid branch_id." };
  }

  let familyMemberId = null;
  if (
    body.family_member_id !== undefined &&
    body.family_member_id !== null &&
    body.family_member_id !== ""
  ) {
    familyMemberId = parsePositiveId(body.family_member_id);
    if (!familyMemberId) return { ok: false, message: "Invalid family_member_id." };
  }

  let prescriptionId = null;
  if (
    body.prescription_id !== undefined &&
    body.prescription_id !== null &&
    body.prescription_id !== ""
  ) {
    prescriptionId = parsePositiveId(body.prescription_id);
    if (!prescriptionId) return { ok: false, message: "Invalid prescription_id." };
  }

  const mode = String(body.collection_mode || "home_sample_collection").trim().toLowerCase();
  if (mode !== "home_sample_collection" && mode !== "lab_visit") {
    return {
      ok: false,
      message: "collection_mode must be 'home_sample_collection' or 'lab_visit'.",
    };
  }

  const dateRes = validateCalendarDate(body.preferred_date, {
    label: "Preferred booking date",
    required: true,
    allowPast: false,
  });
  if (!dateRes.ok) return dateRes;

  const slotRes = normalizeRequiredString(body.preferred_time_slot, "Preferred time slot", 3, 40);
  if (!slotRes.ok) return slotRes;

  const addrRes = normalizeOptionalString(body.collection_address, "Collection address", 500);
  if (!addrRes.ok) return addrRes;
  if (mode === "home_sample_collection" && (!addrRes.value || addrRes.value.length < 5)) {
    return {
      ok: false,
      message: "Collection address (min 5 chars) is required for home sample collection.",
    };
  }

  const coordsRes = validateCoordinatesPair(
    body.collection_latitude,
    body.collection_longitude
  );
  if (!coordsRes.ok) return coordsRes;

  const sharingEnabled = Boolean(body.location_sharing_enabled);
  if (sharingEnabled && (coordsRes.latitude === null || coordsRes.longitude === null)) {
    return { ok: false, message: "Coordinates are required when location sharing is enabled." };
  }

  if (
    !Array.isArray(body.test_listing_ids) ||
    body.test_listing_ids.length < 1 ||
    body.test_listing_ids.length > 30
  ) {
    return { ok: false, message: "Select between 1 and 30 diagnostic tests." };
  }

  const testIds = [];
  const seen = new Set();
  for (const rawId of body.test_listing_ids) {
    const id = parsePositiveId(rawId);
    if (!id) return { ok: false, message: "Invalid diagnostic test selection." };
    if (!seen.has(id)) {
      seen.add(id);
      testIds.push(id);
    }
  }

  return {
    ok: true,
    data: {
      laboratory_id: labId,
      branch_id: branchId,
      family_member_id: familyMemberId,
      prescription_id: prescriptionId,
      collection_mode: mode,
      preferred_date: dateRes.value,
      preferred_time_slot: slotRes.value,
      collection_address: mode === "home_sample_collection" ? addrRes.value : null,
      collection_latitude:
        mode === "home_sample_collection" && sharingEnabled ? coordsRes.latitude : null,
      collection_longitude:
        mode === "home_sample_collection" && sharingEnabled ? coordsRes.longitude : null,
      location_sharing_enabled: mode === "home_sample_collection" && sharingEnabled,
      test_listing_ids: testIds,
    },
  };
}

function validateLocationPreferenceInput(body = {}) {
  const addrRes = normalizeOptionalString(body.address, "Delivery address", 500);
  if (!addrRes.ok) return addrRes;

  const coordsRes = validateCoordinatesPair(body.latitude, body.longitude);
  if (!coordsRes.ok) return coordsRes;

  const consentGranted = Boolean(body.consent_granted);
  if (consentGranted && (coordsRes.latitude === null || coordsRes.longitude === null)) {
    return {
      ok: false,
      message: "Coordinates must be provided when granting location consent.",
    };
  }
  if (!addrRes.value && !consentGranted) {
    return { ok: false, message: "Provide a delivery address or grant location consent." };
  }

  return {
    ok: true,
    data: {
      address: addrRes.value,
      latitude: consentGranted ? coordsRes.latitude : null,
      longitude: consentGranted ? coordsRes.longitude : null,
      consent_granted: consentGranted,
    },
  };
}

module.exports = {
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
};
