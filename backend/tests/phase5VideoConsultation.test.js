const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const { io: socketIoClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);

const videoService = require("../services/videoService");

const DISPOSABLE_DB = "doctor_markaz_phase5_video_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase5-video";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const host = parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    return null;
  }
  return {
    host,
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim() : undefined,
  };
}

function clearBackendModuleCache() {
  const backendRoot = path.resolve(__dirname, "..");
  const nodeModulesDir = path.join(backendRoot, "node_modules");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot) && !key.startsWith(nodeModulesDir)) {
      delete require.cache[key];
    }
  }
}

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VERCEL = "";
  process.env.VIDEO_CONSULTATION_ENABLED = "true";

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
    clearBackendModuleCache();
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

function pktPartsFromNow(offsetMinutes = 0) {
  const pktMs = Date.now() + 5 * 60 * 60 * 1000 + offsetMinutes * 60 * 1000;
  const d = new Date(pktMs);
  const dateStr = d.toISOString().slice(0, 10);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return {
    dateStr,
    timeStr: `${hh}:${mm}:00`,
  };
}

function addPktDays(days) {
  const pktMs = Date.now() + 5 * 60 * 60 * 1000 + days * 86400000;
  return new Date(pktMs).toISOString().slice(0, 10);
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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

function connectSignaling(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const client = socketIoClient(`${baseUrl}/video-signaling`, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      auth: token !== undefined ? { token } : {},
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error("Signaling connection timeout"));
    }, 5000);

    client.once("connect", () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once("connect_error", (err) => {
      clearTimeout(timer);
      client.close();
      reject(err);
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack) => resolve(ack));
  });
}

function waitForEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event: ${event}`));
    }, timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

// ======================================================
// PART 1: Pure WebRTC Config, STUN/TURN & PKT Unit Tests
// ======================================================

test("isVideoFeatureEnabled defaults to true only in local non-production/non-Vercel runtimes", () => {
  const saved = {
    VIDEO_CONSULTATION_ENABLED: process.env.VIDEO_CONSULTATION_ENABLED,
    NODE_ENV: process.env.NODE_ENV,
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
  };
  try {
    delete process.env.VIDEO_CONSULTATION_ENABLED;
    process.env.NODE_ENV = "development";
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    assert.equal(videoService.isVideoFeatureEnabled(), true);

    process.env.VIDEO_CONSULTATION_ENABLED = "false";
    assert.equal(videoService.isVideoFeatureEnabled(), false);

    delete process.env.VIDEO_CONSULTATION_ENABLED;
    process.env.NODE_ENV = "production";
    assert.equal(videoService.isVideoFeatureEnabled(), false);

    process.env.NODE_ENV = "development";
    process.env.VERCEL = "1";
    assert.equal(videoService.isVideoFeatureEnabled(), false);

    process.env.VIDEO_CONSULTATION_ENABLED = "true";
    assert.equal(videoService.isVideoFeatureEnabled(), true);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("videoService reads STUN/TURN from environment without hardcoding credentials", () => {
  const savedEnv = {
    WEBRTC_STUN_URLS: process.env.WEBRTC_STUN_URLS,
    WEBRTC_TURN_URLS: process.env.WEBRTC_TURN_URLS,
    WEBRTC_TURN_USERNAME: process.env.WEBRTC_TURN_USERNAME,
    WEBRTC_TURN_CREDENTIAL: process.env.WEBRTC_TURN_CREDENTIAL,
    WEBRTC_TURN_SHARED_SECRET: process.env.WEBRTC_TURN_SHARED_SECRET,
    WEBRTC_TURN_TTL_SECONDS: process.env.WEBRTC_TURN_TTL_SECONDS,
    VIDEO_CONSULTATION_ENABLED: process.env.VIDEO_CONSULTATION_ENABLED,
  };

  try {
    process.env.VIDEO_CONSULTATION_ENABLED = "true";
    delete process.env.WEBRTC_STUN_URLS;
    delete process.env.WEBRTC_TURN_URLS;
    delete process.env.WEBRTC_TURN_USERNAME;
    delete process.env.WEBRTC_TURN_CREDENTIAL;
    delete process.env.WEBRTC_TURN_SHARED_SECRET;
    delete process.env.WEBRTC_TURN_TTL_SECONDS;

    // 1. TURN not configured -> safe public STUN fallback
    const publicCfgDefault = videoService.getVideoProviderConfig();
    assert.equal(publicCfgDefault.enabled, true);
    assert.equal(publicCfgDefault.provider, "webrtc_p2p");
    assert.equal(publicCfgDefault.hasTurn, false);
    assert.equal(publicCfgDefault.turnStatus, "not_configured");
    assert.equal(publicCfgDefault.isPrototype, true);
    assert.ok(publicCfgDefault.stunUrls.length >= 1);

    const stunOnlySession = videoService.buildVideoSessionPayload({
      roomName: "dm-vc-1-abc",
      displayName: "Dr. Test",
      userRole: "doctor",
      appointmentId: 1,
    });
    assert.equal(stunOnlySession.hasTurn, false);
    assert.equal(stunOnlySession.turnStatus, "not_configured");
    assert.equal(stunOnlySession.politePeer, false);
    assert.ok(stunOnlySession.iceServers.every((s) => !s.username && !s.credential));

    // 2. TURN configured (static UDP + TCP + TLS) -> included only in authenticated session payload
    process.env.WEBRTC_STUN_URLS = "stun:custom.stun.local:3478";
    process.env.WEBRTC_TURN_URLS =
      "turn:turn.example.pk:3478?transport=udp,turn:turn.example.pk:3478?transport=tcp,turns:turn.example.pk:5349?transport=tcp";
    process.env.WEBRTC_TURN_USERNAME = "static-turn-user";
    process.env.WEBRTC_TURN_CREDENTIAL = "static-turn-cred";

    const publicCfgTurn = videoService.getVideoProviderConfig();
    assert.equal(publicCfgTurn.hasTurn, true);
    assert.equal(publicCfgTurn.turnStatus, "configured_static");
    assert.equal(publicCfgTurn.isPrototype, false);
    assert.equal("iceServers" in publicCfgTurn, false);
    assert.equal(JSON.stringify(publicCfgTurn).includes("static-turn-cred"), false);
    assert.equal(JSON.stringify(publicCfgTurn).includes("turn.example.pk"), false);

    const turnSession = videoService.buildVideoSessionPayload({
      roomName: "dm-vc-1-abc",
      displayName: "Patient Test",
      userRole: "patient",
      appointmentId: 1,
    });
    assert.equal(turnSession.hasTurn, true);
    assert.equal(turnSession.turnStatus, "configured_static");
    assert.equal(turnSession.politePeer, true);
    const turnEntry = turnSession.iceServers.find((s) => s.username === "static-turn-user");
    assert.ok(turnEntry);
    assert.equal(turnEntry.credential, "static-turn-cred");
    assert.deepEqual(turnEntry.urls, [
      "turn:turn.example.pk:3478?transport=udp",
      "turn:turn.example.pk:3478?transport=tcp",
      "turns:turn.example.pk:5349?transport=tcp",
    ]);

    // 2b. TURN URLs mixing bare UDP (no query string) and ?transport=tcp across turn:/turns:
    process.env.WEBRTC_STUN_URLS = "stun:stun.example.pk:80";
    process.env.WEBRTC_TURN_URLS =
      "turn:relay.example.pk:80,turn:relay.example.pk:80?transport=tcp,turn:relay.example.pk:443,turns:relay.example.pk:443?transport=tcp";
    const mixedCfg = videoService.getVideoProviderConfig();
    assert.equal(mixedCfg.hasTurn, true);
    assert.equal(mixedCfg.turnStatus, "configured_static");
    const mixedSession = videoService.buildVideoSessionPayload({
      roomName: "dm-vc-1-abc",
      displayName: "Doctor Test",
      userRole: "doctor",
      appointmentId: 1,
    });
    const mixedTurn = mixedSession.iceServers.find((s) => s.username === "static-turn-user");
    assert.ok(mixedTurn);
    assert.equal(mixedTurn.urls.length, 4);

    // 3. TURN configured with shared secret -> issues ephemeral time-limited HMAC creds without leaking long-term secret
    delete process.env.WEBRTC_TURN_USERNAME;
    delete process.env.WEBRTC_TURN_CREDENTIAL;
    process.env.WEBRTC_TURN_SHARED_SECRET = "long-term-shared-secret-never-sent";
    process.env.WEBRTC_TURN_TTL_SECONDS = "1800";

    const ephPublic = videoService.getVideoProviderConfig();
    assert.equal(ephPublic.hasTurn, true);
    assert.equal(ephPublic.turnStatus, "configured_ephemeral");
    assert.equal(JSON.stringify(ephPublic).includes("long-term-shared-secret-never-sent"), false);

    const ephSession = videoService.buildVideoSessionPayload({
      roomName: "dm-vc-42-xyz",
      displayName: "Patient Ephemeral",
      userRole: "patient",
      appointmentId: 42,
    });
    assert.equal(ephSession.hasTurn, true);
    assert.equal(ephSession.turnStatus, "configured_ephemeral");
    assert.equal(JSON.stringify(ephSession).includes("long-term-shared-secret-never-sent"), false);
    const ephTurnEntry = ephSession.iceServers.find((s) => typeof s.username === "string");
    assert.ok(ephTurnEntry);
    assert.match(ephTurnEntry.username, /^\d+:patient-42$/);
    assert.ok(ephTurnEntry.credential && ephTurnEntry.credential !== "long-term-shared-secret-never-sent");

    // 4. Invalid / partial TURN configuration falls back safely to STUN only
    delete process.env.WEBRTC_TURN_SHARED_SECRET;
    process.env.WEBRTC_TURN_USERNAME = "orphan-user";
    const missingCredCfg = videoService.getIceServersConfig();
    assert.equal(missingCredCfg.hasTurn, false);
    assert.equal(missingCredCfg.turnStatus, "invalid_configuration");
    assert.ok(missingCredCfg.iceServers.every((s) => !s.username && !s.credential));

    process.env.WEBRTC_TURN_CREDENTIAL = "orphan-pass";
    process.env.WEBRTC_TURN_URLS = "turn:user:pass@bad.host,http://invalid,turns:bad.host?transport=udp";
    const malformedUriCfg = videoService.getIceServersConfig();
    assert.equal(malformedUriCfg.hasTurn, false);
    assert.equal(malformedUriCfg.turnStatus, "invalid_configuration");
    assert.equal(malformedUriCfg.iceServers.length, 1); // custom STUN only
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("evaluatePktJoinWindow enforces early window, active grace window, and expiration in PKT", () => {
  const savedEarly = process.env.VIDEO_JOIN_EARLY_MINUTES;
  const savedLate = process.env.VIDEO_JOIN_LATE_MINUTES;
  process.env.VIDEO_JOIN_EARLY_MINUTES = "30";
  process.env.VIDEO_JOIN_LATE_MINUTES = "180";

  try {
    const slotMs = Date.parse("2026-06-15T14:00:00+05:00");

    const tooEarly = videoService.evaluatePktJoinWindow("2026-06-15", "14:00:00", {
      now: new Date(slotMs - 31 * 60000),
    });
    assert.equal(tooEarly.allowed, false);
    assert.equal(tooEarly.code, "TOO_EARLY");

    const rightOnOpen = videoService.evaluatePktJoinWindow("2026-06-15", "14:00:00", {
      now: new Date(slotMs - 29 * 60000),
    });
    assert.equal(rightOnOpen.allowed, true);
    assert.equal(rightOnOpen.code, "OK");

    const expiredScheduled = videoService.evaluatePktJoinWindow("2026-06-15", "14:00:00", {
      now: new Date(slotMs + 185 * 60000),
      videoCallStatus: "scheduled",
    });
    assert.equal(expiredScheduled.allowed, false);
    assert.equal(expiredScheduled.code, "WINDOW_EXPIRED");

    const activeGraceAllowed = videoService.evaluatePktJoinWindow("2026-06-15", "14:00:00", {
      now: new Date(slotMs + 195 * 60000),
      videoCallStatus: "in_progress",
    });
    assert.equal(activeGraceAllowed.allowed, true);
  } finally {
    if (savedEarly === undefined) delete process.env.VIDEO_JOIN_EARLY_MINUTES;
    else process.env.VIDEO_JOIN_EARLY_MINUTES = savedEarly;
    if (savedLate === undefined) delete process.env.VIDEO_JOIN_LATE_MINUTES;
    else process.env.VIDEO_JOIN_LATE_MINUTES = savedLate;
  }
});

// ======================================================
// PART 2: PostgreSQL + REST + Socket.IO Signaling E2E Suite
// ======================================================

test("Phase 5 WebRTC Video Consultation & Signaling Suite on Disposable PostgreSQL", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  if (!baseCfg) {
    t.skip("No localhost PostgreSQL config found in backend/.env");
    return;
  }

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  try {
    await adminClient.connect();
  } catch (err) {
    t.skip(`Local PostgreSQL unavailable (${err.message})`);
    return;
  }

  const savedTurnEnv = {
    WEBRTC_TURN_URLS: process.env.WEBRTC_TURN_URLS,
    WEBRTC_TURN_USERNAME: process.env.WEBRTC_TURN_USERNAME,
    WEBRTC_TURN_CREDENTIAL: process.env.WEBRTC_TURN_CREDENTIAL,
  };

  let testPool;
  let httpServer;
  let ioServer;
  const openSockets = [];

  t.after(async () => {
    for (const [k, v] of Object.entries(savedTurnEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const s of openSockets) {
      try {
        s.close();
      } catch {
        // ignore
      }
    }
    if (ioServer) {
      await new Promise((resolve) => ioServer.close(() => resolve()));
    }
    if (httpServer) {
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (testPool) {
      await testPool.end().catch(() => {});
    }
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [DISPOSABLE_DB]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
    } finally {
      await adminClient.end().catch(() => {});
      clearBackendModuleCache();
    }
  });

  await adminClient.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [DISPOSABLE_DB]
  );
  await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
  await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB });

  await testPool.query(`
    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE,
      phone VARCHAR(50) UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'patient',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE patients (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_of_birth DATE,
      gender VARCHAR(20),
      address TEXT
    );
    CREATE TABLE doctors (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      specialization_id INTEGER REFERENCES specializations(id) ON DELETE SET NULL,
      area_id INTEGER REFERENCES areas(id) ON DELETE SET NULL,
      qualification VARCHAR(255),
      experience INTEGER DEFAULT 0,
      consultation_fee NUMERIC(10,2) DEFAULT 0,
      clinic_name VARCHAR(255),
      address TEXT,
      bio TEXT,
      profile_image TEXT,
      is_verified BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE doctor_availability (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME NOT NULL,
      is_available BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE appointments (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      appointment_date DATE NOT NULL,
      appointment_time TIME NOT NULL,
      status VARCHAR(50) DEFAULT 'pending',
      reason TEXT,
      token_number VARCHAR(50),
      queue_status VARCHAR(50) DEFAULT 'booked',
      check_in_time TIMESTAMP,
      booking_reference VARCHAR(100),
      guest_name VARCHAR(255),
      guest_phone VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE reviews (
      id SERIAL PRIMARY KEY,
      appointment_id INTEGER REFERENCES appointments(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id INTEGER REFERENCES patients(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE doctor_daily_queues (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      queue_date DATE NOT NULL,
      is_clinic_open BOOLEAN DEFAULT FALSE,
      current_serving_token VARCHAR(50),
      current_appointment_id INTEGER,
      started_at TIMESTAMP,
      ended_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (doctor_id, queue_date)
    );
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      migration_name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
      execution_summary JSONB
    );
  `);

  const migrationFiles = [
    "add_video_consultation_columns.sql",
    "add_doctor_verification_workflow.sql",
    "add_notification_system_columns.sql",
    "add_live_availability_queue_controls.sql",
    "add_phase3_payments_and_fee_snapshots.sql",
    "add_phase4_verification_trust_enhancements.sql",
    "add_phase5_webrtc_consultation_lifecycle.sql",
  ];
  for (const mf of migrationFiles) {
    const sql = fs.readFileSync(path.join(__dirname, "..", "migrations", mf), "utf8");
    await testPool.query(sql);
  }
  // Idempotent replay of Phase 5 migration
  await testPool.query(
    fs.readFileSync(
      path.join(__dirname, "..", "migrations", "add_phase5_webrtc_consultation_lifecycle.sql"),
      "utf8"
    )
  );

  // Set TURN env for credential-isolation verification across public vs session routes
  process.env.WEBRTC_TURN_URLS = "turn:turn.test.internal:3478";
  process.env.WEBRTC_TURN_USERNAME = "secret-turn-user";
  process.env.WEBRTC_TURN_CREDENTIAL = "super-secret-turn-credential";

  const app = loadServerAgainstDisposablePool(testPool);
  httpServer = http.createServer(app);
  ioServer = app.attachVideoSignaling(httpServer, {
    jwtSecret: TEST_JWT_SECRET,
    isOriginAllowed: app.isOriginAllowed,
  });

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const addr = httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Seed fixtures
  await testPool.query(`INSERT INTO specializations (name) VALUES ('Cardiology')`);
  await testPool.query(`INSERT INTO areas (name, latitude, longitude) VALUES ('Saddar', 34.0, 71.5)`);

  const adminU = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Admin One', 'admin@test.pk', '03000000010', 'h', 'admin') RETURNING id`
    )
  ).rows[0].id;
  const doc1U = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Dr. Video One', 'doc1@test.pk', '03000000011', 'h', 'doctor') RETURNING id`
    )
  ).rows[0].id;
  const doc2U = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Dr. Other Two', 'doc2@test.pk', '03000000012', 'h', 'doctor') RETURNING id`
    )
  ).rows[0].id;
  const docUnverifU = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Dr. Unverified', 'doc3@test.pk', '03000000013', 'h', 'doctor') RETURNING id`
    )
  ).rows[0].id;
  const pat1U = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Patient One', 'pat1@test.pk', '03000000014', 'h', 'patient') RETURNING id`
    )
  ).rows[0].id;
  const pat2U = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Patient Two', 'pat2@test.pk', '03000000015', 'h', 'patient') RETURNING id`
    )
  ).rows[0].id;

  const pat1Id = (
    await testPool.query(`INSERT INTO patients (user_id) VALUES ($1) RETURNING id`, [pat1U])
  ).rows[0].id;
  const pat2Id = (
    await testPool.query(`INSERT INTO patients (user_id) VALUES ($1) RETURNING id`, [pat2U])
  ).rows[0].id;

  const doc1Id = (
    await testPool.query(
      `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, is_verified, verification_status, supports_video, accepting_appointments)
       VALUES ($1, 1, 1, 'MBBS, FCPS', 8, 2500, TRUE, 'approved', TRUE, TRUE) RETURNING id`,
      [doc1U]
    )
  ).rows[0].id;
  const doc2Id = (
    await testPool.query(
      `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, is_verified, verification_status, supports_video, accepting_appointments)
       VALUES ($1, 1, 1, 'MBBS', 4, 1500, TRUE, 'approved', TRUE, TRUE) RETURNING id`,
      [doc2U]
    )
  ).rows[0].id;
  const docUnverifId = (
    await testPool.query(
      `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, is_verified, verification_status, supports_video, accepting_appointments)
       VALUES ($1, 1, 1, 'MBBS', 2, 1000, FALSE, 'pending', FALSE, TRUE) RETURNING id`,
      [docUnverifU]
    )
  ).rows[0].id;

  const nowPkt = pktPartsFromNow(0);
  const futureDatePkt = addPktDays(2);
  const pastDatePkt = addPktDays(-2);

  async function insertAppt({ patientId, doctorId, date, time, status, mode = "online_video" }) {
    const r = await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, consultation_mode, reason)
       VALUES ($1, $2, $3, $4, $5, $6, 'Phase 5 Test') RETURNING id`,
      [patientId, doctorId, date, time, status, mode]
    );
    return r.rows[0].id;
  }

  const apptConfirmedVideo = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: nowPkt.dateStr,
    time: nowPkt.timeStr,
    status: "confirmed",
  });
  const apptPendingVideo = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: nowPkt.dateStr,
    time: nowPkt.timeStr,
    status: "pending",
  });
  const apptCancelledVideo = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: nowPkt.dateStr,
    time: nowPkt.timeStr,
    status: "cancelled",
  });
  const apptInPerson = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: nowPkt.dateStr,
    time: nowPkt.timeStr,
    status: "confirmed",
    mode: "in_person",
  });
  const apptTooEarlyVideo = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: futureDatePkt,
    time: "12:00:00",
    status: "confirmed",
  });
  const apptExpiredVideo = await insertAppt({
    patientId: pat1Id,
    doctorId: doc1Id,
    date: pastDatePkt,
    time: "09:00:00",
    status: "confirmed",
  });
  const apptUnverifiedDoc = await insertAppt({
    patientId: pat1Id,
    doctorId: docUnverifId,
    date: nowPkt.dateStr,
    time: nowPkt.timeStr,
    status: "confirmed",
  });

  const tokAdmin = jwt.sign({ id: adminU, role: "admin" }, TEST_JWT_SECRET);
  const tokDoc1 = jwt.sign({ id: doc1U, role: "doctor" }, TEST_JWT_SECRET);
  const tokDoc2 = jwt.sign({ id: doc2U, role: "doctor" }, TEST_JWT_SECRET);
  const tokPat1 = jwt.sign({ id: pat1U, role: "patient" }, TEST_JWT_SECRET);
  const tokPat2 = jwt.sign({ id: pat2U, role: "patient" }, TEST_JWT_SECRET);
  assert.ok(pat2Id && doc2Id);

  // 1. Public API & profile routes expose WebRTC metadata cleanly without ever leaking TURN credentials or roomName
  const publicDocs = await apiJson(baseUrl, "/api/doctors");
  assert.equal(publicDocs.status, 200);
  assert.equal(publicDocs.data.video_provider, "webrtc_p2p");
  assert.equal(publicDocs.data.video_has_turn, true);
  assert.ok(String(publicDocs.data.video_notice || "").includes("Native WebRTC P2P"));
  const docsDump = JSON.stringify(publicDocs.data);
  assert.equal(docsDump.includes("secret-turn-user"), false);
  assert.equal(docsDump.includes("super-secret-turn-credential"), false);
  assert.equal(docsDump.includes("turn.test.internal"), false);
  assert.equal(docsDump.includes("iceServers"), false);
  assert.equal(docsDump.includes("dm-vc-"), false);

  const publicDocDetail = await apiJson(baseUrl, `/api/doctors/${doc1Id}`);
  assert.equal(publicDocDetail.status, 200);
  assert.equal(publicDocDetail.data.video_provider, "webrtc_p2p");
  assert.equal(publicDocDetail.data.video_has_turn, true);
  assert.ok(String(publicDocDetail.data.video_notice || "").includes("Native WebRTC P2P"));
  const docDetailDump = JSON.stringify(publicDocDetail.data);
  assert.equal(docDetailDump.includes("secret-turn-user"), false);
  assert.equal(docDetailDump.includes("super-secret-turn-credential"), false);
  assert.equal(docDetailDump.includes("turn.test.internal"), false);

  const docProfileRes = await apiJson(baseUrl, "/api/doctor/profile", { token: tokDoc1 });
  assert.equal(docProfileRes.status, 200);
  assert.equal(docProfileRes.data.profile.video_provider, "webrtc_p2p");
  assert.equal(docProfileRes.data.profile.video_has_turn, true);
  assert.ok(String(docProfileRes.data.profile.video_notice || "").includes("Native WebRTC P2P"));
  const docProfDump = JSON.stringify(docProfileRes.data);
  assert.equal(docProfDump.includes("secret-turn-user"), false);
  assert.equal(docProfDump.includes("super-secret-turn-credential"), false);
  assert.equal(docProfDump.includes("turn.test.internal"), false);

  const myApptsBefore = await apiJson(baseUrl, "/api/appointments/my", { token: tokPat1 });
  assert.equal(myApptsBefore.status, 200);
  const myApptsDump = JSON.stringify(myApptsBefore.data);
  assert.equal(myApptsDump.includes("super-secret-turn-credential"), false);
  assert.equal(myApptsDump.includes("dm-vc-"), false);

  // 2. Authorization & eligibility checks on GET /api/appointments/:id/video-session
  assert.equal((await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`)).status, 401);
  assert.equal((await apiJson(baseUrl, "/api/appointments/abc/video-session", { token: tokPat1 })).status, 400);
  assert.equal((await apiJson(baseUrl, "/api/appointments/999999/video-session", { token: tokPat1 })).status, 404);
  assert.equal((await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`, { token: tokPat2 })).status, 403);
  assert.equal((await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`, { token: tokDoc2 })).status, 403);
  assert.equal((await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`, { token: tokAdmin })).status, 403);

  const pendingRes = await apiJson(baseUrl, `/api/appointments/${apptPendingVideo}/video-session`, { token: tokPat1 });
  assert.equal(pendingRes.status, 403);
  assert.equal(pendingRes.data.code, "APPOINTMENT_PENDING");

  const cancelledRes = await apiJson(baseUrl, `/api/appointments/${apptCancelledVideo}/video-session`, { token: tokPat1 });
  assert.equal(cancelledRes.status, 403);
  assert.equal(cancelledRes.data.code, "APPOINTMENT_CANCELLED");

  const inPersonRes = await apiJson(baseUrl, `/api/appointments/${apptInPerson}/video-session`, { token: tokPat1 });
  assert.equal(inPersonRes.status, 400);
  assert.equal(inPersonRes.data.code, "NOT_VIDEO_APPOINTMENT");

  const tooEarlyRes = await apiJson(baseUrl, `/api/appointments/${apptTooEarlyVideo}/video-session`, { token: tokPat1 });
  assert.equal(tooEarlyRes.status, 403);
  assert.equal(tooEarlyRes.data.code, "TOO_EARLY");

  const expiredRes = await apiJson(baseUrl, `/api/appointments/${apptExpiredVideo}/video-session`, { token: tokPat1 });
  assert.equal(expiredRes.status, 403);
  assert.equal(expiredRes.data.code, "WINDOW_EXPIRED");

  const unverifRes = await apiJson(baseUrl, `/api/appointments/${apptUnverifiedDoc}/video-session`, { token: tokPat1 });
  assert.equal(unverifRes.status, 403);
  assert.equal(unverifRes.data.code, "DOCTOR_NOT_VERIFIED");

  // Concurrent single-room creation for patient1 & doctor1
  const [patSessionRes, docSessionRes] = await Promise.all([
    apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`, { token: tokPat1 }),
    apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video-session`, { token: tokDoc1 }),
  ]);
  assert.equal(patSessionRes.status, 200);
  assert.equal(docSessionRes.status, 200);
  assert.equal(patSessionRes.data.session.provider, "webrtc_p2p");
  assert.equal(patSessionRes.data.session.signalingNamespace, "/video-signaling");
  assert.equal(patSessionRes.data.session.politePeer, true);
  assert.equal(docSessionRes.data.session.politePeer, false);
  assert.ok(patSessionRes.data.session.roomName.startsWith(`dm-vc-${apptConfirmedVideo}-`));
  assert.equal(patSessionRes.data.session.roomName, docSessionRes.data.session.roomName);

  // 3. Patient waiting room entry & doctor notification deduplication
  assert.equal(
    (await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video/waiting`, { method: "POST", token: tokDoc1 })).status,
    403
  );
  assert.equal(
    (await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video/waiting`, { method: "POST", token: tokPat2 })).status,
    403
  );

  const waitRes1 = await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video/waiting`, {
    method: "POST",
    token: tokPat1,
  });
  assert.equal(waitRes1.status, 200);
  assert.equal(waitRes1.data.appointment.consultation_lifecycle, "waiting");
  assert.ok(waitRes1.data.appointment.video_patient_waiting_at);

  const waitRes2 = await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video/waiting`, {
    method: "POST",
    token: tokPat1,
  });
  assert.equal(waitRes2.status, 200);

  const docWaitNotifs = await testPool.query(
    `SELECT type, dedup_key FROM notifications WHERE user_id = $1 AND type = 'video_patient_waiting'`,
    [doc1U]
  );
  assert.equal(docWaitNotifs.rows.length, 1);

  // 4. Socket.IO Signaling Security, Peer Admission, Relay & Duplicate Tab Superseding
  await assert.rejects(() => connectSignaling(baseUrl, undefined));
  await assert.rejects(() => connectSignaling(baseUrl, "not-a-valid-jwt"));
  await assert.rejects(() => connectSignaling(baseUrl, tokAdmin));

  const pat2Sock = await connectSignaling(baseUrl, tokPat2);
  openSockets.push(pat2Sock);
  const pat2JoinAck = await emitWithAck(pat2Sock, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(pat2JoinAck.ok, false);

  const doc2Sock = await connectSignaling(baseUrl, tokDoc2);
  openSockets.push(doc2Sock);
  const doc2JoinAck = await emitWithAck(doc2Sock, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(doc2JoinAck.ok, false);

  const pat1Sock = await connectSignaling(baseUrl, tokPat1);
  openSockets.push(pat1Sock);
  const pendingJoinAck = await emitWithAck(pat1Sock, "consultation:join", {
    appointmentId: apptPendingVideo,
  });
  assert.equal(pendingJoinAck.ok, false);
  assert.equal(pendingJoinAck.code, "APPOINTMENT_PENDING");

  const earlyJoinAck = await emitWithAck(pat1Sock, "consultation:join", {
    appointmentId: apptTooEarlyVideo,
  });
  assert.equal(earlyJoinAck.ok, false);
  assert.equal(earlyJoinAck.code, "TOO_EARLY");

  const pat1JoinAck = await emitWithAck(pat1Sock, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(pat1JoinAck.ok, true);
  assert.equal(pat1JoinAck.role, "patient");
  assert.equal(pat1JoinAck.peerPresent, false);

  // Patient cannot admit via socket
  const badAdmitAck = await emitWithAck(pat1Sock, "consultation:admit", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(badAdmitAck.ok, false);

  // Doctor joins and patient observes peer:joined
  const doc1Sock = await connectSignaling(baseUrl, tokDoc1);
  openSockets.push(doc1Sock);
  const peerJoinedP = waitForEvent(pat1Sock, "peer:joined");
  const doc1JoinAck = await emitWithAck(doc1Sock, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(doc1JoinAck.ok, true);
  assert.equal(doc1JoinAck.role, "doctor");
  assert.equal(doc1JoinAck.peerPresent, true);
  assert.equal(doc1JoinAck.peerRole, "patient");
  const joinedPayload = await peerJoinedP;
  assert.equal(joinedPayload.role, "doctor");

  // 5. Doctor starts / admits via REST -> broadcasts consultation:doctor_ready & deduplicated notification
  assert.equal(
    (await apiJson(baseUrl, `/api/doctor/appointments/${apptConfirmedVideo}/video/start`, { method: "POST", token: tokPat1 })).status,
    403
  );
  const doctorReadyP = waitForEvent(pat1Sock, "consultation:doctor_ready");
  const startRes = await apiJson(baseUrl, `/api/doctor/appointments/${apptConfirmedVideo}/video/start`, {
    method: "POST",
    token: tokDoc1,
  });
  assert.equal(startRes.status, 200);
  assert.equal(startRes.data.already_active, false);
  assert.equal(startRes.data.appointment.consultation_lifecycle, "in_consultation");
  await doctorReadyP;

  const startResAgain = await apiJson(baseUrl, `/api/doctor/appointments/${apptConfirmedVideo}/video/start`, {
    method: "POST",
    token: tokDoc1,
  });
  assert.equal(startResAgain.status, 200);
  assert.equal(startResAgain.data.already_active, true);

  const patStartNotifs = await testPool.query(
    `SELECT id FROM notifications WHERE user_id = $1 AND type = 'video_call_started'`,
    [pat1U]
  );
  assert.equal(patStartNotifs.rows.length, 1);

  // 6. WebRTC SDP/ICE relay security: server overrides spoofed fromRole & drops malformed/oversized signals
  const offerPromise = waitForEvent(pat1Sock, "webrtc:signal");
  doc1Sock.emit("webrtc:signal", {
    appointmentId: apptConfirmedVideo,
    fromRole: "admin", // spoof attempt — server must overwrite with "doctor"
    description: { type: "offer", sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n" },
  });
  const relayedOffer = await offerPromise;
  assert.equal(relayedOffer.fromRole, "doctor");
  assert.equal(relayedOffer.description.type, "offer");

  const icePromise = waitForEvent(doc1Sock, "webrtc:signal");
  pat1Sock.emit("webrtc:signal", {
    appointmentId: apptConfirmedVideo,
    candidate: { candidate: "candidate:0 1 UDP 2122252543 127.0.0.1 54321 typ host", sdpMid: "0", sdpMLineIndex: 0 },
  });
  const relayedIce = await icePromise;
  assert.equal(relayedIce.fromRole, "patient");
  assert.ok(relayedIce.candidate.candidate.includes("typ host"));

  // Connection-state reporting: connection_failed records error & sends notification, in_consultation clears it
  assert.equal(
    (
      await apiJson(baseUrl, `/api/appointments/${apptConfirmedVideo}/video/connection-state`, {
        method: "POST",
        token: tokPat1,
        body: { state: "bad_state" },
      })
    ).status,
    400
  );
  const failStateRes = await apiJson(
    baseUrl,
    `/api/appointments/${apptConfirmedVideo}/video/connection-state`,
    {
      method: "POST",
      token: tokPat1,
      body: { state: "connection_failed", reason: "ICE disconnected behind symmetric NAT" },
    }
  );
  assert.equal(failStateRes.status, 200);
  assert.equal(failStateRes.data.consultation_lifecycle, "connection_failed");

  const recoverStateRes = await apiJson(
    baseUrl,
    `/api/appointments/${apptConfirmedVideo}/video/connection-state`,
    {
      method: "POST",
      token: tokDoc1,
      body: { state: "in_consultation" },
    }
  );
  assert.equal(recoverStateRes.status, 200);
  assert.equal(recoverStateRes.data.consultation_lifecycle, "in_consultation");

  // 7. Duplicate tab join supersedes old patient socket cleanly without ending appointment
  const pat1Tab2 = await connectSignaling(baseUrl, tokPat1);
  openSockets.push(pat1Tab2);
  const supersededP = waitForEvent(pat1Sock, "consultation:superseded");
  const tab2JoinAck = await emitWithAck(pat1Tab2, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(tab2JoinAck.ok, true);
  await supersededP;

  // Disconnect & verify appointment stays confirmed/in_progress (not falsely marked completed)
  const peerLeftP = waitForEvent(doc1Sock, "peer:left");
  pat1Tab2.emit("consultation:leave");
  const leftPayload = await peerLeftP;
  assert.equal(leftPayload.role, "patient");
  const midRow = (
    await testPool.query(`SELECT status, video_call_status FROM appointments WHERE id = $1`, [
      apptConfirmedVideo,
    ])
  ).rows[0];
  assert.equal(midRow.status, "confirmed");

  // Rejoin before end test so patient observes consultation:ended broadcast
  const rejoinAck = await emitWithAck(pat1Tab2, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(rejoinAck.ok, true);

  // 8. End / Complete Consultation & Duplicate-End Prevention
  assert.equal(
    (
      await apiJson(baseUrl, `/api/doctor/appointments/${apptConfirmedVideo}/video/end`, {
        method: "POST",
        token: tokPat1,
        body: { complete: true },
      })
    ).status,
    403
  );
  assert.equal(
    (
      await apiJson(baseUrl, `/api/doctor/appointments/${apptTooEarlyVideo}/video/end`, {
        method: "POST",
        token: tokDoc1,
        body: { complete: true },
      })
    ).status,
    400
  );

  const endedSocketP = waitForEvent(pat1Tab2, "consultation:ended");
  const endRes = await apiJson(baseUrl, `/api/doctor/appointments/${apptConfirmedVideo}/video/end`, {
    method: "POST",
    token: tokDoc1,
    body: { complete: true },
  });
  assert.equal(endRes.status, 200);
  assert.equal(endRes.data.appointment.status, "completed");
  assert.equal(endRes.data.appointment.video_call_status, "ended");
  const endedSocketPayload = await endedSocketP;
  assert.equal(endedSocketPayload.reason, "completed");

  // Duplicate end returns 409
  const duplicateEndRes = await apiJson(
    baseUrl,
    `/api/doctor/appointments/${apptConfirmedVideo}/video/end`,
    {
      method: "POST",
      token: tokDoc1,
      body: { complete: true },
    }
  );
  assert.equal(duplicateEndRes.status, 409);

  // Rejoining ended consultation is rejected
  const postEndSession = await apiJson(
    baseUrl,
    `/api/appointments/${apptConfirmedVideo}/video-session`,
    { token: tokPat1 }
  );
  assert.equal(postEndSession.status, 403);
  assert.equal(postEndSession.data.code, "CONSULTATION_ENDED");

  const postEndJoinAck = await emitWithAck(pat1Tab2, "consultation:join", {
    appointmentId: apptConfirmedVideo,
  });
  assert.equal(postEndJoinAck.ok, false);
  assert.equal(postEndJoinAck.code, "CONSULTATION_ENDED");

  const endedNotifs = await testPool.query(
    `SELECT id FROM notifications WHERE user_id = $1 AND type = 'video_call_ended'`,
    [pat1U]
  );
  assert.equal(endedNotifs.rows.length, 1);

  const failNotifs = await testPool.query(
    `SELECT id FROM notifications WHERE type = 'video_connection_failed'`
  );
  assert.ok(failNotifs.rows.length >= 1);

  // 9. Regression check: PUT /api/doctor/profile must sign refreshed JWT with users.id (not doctors.id)
  assert.notEqual(doc2Id, doc2U);
  const putProfileRes = await apiJson(baseUrl, "/api/doctor/profile", {
    method: "PUT",
    token: tokDoc2,
    body: {
      name: "Dr. Other Two",
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS, FCPS",
      experience: 5,
      consultation_fee: 1800,
      clinic_name: "City Heart Clinic",
      address: "Saddar Road",
      bio: "Updated profile bio.",
      supports_video: true,
    },
  });
  assert.equal(putProfileRes.status, 200);
  assert.ok(putProfileRes.data.token);
  const refreshedClaims = jwt.verify(putProfileRes.data.token, TEST_JWT_SECRET);
  assert.equal(refreshedClaims.id, doc2U);
  assert.equal(putProfileRes.data.profile.video_provider, "webrtc_p2p");
  assert.equal(putProfileRes.data.profile.video_has_turn, true);

  const reloadedProfileRes = await apiJson(baseUrl, "/api/doctor/profile", {
    token: putProfileRes.data.token,
  });
  assert.equal(reloadedProfileRes.status, 200);
  assert.equal(reloadedProfileRes.data.profile.user_id, doc2U);
  assert.equal(reloadedProfileRes.data.profile.id, doc2Id);
  assert.equal(reloadedProfileRes.data.profile.verification_status, "approved");
  assert.equal(reloadedProfileRes.data.profile.supports_video, true);
});
