const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Module = require("node:module");
const path = require("node:path");
const bcrypt = require("bcryptjs");

const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase8-suite1-32chars";
const TEST_PASSWORD_PLAIN = "TestPass#2026";
const TEST_PASSWORD_HASH = bcrypt.hashSync(TEST_PASSWORD_PLAIN, 4);

const {
  validatePharmacyRegistration,
  validateLaboratoryRegistration,
  validateRiderRegistration,
  validateMedicineUpsert,
  validatePharmacyOrderInput,
  validateLabTestUpsert,
  validateLabBookingInput,
  validateLocationPreferenceInput,
  validateCoordinatesPair,
} = require("../utils/marketplaceValidation");
const { parsePositiveId, MAX_PG_INT4 } = require("../middleware/validationMiddleware");
const { signAuthToken } = require("../utils/jwtUtils");

function clearBackendRequireCache() {
  const backendRoot = path.resolve(__dirname, "..");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot)) {
      delete require.cache[key];
    }
  }
}

function createMockPgModule(queryHandler) {
  const mockPool = {
    async query(sql, params = []) {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(String(sql))) {
        return { rows: [], rowCount: 0 };
      }
      return queryHandler(String(sql), params, mockPool);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i.test(String(sql))) {
            return { rows: [], rowCount: 0 };
          }
          return queryHandler(String(sql), params, mockPool);
        },
        release() {},
      };
    },
    async end() {},
  };

  return {
    Pool: function MockPgPool() {
      return mockPool;
    },
    mockPool,
  };
}

function loadIsolatedBackendApp(queryHandler) {
  const envBackup = {
    DISABLE_SERVER_LISTEN: process.env.DISABLE_SERVER_LISTEN,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    VERCEL: process.env.VERCEL,
    APP_ENV: process.env.APP_ENV,
    REQUIRE_REDIS_RATE_LIMIT: process.env.REQUIRE_REDIS_RATE_LIMIT,
    REQUIRE_SHARED_REDIS: process.env.REQUIRE_SHARED_REDIS,
  };

  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.REDIS_URL;
  delete process.env.VERCEL;
  delete process.env.APP_ENV;
  delete process.env.REQUIRE_REDIS_RATE_LIMIT;
  delete process.env.REQUIRE_SHARED_REDIS;

  clearBackendRequireCache();

  const pgMock = createMockPgModule(queryHandler);
  const originalLoad = Module._load;
  Module._load = function mockedLoader(request) {
    if (request === "pg") {
      return { Pool: pgMock.Pool };
    }
    return originalLoad.apply(this, arguments);
  };

  let loaded;
  try {
    const app = require("../app");
    const marketplaceService = require("../services/marketplaceService");
    const authService = require("../services/authService");
    loaded = { app, marketplaceService, authService, mockPool: pgMock.mockPool };
  } finally {
    Module._load = originalLoad;
  }

  return {
    ...loaded,
    restoreEnv() {
      for (const [k, v] of Object.entries(envBackup)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      clearBackendRequireCache();
    },
  };
}

async function startTempServer(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, body, headers } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
}

function makeJwtForUser({ id, role, name, phone, passwordHash = TEST_PASSWORD_HASH, tokenVersion = "1" }) {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  try {
    return signAuthToken({
      id,
      role,
      name,
      phone,
      password: passwordHash,
      token_version: tokenVersion,
    });
  } finally {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
}

/* ============================================================================
   1–6. PURE VALIDATOR & IDENTIFIER UNIT SUITES (ZERO DB / ZERO REDIS)
   ============================================================================ */

test("1. Pharmacy registration & validation rules", async (t) => {
  await t.test("rejects invalid pharmacy registration payloads", () => {
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "A",
        license_number: "DSL-12",
        address: "Hayatabad, Peshawar",
        phone: "03001112233",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "AB",
        address: "Hayatabad, Peshawar",
        phone: "03001112233",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "DSL-100",
        address: "Psh",
        phone: "03001112233",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "DSL-100",
        address: "University Road, Peshawar",
        phone: "12345",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "DSL-100",
        address: "University Road, Peshawar",
        phone: "03001112233",
        password: TEST_PASSWORD_PLAIN,
        delivery_fee_pkr: -10,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "DSL-100",
        address: "University Road, Peshawar",
        phone: "03001112233",
        password: TEST_PASSWORD_PLAIN,
        delivery_fee_pkr: 60000,
      }).ok,
      false
    );
    assert.equal(
      validatePharmacyRegistration({
        pharmacy_name: "Khyber Pharmacy",
        license_number: "DSL-100",
        address: "University Road, Peshawar",
        phone: "03001112233",
        password: "123",
      }).ok,
      false
    );
  });

  await t.test("normalizes valid pharmacy registration (exposes phone/email bug if undefined)", () => {
    const valid = validatePharmacyRegistration({
      pharmacy_name: "  Hayatabad Care Pharmacy ",
      license_number: "dsl-4021-psh",
      address: "Sector J-2 Phase 2 Hayatabad, Peshawar",
      phone: "+92 300 1112233",
      email: "  CARE@Example.COM ",
      password: TEST_PASSWORD_PLAIN,
      delivery_available: true,
      delivery_fee_pkr: 150,
      area_id: 2,
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.data.pharmacy_name, "Hayatabad Care Pharmacy");
    assert.equal(valid.data.license_number, "DSL-4021-PSH");
    assert.equal(valid.data.delivery_fee_pkr, 150);
    assert.equal(valid.data.areaId, 2);
    assert.equal(valid.data.phone, "03001112233");
    assert.equal(valid.data.email, "care@example.com");
  });
});

