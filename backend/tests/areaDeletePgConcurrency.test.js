const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const DISPOSABLE_DB = "doctor_markaz_h2_pg_test";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));

  let cfg;
  if (parsed.DATABASE_URL) {
    const url = new URL(parsed.DATABASE_URL);
    cfg = {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  } else {
    cfg = {
      host: parsed.DB_HOST || "127.0.0.1",
      port: Number(parsed.DB_PORT || 5432),
      user: parsed.DB_USER || "postgres",
      password: parsed.DB_PASSWORD,
    };
  }

  // Strictly refuse anything other than localhost so Neon/production is never touched.
  if (!["127.0.0.1", "localhost"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = "test-only-ephemeral-secret-h2-concurrency";
  process.env.NODE_ENV = "test";

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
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
    const serverPath = require.resolve("../server");
    delete require.cache[serverPath];
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("Real PostgreSQL concurrency test (disposable DB): FOR UPDATE blocks ON DELETE SET NULL race", async (t) => {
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

  let testPool;
  let server;

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (testPool) {
      await testPool.end().catch(() => {});
    }
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
  } finally {
    await adminClient.end();
  }

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 5 });

  // Mirror exact FK ON DELETE SET NULL schema from production/local DB
  await testPool.query(`
    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL
    );
    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      latitude NUMERIC(9,6),
      longitude NUMERIC(9,6),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(50) UNIQUE NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'patient'
    );
    CREATE TABLE doctors (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      specialization_id INTEGER REFERENCES specializations(id) ON DELETE SET NULL,
      area_id INTEGER REFERENCES areas(id) ON DELETE SET NULL
    );
    INSERT INTO specializations (id, name) VALUES (1, 'Cardiology');
    INSERT INTO areas (id, name) VALUES (1, 'ConcurrentRaceArea'), (2, 'UnusedArea'), (3, 'AlreadyUsedArea');
    INSERT INTO users (id, name, phone, role) VALUES
      (1, 'Admin', '03000000001', 'admin'),
      (2, 'Dr Existing', '03000000002', 'doctor'),
      (3, 'Dr Concurrent', '03000000003', 'doctor'),
      (4, 'Patient', '03000000004', 'patient');
    INSERT INTO doctors (id, user_id, specialization_id, area_id) VALUES
      (1, 2, 1, 3);
  `);

  const { app } = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminToken = jwt.sign(
    { id: 1, name: "Admin", phone: "03000000001", role: "admin" },
    process.env.JWT_SECRET
  );
  const patientToken = jwt.sign(
    { id: 4, name: "Patient", phone: "03000000004", role: "patient" },
    process.env.JWT_SECRET
  );

  // 1. Concurrent Race: Tx B assigns doctor to area #1 (uncommitted FOR KEY SHARE) while Admin hits DELETE /api/admin/areas/1
  const txBClient = await testPool.connect();
  try {
    await txBClient.query("BEGIN");
    await txBClient.query(
      "INSERT INTO doctors (id, user_id, specialization_id, area_id) VALUES (2, 3, 1, 1)"
    );

    const deleteReqPromise = fetch(`${baseUrl}/api/admin/areas/1`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then(async (res) => ({ status: res.status, data: await res.json() }));

    // Give Express transaction time to block on SELECT ... FOR UPDATE waiting for Tx B's FOR KEY SHARE
    await sleep(150);
    await txBClient.query("COMMIT");

    const deleteRes = await deleteReqPromise;
    assert.equal(deleteRes.status, 409);
    assert.match(deleteRes.data.message, /1 doctor is assigned to this area/i);

    const areaAfter = await testPool.query("SELECT id, name FROM areas WHERE id = 1");
    assert.equal(areaAfter.rows.length, 1);

    const docAfter = await testPool.query("SELECT id, area_id FROM doctors WHERE id = 2");
    assert.equal(docAfter.rows[0].area_id, 1);
  } finally {
    txBClient.release();
  }

  // 2. Existing referenced area (#3) cannot be deleted and existing doctor.area_id stays intact
  const inUseRes = await fetch(`${baseUrl}/api/admin/areas/3`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(inUseRes.status, 409);
  const existingDocCheck = await testPool.query("SELECT area_id FROM doctors WHERE id = 1");
  assert.equal(existingDocCheck.rows[0].area_id, 3);

  // 3. Non-admin rejected with 403
  const nonAdminRes = await fetch(`${baseUrl}/api/admin/areas/2`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${patientToken}` },
  });
  assert.equal(nonAdminRes.status, 403);

  // 4. Missing area returns 404
  const missingRes = await fetch(`${baseUrl}/api/admin/areas/9999`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(missingRes.status, 404);

  // 5. Unused area (#2) deletes cleanly with 200
  const unusedRes = await fetch(`${baseUrl}/api/admin/areas/2`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(unusedRes.status, 200);
  const deletedCheck = await testPool.query("SELECT id FROM areas WHERE id = 2");
  assert.equal(deletedCheck.rows.length, 0);
});
