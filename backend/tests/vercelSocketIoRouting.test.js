const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const Module = require("node:module");
const EventEmitter = require("node:events");
const { io: ioClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);

const BACKEND_ROOT = path.resolve(__dirname, "..");

function createMockRedisClient() {
  const client = new EventEmitter();
  client.status = "ready";
  client.duplicate = () => createMockRedisClient();
  client.subscribe = async () => 1;
  client.psubscribe = async () => 1;
  client.unsubscribe = async () => 0;
  client.punsubscribe = async () => 0;
  client.publish = async () => 0;
  client.call = async (cmd) => {
    if (String(cmd).toUpperCase() === "SCRIPT") {
      return "mocksha123";
    }
    return [1, 60000];
  };
  client.quit = async () => {
    client.status = "end";
  };
  client.disconnect = () => {
    client.status = "end";
  };
  return client;
}

function withIsolatedBackendEnv(overrides, fn) {
  const keys = [
    "NODE_ENV",
    "APP_ENV",
    "VERCEL",
    "VERCEL_ENV",
    "DISABLE_SERVER_LISTEN",
    "DATABASE_URL",
    "REDIS_URL",
    "JWT_SECRET",
    "VIDEO_CONSULTATION_ENABLED",
    "ALLOWED_ORIGINS",
  ];
  const snapshot = {};
  for (const key of keys) {
    snapshot[key] = process.env[key];
  }

  try {
    for (const [key, val] of Object.entries(overrides)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    return fn();
  } finally {
    for (const key of keys) {
      if (snapshot[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = snapshot[key];
      }
    }
  }
}

function clearBackendModuleCache() {
  for (const cachedPath of Object.keys(require.cache)) {
    if (
      cachedPath.startsWith(BACKEND_ROOT) &&
      !cachedPath.includes(`${path.sep}node_modules${path.sep}`)
    ) {
      delete require.cache[cachedPath];
    }
  }
}

test("backend/vercel.json is valid, avoids legacy builds, enables fluid, and prevents rewrite loops", () => {
  const vercelJsonPath = path.join(BACKEND_ROOT, "vercel.json");
  const raw = fs.readFileSync(vercelJsonPath, "utf8");
  const config = JSON.parse(raw);

  assert.equal(config.framework, null);
  assert.equal(config.fluid, true);
  assert.equal("builds" in config, false);
  assert.ok(Array.isArray(config.rewrites) && config.rewrites.length === 2);

  assert.deepEqual(config.rewrites[0], {
    source: "/",
    destination: "/api/index?__vercel_path=/",
  });
  assert.deepEqual(config.rewrites[1], {
    source: "/:path((?!api/index/?$).*)",
    destination: "/api/index?__vercel_path=:path*",
  });

  // Verify the negative lookahead permits REST and Socket.IO paths while excluding /api/index
  const nonRootMatcher = /^((?!api\/index\/?$).*)$/;
  for (const sample of [
    "api/health",
    "api/ready",
    "api/doctors/search",
    "api/auth/login",
    "socket.io/",
  ]) {
    assert.equal(nonRootMatcher.test(sample), true, `Expected ${sample} to match`);
  }
  assert.equal(nonRootMatcher.test("api/index"), false);
  assert.equal(nonRootMatcher.test("api/index/"), false);
});

test("backend/app.js continues exporting the Express application for test suites", () => {
  const app = require("../app");
  assert.equal(typeof app, "function");
  assert.equal(typeof app.use, "function");
  assert.equal(app instanceof http.Server, false);
});

test("backend/api/index.js exports http.Server with Socket.IO, preserves Express routes, and handles WebSocket upgrades", async () => {
  const origLoad = Module._load;
  let exportedServer = null;

  await withIsolatedBackendEnv(
    {
      NODE_ENV: "production",
      APP_ENV: "staging",
      VERCEL: "1",
      VERCEL_ENV: "preview",
      DISABLE_SERVER_LISTEN: undefined,
      DATABASE_URL: "postgresql://user:pass@ep-test-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require",
      REDIS_URL: "rediss://default:secret@logical-hagfish-264035.upstash.io:6379",
      JWT_SECRET: "test-only-ephemeral-secret-vercel-routing-32chars",
      VIDEO_CONSULTATION_ENABLED: "true",
      ALLOWED_ORIGINS: "https://doctor-markaz-preview.example.com",
    },
    async () => {
      clearBackendModuleCache();

      Module._load = function mockedLoader(request, parent, isMain) {
        if (request === "pg") {
          class MockPool {
            on() {}
            async query(sql) {
              if (String(sql).includes("SELECT 1")) {
                return { rows: [{ ok: 1 }] };
              }
              return { rows: [] };
            }
            async end() {}
          }
          return { Pool: MockPool };
        }
        if (request === "ioredis") {
          return function MockRedis() {
            return createMockRedisClient();
          };
        }
        return origLoad.call(this, request, parent, isMain);
      };

      try {
        exportedServer = require("../api/index");
      } finally {
        Module._load = origLoad;
      }

      assert.ok(exportedServer instanceof http.Server, "Expected http.Server export for Vercel");
      assert.equal(typeof exportedServer.app, "function");
      assert.ok(exportedServer.io, "Expected Socket.IO server attached");
      assert.equal(typeof exportedServer.restoreVercelRewrittenUrl, "function");

      await new Promise((resolve) => exportedServer.listen(0, "127.0.0.1", resolve));
      const { port } = exportedServer.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      try {
        // 1. Direct & rewritten root route
        const rootRes = await fetch(`${baseUrl}/api/index?__vercel_path=/`);
        assert.equal(rootRes.status, 200);
        const rootJson = await rootRes.json();
        assert.equal(rootJson.success, true);

        // 2. Rewritten /api/health
        const healthRes = await fetch(`${baseUrl}/api/index?__vercel_path=api/health`);
        assert.equal(healthRes.status, 200);
        const healthJson = await healthRes.json();
        assert.equal(healthJson.status, "ok");
        assert.equal(healthJson.service, "doctor-markaz-backend");

        // 3. Rewritten /api/ready (verifies PostgreSQL SELECT 1)
        const readyRes = await fetch(`${baseUrl}/api/index?__vercel_path=api/ready`);
        assert.equal(readyRes.status, 200);
        const readyJson = await readyRes.json();
        assert.deepEqual(readyJson, {
          success: true,
          status: "ready",
          ready: true,
          database: "connected",
        });

        // 4. Query string preservation + __vercel_path removal
        const reqSample = {
          url: "/api/index?__vercel_path=api%2Fdoctors%2Fsearch&city=Peshawar&page=2&tag=a&tag=b",
        };
        const restored = exportedServer.restoreVercelRewrittenUrl(reqSample);
        assert.equal(restored, "/api/doctors/search?city=Peshawar&page=2&tag=a&tag=b");

        // 5. Direct unrewritten /api/health also works cleanly
        const directHealthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(directHealthRes.status, 200);

        // 6. Unknown routes still hit Express 404 handler
        const notFoundRes = await fetch(`${baseUrl}/api/index?__vercel_path=api/nonexistent-route`);
        assert.equal(notFoundRes.status, 404);
        const notFoundJson = await notFoundRes.json();
        assert.deepEqual(notFoundJson, {
          success: false,
          message: "Route not found.",
        });

        // 7. Rewritten Socket.IO polling handshake reaches Engine.IO instead of Express 404
        const pollingRes = await fetch(
          `${baseUrl}/api/index?__vercel_path=socket.io%2F&EIO=4&transport=polling`
        );
        assert.equal(pollingRes.status, 200);
        const pollingBody = await pollingRes.text();
        assert.ok(pollingBody.startsWith("0{"), `Expected Engine.IO handshake, got: ${pollingBody}`);

        // 8. Real Socket.IO WebSocket upgrade reaches /video-signaling auth middleware (rejects unauthenticated JWT rather than 404)
        const wsError = await new Promise((resolve, reject) => {
          const client = ioClient(`${baseUrl}/video-signaling`, {
            path: "/socket.io",
            transports: ["websocket"],
            upgrade: false,
            reconnection: false,
            timeout: 3000,
          });
          client.on("connect", () => {
            client.close();
            reject(new Error("Expected unauthenticated signaling socket to be rejected"));
          });
          client.on("connect_error", (err) => {
            client.close();
            resolve(err);
          });
        });
        assert.equal(wsError.message, "Authentication required");

        // 9. Rewritten WebSocket Upgrade request (/api/index?__vercel_path=socket.io/) also reaches Socket.IO
        const rewrittenUpgradeErr = await new Promise((resolve, reject) => {
          const client = ioClient(`${baseUrl}/video-signaling`, {
            path: "/api/index",
            query: { __vercel_path: "socket.io/" },
            transports: ["websocket"],
            upgrade: false,
            reconnection: false,
            timeout: 3000,
          });
          client.on("connect", () => {
            client.close();
            reject(new Error("Expected unauthenticated rewritten signaling socket to be rejected"));
          });
          client.on("connect_error", (err) => {
            client.close();
            resolve(err);
          });
        });
        assert.equal(rewrittenUpgradeErr.message, "Authentication required");
      } finally {
        await new Promise((resolve) => exportedServer.io.close(() => resolve()));
        if (exportedServer.listening) {
          await new Promise((resolve) => exportedServer.close(() => resolve()));
        }
        clearBackendModuleCache();
      }
    }
  );
});