test("2. Laboratory registration & validation rules", async (t) => {
  await t.test("rejects invalid laboratory registration payloads", () => {
    assert.equal(
      validateLaboratoryRegistration({
        laboratory_name: "L",
        registration_number: "HCC-100",
        address: "Saddar Road, Peshawar",
        phone: "03129998877",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validateLaboratoryRegistration({
        laboratory_name: "City Diagnostics",
        registration_number: "12",
        address: "Saddar Road, Peshawar",
        phone: "03129998877",
        password: TEST_PASSWORD_PLAIN,
      }).ok,
      false
    );
    assert.equal(
      validateLaboratoryRegistration({
        laboratory_name: "City Diagnostics",
        registration_number: "HCC-100",
        address: "Saddar Road, Peshawar",
        phone: "03129998877",
        password: TEST_PASSWORD_PLAIN,
        home_collection_fee_pkr: -1,
      }).ok,
      false
    );
    assert.equal(
      validateLaboratoryRegistration({
        laboratory_name: "City Diagnostics",
        registration_number: "HCC-100",
        address: "Saddar Road, Peshawar",
        phone: "03129998877",
        password: TEST_PASSWORD_PLAIN,
        area_id: "invalid",
      }).ok,
      false
    );
  });

  await t.test("normalizes valid laboratory registration (exposes phone normalization bug if undefined)", () => {
    const valid = validateLaboratoryRegistration({
      laboratory_name: "Peshawar Diagnostics Lab",
      registration_number: "hcc-9981",
      address: "Dabgari Gardens, Peshawar",
      phone: "03129998877",
      password: TEST_PASSWORD_PLAIN,
      home_collection_available: true,
      home_collection_fee_pkr: 250,
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.data.registration_number, "HCC-9981");
    assert.equal(valid.data.home_collection_fee_pkr, 250);
    assert.equal(valid.data.phone, "03129998877");
  });
});

test("3. Medicine price & stock validation", () => {
  const okMed = validateMedicineUpsert({
    medicine_name: "Amoxicillin",
    generic_name: "Amoxicillin Trihydrate",
    strength: "500mg",
    dosage_form: "Capsule",
    unit_price_pkr: 245.5,
    stock_quantity: 40,
    requires_prescription: true,
  });
  assert.equal(okMed.ok, true);
  assert.equal(okMed.data.unit_price_pkr, 245.5);
  assert.equal(okMed.data.stock_quantity, 40);
  assert.equal(okMed.data.requires_prescription, true);

  assert.equal(validateMedicineUpsert({ medicine_name: "X", unit_price_pkr: 10, stock_quantity: 1 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: 0, stock_quantity: 10 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: -50, stock_quantity: 10 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: 1000001, stock_quantity: 10 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: 50, stock_quantity: -1 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: 50, stock_quantity: 2.5 }).ok, false);
  assert.equal(validateMedicineUpsert({ medicine_name: "Panadol", unit_price_pkr: 50, stock_quantity: 1000001 }).ok, false);
});

test("4. Lab test upsert & lab booking validation", () => {
  const okTest = validateLabTestUpsert({
    test_name: "Complete Blood Count",
    test_code: "CBC",
    turnaround_hours: 12,
    price_pkr: 950,
  });
  assert.equal(okTest.ok, true);
  assert.equal(okTest.data.turnaround_hours, 12);
  assert.equal(okTest.data.price_pkr, 950);

  assert.equal(validateLabTestUpsert({ test_name: "CBC", price_pkr: 0 }).ok, false);
  assert.equal(validateLabTestUpsert({ test_name: "CBC", price_pkr: 500, turnaround_hours: 0 }).ok, false);
  assert.equal(validateLabTestUpsert({ test_name: "CBC", price_pkr: 500, turnaround_hours: 721 }).ok, false);
  assert.equal(validateLabTestUpsert({ test_name: "CBC", price_pkr: 500, turnaround_hours: 4.5 }).ok, false);

  const okBooking = validateLabBookingInput({
    laboratory_id: 5,
    branch_id: 2,
    family_member_id: 3,
    prescription_id: 9,
    collection_mode: "home_sample_collection",
    preferred_date: "2099-01-15",
    preferred_time_slot: "09:00 AM - 11:00 AM",
    collection_address: "House 12, University Town, Peshawar",
    collection_latitude: 34.0001,
    collection_longitude: 71.4911,
    location_sharing_enabled: true,
    test_listing_ids: [11, 12, 11],
  });
  assert.equal(okBooking.ok, true);
  assert.deepEqual(okBooking.data.test_listing_ids, [11, 12]);
  assert.equal(okBooking.data.location_sharing_enabled, true);

  // lab_visit clears home collection address & coordinates
  const walkIn = validateLabBookingInput({
    laboratory_id: 5,
    collection_mode: "lab_visit",
    preferred_date: "2099-01-15",
    preferred_time_slot: "10:00 AM - 12:00 PM",
    collection_address: "Should be cleared",
    collection_latitude: 34.0,
    collection_longitude: 71.5,
    location_sharing_enabled: true,
    test_listing_ids: [11],
  });
  assert.equal(walkIn.ok, true);
  assert.equal(walkIn.data.collection_address, null);
  assert.equal(walkIn.data.collection_latitude, null);
  assert.equal(walkIn.data.location_sharing_enabled, false);

  // Reject past date, missing home address, missing coords when sharing enabled, >30 tests
  assert.equal(
    validateLabBookingInput({
      laboratory_id: 5,
      collection_mode: "lab_visit",
      preferred_date: "2020-01-01",
      preferred_time_slot: "09:00 AM",
      test_listing_ids: [11],
    }).ok,
    false
  );
  assert.equal(
    validateLabBookingInput({
      laboratory_id: 5,
      collection_mode: "home_sample_collection",
      preferred_date: "2099-01-15",
      preferred_time_slot: "09:00 AM",
      collection_address: "abc",
      test_listing_ids: [11],
    }).ok,
    false
  );
  assert.equal(
    validateLabBookingInput({
      laboratory_id: 5,
      collection_mode: "home_sample_collection",
      preferred_date: "2099-01-15",
      preferred_time_slot: "09:00 AM",
      collection_address: "Hayatabad Phase 1, Peshawar",
      location_sharing_enabled: true,
      test_listing_ids: [11],
    }).ok,
    false
  );
  assert.equal(
    validateLabBookingInput({
      laboratory_id: 5,
      collection_mode: "lab_visit",
      preferred_date: "2099-01-15",
      preferred_time_slot: "09:00 AM",
      test_listing_ids: Array.from({ length: 31 }, (_, i) => i + 1),
    }).ok,
    false
  );
});

test("5. Rider registration, GPS coordinates & location preference validation", async (t) => {
  await t.test("rejects invalid rider CNIC/vehicle/service inputs and validates GPS/location preference", () => {
    assert.equal(
      validateRiderRegistration({
        full_name: "Tariq Afridi",
        phone: "03017776655",
        password: TEST_PASSWORD_PLAIN,
        cnic_number: "173011234",
      }).ok,
      false
    );
    assert.equal(
      validateRiderRegistration({
        full_name: "Tariq Afridi",
        phone: "03017776655",
        password: TEST_PASSWORD_PLAIN,
        cnic_number: "1730112345671",
        vehicle_type: "helicopter",
      }).ok,
      false
    );
    assert.equal(
      validateRiderRegistration({
        full_name: "Tariq Afridi",
        phone: "03017776655",
        password: TEST_PASSWORD_PLAIN,
        cnic_number: "1730112345671",
        service_type: "freight",
      }).ok,
      false
    );

    assert.deepEqual(validateCoordinatesPair(34.0056123, 71.5453123, { required: true }), {
      ok: true,
      latitude: 34.005612,
      longitude: 71.545312,
    });
    assert.equal(validateCoordinatesPair(null, null, { required: true }).ok, false);
    assert.equal(validateCoordinatesPair(34.0, null).ok, false);
    assert.equal(validateCoordinatesPair(91, 71.5).ok, false);
    assert.equal(validateCoordinatesPair(-91, 71.5).ok, false);
    assert.equal(validateCoordinatesPair(34.0, 181).ok, false);
    assert.equal(validateCoordinatesPair(34.0, -181).ok, false);
    assert.equal(validateCoordinatesPair("abc", 71.5).ok, false);

    assert.equal(
      validateLocationPreferenceInput({ consent_granted: true, address: "Hayatabad" }).ok,
      false
    );
    assert.equal(validateLocationPreferenceInput({ consent_granted: false }).ok, false);
    const okPref = validateLocationPreferenceInput({
      address: "Board Bazar, Peshawar",
      latitude: 34.0022,
      longitude: 71.4664,
      consent_granted: true,
    });
    assert.equal(okPref.ok, true);
    assert.equal(okPref.data.consent_granted, true);
  });

  await t.test("normalizes valid rider registration (exposes phone/email bug if undefined)", () => {
    const okRider = validateRiderRegistration({
      full_name: "Tariq Afridi",
      phone: "03017776655",
      email: "rider@example.com",
      password: TEST_PASSWORD_PLAIN,
      cnic_number: "1730112345671",
      vehicle_type: "motorcycle",
      vehicle_plate: "pes-4421",
      service_type: "both",
      area_id: 1,
    });
    assert.equal(okRider.ok, true);
    assert.equal(okRider.data.cnic_number, "17301-1234567-1");
    assert.equal(okRider.data.cnic_last4, "5671");
    assert.equal(okRider.data.vehicle_plate, "PES-4421");
    assert.equal(okRider.data.phone, "03017776655");
    assert.equal(okRider.data.email, "rider@example.com");
  });
});

test("6. Invalid IDs & parsePositiveId enforcement across helpers & HTTP routes", async () => {
  assert.equal(parsePositiveId(1), 1);
  assert.equal(parsePositiveId("42"), 42);
  assert.equal(parsePositiveId("0"), null);
  assert.equal(parsePositiveId(0), null);
  assert.equal(parsePositiveId(-5), null);
  assert.equal(parsePositiveId("1.5"), null);
  assert.equal(parsePositiveId("abc"), null);
  assert.equal(parsePositiveId("12abc"), null);
  assert.equal(parsePositiveId(String(MAX_PG_INT4 + 1), { max: MAX_PG_INT4 }), null);

  // Verify HTTP parameter validation returns 400 without hitting business logic
  const userFixtures = {
    10: { id: 10, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
    20: { id: 20, role: "pharmacy", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    30: { id: 30, role: "laboratory", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    40: { id: 40, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    50: { id: 50, role: "admin", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
  };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      const u = userFixtures[Number(params[0])];
      return { rows: u ? [u] : [] };
    }
    if (sql.includes("SELECT verification_status FROM public.")) {
      for (const u of Object.values(userFixtures)) {
        if (u.id === Number(params[0])) {
          return { rows: [{ verification_status: u.partnerStatus }] };
        }
      }
      return { rows: [] };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const patientJwt = makeJwtForUser({ id: 10, role: "patient", name: "Pat", phone: "03000000010" });
    const pharmJwt = makeJwtForUser({ id: 20, role: "pharmacy", name: "Ph", phone: "03000000020" });
    const labJwt = makeJwtForUser({ id: 30, role: "laboratory", name: "Lab", phone: "03000000030" });
    const riderJwt = makeJwtForUser({ id: 40, role: "rider", name: "Rid", phone: "03000000040" });
    const adminJwt = makeJwtForUser({ id: 50, role: "admin", name: "Adm", phone: "03000000050" });

    const invalidChecks = [
      { method: "POST", path: "/api/patient/pharmacy-orders/abc/cancel", token: patientJwt },
      { method: "POST", path: "/api/patient/laboratory-bookings/0/cancel", token: patientJwt },
      { method: "PUT", path: "/api/pharmacy/medicines/-1", token: pharmJwt, body: {} },
      { method: "PATCH", path: "/api/pharmacy/orders/not-an-id", token: pharmJwt, body: {} },
      { method: "PUT", path: "/api/laboratory/tests/0", token: labJwt, body: {} },
      { method: "PATCH", path: "/api/laboratory/bookings/99.5", token: labJwt, body: {} },
      { method: "PATCH", path: "/api/rider/assignments/bad/status", token: riderJwt, body: {} },
      { method: "POST", path: "/api/rider/assignments/0/location", token: riderJwt, body: {} },
      { method: "PATCH", path: "/api/admin/marketplace/pharmacies/abc/status", token: adminJwt, body: {} },
      { method: "PATCH", path: "/api/admin/marketplace/complaints/-9", token: adminJwt, body: {} },
    ];

    for (const check of invalidChecks) {
      const res = await apiJson(srv.baseUrl, check.path, check);
      assert.equal(res.status, 400, `${check.method} ${check.path} should return 400`);
      assert.equal(res.data?.success, false);
    }
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

/* ============================================================================
   7–10. PHARMACY & LABORATORY SERVICE BUSINESS LOGIC (MOCKED TX POOL)
   ============================================================================ */

test("7. Forward-only pharmacy order transitions & terminal state guards", async () => {
  const state = {
    orderStatus: "pending",
    fulfillmentMode: "home_delivery",
    assignedRiderId: null,
    stockRestored: false,
  };

  const env = loadIsolatedBackendApp(async (sql) => {
    if (/FROM public\.pharmacies(?:\s+ph)?[\s\S]*ph\.?user_id = \$1|FROM public\.pharmacies WHERE user_id = \$1/i.test(sql)) {
      return {
        rows: [
          {
            id: 7,
            user_id: 20,
            pharmacy_name: "Khyber Pharmacy",
            address: "Saddar, Peshawar",
            latitude: 34.0056,
            longitude: 71.5453,
            verification_status: "approved",
            is_active: true,
          },
        ],
      };
    }
    if (sql.includes("FROM public.pharmacy_orders WHERE id = $1 AND pharmacy_id = $2 FOR UPDATE")) {
      return {
        rows: [
          {
            id: 101,
            order_reference: "RXORD-MOCK101",
            patient_id: 1,
            pharmacy_id: 7,
            status: state.orderStatus,
            fulfillment_mode: state.fulfillmentMode,
            assigned_rider_id: state.assignedRiderId,
            delivery_address: "Hayatabad, Peshawar",
            location_sharing_enabled: false,
            delivery_latitude: null,
            delivery_longitude: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.delivery_assignments")) {
      return { rows: [] };
    }
    if (sql.includes("UPDATE public.pharmacy_orders")) {
      return {
        rows: [{ id: 101, status: state.nextStatusTarget || state.orderStatus }],
      };
    }
    if (sql.includes("UPDATE public.pharmacy_orders SET stock_restored")) {
      state.stockRestored = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  try {
    // Valid forward transitions: pending -> accepted -> preparing -> out_for_delivery -> delivered
    for (const [fromStatus, toStatus] of [
      ["pending", "accepted"],
      ["accepted", "preparing"],
      ["preparing", "out_for_delivery"],
      ["out_for_delivery", "delivered"],
    ]) {
      state.orderStatus = fromStatus;
      state.nextStatusTarget = toStatus;
      const updated = await env.marketplaceService.updatePharmacyOrder({
        userId: 20,
        orderId: 101,
        body: { status: toStatus },
      });
      assert.equal(updated.status, toStatus);
    }

    // Invalid backward transitions rejected with 409
    for (const [fromStatus, badTarget] of [
      ["preparing", "accepted"],
      ["out_for_delivery", "preparing"],
      ["out_for_delivery", "pending"],
    ]) {
      state.orderStatus = fromStatus;
      await assert.rejects(
        env.marketplaceService.updatePharmacyOrder({
          userId: 20,
          orderId: 101,
          body: { status: badTarget },
        }),
        (err) => err.statusCode === 409
      );
    }

    // Terminal statuses reject status modification AND rider reassignment with 409
    for (const termStatus of ["delivered", "cancelled", "rejected"]) {
      state.orderStatus = termStatus;
      await assert.rejects(
        env.marketplaceService.updatePharmacyOrder({
          userId: 20,
          orderId: 101,
          body: { status: "accepted" },
        }),
        (err) => err.statusCode === 409
      );
      await assert.rejects(
        env.marketplaceService.updatePharmacyOrder({
          userId: 20,
          orderId: 101,
          body: { rider_id: 99 },
        }),
        (err) => err.statusCode === 409
      );
    }
  } finally {
    env.restoreEnv();
  }
});

test("8. Forward-only laboratory booking transitions & collector restrictions", async () => {
  const state = {
    bookingStatus: "pending",
    collectionMode: "home_sample_collection",
  };

  const env = loadIsolatedBackendApp(async (sql) => {
    if (/FROM public\.laboratories(?:\s+l)?[\s\S]*l\.?user_id = \$1|FROM public\.laboratories WHERE user_id = \$1/i.test(sql)) {
      return {
        rows: [
          {
            id: 9,
            user_id: 30,
            laboratory_name: "Peshawar Lab",
            address: "Dabgari, Peshawar",
            latitude: 34.0091,
            longitude: 71.5632,
            verification_status: "approved",
            is_active: true,
          },
        ],
      };
    }
    if (sql.includes("FROM public.laboratory_bookings WHERE id = $1 AND laboratory_id = $2 FOR UPDATE")) {
      return {
        rows: [
          {
            id: 202,
            booking_reference: "LABBK-MOCK202",
            patient_id: 1,
            laboratory_id: 9,
            status: state.bookingStatus,
            collection_mode: state.collectionMode,
            assigned_collector_id: null,
            collection_address: "University Town, Peshawar",
            preferred_date: "2099-01-15",
            preferred_time_slot: "09:00 AM - 11:00 AM",
            location_sharing_enabled: false,
            collection_latitude: null,
            collection_longitude: null,
          },
        ],
      };
    }
    if (sql.includes("FROM public.delivery_assignments")) {
      return { rows: [] };
    }
    if (sql.includes("UPDATE public.laboratory_bookings")) {
      return { rows: [{ id: 202, status: state.nextTarget || state.bookingStatus }] };
    }
    return { rows: [], rowCount: 0 };
  });

  try {
    // Valid forward transitions
    for (const [fromStatus, toStatus] of [
      ["pending", "accepted"],
      ["accepted", "sample_collected"],
      ["sample_collected", "processing"],
      ["processing", "report_uploaded"],
      ["report_uploaded", "completed"],
    ]) {
      state.bookingStatus = fromStatus;
      state.nextTarget = toStatus;
      const upd = await env.marketplaceService.updateLaboratoryBooking({
        userId: 30,
        bookingId: 202,
        body: { status: toStatus },
      });
      assert.equal(upd.status, toStatus);
    }

    // Invalid backward transitions rejected with 409
    for (const [fromStatus, badTarget] of [
      ["processing", "accepted"],
      ["report_uploaded", "processing"],
      ["completed", "processing"],
      ["cancelled", "accepted"],
      ["rejected", "accepted"],
    ]) {
      state.bookingStatus = fromStatus;
      await assert.rejects(
        env.marketplaceService.updateLaboratoryBooking({
          userId: 30,
          bookingId: 202,
          body: { status: badTarget },
        }),
        (err) => err.statusCode === 409
      );
    }

    // Walk-in lab_visit rejects collector_assigned & collector_id (400)
    state.bookingStatus = "accepted";
    state.collectionMode = "lab_visit";
    await assert.rejects(
      env.marketplaceService.updateLaboratoryBooking({
        userId: 30,
        bookingId: 202,
        body: { status: "collector_assigned" },
      }),
      (err) => err.statusCode === 400
    );
    await assert.rejects(
      env.marketplaceService.updateLaboratoryBooking({
        userId: 30,
        bookingId: 202,
        body: { collector_id: 14 },
      }),
      (err) => err.statusCode === 400
    );
  } finally {
    env.restoreEnv();
  }
});

test("9 & 10. Prescription-required medicines & pickup-only pharmacy restrictions", async () => {
  const scenario = {
    pharmacyDeliveryAvailable: true,
    meds: [
      {
        id: 1,
        pharmacy_id: 7,
        medicine_name: "Augmentin",
        generic_name: "Co-amoxiclav",
        strength: "625mg",
        unit_price_pkr: 450,
        stock_quantity: 10,
        requires_prescription: true,
        is_active: true,
      },
      {
        id: 2,
        pharmacy_id: 7,
        medicine_name: "Panadol",
        generic_name: "Paracetamol",
        strength: "500mg",
        unit_price_pkr: 40,
        stock_quantity: 50,
        requires_prescription: false,
        is_active: true,
      },
    ],
    rx: { id: 88, patient_id: 1, status: "issued" },
    rxItems: [{ medicine_name: "Co-amoxiclav", strength: "625mg" }],
    orderInDb: {
      id: 303,
      order_reference: "RXORD-PICKUP303",
      patient_id: 1,
      pharmacy_id: 7,
      status: "accepted",
      fulfillment_mode: "pickup",
      assigned_rider_id: null,
      delivery_address: null,
      location_sharing_enabled: false,
      delivery_latitude: null,
      delivery_longitude: null,
    },
  };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (/SELECT id FROM (?:public\.)?patients WHERE user_id/i.test(sql)) {
      return { rows: [{ id: 1 }] };
    }
    if (sql.includes("FROM public.pharmacies") && sql.includes("WHERE id = $1")) {
      return {
        rows: [
          {
            id: 7,
            pharmacy_name: "Peshawar Meds",
            verification_status: "approved",
            is_active: true,
            delivery_available: scenario.pharmacyDeliveryAvailable,
            delivery_fee_pkr: 150,
          },
        ],
      };
    }
    if (/FROM public\.pharmacies(?:\s+ph)?[\s\S]*ph\.?user_id = \$1|FROM public\.pharmacies WHERE user_id = \$1/i.test(sql)) {
      return {
        rows: [
          {
            id: 7,
            user_id: 20,
            pharmacy_name: "Peshawar Meds",
            verification_status: "approved",
            is_active: true,
          },
        ],
      };
    }
    if (sql.includes("FROM public.pharmacy_medicines") && sql.includes("FOR UPDATE")) {
      const requested = new Set((params[0] || []).map(Number));
      return { rows: scenario.meds.filter((m) => requested.has(m.id)) };
    }
    if (sql.includes("FROM public.prescriptions WHERE id = $1")) {
      return { rows: scenario.rx && Number(params[0]) === scenario.rx.id ? [scenario.rx] : [] };
    }
    if (sql.includes("FROM public.prescription_items")) {
      return { rows: scenario.rxItems };
    }
    if (sql.includes("UPDATE public.pharmacy_medicines")) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO public.pharmacy_orders")) {
      return {
        rows: [
          {
            id: 901,
            order_reference: params[0],
            patient_id: params[1],
            pharmacy_id: params[2],
            prescription_id: params[3],
            fulfillment_mode: params[4],
            delivery_fee_pkr: params[10],
            total_pkr: params[11],
            status: "pending",
          },
        ],
      };
    }
    if (sql.includes("INSERT INTO public.pharmacy_order_items")) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM public.pharmacy_orders WHERE id = $1 AND pharmacy_id = $2 FOR UPDATE")) {
      return { rows: [scenario.orderInDb] };
    }
    return { rows: [], rowCount: 0 };
  });

  try {
    // Rx-required medicine without prescription -> 400
    await assert.rejects(
      env.marketplaceService.placePatientPharmacyOrder({
        userId: 10,
        body: {
          pharmacy_id: 7,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: 1, quantity: 1 }],
        },
      }),
      (err) => err.statusCode === 400 && /prescription is required/i.test(err.message)
    );

    // Another patient's prescription -> 404
    scenario.rx = { id: 88, patient_id: 999, status: "issued" };
    await assert.rejects(
      env.marketplaceService.placePatientPharmacyOrder({
        userId: 10,
        body: {
          pharmacy_id: 7,
          prescription_id: 88,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: 1, quantity: 1 }],
        },
      }),
      (err) => err.statusCode === 404
    );

    // Voided prescription -> 409
    scenario.rx = { id: 88, patient_id: 1, status: "voided" };
    await assert.rejects(
      env.marketplaceService.placePatientPharmacyOrder({
        userId: 10,
        body: {
          pharmacy_id: 7,
          prescription_id: 88,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: 1, quantity: 1 }],
        },
      }),
      (err) => err.statusCode === 409
    );

    // Uncovered Rx item -> 400
    scenario.rx = { id: 88, patient_id: 1, status: "issued" };
    scenario.rxItems = [{ medicine_name: "Ciprofloxacin", strength: "500mg" }];
    await assert.rejects(
      env.marketplaceService.placePatientPharmacyOrder({
        userId: 10,
        body: {
          pharmacy_id: 7,
          prescription_id: 88,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: 1, quantity: 1 }],
        },
      }),
      (err) => err.statusCode === 400 && /requires a prescription covering/i.test(err.message)
    );

    // Covered by generic_name -> succeeds with 0 delivery fee on pickup
    scenario.rxItems = [{ medicine_name: "Co-amoxiclav", strength: "625mg" }];
    const rxOrder = await env.marketplaceService.placePatientPharmacyOrder({
      userId: 10,
      body: {
        pharmacy_id: 7,
        prescription_id: 88,
        fulfillment_mode: "pickup",
        items: [{ medicine_listing_id: 1, quantity: 2 }],
      },
    });
    assert.equal(rxOrder.delivery_fee_pkr, 0);
    assert.equal(rxOrder.total_pkr, "900.00");

    // OTC-only without prescription -> succeeds
    const otcOrder = await env.marketplaceService.placePatientPharmacyOrder({
      userId: 10,
      body: {
        pharmacy_id: 7,
        fulfillment_mode: "pickup",
        items: [{ medicine_listing_id: 2, quantity: 2 }],
      },
    });
    assert.equal(otcOrder.total_pkr, "80.00");

    // Pickup-only pharmacy rejects home_delivery -> 400
    scenario.pharmacyDeliveryAvailable = false;
    await assert.rejects(
      env.marketplaceService.placePatientPharmacyOrder({
        userId: 10,
        body: {
          pharmacy_id: 7,
          fulfillment_mode: "home_delivery",
          delivery_address: "Hayatabad Phase 2, Peshawar",
          items: [{ medicine_listing_id: 2, quantity: 1 }],
        },
      }),
      (err) => err.statusCode === 400 && /pickup only/i.test(err.message)
    );

    // Pickup order rejects delivery-only statuses & rider assignment -> 400
    for (const badPayload of [
      { status: "rider_assigned" },
      { status: "out_for_delivery" },
      { rider_id: 12 },
    ]) {
      await assert.rejects(
        env.marketplaceService.updatePharmacyOrder({
          userId: 20,
          orderId: 303,
          body: badPayload,
        }),
        (err) => err.statusCode === 400
      );
    }
  } finally {
    env.restoreEnv();
  }
});

/* ============================================================================
   11–14. RBAC MATRIX, SUSPENDED PARTNERS, COMPLAINTS & REGISTRATION RATE LIMIT
   ============================================================================ */

test("11. Patient, doctor, pharmacy, laboratory, rider & admin role boundaries", async () => {
  const users = {
    1: { id: 1, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
    2: { id: 2, role: "doctor", password_hash: TEST_PASSWORD_HASH, token_version: "1", doctor_verification_status: "approved" },
    3: { id: 3, role: "pharmacy", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    4: { id: 4, role: "laboratory", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    5: { id: 5, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
    6: { id: 6, role: "admin", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
  };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      const u = users[Number(params[0])];
      return { rows: u ? [u] : [] };
    }
    if (sql.includes("SELECT verification_status FROM public.")) {
      const u = users[Number(params[0])];
      return { rows: u?.partnerStatus ? [{ verification_status: u.partnerStatus }] : [] };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const tokens = {
      patient: makeJwtForUser({ id: 1, role: "patient", name: "Pat", phone: "03000000001" }),
      doctor: makeJwtForUser({ id: 2, role: "doctor", name: "Doc", phone: "03000000002" }),
      pharmacy: makeJwtForUser({ id: 3, role: "pharmacy", name: "Ph", phone: "03000000003" }),
      laboratory: makeJwtForUser({ id: 4, role: "laboratory", name: "Lab", phone: "03000000004" }),
      rider: makeJwtForUser({ id: 5, role: "rider", name: "Rid", phone: "03000000005" }),
      admin: makeJwtForUser({ id: 6, role: "admin", name: "Adm", phone: "03000000006" }),
    };

    const protectedRoutes = [
      { method: "GET", path: "/api/patient/pharmacy-orders", ownerRole: "patient" },
      { method: "GET", path: "/api/patient/laboratory-bookings", ownerRole: "patient" },
      { method: "GET", path: "/api/patient/location-preference", ownerRole: "patient" },
      { method: "GET", path: "/api/patient/delivery-tracking", ownerRole: "patient" },
      { method: "GET", path: "/api/pharmacy/dashboard", ownerRole: "pharmacy" },
      { method: "POST", path: "/api/pharmacy/medicines", ownerRole: "pharmacy", body: {} },
      { method: "GET", path: "/api/laboratory/dashboard", ownerRole: "laboratory" },
      { method: "POST", path: "/api/laboratory/branches", ownerRole: "laboratory", body: {} },
      { method: "GET", path: "/api/rider/dashboard", ownerRole: "rider" },
      { method: "GET", path: "/api/admin/marketplace/overview", ownerRole: "admin" },
    ];

    for (const route of protectedRoutes) {
      // Unauthenticated -> 401
      const unauth = await apiJson(srv.baseUrl, route.path, {
        method: route.method,
        body: route.body,
      });
      assert.equal(unauth.status, 401, `Unauth ${route.path} expected 401`);

      // Non-owning roles -> 403
      for (const [role, jwtTok] of Object.entries(tokens)) {
        if (role === route.ownerRole) continue;
        const denied = await apiJson(srv.baseUrl, route.path, {
          method: route.method,
          token: jwtTok,
          body: route.body,
        });
        assert.equal(denied.status, 403, `Role ${role} on ${route.path} expected 403`);
      }
    }
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

test("12. Suspended partner login & active-session rejection", async () => {
  const partnerStatusByRoleAndUser = {
    3: { role: "pharmacy", table: "public.pharmacies", status: "approved", phone: "03001110003" },
    4: { role: "laboratory", table: "public.laboratories", status: "approved", phone: "03001110004" },
    5: { role: "rider", table: "public.delivery_riders", status: "approved", phone: "03001110005" },
  };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      const cfg = partnerStatusByRoleAndUser[Number(params[0])];
      if (!cfg) return { rows: [] };
      return {
        rows: [
          {
            id: Number(params[0]),
            role: cfg.role,
            password_hash: TEST_PASSWORD_HASH,
            token_version: "1",
          },
        ],
      };
    }
    if (sql.includes("FROM users") && sql.includes("WHERE phone = ANY")) {
      const candidates = params[0] || [];
      const found = Object.entries(partnerStatusByRoleAndUser).find(([, cfg]) =>
        candidates.includes(cfg.phone)
      );
      if (!found) return { rows: [] };
      const [id, cfg] = found;
      return {
        rows: [
          {
            id: Number(id),
            name: `Suspended ${cfg.role}`,
            email: null,
            phone: cfg.phone,
            password: TEST_PASSWORD_HASH,
            role: cfg.role,
          },
        ],
      };
    }
    if (sql.includes("SELECT verification_status FROM public.")) {
      const cfg = partnerStatusByRoleAndUser[Number(params[0])];
      return { rows: cfg ? [{ verification_status: cfg.status }] : [] };
    }
    if (/FROM public\.pharmacies(?:\s+ph)?[\s\S]*ph\.?user_id = \$1/i.test(sql)) {
      return { rows: [{ id: 1, user_id: 3, verification_status: partnerStatusByRoleAndUser[3].status, is_active: true }] };
    }
    if (/FROM public\.laboratories(?:\s+l)?[\s\S]*l\.?user_id = \$1/i.test(sql)) {
      return { rows: [{ id: 2, user_id: 4, verification_status: partnerStatusByRoleAndUser[4].status, is_active: true }] };
    }
    if (/FROM public\.delivery_riders(?:\s+r)?[\s\S]*r\.?user_id = \$1/i.test(sql)) {
      return { rows: [{ id: 3, user_id: 5, verification_status: partnerStatusByRoleAndUser[5].status, is_available: true }] };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const preSuspensionTokens = {
      3: makeJwtForUser({ id: 3, role: "pharmacy", name: "Ph", phone: "03001110003" }),
      4: makeJwtForUser({ id: 4, role: "laboratory", name: "Lab", phone: "03001110004" }),
      5: makeJwtForUser({ id: 5, role: "rider", name: "Rid", phone: "03001110005" }),
    };

    // Approved partner can access own dashboard initially
    const initialOk = await apiJson(srv.baseUrl, "/api/pharmacy/dashboard", {
      token: preSuspensionTokens[3],
    });
    assert.equal(initialOk.status, 200);

    // Suspend all 3 partner roles -> both loginUser and pre-issued JWT active session must reject with 403
    for (const [uid, cfg] of Object.entries(partnerStatusByRoleAndUser)) {
      cfg.status = "suspended";

      await assert.rejects(
        env.authService.loginUser({ phone: cfg.phone, password: TEST_PASSWORD_PLAIN }),
        (err) => err.statusCode === 403 && /suspended/i.test(err.message)
      );

      const dashboardPath =
        cfg.role === "pharmacy"
          ? "/api/pharmacy/dashboard"
          : cfg.role === "laboratory"
            ? "/api/laboratory/dashboard"
            : "/api/rider/dashboard";
      const res = await apiJson(srv.baseUrl, dashboardPath, {
        token: preSuspensionTokens[uid],
      });
      assert.equal(res.status, 403, `Suspended ${cfg.role} active session must return 403`);
      assert.match(res.data?.message || "", /suspended/i);
    }
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

test("13. Complaint validation & authorization (IDOR protection)", async () => {
  const users = {
    10: { id: 10, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
    11: { id: 11, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
    40: { id: 40, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
  };
  const patientIdByUser = { 10: 100, 11: 111 };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      const u = users[Number(params[0])];
      return { rows: u ? [u] : [] };
    }
    if (sql.includes("SELECT verification_status FROM public.")) {
      const u = users[Number(params[0])];
      return { rows: u?.partnerStatus ? [{ verification_status: u.partnerStatus }] : [] };
    }
    if (/SELECT id FROM (?:public\.)?patients WHERE user_id/i.test(sql)) {
      const pid = patientIdByUser[Number(params[0])];
      return { rows: pid ? [{ id: pid }] : [] };
    }
    if (/FROM public\.delivery_riders(?:\s+r)?[\s\S]*r\.?user_id = \$1/i.test(sql)) {
      return { rows: [{ id: 888, user_id: 40, verification_status: "approved" }] };
    }
    if (sql.includes("FROM public.pharmacy_orders o")) {
      if (Number(params[0]) === 501) {
        return { rows: [{ id: 501, patient_id: 100, pharmacy_id: 7, assigned_rider_id: 777 }] };
      }
      return { rows: [] };
    }
    if (sql.includes("FROM public.laboratory_bookings b")) {
      if (Number(params[0]) === 601) {
        return { rows: [{ id: 601, patient_id: 100, laboratory_id: 9, assigned_collector_id: 777 }] };
      }
      return { rows: [] };
    }
    if (sql.includes("SELECT name, role FROM public.users WHERE id")) {
      return { rows: [{ name: "Test Actor", role: users[Number(params[0])]?.role || "patient" }] };
    }
    if (sql.includes("INSERT INTO public.marketplace_complaints")) {
      return {
        rows: [
          {
            id: 1,
            reporter_user_id: params[0],
            reporter_role: params[1],
            target_type: params[3],
            target_id: params[4],
            subject: params[5],
            status: "open",
          },
        ],
      };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const patOwner = makeJwtForUser({ id: 10, role: "patient", name: "Pat10", phone: "03000000010" });
    const patOther = makeJwtForUser({ id: 11, role: "patient", name: "Pat11", phone: "03000000011" });
    const riderOther = makeJwtForUser({ id: 40, role: "rider", name: "Rid40", phone: "03000000040" });

    // Unauthenticated complaint -> 401
    const unauth = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      body: { target_type: "order", target_id: 501, subject: "Issue", description: "Details here" },
    });
    assert.equal(unauth.status, 401);

    // Malformed payloads -> 400
    for (const badBody of [
      { target_type: "clinic", subject: "Bad target", description: "Valid desc" },
      { target_type: "order", target_id: -3, subject: "Bad id", description: "Valid desc" },
      { target_type: "order", subject: "Hi", description: "Valid desc" },
      { target_type: "order", subject: "Valid subj", description: "123" },
    ]) {
      const bad = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
        method: "POST",
        token: patOwner,
        body: badBody,
      });
      assert.equal(bad.status, 400);
    }

    // Missing referenced order -> 404
    const missingOrder = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOwner,
      body: {
        target_type: "order",
        target_id: 999,
        subject: "Missing order",
        description: "Attempting complaint against missing order",
      },
    });
    assert.equal(missingOrder.status, 404);

    // Patient B cannot file complaint against Patient A's order or booking -> 403
    const idorOrder = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOther,
      body: {
        target_type: "order",
        target_id: 501,
        subject: "Other user order",
        description: "Should fail IDOR authorization",
      },
    });
    assert.equal(idorOrder.status, 403);

    const idorBooking = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOther,
      body: {
        target_type: "booking",
        target_id: 601,
        subject: "Other user booking",
        description: "Should fail IDOR authorization",
      },
    });
    assert.equal(idorBooking.status, 403);

    // Unassigned rider cannot complain on order/booking -> 403
    const idorRider = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: riderOther,
      body: {
        target_type: "order",
        target_id: 501,
        subject: "Unassigned rider",
        description: "Should fail unassigned rider check",
      },
    });
    assert.equal(idorRider.status, 403);

    // Owning patient succeeds -> 201
    const created = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOwner,
      body: {
        target_type: "order",
        target_id: 501,
        subject: "Delayed dispatch",
        description: "Medicines arrived 2 hours after estimated window.",
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data?.success, true);
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

test("14. Partner registration endpoints enforce authLimiter (429) without Redis", async () => {
  const env = loadIsolatedBackendApp(async () => ({ rows: [], rowCount: 0 }));
  const srv = await startTempServer(env.app);

  try {
    // Send invalid bodies so controller/validation fails fast at 400 until authLimiter trips at 429
    let saw429 = false;
    for (let attempt = 1; attempt <= 25; attempt += 1) {
      const endpoint =
        attempt % 3 === 1
          ? "/api/auth/pharmacy/register"
          : attempt % 3 === 2
            ? "/api/auth/laboratory/register"
            : "/api/auth/rider/register";
      const res = await apiJson(srv.baseUrl, endpoint, {
        method: "POST",
        body: {},
      });
      if (res.status === 429) {
        saw429 = true;
        assert.equal(res.data?.success, false);
        assert.match(res.data?.message || "", /too many attempts/i);
        break;
      }
      assert.equal(res.status, 400);
    }
    assert.equal(saw429, true, "Expected authLimiter to return 429 on repeated partner registrations");
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

test("15. Admin partner verification applies consistent $2::varchar SQL cast across pharmacies, laboratories and riders", async () => {
  const adminUser = {
    id: 1,
    role: "admin",
    password_hash: TEST_PASSWORD_HASH,
    token_version: "1",
  };
  const partnersByTable = {
    "public.pharmacies": { 11: { id: 11, user_id: 21, verification_status: "pending" } },
    "public.laboratories": { 22: { id: 22, user_id: 22, verification_status: "pending" } },
    "public.delivery_riders": { 33: { id: 33, user_id: 23, verification_status: "pending" } },
  };
  const capturedUpdates = [];
  const capturedAudits = [];

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      return Number(params[0]) === 1 ? { rows: [adminUser] } : { rows: [] };
    }
    const lockMatch = sql.match(/SELECT id, user_id, verification_status FROM (public\.\w+) WHERE id = \$1 FOR UPDATE/i);
    if (lockMatch) {
      const rec = partnersByTable[lockMatch[1]]?.[Number(params[0])];
      return { rows: rec ? [{ ...rec }] : [] };
    }
    const updMatch = sql.match(/^UPDATE (public\.\w+)\s+SET verification_status =/i);
    if (updMatch) {
      capturedUpdates.push({ table: updMatch[1], sql, params: [...params] });
      const rec = partnersByTable[updMatch[1]]?.[Number(params[0])];
      if (rec) {
        rec.verification_status = params[1];
      }
      return { rows: [], rowCount: rec ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO public.marketplace_partner_audit_logs")) {
      capturedAudits.push({
        partner_type: params[0],
        partner_id: params[1],
        action: params[4],
        previous_status: params[5],
        new_status: params[6],
        reason: params[7],
      });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const adminJwt = makeJwtForUser({ id: 1, role: "admin", name: "Admin", phone: "03000000001" });

    for (const [category, table, id, auditType] of [
      ["pharmacies", "public.pharmacies", 11, "pharmacy"],
      ["laboratories", "public.laboratories", 22, "laboratory"],
      ["riders", "public.delivery_riders", 33, "rider"],
    ]) {
      const approveRes = await apiJson(
        srv.baseUrl,
        `/api/admin/marketplace/${category}/${id}/status`,
        {
          method: "PATCH",
          token: adminJwt,
          body: { status: "approved", reason: `${auditType} docs verified` },
        }
      );
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.data?.partner?.verification_status, "approved");

      const suspendRes = await apiJson(
        srv.baseUrl,
        `/api/admin/marketplace/${category}/${id}/status`,
        {
          method: "PATCH",
          token: adminJwt,
          body: { status: "suspended", reason: `Temporary ${auditType} hold` },
        }
      );
      assert.equal(suspendRes.status, 200);
      assert.equal(suspendRes.data?.partner?.verification_status, "suspended");

      assert.equal(partnersByTable[table][id].verification_status, "suspended");
    }

    assert.equal(capturedUpdates.length, 6);
    for (const upd of capturedUpdates) {
      assert.match(upd.sql, /SET verification_status = \$2::varchar/i);
      assert.match(
        upd.sql,
        /CASE WHEN \$2::varchar = 'approved' THEN CURRENT_TIMESTAMP ELSE verified_at END/i
      );
      // Guard against introducing any uncast $2 occurrence that would trigger PG 42P08
      const uncastOccurrences = upd.sql.match(/\$2(?!::varchar)/g);
      assert.equal(uncastOccurrences, null, `Found uncast $2 in SQL: ${upd.sql}`);
    }

    assert.equal(capturedAudits.length, 6);
    assert.deepEqual(
      capturedAudits.map((a) => `${a.partner_type}:${a.previous_status}->${a.new_status}`),
      [
        "pharmacy:pending->approved",
        "pharmacy:approved->suspended",
        "laboratory:pending->approved",
        "laboratory:approved->suspended",
        "rider:pending->approved",
        "rider:approved->suspended",
      ]
    );
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});

test("16. Complaint endpoint enforces valid target_id for order/booking while preserving non-order complaints", async () => {
  const users = {
    10: { id: 10, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
    11: { id: 11, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
  };
  const patientIdByUser = { 10: 100, 11: 111 };

  const env = loadIsolatedBackendApp(async (sql, params) => {
    if (sql.includes("FROM public.users u")) {
      const u = users[Number(params[0])];
      return { rows: u ? [u] : [] };
    }
    if (/SELECT id FROM (?:public\.)?patients WHERE user_id/i.test(sql)) {
      const pid = patientIdByUser[Number(params[0])];
      return { rows: pid ? [{ id: pid }] : [] };
    }
    if (sql.includes("FROM public.pharmacy_orders o")) {
      if (Number(params[0]) === 501) {
        return { rows: [{ id: 501, patient_id: 100, pharmacy_id: 7, assigned_rider_id: null }] };
      }
      return { rows: [] };
    }
    if (sql.includes("FROM public.laboratory_bookings b")) {
      if (Number(params[0]) === 601) {
        return { rows: [{ id: 601, patient_id: 100, laboratory_id: 9, assigned_collector_id: null }] };
      }
      return { rows: [] };
    }
    if (sql.includes("FROM public.pharmacies WHERE id")) {
      return Number(params[0]) === 7 ? { rows: [{ id: 7 }] } : { rows: [] };
    }
    if (sql.includes("SELECT name, role FROM public.users WHERE id")) {
      return { rows: [{ name: "Pat10", role: "patient" }] };
    }
    if (sql.includes("INSERT INTO public.marketplace_complaints")) {
      return {
        rows: [
          {
            id: 99,
            reporter_user_id: params[0],
            reporter_role: params[1],
            target_type: params[3],
            target_id: params[4],
            subject: params[5],
            status: "open",
          },
        ],
      };
    }
    return { rows: [], rowCount: 0 };
  });
  const srv = await startTempServer(env.app);

  try {
    const patOwner = makeJwtForUser({ id: 10, role: "patient", name: "Pat10", phone: "03000000010" });
    const patOther = makeJwtForUser({ id: 11, role: "patient", name: "Pat11", phone: "03000000011" });

    // Order & booking complaints require a positive integer target_id -> 400
    for (const targetType of ["order", "booking"]) {
      for (const badId of [undefined, null, "", "   ", 0, -4, 1.5, "abc", true, false, { id: 1 }]) {
        const payload = {
          target_type: targetType,
          subject: "Missing or invalid target ID",
          description: "Valid description explaining the complaint.",
        };
        if (badId !== undefined) {
          payload.target_id = badId;
        }
        const res = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
          method: "POST",
          token: patOwner,
          body: payload,
        });
        assert.equal(
          res.status,
          400,
          `Expected 400 for ${targetType} complaint with target_id=${JSON.stringify(badId)}, got ${res.status}`
        );
      }
    }

    // Legitimate non-order/non-booking complaints without target_id remain allowed -> 201
    for (const targetType of ["pharmacy", "laboratory", "rider"]) {
      const noIdRes = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
        method: "POST",
        token: patOwner,
        body: {
          target_type: targetType,
          subject: `General ${targetType} feedback`,
          description: "Reporting a general marketplace quality issue without entity ID.",
        },
      });
      assert.equal(noIdRes.status, 201, `Expected 201 for ${targetType} without target_id`);
      assert.equal(noIdRes.data?.complaint?.target_id, null);
    }

    // Non-order complaint with a valid target_id checks entity existence (404 when missing, 201 when present)
    const missingPharm = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOwner,
      body: {
        target_type: "pharmacy",
        target_id: 9999,
        subject: "Unknown pharmacy",
        description: "Pharmacy ID does not exist.",
      },
    });
    assert.equal(missingPharm.status, 404);

    // Valid booking & order complaints enforce IDOR (403 for non-owner) and succeed for owner (201)
    const bookingIdor = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOther,
      body: {
        target_type: "booking",
        target_id: 601,
        subject: "Unauthorized booking complaint",
        description: "Should fail ownership verification.",
      },
    });
    assert.equal(bookingIdor.status, 403);

    const validBooking = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOwner,
      body: {
        target_type: "booking",
        target_id: "601",
        subject: "Sample collector delay",
        description: "Collector arrived late for home collection.",
      },
    });
    assert.equal(validBooking.status, 201);
    assert.equal(validBooking.data?.complaint?.target_id, 601);

    const validOrder = await apiJson(srv.baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: patOwner,
      body: {
        target_type: "order",
        target_id: 501,
        subject: "Order item mismatch",
        description: "Received wrong pack size on order.",
      },
    });
    assert.equal(validOrder.status, 201);
    assert.equal(validOrder.data?.complaint?.target_id, 501);
  } finally {
    await srv.close();
    env.restoreEnv();
  }
});
