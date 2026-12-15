const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");

const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase6j-staging";

function clearBackendRequireCache() {
  const backendRoot = path.resolve(__dirname, "..");
  const nodeModulesDir = path.join(backendRoot, "node_modules");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot) && !key.startsWith(nodeModulesDir)) {
      delete require.cache[key];
    }
  }
}

function loadServerWithMockPool(mockPool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.CRON_SECRET = "phase6j-cron-test-secret-12345";

  clearBackendRequireCache();

  const originalLoad = Module._load;
  Module._load = function (request) {
    if (request === "pg") {
      return {
        Pool: function MockPool() {
          return mockPool;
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

test("Phase 6J Liveness, Readiness, Cron Shutdown Guard & Graceful Shutdown", async (t) => {
  const savedEnv = {
    DISABLE_SERVER_LISTEN: process.env.DISABLE_SERVER_LISTEN,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    CRON_SECRET: process.env.CRON_SECRET,
  };

  let dbMode = "ok";
  let poolEnded = 0;

  const mockPool = {
    on: () => {},
    query: async (sql) => {
      if (String(sql).includes("SELECT 1")) {
        if (dbMode === "fail") {
          throw new Error("postgresql://user:secret_pw@internal-host:5432/db connection refused");
        }
        if (dbMode === "hang") {
          return new Promise(() => {});
        }
        return { rows: [{ ok: 1 }] };
      }
      return { rows: [] };
    },
    end: async () => {
      poolEnded += 1;
    },
  };

  const serverModule = loadServerWithMockPool(mockPool);
  const httpServer = http.createServer(serverModule);
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    clearBackendRequireCache();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  await t.test("1. GET / and GET /api/health return lightweight 200 liveness responses", async () => {
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const rootJson = await rootRes.json();
    assert.equal(rootJson.success, true);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.status, "ok");
    assert.equal(typeof healthJson.uptime_seconds, "number");
  });

  await t.test("2. GET /api/ready verifies DB connectivity and hides internal details on error or timeout", async () => {
    dbMode = "ok";
    const okRes = await fetch(`${baseUrl}/api/ready`);
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.deepEqual(okJson, {
      success: true,
      status: "ready",
      ready: true,
      database: "connected",
    });

    dbMode = "fail";
    const failRes = await fetch(`${baseUrl}/api/ready`);
    assert.equal(failRes.status, 503);
    const failText = await failRes.text();
    const failJson = JSON.parse(failText);
    assert.equal(failJson.success, false);
    assert.equal(failJson.ready, false);
    assert.equal(failJson.database, "unavailable");
    assert.equal(failText.includes("secret_pw"), false);
    assert.equal(failText.includes("postgresql://"), false);
    assert.equal(failText.includes("connection refused"), false);

    dbMode = "hang";
    const timeoutRes = await fetch(`${baseUrl}/api/ready`);
    assert.equal(timeoutRes.status, 503);
    const timeoutJson = await timeoutRes.json();
    assert.equal(timeoutJson.ready, false);
    dbMode = "ok";
  });

  await t.test("3. Graceful shutdown deduplicates signals, pauses crons, closes Socket.IO/HTTP/DB pool cleanly", async () => {
    let ioClosed = 0;
    let socketsDisconnected = 0;
    let fakeListening = true;
    const completedCodes = [];

    const fakeHttpServer = {
      get listening() {
        return fakeListening;
      },
      closeIdleConnections: () => {},
      close: (cb) => {
        fakeListening = false;
        if (cb) cb();
      },
    };
    const fakeIo = {
      disconnectSockets: () => {
        socketsDisconnected += 1;
      },
      close: (cb) => {
        fakeListening = false;
        ioClosed += 1;
        if (cb) cb();
      },
    };
    const quietLogger = { log: () => {}, error: () => {} };

    poolEnded = 0;
    const handler = serverModule.createGracefulShutdown({
      httpServer: fakeHttpServer,
      io: fakeIo,
      pool: mockPool,
      appInstance: serverModule,
      timeoutMs: 500,
      logger: quietLogger,
      onComplete: (code) => completedCodes.push(code),
    });

    const p1 = handler("SIGTERM");
    const p2 = handler("SIGINT");
    assert.equal(p1, p2); // duplicate trigger returns same promise
    await p1;

    assert.equal(serverModule.locals.isShuttingDown, true);
    assert.equal(socketsDisconnected, 1);
    assert.equal(ioClosed, 1);
    assert.equal(poolEnded, 1);
    assert.deepEqual(completedCodes, [0]);

    // While shutting down, /api/ready and cron triggers refuse new work with 503
    const readyDuringShutdown = await fetch(`${baseUrl}/api/ready`);
    assert.equal(readyDuringShutdown.status, 503);

    const cronDuringShutdown = await fetch(`${baseUrl}/api/cron/pmdc-expiry`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(cronDuringShutdown.status, 503);

    const reminderDuringShutdown = await fetch(`${baseUrl}/api/cron/appointment-reminders`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(reminderDuringShutdown.status, 503);
  });

  await t.test("4. Graceful shutdown enforces hard timeout if pool or server hangs", async () => {
    const timedOutCodes = [];
    const hangingPool = {
      end: () => new Promise(() => {}),
    };
    const quietLogger = { log: () => {}, error: () => {} };

    const handler = serverModule.createGracefulShutdown({
      httpServer: { listening: false },
      io: null,
      pool: hangingPool,
      appInstance: { locals: {} },
      timeoutMs: 50,
      logger: quietLogger,
      onComplete: (code) => timedOutCodes.push(code),
    });

    handler("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(timedOutCodes, [1]);
  });

  await t.test("5. GitHub cron workflows use BACKEND_BASE_URL secret without hardcoded Vercel targets", () => {
    const workflowsDir = path.resolve(__dirname, "..", "..", ".github", "workflows");
    const reminderYml = fs.readFileSync(path.join(workflowsDir, "appointment-reminders.yml"), "utf8");
    const pmdcYml = fs.readFileSync(path.join(workflowsDir, "pmdc-expiry.yml"), "utf8");

    for (const [name, content, expectedPath] of [
      ["appointment-reminders.yml", reminderYml, "/api/cron/appointment-reminders"],
      ["pmdc-expiry.yml", pmdcYml, "/api/cron/pmdc-expiry"],
    ]) {
      assert.equal(content.includes("doctor-markaz.vercel.app"), false, `${name} must not hardcode Vercel URL`);
      assert.equal(content.includes("secrets.BACKEND_BASE_URL"), true, `${name} must use BACKEND_BASE_URL secret`);
      assert.equal(content.includes("secrets.CRON_SECRET"), true, `${name} must use CRON_SECRET secret`);
      assert.equal(content.includes(expectedPath), true, `${name} must preserve ${expectedPath}`);
    }
  });
});
