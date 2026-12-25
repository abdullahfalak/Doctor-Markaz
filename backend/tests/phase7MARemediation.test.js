const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const DISPOSABLE_DB = "doctor_markaz_phase7ma_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7ma-strong-32chars";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const cfg = {
    host: parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1",
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim().replace(/^["']|["']$/g, "") : undefined,
  };
  if (!["127.0.0.1", "localhost", "::1"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function readMigration(filename) {
  return fs.readFileSync(path.join(__dirname, "..", "migrations", filename), "utf8");
}

function clearBackendRequireCache() {
  const backendRoot = path.join(__dirname, "..");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot)) {
      delete require.cache[key];
    }
  }
}

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VIDEO_CONSULTATION_ENABLED = "false";
  delete process.env.VERCEL;
  delete process.env.RENDER;

  clearBackendRequireCache();

  const originalLoad = Module._load;
  Module._load = function (request) {
    if (request === "pg") {
      return {
        Pool: function DisposableTestPool() {
          return disposablePool;
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  try {
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
  return { status: res.status, data };
}

test("Unit: validatePrescriptionInput produces 1-based sortOrder and handles invalid/single/multi items", () => {
  const { validatePrescriptionInput } = require("../utils/validationUtils");

  const single = validatePrescriptionInput({
    diagnosis: "Viral fever",
    items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "TDS", duration: "3 days" }],
  });
  assert.equal(single.ok, true);
  assert.deepEqual(
    single.data.items.map((x) => x.sortOrder),
    [1]
  );

  const multi = validatePrescriptionInput({
    diagnosis: "Acute bronchitis",
    items: [
      { medicine_name: "Drug One", dosage: "500mg", frequency: "BD", duration: "5 days" },
      { medicine_name: "Drug Two", dosage: "100mg", frequency: "OD", duration: "7 days" },
      { medicine_name: "Drug Three", dosage: "5ml", frequency: "TDS", duration: "5 days" },
    ],
  });
  assert.equal(multi.ok, true);
  assert.deepEqual(
    multi.data.items.map((x) => x.sortOrder),
    [1, 2, 3]
  );

  const invalid = validatePrescriptionInput({
    diagnosis: "Empty",
    items: [{ medicine_name: "", dosage: "500mg", frequency: "BD", duration: "5 days" }],
  });
  assert.equal(invalid.ok, false);
});

test("Unit: GET payment history executes BEGIN READ ONLY snapshot without lockPaymentContextByAppointmentId and rolls back on error", async () => {
  const dbModule = require("../config/db");
  const paymentModel = require("../models/paymentModel");
  const paymentService = require("../services/paymentService");

  const txEvents = [];
  let released = false;
  const fakeClient = {
    async query(sql, params) {
      txEvents.push({ sql: String(sql).trim(), params });
      if (String(sql).includes("COUNT(*)::int AS total")) {
        return { rows: [{ total: 2 }] };
      }
      if (String(sql).includes("FROM public.payment_transactions")) {
        return {
          rows: [
            { id: 12, event_type: "paid" },
            { id: 11, event_type: "created" },
          ],
        };
      }
      return { rows: [] };
    },
    release() {
      released = true;
    },
  };

  const origConnect = dbModule.connect;
  const origLock = paymentModel.lockPaymentContextByAppointmentId;
  const origFind = paymentModel.findPaymentContextByAppointmentId;
  const origPoolQuery = dbModule.query;

  let lockCalls = 0;
  let findCalls = 0;
  let defaultPoolQueries = 0;

  dbModule.query = async () => {
    defaultPoolQueries += 1;
    throw new Error("Should not query outside transaction client");
  };
  dbModule.connect = async () => fakeClient;
  paymentModel.lockPaymentContextByAppointmentId = async () => {
    lockCalls += 1;
    return null;
  };
  paymentModel.findPaymentContextByAppointmentId = async (apptId, clientArg) => {
    findCalls += 1;
    assert.equal(apptId, 55);
    assert.equal(clientArg, fakeClient);
    txEvents.push({ sql: "findPaymentContextByAppointmentId" });
    return {
      id: 90,
      appointment_id: 55,
      amount: 1500,
      currency: "PKR",
      payment_method: "cash",
      status: "paid",
      transaction_reference: "REF-55",
      patient_user_id: 201,
      doctor_user_id: 101,
    };
  };

  try {
    const result = await paymentService.getAppointmentTransactionHistory({
      actorUserId: 201,
      actorRole: "patient",
      appointmentId: 55,
      pagination: { limit: 10, offset: 0 },
    });

    assert.equal(lockCalls, 0);
    assert.equal(findCalls, 1);
    assert.equal(defaultPoolQueries, 0);
    assert.equal(released, true);
    assert.equal(txEvents[0].sql, "BEGIN READ ONLY");
    assert.equal(txEvents[txEvents.length - 1].sql, "COMMIT");
    assert.equal(
      txEvents.some((e) => /FOR UPDATE/i.test(e.sql)),
      false
    );
    assert.equal(result.payment.payment_id, 90);
    assert.equal(result.total, 2);
    assert.equal(result.transactions.length, 2);

    // Verify ROLLBACK + release on 403 ownership denial
    txEvents.length = 0;
    released = false;
    await assert.rejects(
      () =>
        paymentService.getAppointmentTransactionHistory({
          actorUserId: 999,
          actorRole: "patient",
          appointmentId: 55,
          pagination: { limit: 10, offset: 0 },
        }),
      /own payment history/i
    );
    assert.equal(released, true);
    assert.equal(txEvents[0].sql, "BEGIN READ ONLY");
    assert.equal(txEvents[txEvents.length - 1].sql, "ROLLBACK");
  } finally {
    dbModule.connect = origConnect;
    dbModule.query = origPoolQuery;
    paymentModel.lockPaymentContextByAppointmentId = origLock;
    paymentModel.findPaymentContextByAppointmentId = origFind;
  }

  // Verify the 4 write paths in paymentService.js still call lockPaymentContextByAppointmentId
  const paymentSvcSource = fs.readFileSync(
    path.join(__dirname, "..", "services", "paymentService.js"),
    "utf8"
  );
  const lockMatches = paymentSvcSource.match(/lockPaymentContextByAppointmentId\(/g) || [];
  assert.equal(lockMatches.length, 4);
  const findMatches = paymentSvcSource.match(/findPaymentContextByAppointmentId\(/g) || [];
  assert.equal(findMatches.length, 1);
});

test("Phase 7M-A Integration on Disposable Local PG: Non-blocking GET payment history + 1-based prescription sort_order", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();
  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
  } finally {
    await adminClient.end();
  }

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 12 });
  let server;

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await testPool.end().catch(() => {});
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  for (const mig of [
    "000_baseline_schema.sql",
    "add_video_consultation_columns.sql",
    "add_notification_system_columns.sql",
    "add_doctor_verification_workflow.sql",
    "add_live_availability_queue_controls.sql",
    "add_phase3_payments_and_fee_snapshots.sql",
    "add_phase4_verification_trust_enhancements.sql",
    "add_phase5_webrtc_consultation_lifecycle.sql",
    "add_phase7_medical_records_prescriptions_family.sql",
    "add_prescription_version_history.sql",
  ]) {
    await testPool.query(readMigration(mig));
  }

  const passwordHash = await bcrypt.hash("StrongPass!123", 6);
  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr. Approved', 'dr1@example.pk', '03003330101', $1, 'doctor'),
      (201, 'Patient Ali', 'p1@example.pk', '03003330201', $1, 'patient')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address)
     VALUES (201, 201, '1991-01-10', 'male', 'Hayatabad, Peshawar')`
  );
  await testPool.query(
    `INSERT INTO doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status,
      pmdc_number, accepting_appointments
    ) VALUES (
      101, 101, 1, 1, 'MBBS', 8, 1500, 'Care Clinic', 'Hayatabad, Peshawar',
      TRUE, 'approved', 'PMDC-73001-P', TRUE
    )`
  );
  await testPool.query(
    `INSERT INTO appointments (
       id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee
     ) VALUES (
       801, 201, 101, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, '10:00:00', 'confirmed', 1500.00
     )`
  );
  await testPool.query(
    `INSERT INTO appointment_payments (id, appointment_id, payment_method, amount, status, transaction_reference)
     VALUES (501, 801, 'cash', 1500.00, 'pending', 'DM-TX-801')`
  );
  await testPool.query(
    `INSERT INTO payment_transactions (
       id, appointment_payment_id, appointment_id, event_type, payment_method,
       previous_status, new_status, amount, actor_user_id, actor_role
     ) VALUES
       (601, 501, 801, 'created', 'cash', NULL, 'pending', 1500.00, 201, 'patient'),
       (602, 501, 801, 'webhook_note', 'cash', 'pending', 'pending', 1500.00, 101, 'doctor')`
  );

  const serverApp = loadServerAgainstDisposablePool(testPool);
  const { signAuthToken } = require("../utils/jwtUtils");
  server = http.createServer(serverApp);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const drToken = signAuthToken({ id: 101, role: "doctor", phone: "03003330101", password: passwordHash });
  const pToken = signAuthToken({ id: 201, role: "patient", phone: "03003330201", password: passwordHash });

  await t.test("1. GET payment history succeeds without blocking while row is exclusively locked by another transaction", async () => {
    const lockerClient = await testPool.connect();
    try {
      await lockerClient.query("BEGIN");
      await lockerClient.query(
        `SELECT ap.id FROM public.appointment_payments ap JOIN public.appointments a ON ap.appointment_id = a.id WHERE ap.appointment_id = 801 FOR UPDATE OF ap, a`
      );

      // Must complete immediately without waiting for lockerClient (would deadlock/hang if GET used FOR UPDATE)
      const histRes = await Promise.race([
        apiJson(baseUrl, "/api/payments/801/history?limit=1&offset=0", { token: pToken }),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("GET payment history blocked on FOR UPDATE lock")), 2500)
        ),
      ]);

      assert.equal(histRes.status, 200);
      assert.equal(Number(histRes.data.payment.payment_id), 501);
      assert.equal(histRes.data.total, 2);
      assert.equal(histRes.data.limit, 1);
      assert.equal(histRes.data.offset, 0);
      assert.equal(histRes.data.has_more, true);
      assert.equal(histRes.data.transactions.length, 1);

      await lockerClient.query("ROLLBACK");
    } finally {
      lockerClient.release();
    }
  });

  await t.test("2. Prescription issue and amendment store 1-based [1,2,3] and [1,2,3,4] in DB and items_json snapshots", async () => {
    const createRes = await apiJson(baseUrl, "/api/doctor/appointments/801/prescription", {
      method: "POST",
      token: drToken,
      body: {
        diagnosis: "Acute Pharyngitis",
        items: [
          { medicine_name: "First Med", dosage: "500mg", frequency: "BD", duration: "5 days" },
          { medicine_name: "Second Med", dosage: "100mg", frequency: "OD", duration: "7 days" },
          { medicine_name: "Third Med", dosage: "5ml", frequency: "TDS", duration: "3 days" },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const rxId = createRes.data.prescription.id;
    assert.deepEqual(
      createRes.data.prescription.items.map((x) => x.sort_order),
      [1, 2, 3]
    );
    assert.deepEqual(
      createRes.data.prescription.items.map((x) => x.medicine_name),
      ["First Med", "Second Med", "Third Med"]
    );

    const dbV1Items = await testPool.query(
      `SELECT sort_order, medicine_name FROM public.prescription_items WHERE prescription_id = $1 AND is_current = TRUE ORDER BY sort_order ASC, id ASC`,
      [rxId]
    );
    assert.deepEqual(
      dbV1Items.rows.map((r) => r.sort_order),
      [1, 2, 3]
    );

    const amendRes = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
      method: "PATCH",
      token: drToken,
      body: {
        amendment_reason: "Added supportive fourth medication",
        items: [
          { medicine_name: "Amend 1", dosage: "500mg", frequency: "BD", duration: "5 days" },
          { medicine_name: "Amend 2", dosage: "100mg", frequency: "OD", duration: "7 days" },
          { medicine_name: "Amend 3", dosage: "5ml", frequency: "TDS", duration: "3 days" },
          { medicine_name: "Amend 4", dosage: "10mg", frequency: "HS", duration: "5 days" },
        ],
      },
    });
    assert.equal(amendRes.status, 200);
    assert.deepEqual(
      amendRes.data.prescription.items.map((x) => x.sort_order),
      [1, 2, 3, 4]
    );

    const versionsRes = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}/versions`, {
      token: drToken,
    });
    assert.equal(versionsRes.status, 200);
    const v1 = versionsRes.data.versions.find((v) => v.version_number === 1);
    const v2 = versionsRes.data.versions.find((v) => v.version_number === 2);
    assert.deepEqual(
      v1.items.map((x) => x.sort_order),
      [1, 2, 3]
    );
    assert.deepEqual(
      v2.items.map((x) => x.sort_order),
      [1, 2, 3, 4]
    );

    // Explicitly passed valid 1-based sortOrder values remain respected by prescriptionModel
    const prescriptionModel = require("../models/prescriptionModel");
    const customAmended = await prescriptionModel.amendWithItems(
      {
        prescriptionId: rxId,
        doctorId: 101,
        clinical: { diagnosis: "Acute Pharyngitis" },
        items: [
          { sortOrder: 2, medicineName: "Custom 2", dosage: "1mg", frequency: "OD", duration: "1d" },
          { sortOrder: 5, medicineName: "Custom 5", dosage: "1mg", frequency: "OD", duration: "1d" },
          { sortOrder: 0, medicineName: "Fallback 3", dosage: "1mg", frequency: "OD", duration: "1d" },
        ],
        status: "amended",
        amendmentReason: "Custom 1-based sortOrder verification",
        actorUserId: 101,
      },
      testPool
    );
    assert.deepEqual(
      customAmended.items.map((r) => r.sort_order),
      [2, 5, 3]
    );
  });
});
