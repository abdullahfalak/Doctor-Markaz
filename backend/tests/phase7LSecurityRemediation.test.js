const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");
const { io: ioClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);

const DISPOSABLE_DB = "doctor_markaz_phase7l_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7l-strong-32chars";

const VALID_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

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
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  delete process.env.VERCEL;
  delete process.env.RENDER;
  delete process.env.FORCE_CLOUDINARY_PRIVATE;
  delete process.env.CLOUDINARY_ALLOW_PRIVATE_PDF;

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

async function apiMultipart(baseUrl, urlPath, { token, fields = {}, fileField = "file", file } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      form.append(k, String(v));
    }
  }
  if (file) {
    const blob = new Blob([file.buffer], { type: file.mimetype || "application/octet-stream" });
    form.append(fileField, blob, file.filename || "upload.bin");
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: "POST",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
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

function connectSocket(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/video-signaling`, {
      auth: token ? { token } : undefined,
      transports: ["websocket"],
      reconnection: false,
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Socket connection timed out"));
    }, 5000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for ${event}`)), 4000);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

test("Phase 7L Pre-Release Security & Remediation Verification Suite", async (t) => {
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

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 15 });
  const localMedicalDir = path.join(__dirname, "..", "private_uploads", "medical_records");
  const localVerifDir = path.join(__dirname, "..", "private_uploads", "verification");

  let server;
  let ioServer;
  const createdStorageFiles = [];

  t.after(async () => {
    if (ioServer) {
      await new Promise((resolve) => ioServer.close(() => resolve()));
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    for (const filePath of createdStorageFiles) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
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
      (101, 'Dr. Approved', 'dr1@example.pk', '03001110101', $1, 'doctor'),
      (102, 'Dr. Pending', 'dr2@example.pk', '03001110102', $1, 'doctor'),
      (103, 'Dr. Rejected', 'dr3@example.pk', '03001110103', $1, 'doctor'),
      (104, 'Dr. Resubmit', 'dr4@example.pk', '03001110104', $1, 'doctor'),
      (105, 'Dr. Suspended', 'dr5@example.pk', '03001110105', $1, 'doctor'),
      (201, 'Patient Ali', 'p1@example.pk', '03001110201', $1, 'patient'),
      (202, 'Patient Sara', 'p2@example.pk', '03001110202', $1, 'patient'),
      (301, 'System Admin', 'admin@example.pk', '03001110301', $1, 'admin')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address) VALUES
      (201, 201, '1990-04-10', 'male', 'Phase 3 Hayatabad, Peshawar'),
      (202, 202, '1995-08-20', 'female', 'Saddar, Peshawar')`
  );
  await testPool.query(
    `INSERT INTO doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status,
      pmdc_number, accepting_appointments, supports_video
    ) VALUES
      (101, 101, 1, 1, 'MBBS, FCPS', 10, 1500, 'Hayatabad Care', 'Phase 4 Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-71001-P', TRUE, TRUE),
      (102, 102, 1, 1, 'MBBS', 4, 1000, 'Pending Clinic', 'University Town, Peshawar', FALSE, 'pending', 'PMDC-71002-P', TRUE, TRUE),
      (103, 103, 1, 1, 'MBBS', 5, 1000, 'Rejected Clinic', 'Saddar, Peshawar', FALSE, 'rejected', 'PMDC-71003-P', TRUE, TRUE),
      (104, 104, 1, 1, 'MBBS', 6, 1000, 'Resubmit Clinic', 'Cantt, Peshawar', FALSE, 'resubmission_required', 'PMDC-71004-P', TRUE, TRUE),
      (105, 105, 1, 1, 'MBBS', 7, 1000, 'Suspended Clinic', 'Ring Road, Peshawar', TRUE, 'suspended', 'PMDC-71005-P', TRUE, TRUE)`
  );
  await testPool.query(
    `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available) VALUES
      (101, 0, '00:00:00', '23:59:00', TRUE),
      (101, 1, '00:00:00', '23:59:00', TRUE),
      (101, 2, '00:00:00', '23:59:00', TRUE),
      (101, 3, '00:00:00', '23:59:00', TRUE),
      (101, 4, '00:00:00', '23:59:00', TRUE),
      (101, 5, '00:00:00', '23:59:00', TRUE),
      (101, 6, '00:00:00', '23:59:00', TRUE)`
  );

  // Appointments: approved video call (#901), pending-doctor video (#902), rejected (#903), resubmit (#904), suspended (#905)
  await testPool.query(
    `INSERT INTO appointments (
      id, patient_id, doctor_id, appointment_date, appointment_time,
      status, consultation_mode, video_provider, video_room_name
    ) VALUES
      (901, 201, 101, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-7l-901'),
      (902, 201, 102, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '1 minute')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-7l-902'),
      (903, 201, 103, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '2 minute')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-7l-903'),
      (904, 201, 104, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '3 minute')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-7l-904'),
      (905, 201, 105, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi') - interval '4 minute')::time(0), 'confirmed', 'online_video', 'webrtc_p2p', 'room-7l-905')`
  );

  // Open clinic queues on doctors 101..105 for callNextPatient checks
  await testPool.query(
    `INSERT INTO doctor_daily_queues (doctor_id, queue_date, is_clinic_open, started_at) VALUES
      (101, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, TRUE, NOW()),
      (102, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, TRUE, NOW()),
      (103, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, TRUE, NOW()),
      (104, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, TRUE, NOW())`
  );

  await testPool.query(`SELECT setval('users_id_seq', 500)`);
  await testPool.query(`SELECT setval('patients_id_seq', 500)`);
  await testPool.query(`SELECT setval('doctors_id_seq', 500)`);
  await testPool.query(`SELECT setval('appointments_id_seq', 1000)`);

  const serverApp = loadServerAgainstDisposablePool(testPool);
  const { signAuthToken } = require("../utils/jwtUtils");

  server = http.createServer(serverApp);
  ioServer = serverApp.attachVideoSignaling(server, {
    jwtSecret: TEST_JWT_SECRET,
    isOriginAllowed: serverApp.isOriginAllowed,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const drApprovedToken = signAuthToken({ id: 101, role: "doctor", phone: "03001110101", password: passwordHash });
  const drPendingToken = signAuthToken({ id: 102, role: "doctor", phone: "03001110102", password: passwordHash });
  const drRejectedToken = signAuthToken({ id: 103, role: "doctor", phone: "03001110103", password: passwordHash });
  const drResubmitToken = signAuthToken({ id: 104, role: "doctor", phone: "03001110104", password: passwordHash });
  const drSuspendedToken = signAuthToken({ id: 105, role: "doctor", phone: "03001110105", password: passwordHash });
  const p1Token = signAuthToken({ id: 201, role: "patient", phone: "03001110201", password: passwordHash });
  const p2Token = signAuthToken({ id: 202, role: "patient", phone: "03001110202", password: passwordHash });
  const adminToken = signAuthToken({ id: 301, role: "admin", phone: "03001110301", password: passwordHash });

  await t.test("1. Private PDF responses set CSP sandbox, sanitize Content-Disposition, enforce auth & fail closed", async () => {
    // Upload genuine PDF with dangerous characters in filename
    const uploadMed = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "lab_report", title: "Lab Report" },
      file: {
        buffer: VALID_PDF_BYTES,
        filename: 'blood"\r\nX-Injected:evil;.pdf',
        mimetype: "application/pdf",
      },
    });
    assert.equal(uploadMed.status, 201);
    const recId = uploadMed.data.record.id;
    const medRow = await testPool.query(`SELECT storage_key FROM medical_records WHERE id = $1`, [recId]);
    createdStorageFiles.push(path.join(localMedicalDir, path.basename(medRow.rows[0].storage_key)));

    // Inject malicious filename directly into DB to prove response-boundary sanitization doesn't rely solely on upload normalization
    await testPool.query(
      `UPDATE medical_records SET original_filename = $1 WHERE id = $2`,
      ['evil"\r\nX-Evil: 1;name.pdf', recId]
    );

    const streamMed = await fetch(`${baseUrl}/api/patient/medical-records/${recId}/file`, {
      headers: { Authorization: `Bearer ${p1Token}` },
    });
    assert.equal(streamMed.status, 200);
    assert.equal(streamMed.headers.get("content-security-policy"), "sandbox");
    assert.equal(streamMed.headers.get("content-type"), "application/pdf");
    assert.equal(streamMed.headers.get("x-content-type-options"), "nosniff");
    const dispMed = streamMed.headers.get("content-disposition") || "";
    assert.ok(!dispMed.includes("\r") && !dispMed.includes("\n"));
    assert.ok(!dispMed.includes('evil"'));

    // Cross-patient unauthorized download rejected
    const crossMed = await fetch(`${baseUrl}/api/patient/medical-records/${recId}/file`, {
      headers: { Authorization: `Bearer ${p2Token}` },
    });
    assert.equal(crossMed.status, 404);

    // Verification PDF upload + response boundary CSP & filename sanitization
    const uploadVerif = await apiMultipart(baseUrl, "/api/doctor/verification/documents", {
      token: drPendingToken,
      fileField: "document",
      fields: { document_type: "pmdc_certificate" },
      file: { buffer: VALID_PDF_BYTES, filename: "pmdc.pdf", mimetype: "application/pdf" },
    });
    assert.equal(uploadVerif.status, 201);
    const docId = uploadVerif.data.document.id;
    const verRow = await testPool.query(`SELECT storage_key FROM doctor_verification_documents WHERE id = $1`, [docId]);
    createdStorageFiles.push(path.join(localVerifDir, path.basename(verRow.rows[0].storage_key)));

    await testPool.query(
      `UPDATE doctor_verification_documents SET original_filename = $1 WHERE id = $2`,
      ['pmdc"\r\nInject: header.pdf', docId]
    );

    const streamVerif = await fetch(`${baseUrl}/api/admin/verification/documents/${docId}/file`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(streamVerif.status, 200);
    assert.equal(streamVerif.headers.get("content-security-policy"), "sandbox");
    assert.equal(streamVerif.headers.get("content-type"), "application/pdf");
    const dispVerif = streamVerif.headers.get("content-disposition") || "";
    assert.ok(!dispVerif.includes("\r") && !dispVerif.includes("\n"));
    assert.ok(!dispVerif.includes('pmdc"'));

    // Spoofed PNG pretending to be PDF is rejected 415
    const spoofed = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "other", title: "Fake PDF" },
      file: { buffer: VALID_PNG_BYTES, filename: "fake.pdf", mimetype: "application/pdf" },
    });
    assert.equal(spoofed.status, 415);

    // Production fail-closed for private PDF without CLOUDINARY_ALLOW_PRIVATE_PDF (HTTP + service)
    const { storePrivateDocumentFile, validateUploadedVerificationFile } = require("../services/privateStorage");
    const validatedPdf = validateUploadedVerificationFile({
      buffer: VALID_PDF_BYTES,
      originalname: "prod.pdf",
      mimetype: "application/pdf",
      size: VALID_PDF_BYTES.length,
    });
    assert.equal(validatedPdf.ok, true);
    await assert.rejects(
      () =>
        storePrivateDocumentFile({
          file: { buffer: VALID_PDF_BYTES, size: VALID_PDF_BYTES.length },
          validatedFile: validatedPdf,
          ownerId: 201,
          bucket: "medical_record",
          isProduction: true,
          hasCloudinary: true,
          cloudinary: { uploader: {} },
        }),
      (err) => err.statusCode === 503 && /Private PDF uploads are disabled in production/i.test(err.message)
    );

    process.env.FORCE_CLOUDINARY_PRIVATE = "true";
    try {
      const failClosedRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
        token: p1Token,
        fields: { record_type: "other", title: "Prod PDF" },
        file: { buffer: VALID_PDF_BYTES, filename: "prod.pdf", mimetype: "application/pdf" },
      });
      assert.equal(failClosedRes.status, 503);
    } finally {
      delete process.env.FORCE_CLOUDINARY_PRIVATE;
    }
  });

  await t.test("2. PMDC verification guards enforce approved status on reportVideoConnectionState and callNextPatient", async () => {
    for (const [apptId, tok, label] of [
      [902, drPendingToken, "pending"],
      [903, drRejectedToken, "rejected"],
      [904, drResubmitToken, "resubmission_required"],
      [905, drSuspendedToken, "suspended"],
    ]) {
      const vidRes = await apiJson(baseUrl, `/api/appointments/${apptId}/video/connection-state`, {
        method: "POST",
        token: tok,
        body: { state: "connecting" },
      });
      assert.equal(vidRes.status, 403, `Expected 403 for ${label} doctor on video connection-state`);

      const qRes = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
        method: "PATCH",
        token: tok,
      });
      assert.equal(qRes.status, 403, `Expected 403 for ${label} doctor on call-next`);
    }

    // Approved doctor succeeds cleanly
    const approvedVid = await apiJson(baseUrl, "/api/appointments/901/video/connection-state", {
      method: "POST",
      token: drApprovedToken,
      body: { state: "connecting" },
    });
    assert.equal(approvedVid.status, 200);

    const approvedQueue = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
      method: "PATCH",
      token: drApprovedToken,
    });
    assert.equal(approvedQueue.status, 200);

    // Non-owning patient cannot update appointment 901 video state
    const wrongPat = await apiJson(baseUrl, "/api/appointments/901/video/connection-state", {
      method: "POST",
      token: p2Token,
      body: { state: "connecting" },
    });
    assert.equal(wrongPat.status, 403);
  });

  await t.test("3. Socket.IO signaling enforces auth, membership, rate limits, buffer cap, and reconnect cleanup", async () => {
    // Unauthorized socket rejected
    await assert.rejects(() => connectSocket(baseUrl, null));
    await assert.rejects(() => connectSocket(baseUrl, "invalid.jwt.token"));

    const p1Sock = await connectSocket(baseUrl, p1Token);
    const drSock = await connectSocket(baseUrl, drApprovedToken);
    const p2Sock = await connectSocket(baseUrl, p2Token);

    try {
      // Invalid appointment membership rejected
      const badJoin = await emitWithAck(p2Sock, "consultation:join", { appointmentId: 901 });
      assert.equal(badJoin.ok, false);

      // Normal join + offer + reconnect cleanup works
      const jPat = await emitWithAck(p1Sock, "consultation:join", { appointmentId: 901 });
      assert.equal(jPat.ok, true);
      const jDoc = await emitWithAck(drSock, "consultation:join", { appointmentId: 901 });
      assert.equal(jDoc.ok, true);
      assert.equal(jDoc.peerPresent, true);

      const receivedOffer = new Promise((resolve) => {
        p1Sock.once("webrtc:signal", resolve);
      });
      drSock.emit("webrtc:signal", {
        appointmentId: 901,
        description: { type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n" },
      });
      const relayed = await receivedOffer;
      assert.equal(relayed.fromRole, "doctor");
      assert.equal(relayed.description.type, "offer");

      // Oversized webrtc:signal (>64 KB) emits controlled error and does not relay
      let p1GotOversized = false;
      p1Sock.once("webrtc:signal", () => {
        p1GotOversized = true;
      });
      const oversizedErrPromise = new Promise((resolve) => {
        drSock.once("webrtc:error", resolve);
      });
      drSock.emit("webrtc:signal", {
        appointmentId: 901,
        description: { type: "offer", sdp: "x".repeat(70 * 1024) },
      });
      const oversizedErr = await oversizedErrPromise;
      assert.equal(oversizedErr.code, "PAYLOAD_TOO_LARGE");
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(p1GotOversized, false);

      // Engine.IO >128 KB maxHttpBufferSize drops socket cleanly without crashing server
      const bufSock = await connectSocket(baseUrl, drApprovedToken);
      const bufJoin = await emitWithAck(bufSock, "consultation:join", { appointmentId: 901 });
      assert.equal(bufJoin.ok, true);
      const discPromise = new Promise((resolve) => bufSock.once("disconnect", resolve));
      bufSock.emit("webrtc:signal", {
        appointmentId: 901,
        description: { type: "offer", sdp: "y".repeat(160 * 1024) },
      });
      await discPromise;

      // Excessive webrtc:signal rate limit (>120/min) triggers controlled RATE_LIMIT_EXCEEDED
      const floodSock = await connectSocket(baseUrl, drApprovedToken);
      await emitWithAck(floodSock, "consultation:join", { appointmentId: 901 });
      const sigRateErr = new Promise((resolve) => {
        floodSock.once("webrtc:error", resolve);
      });
      for (let i = 0; i < 125; i += 1) {
        floodSock.emit("webrtc:signal", {
          appointmentId: 901,
          candidate: { candidate: "candidate:1 1 UDP 2122252543 127.0.0.1 9999 typ host" },
        });
      }
      const sigErr = await sigRateErr;
      assert.equal(sigErr.code, "RATE_LIMIT_EXCEEDED");
      floodSock.disconnect();

      // Excessive consultation:join frequency (>15 on same socket) rejected without crashing
      const joinSpamSock = await connectSocket(baseUrl, p1Token);
      let joinRateErr = null;
      for (let i = 0; i < 18; i += 1) {
        const ack = await emitWithAck(joinSpamSock, "consultation:join", { appointmentId: 901 });
        if (!ack.ok && ack.code === "RATE_LIMIT_EXCEEDED") {
          joinRateErr = ack;
          break;
        }
      }
      assert.equal(joinRateErr?.code, "RATE_LIMIT_EXCEEDED");
      joinSpamSock.disconnect();

      // Reconnect after leave works cleanly
      const freshPat = await connectSocket(baseUrl, p1Token);
      const reJoin = await emitWithAck(freshPat, "consultation:join", { appointmentId: 901 });
      assert.equal(reJoin.ok, true);
      freshPat.disconnect();
    } finally {
      p1Sock.disconnect();
      drSock.disconnect();
      p2Sock.disconnect();
    }
  });

  await t.test("4. Family consent, inactive member, restricted summary privacy & self-access", async () => {
    const memberRes = await testPool.query(
      `INSERT INTO patient_family_members (
         patient_id, full_name, relationship, date_of_birth, gender,
         blood_group, allergies_summary, chronic_conditions_summary,
         can_view_records, can_book_appointments, consent_confirmed, consent_confirmed_at, is_active
       ) VALUES
         (201, 'Consented Child', 'child', '2016-01-01', 'male', 'O+', 'Peanuts', 'Asthma', TRUE, TRUE, TRUE, NOW(), TRUE),
         (201, 'Unconsented Child', 'child', '2018-01-01', 'female', 'A+', 'Latex', 'None', TRUE, TRUE, FALSE, NULL, TRUE),
         (201, 'Restricted Child', 'child', '2019-01-01', 'male', 'B+', 'Sulfa', 'Eczema', FALSE, TRUE, TRUE, NOW(), TRUE),
         (201, 'Inactive Child', 'child', '2015-01-01', 'female', 'AB+', 'Aspirin', 'None', TRUE, TRUE, TRUE, NOW(), FALSE)
       RETURNING id, full_name`
    );
    const byName = Object.fromEntries(memberRes.rows.map((r) => [r.full_name, r.id]));

    // Active + consented member upload succeeds
    const okMemberRec = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        family_member_id: byName["Consented Child"],
        record_type: "other",
        title: "Consented Note",
        notes: "Regular checkup notes",
      },
    });
    assert.equal(okMemberRec.status, 201);

    // Self record creation still works
    const selfRec = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "other", title: "Self Note", notes: "Self note text" },
    });
    assert.equal(selfRec.status, 201);

    // Active member WITHOUT consent_confirmed blocked 403
    const unconsentedUpload = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        family_member_id: byName["Unconsented Child"],
        record_type: "other",
        title: "Blocked",
        notes: "Should be blocked",
      },
    });
    assert.equal(unconsentedUpload.status, 403);

    // Inactive member upload blocked 400
    const inactiveUpload = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        family_member_id: byName["Inactive Child"],
        record_type: "other",
        title: "Blocked Inactive",
        notes: "Should be blocked",
      },
    });
    assert.equal(inactiveUpload.status, 400);

    // Restricted family appointment: clinical summaries withheld + prior/records empty + audit denied
    const restrAppt = await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, family_member_id, appointment_date, appointment_time, status)
       VALUES
         (201, 101, $1, '2029-05-01', '10:00:00', 'confirmed'),
         (201, 101, $2, '2029-05-02', '10:30:00', 'confirmed'),
         (201, 101, $3, '2029-05-03', '11:00:00', 'confirmed')
       RETURNING id, family_member_id`,
      [byName["Consented Child"], byName["Restricted Child"], byName["Inactive Child"]]
    );
    const apptByMember = Object.fromEntries(restrAppt.rows.map((r) => [r.family_member_id, r.id]));

    // Upload a file for Inactive Child (temporarily active, then deactivate) to test historical stream denial
    await testPool.query(`UPDATE patient_family_members SET is_active = TRUE WHERE id = $1`, [byName["Inactive Child"]]);
    const histRec = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { family_member_id: byName["Inactive Child"], record_type: "lab_report", title: "Inactive Historical PDF" },
      file: { buffer: VALID_PDF_BYTES, filename: "hist.pdf", mimetype: "application/pdf" },
    });
    assert.equal(histRec.status, 201);
    const histKey = await testPool.query(`SELECT storage_key FROM medical_records WHERE id = $1`, [histRec.data.record.id]);
    createdStorageFiles.push(path.join(localMedicalDir, path.basename(histKey.rows[0].storage_key)));
    await testPool.query(`UPDATE patient_family_members SET is_active = FALSE WHERE id = $1`, [byName["Inactive Child"]]);

    // Restricted summary withholds blood_group, allergies_summary, chronic_conditions_summary, records, prior_prescriptions
    const restrictedCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${apptByMember[byName["Restricted Child"]]}/medical-context`,
      { token: drApprovedToken }
    );
    assert.equal(restrictedCtx.status, 200);
    assert.equal(restrictedCtx.data.records_access_restricted, true);
    assert.equal(restrictedCtx.data.subject_patient.blood_group, null);
    assert.equal(restrictedCtx.data.subject_patient.allergies_summary, null);
    assert.equal(restrictedCtx.data.subject_patient.chronic_conditions_summary, null);
    assert.equal(restrictedCtx.data.records.length, 0);
    assert.equal(restrictedCtx.data.prior_prescriptions.length, 0);

    // Inactive member historical access also restricted + stream denied 403
    const inactiveCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${apptByMember[byName["Inactive Child"]]}/medical-context`,
      { token: drApprovedToken }
    );
    assert.equal(inactiveCtx.status, 200);
    assert.equal(inactiveCtx.data.records_access_restricted, true);
    assert.equal(inactiveCtx.data.subject_patient.allergies_summary, null);

    const inactiveStream = await fetch(
      `${baseUrl}/api/doctor/appointments/${apptByMember[byName["Inactive Child"]]}/medical-records/${histRec.data.record.id}/file`,
      { headers: { Authorization: `Bearer ${drApprovedToken}` } }
    );
    assert.equal(inactiveStream.status, 403);

    // Consented active member exposes full summary cleanly
    const consentedCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${apptByMember[byName["Consented Child"]]}/medical-context`,
      { token: drApprovedToken }
    );
    assert.equal(consentedCtx.status, 200);
    assert.equal(consentedCtx.data.records_access_restricted, false);
    assert.equal(consentedCtx.data.subject_patient.blood_group, "O+");
    assert.equal(consentedCtx.data.subject_patient.allergies_summary, "Peanuts");
    assert.equal(consentedCtx.data.subject_patient.chronic_conditions_summary, "Asthma");
  });

  await t.test("5. Pagination bounds, availability cap, appointment reason bounds & MAX_PG_INT4 param guards", async () => {
    // Pagination works with bounded limits and rejects invalid/oversized query limits (400)
    const docPage = await apiJson(baseUrl, "/api/doctors?limit=1&offset=0");
    assert.equal(docPage.status, 200);
    assert.equal(docPage.data.doctors.length, 1);
    assert.equal((await apiJson(baseUrl, "/api/doctors?limit=999")).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/doctors/search?limit=-1")).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/admin/doctors?limit=500", { token: adminToken })).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/appointments/my?limit=500", { token: p1Token })).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/payments/my?limit=500", { token: p1Token })).status, 400);

    // Availability array > 50 entries rejected 400
    const tooManySlots = Array.from({ length: 51 }, (_, i) => ({
      day_of_week: i % 7,
      start_time: "09:00",
      end_time: "10:00",
      is_available: true,
    }));
    const availTooMany = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: drApprovedToken,
      body: { availability: tooManySlots },
    });
    assert.equal(availTooMany.status, 400);

    // Invalid time format rejected 400
    const badTime = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: drApprovedToken,
      body: {
        availability: [{ day_of_week: 1, start_time: "9:00", end_time: "17:00", is_available: true }],
      },
    });
    assert.equal(badTime.status, 400);

    // Oversized appointment reason (>500 chars) rejected 400
    const longReasonRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        appointment_date: "2032-06-15",
        appointment_time: "11:00",
        reason: "r".repeat(501),
      },
    });
    assert.equal(longReasonRes.status, 400);

    // MAX_PG_INT4 (> 2147483647) route params return clean 400 instead of PG 22003 500
    const overflowId = "2147483648";
    const overflowChecks = [
      await apiJson(baseUrl, `/api/doctors/${overflowId}`),
      await apiJson(baseUrl, `/api/doctors/${overflowId}/booked-slots?date=2032-06-15`),
      await apiJson(baseUrl, `/api/doctors/${overflowId}/reviews`),
      await apiJson(baseUrl, `/api/guest/payment-methods/${overflowId}`),
      await apiJson(baseUrl, `/api/admin/appointments/${overflowId}/status`, {
        method: "PATCH",
        token: adminToken,
        body: { status: "confirmed" },
      }),
      await apiJson(baseUrl, `/api/doctor/appointments/${overflowId}/status`, {
        method: "PATCH",
        token: drApprovedToken,
        body: { status: "confirmed" },
      }),
      await apiJson(baseUrl, `/api/payments/${overflowId}/history`, { token: p1Token }),
      await apiJson(baseUrl, `/api/doctor/verification/documents/${overflowId}/file`, { token: drApprovedToken }),
      await apiJson(baseUrl, `/api/notifications/${overflowId}/read`, { method: "PATCH", token: p1Token }),
    ];
    for (const check of overflowChecks) {
      assert.equal(check.status, 400);
    }
  });
});
