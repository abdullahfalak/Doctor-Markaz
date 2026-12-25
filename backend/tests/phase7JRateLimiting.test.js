const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const DISPOSABLE_DB = "doctor_markaz_phase7j_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7j";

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

function loadAppAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  delete process.env.VERCEL;
  delete process.env.FORCE_CLOUDINARY_PRIVATE;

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
    return require("../app");
  } finally {
    Module._load = originalLoad;
  }
}

async function startIsolatedServer(disposablePool) {
  const app = loadAppAgainstDisposablePool(disposablePool);
  const { signAuthToken } = require("../utils/jwtUtils");
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    app,
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    signAuthToken,
    close: () => new Promise((resolve) => server.close(resolve)),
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

async function sendBatchedRequests(count, batchSize, makeRequest) {
  const results = [];
  for (let offset = 0; offset < count; offset += batchSize) {
    const chunkSize = Math.min(batchSize, count - offset);
    const chunk = await Promise.all(
      Array.from({ length: chunkSize }, (_, i) => makeRequest(offset + i))
    );
    results.push(...chunk);
  }
  return results;
}

test("Unit: isExactPollingGetRequest strictly matches only the 4 polling GET shapes", () => {
  clearBackendRequireCache();
  const { isExactPollingGetRequest } = require("../middleware/rateLimitMiddleware");

  const allowedCases = [
    { method: "GET", baseUrl: "/api", path: "/notifications" },
    { method: "GET", baseUrl: "/api", path: "/notifications/" },
    { method: "get", baseUrl: "/api", path: "/appointments/my" },
    { method: "GET", baseUrl: "/api", path: "/appointments/my/" },
    { method: "GET", baseUrl: "/api", path: "/doctor/queue/today" },
    { method: "GET", baseUrl: "/api", path: "/doctor/queue/today/" },
    { method: "GET", baseUrl: "/api", path: "/appointments/123/video-session" },
    { method: "GET", baseUrl: "/api", path: "/appointments/123/video-session/" },
  ];
  for (const reqShape of allowedCases) {
    assert.equal(isExactPollingGetRequest(reqShape), true, `Expected match: ${JSON.stringify(reqShape)}`);
  }

  const deniedCases = [
    { method: "POST", baseUrl: "/api", path: "/notifications" },
    { method: "PATCH", baseUrl: "/api", path: "/notifications/read-all" },
    { method: "HEAD", baseUrl: "/api", path: "/notifications" },
    { method: "DELETE", baseUrl: "/api", path: "/appointments/my" },
    { method: "POST", baseUrl: "/api", path: "/appointments/my" },
    { method: "GET", baseUrl: "/api", path: "/notifications//"},
    { method: "GET", baseUrl: "/api", path: "/notifications/read-all" },
    { method: "GET", baseUrl: "/api", path: "/notifications/extra" },
    { method: "GET", baseUrl: "/api", path: "/appointments/my/extra" },
    { method: "GET", baseUrl: "/api", path: "/doctor/queue/today/extra" },
    { method: "GET", baseUrl: "/api", path: "/appointments/video-session" },
    { method: "GET", baseUrl: "/api", path: "/appointments/123/video-session/extra" },
    { method: "GET", baseUrl: "/api", path: "/appointments/123/456/video-session" },
    { method: "POST", baseUrl: "/api", path: "/appointments/123/video/waiting" },
    { method: "GET", baseUrl: "/api", path: "/doctors/search" },
    { method: "GET", baseUrl: "/api", path: "/patient/medical-records" },
    { method: "GET", baseUrl: "/api", path: "/patient/prescriptions" },
  ];
  for (const reqShape of deniedCases) {
    assert.equal(isExactPollingGetRequest(reqShape), false, `Expected non-match: ${JSON.stringify(reqShape)}`);
  }
});

test("Phase 7J Design A Rate Limiting Integration Suite (real production limits on isolated stores)", async (t) => {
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

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 20 });

  t.after(async () => {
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
  const rotatedHash = await bcrypt.hash("RotatedPass!456", 6);

  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr. Tariq Approved', 'dr1@example.pk', '03001110101', $1, 'doctor'),
      (104, 'Dr. Suspended', 'dr4@example.pk', '03001110104', $1, 'doctor'),
      (201, 'Patient Ali', 'p1@example.pk', '03001110201', $1, 'patient'),
      (202, 'Patient Zara', 'p2@example.pk', '03001110202', $1, 'patient'),
      (301, 'System Admin', 'admin@example.pk', '03001110301', $1, 'admin')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address) VALUES
      (201, 201, '1992-05-14', 'male', 'Phase 3 Hayatabad, Peshawar'),
      (202, 202, '1996-09-22', 'female', 'Saddar, Peshawar')`
  );
  await testPool.query(
    `INSERT INTO doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status,
      pmdc_number, accepting_appointments, supports_video
    ) VALUES
      (101, 101, 1, 1, 'MBBS, FCPS', 10, 1500, 'Hayatabad Care', 'Phase 4 Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-70101-P', TRUE, TRUE),
      (104, 104, 1, 1, 'MBBS', 4, 1000, 'Suspended Clinic', 'Cantt, Peshawar', TRUE, 'suspended', 'PMDC-70104-P', TRUE, FALSE)`
  );
  await testPool.query(
    `INSERT INTO appointments (
      id, patient_id, doctor_id, appointment_date, appointment_time,
      status, consultation_mode, video_provider, video_room_name
    ) VALUES
      (901, 201, 101, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-phase7j-901'),
      (902, 202, 101, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '1 minute')::date, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '1 minute')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-phase7j-902')`
  );
  await testPool.query(`SELECT setval('users_id_seq', 500)`);
  await testPool.query(`SELECT setval('patients_id_seq', 500)`);
  await testPool.query(`SELECT setval('doctors_id_seq', 500)`);
  await testPool.query(`SELECT setval('appointments_id_seq', 1000)`);

  await t.test("A. All 4 polling GET endpoints expose 450/user limit and do not consume generalLimiter (600/IP)", async () => {
    const srv = await startIsolatedServer(testPool);
    try {
      const p1Token = srv.signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
      const dr1Token = srv.signAuthToken({ id: 101, role: "doctor", phone: "03001110101", password: passwordHash });

      const r1 = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get("ratelimit-limit"), "450");
      assert.equal(r1.headers.get("ratelimit-remaining"), "449");

      const r2 = await apiJson(srv.baseUrl, "/api/appointments/my", { token: p1Token });
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get("ratelimit-limit"), "450");
      assert.equal(r2.headers.get("ratelimit-remaining"), "448");

      const r3 = await apiJson(srv.baseUrl, "/api/appointments/901/video-session", { token: p1Token });
      assert.equal(r3.status, 200);
      assert.equal(r3.headers.get("ratelimit-limit"), "450");
      assert.equal(r3.headers.get("ratelimit-remaining"), "447");

      const r4 = await apiJson(srv.baseUrl, "/api/doctor/queue/today", { token: dr1Token });
      assert.equal(r4.status, 200);
      assert.equal(r4.headers.get("ratelimit-limit"), "450");
      assert.equal(r4.headers.get("ratelimit-remaining"), "449");

      // Polling must NOT consume generalLimiter (limit=600, remaining must still be 599 on first general call)
      const gen = await apiJson(srv.baseUrl, "/api/doctors/search");
      assert.equal(gen.status, 200);
      assert.equal(gen.headers.get("ratelimit-limit"), "600");
      assert.equal(gen.headers.get("ratelimit-remaining"), "599");
    } finally {
      await srv.close();
    }
  });

  await t.test("B. Shared-IP per-user isolation: User A hits 450->429 while User B on same IP continues succeeding", async () => {
    const srv = await startIsolatedServer(testPool);
    try {
      const p1Token = srv.signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
      const p2Token = srv.signAuthToken({ id: 202, role: "patient", phone: "03001110202", password: passwordHash });

      const warmup = await sendBatchedRequests(449, 15, () =>
        apiJson(srv.baseUrl, "/api/notifications", { token: p1Token })
      );
      for (const res of warmup) {
        assert.equal(res.status, 200);
      }

      const hit450 = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(hit450.status, 200);
      assert.equal(hit450.headers.get("ratelimit-limit"), "450");
      assert.equal(hit450.headers.get("ratelimit-remaining"), "0");

      const hit451 = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(hit451.status, 429);
      assert.equal(hit451.headers.get("ratelimit-limit"), "450");
      assert.equal(hit451.headers.get("ratelimit-remaining"), "0");
      assert.equal(hit451.data.success, false);

      // Client-supplied spoofed identity headers/query cannot switch user bucket away from verified req.user.id
      const spoofed = await apiJson(srv.baseUrl, "/api/notifications?userId=202", {
        token: p1Token,
        headers: { "X-User-Id": "202", "X-Forwarded-User": "202" },
      });
      assert.equal(spoofed.status, 429);
      assert.equal(spoofed.headers.get("ratelimit-limit"), "450");

      // Different authenticated user on the exact same IP retains full 450/15m polling allowance
      const p2Notif = await apiJson(srv.baseUrl, "/api/notifications", { token: p2Token });
      assert.equal(p2Notif.status, 200);
      assert.equal(p2Notif.headers.get("ratelimit-limit"), "450");
      assert.equal(p2Notif.headers.get("ratelimit-remaining"), "449");

      const p2Appts = await apiJson(srv.baseUrl, "/api/appointments/my", { token: p2Token });
      assert.equal(p2Appts.status, 200);
      assert.equal(p2Appts.headers.get("ratelimit-limit"), "450");
      assert.equal(p2Appts.headers.get("ratelimit-remaining"), "448");

      const p2Video = await apiJson(srv.baseUrl, "/api/appointments/902/video-session", { token: p2Token });
      assert.equal(p2Video.status, 200);
      assert.equal(p2Video.headers.get("ratelimit-limit"), "450");
      assert.equal(p2Video.headers.get("ratelimit-remaining"), "447");
    } finally {
      await srv.close();
    }
  });

  await t.test("C/D. Pre-auth pollingIpLimiter (2400/IP) blocks unauthenticated, invalid, expired, revoked, suspended, and wrong-role traffic before authenticatedPollingLimiter", async () => {
    const srv = await startIsolatedServer(testPool);
    try {
      const p1Token = srv.signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
      const dr1Token = srv.signAuthToken({ id: 101, role: "doctor", phone: "03001110101", password: passwordHash });
      const suspendedToken = srv.signAuthToken({ id: 104, role: "doctor", phone: "03001110104", password: passwordHash });
      const revokedToken = srv.signAuthToken({ id: 202, role: "patient", phone: "03001110202", password: rotatedHash });
      const expiredToken = jwt.sign(
        { id: 201, name: "Patient Ali", phone: "03001110201", role: "patient" },
        TEST_JWT_SECRET,
        { expiresIn: -10 }
      );

      // 1. Missing JWT -> 401 from authenticateToken, pre-auth pollingIpLimiter (2400)
      const missingJwt = await apiJson(srv.baseUrl, "/api/notifications");
      assert.equal(missingJwt.status, 401);
      assert.equal(missingJwt.headers.get("ratelimit-limit"), "2400");
      assert.equal(missingJwt.headers.get("ratelimit-remaining"), "2399");

      // 2. Malformed JWT -> 403 from authenticateToken, pre-auth pollingIpLimiter (2400)
      const badJwt = await apiJson(srv.baseUrl, "/api/appointments/my", { token: "not.a.valid.jwt" });
      assert.equal(badJwt.status, 403);
      assert.equal(badJwt.headers.get("ratelimit-limit"), "2400");
      assert.equal(badJwt.headers.get("ratelimit-remaining"), "2398");

      // 3. Expired JWT -> 401/403 from authenticateToken, pre-auth pollingIpLimiter (2400)
      const expiredRes = await apiJson(srv.baseUrl, "/api/doctor/queue/today", { token: expiredToken });
      assert.ok([401, 403].includes(expiredRes.status));
      assert.equal(expiredRes.headers.get("ratelimit-limit"), "2400");
      assert.equal(expiredRes.headers.get("ratelimit-remaining"), "2397");

      // 4. Revoked/password-changed JWT (sv mismatch) -> 401 from verifyActiveSession, pre-auth pollingIpLimiter (2400)
      const revokedRes = await apiJson(srv.baseUrl, "/api/appointments/902/video-session", { token: revokedToken });
      assert.equal(revokedRes.status, 401);
      assert.equal(revokedRes.headers.get("ratelimit-limit"), "2400");
      assert.equal(revokedRes.headers.get("ratelimit-remaining"), "2396");

      // 5. Suspended doctor JWT -> 403 from verifyActiveSession, pre-auth pollingIpLimiter (2400)
      const suspendedRes = await apiJson(srv.baseUrl, "/api/doctor/queue/today", { token: suspendedToken });
      assert.equal(suspendedRes.status, 403);
      assert.equal(suspendedRes.headers.get("ratelimit-limit"), "2400");
      assert.equal(suspendedRes.headers.get("ratelimit-remaining"), "2395");

      // 6. Wrong role -> 403 from roleMiddleware BEFORE authenticatedPollingLimiter (450 user bucket untouched)
      const patientOnDoctorQueue = await apiJson(srv.baseUrl, "/api/doctor/queue/today", { token: p1Token });
      assert.equal(patientOnDoctorQueue.status, 403);
      assert.equal(patientOnDoctorQueue.headers.get("ratelimit-limit"), "2400");
      assert.equal(patientOnDoctorQueue.headers.get("ratelimit-remaining"), "2394");

      const doctorOnPatientAppts = await apiJson(srv.baseUrl, "/api/appointments/my", { token: dr1Token });
      assert.equal(doctorOnPatientAppts.status, 403);
      assert.equal(doctorOnPatientAppts.headers.get("ratelimit-limit"), "2400");
      assert.equal(doctorOnPatientAppts.headers.get("ratelimit-remaining"), "2393");

      // Prove wrong-role 403 never decremented user's authenticatedPollingLimiter (first valid call gets remaining=449)
      const p1Valid = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(p1Valid.status, 200);
      assert.equal(p1Valid.headers.get("ratelimit-limit"), "450");
      assert.equal(p1Valid.headers.get("ratelimit-remaining"), "449");

      // Exhaust remaining 2392 requests of pollingIpLimiter (2400 total; 8 consumed above -> 2391 batch + 1 final + 1 over)
      const batch = await sendBatchedRequests(2391, 40, () =>
        apiJson(srv.baseUrl, "/api/notifications")
      );
      for (const r of batch) {
        assert.equal(r.status, 401);
      }

      const ipHit2400 = await apiJson(srv.baseUrl, "/api/notifications");
      assert.equal(ipHit2400.status, 401);
      assert.equal(ipHit2400.headers.get("ratelimit-limit"), "2400");
      assert.equal(ipHit2400.headers.get("ratelimit-remaining"), "0");

      const ipHit2401 = await apiJson(srv.baseUrl, "/api/notifications");
      assert.equal(ipHit2401.status, 429);
      assert.equal(ipHit2401.headers.get("ratelimit-limit"), "2400");
      assert.equal(ipHit2401.headers.get("ratelimit-remaining"), "0");

      // Once pollingIpLimiter reaches 429, even valid JWT requests are rejected pre-auth with 429
      const validJwtWhenIpBlocked = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(validJwtWhenIpBlocked.status, 429);
      assert.equal(validJwtWhenIpBlocked.headers.get("ratelimit-limit"), "2400");
    } finally {
      await srv.close();
    }
  });

  await t.test("E. Non-polling GET routes, mutations, uploads, and near-match paths remain protected by generalLimiter (600/IP)", async () => {
    const srv = await startIsolatedServer(testPool);
    try {
      const p1Token = srv.signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
      const dr1Token = srv.signAuthToken({ id: 101, role: "doctor", phone: "03001110101", password: passwordHash });

      const generalRoutes = [
        { method: "GET", path: "/api/doctors/search" },
        { method: "GET", path: "/api/patient/medical-records", token: p1Token },
        { method: "GET", path: "/api/patient/prescriptions", token: p1Token },
        { method: "POST", path: "/api/appointments", token: p1Token, body: {} },
        { method: "PATCH", path: "/api/notifications/read-all", token: p1Token },
        { method: "POST", path: "/api/doctor/upload-image", token: dr1Token, body: {} },
        { method: "POST", path: "/api/appointments/901/video/waiting", token: p1Token },
        // Near-match / unsupported variants must NOT bypass generalLimiter:
        { method: "GET", path: "/api/notifications/extra", token: p1Token },
        { method: "GET", path: "/api/appointments/901/video-session/extra", token: p1Token },
        { method: "POST", path: "/api/appointments/my", token: p1Token, body: {} },
      ];

      let expectedRemaining = 599;
      for (const reqCfg of generalRoutes) {
        const res = await apiJson(srv.baseUrl, reqCfg.path, reqCfg);
        assert.equal(res.headers.get("ratelimit-limit"), "600", `Expected 600 on ${reqCfg.method} ${reqCfg.path}`);
        assert.equal(
          res.headers.get("ratelimit-remaining"),
          String(expectedRemaining),
          `Expected remaining ${expectedRemaining} on ${reqCfg.method} ${reqCfg.path}`
        );
        expectedRemaining -= 1;
      }

      // Exhaust remaining 590 slots (10 consumed above -> 589 batch + #600 + #601)
      await sendBatchedRequests(589, 30, () => apiJson(srv.baseUrl, "/api/doctors/search"));

      const gen600 = await apiJson(srv.baseUrl, "/api/doctors/search");
      assert.equal(gen600.status, 200);
      assert.equal(gen600.headers.get("ratelimit-limit"), "600");
      assert.equal(gen600.headers.get("ratelimit-remaining"), "0");

      const gen601 = await apiJson(srv.baseUrl, "/api/doctors/search");
      assert.equal(gen601.status, 429);
      assert.equal(gen601.headers.get("ratelimit-limit"), "600");
      assert.equal(gen601.headers.get("ratelimit-remaining"), "0");

      // Even after generalLimiter returns 429 on this IP, polling GETs still work via pollingIpLimiter + authenticatedPollingLimiter
      const pollWhileGeneralBlocked = await apiJson(srv.baseUrl, "/api/notifications", { token: p1Token });
      assert.equal(pollWhileGeneralBlocked.status, 200);
      assert.equal(pollWhileGeneralBlocked.headers.get("ratelimit-limit"), "450");
      assert.equal(pollWhileGeneralBlocked.headers.get("ratelimit-remaining"), "449");
    } finally {
      await srv.close();
    }
  });

  await t.test("F. authLimiter (20/15m) and otpRequestLimiter (5/15m) remain unchanged and enforced", async () => {
    const srv = await startIsolatedServer(testPool);
    try {
      const p1Token = srv.signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
      const pwFirst = await apiJson(srv.baseUrl, "/api/patient/password", {
        method: "PATCH",
        token: p1Token,
        body: { currentPassword: "wrong", newPassword: "Short" },
      });
      assert.equal(pwFirst.headers.get("ratelimit-limit"), "20");
      assert.equal(pwFirst.headers.get("ratelimit-remaining"), "19");

      for (let i = 0; i < 19; i += 1) {
        const res = await apiJson(srv.baseUrl, "/api/auth/login", {
          method: "POST",
          body: { phone: "03001110201", password: "wrong-password" },
        });
        assert.equal(res.status, 401);
      }
      const authBlocked = await apiJson(srv.baseUrl, "/api/auth/login", {
        method: "POST",
        body: { phone: "03001110201", password: "wrong-password" },
      });
      assert.equal(authBlocked.status, 429);
      assert.equal(authBlocked.headers.get("ratelimit-limit"), "20");

      for (let i = 0; i < 5; i += 1) {
        const res = await apiJson(srv.baseUrl, "/api/guest/request-otp", {
          method: "POST",
          body: { phone: `0300999000${i}` },
        });
        assert.notEqual(res.status, 429);
        assert.equal(res.headers.get("ratelimit-limit"), "5");
      }
      const otpBlocked = await apiJson(srv.baseUrl, "/api/guest/request-otp", {
        method: "POST",
        body: { phone: "03009990009" },
      });
      assert.equal(otpBlocked.status, 429);
      assert.equal(otpBlocked.headers.get("ratelimit-limit"), "5");
    } finally {
      await srv.close();
    }
  });
});
