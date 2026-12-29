const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const EventEmitter = require("node:events");
const express = require("express");
const jwt = require("jsonwebtoken");
const { io: ioClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);
const Module = require("node:module");

const TEST_JWT_SECRET = "test-only-ephemeral-secret-vercel-redis-phase1-32chars";
const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

function createMockPubSubHub() {
  const exactSubscribers = new Map();
  const patternSubscribers = new Set();

  function patternToRegex(pattern) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    return new RegExp(`^${escaped}$`);
  }

  function createClient() {
    const client = new EventEmitter();
    client.status = "ready";
    const subs = new Set();
    const psubs = new Set();

    client.duplicate = () => createClient();

    client.subscribe = async (...channels) => {
      const flat = channels.flat().filter((c) => typeof c === "string");
      for (const ch of flat) {
        subs.add(ch);
        if (!exactSubscribers.has(ch)) exactSubscribers.set(ch, new Set());
        exactSubscribers.get(ch).add(client);
      }
      return flat.length;
    };

    client.unsubscribe = async (...channels) => {
      const flat = channels.flat().filter((c) => typeof c === "string");
      for (const ch of flat) {
        subs.delete(ch);
        exactSubscribers.get(ch)?.delete(client);
      }
    };

    client.psubscribe = async (...patterns) => {
      const flat = patterns.flat().filter((p) => typeof p === "string");
      for (const pattern of flat) {
        psubs.add(pattern);
        patternSubscribers.add({ client, pattern, regex: patternToRegex(pattern) });
      }
      return flat.length;
    };

    client.punsubscribe = async (...patterns) => {
      const flat = patterns.flat().filter((p) => typeof p === "string");
      for (const entry of Array.from(patternSubscribers)) {
        if (entry.client === client && flat.includes(entry.pattern)) {
          patternSubscribers.delete(entry);
          psubs.delete(entry.pattern);
        }
      }
    };

    client.publish = async (channel, message) => {
      let delivered = 0;
      const bufChannel = Buffer.isBuffer(channel) ? channel : Buffer.from(String(channel));
      const strChannel = bufChannel.toString("utf8");
      const bufMsg = Buffer.isBuffer(message) ? message : Buffer.from(String(message));

      for (const target of exactSubscribers.get(strChannel) || []) {
        queueMicrotask(() => {
          target.emit("message", strChannel, bufMsg.toString("utf8"));
          target.emit("messageBuffer", bufChannel, bufMsg);
        });
        delivered += 1;
      }

      for (const entry of patternSubscribers) {
        if (entry.regex.test(strChannel)) {
          queueMicrotask(() => {
            entry.client.emit("pmessage", entry.pattern, strChannel, bufMsg.toString("utf8"));
            entry.client.emit(
              "pmessageBuffer",
              Buffer.from(entry.pattern),
              bufChannel,
              bufMsg
            );
          });
          delivered += 1;
        }
      }
      return delivered;
    };

    client.send_command = (cmd, args, cb) => {
      if (String(cmd).toUpperCase() === "PUBSUB" && String(args?.[0]).toUpperCase() === "NUMSUB") {
        const ch = String(args?.[1] || "");
        const count = exactSubscribers.get(ch)?.size || 0;
        const reply = [ch, String(count)];
        if (typeof cb === "function") return cb(null, reply);
        return Promise.resolve(reply);
      }
      const err = new Error(`Unsupported send_command: ${cmd}`);
      if (typeof cb === "function") return cb(err);
      return Promise.reject(err);
    };

    client.quit = async () => {
      client.status = "end";
      for (const ch of subs) {
        exactSubscribers.get(ch)?.delete(client);
      }
      for (const entry of Array.from(patternSubscribers)) {
        if (entry.client === client) patternSubscribers.delete(entry);
      }
      return "OK";
    };

    client.disconnect = () => {
      client.status = "end";
    };

    return client;
  }

  return { createClient };
}

function createSharedMockRedisCommandClient(sharedCounts = new Map()) {
  const client = new EventEmitter();
  client.status = "ready";
  client.callCalls = [];

  client.call = async (...args) => {
    client.callCalls.push(args);
    const cmd = String(args[0] || "").toUpperCase();
    if (cmd === "SCRIPT" && String(args[1] || "").toUpperCase() === "LOAD") {
      const scriptText = String(args[2] || "");
      return scriptText.includes("INCR") ? "sha-incr" : "sha-get";
    }
    if (cmd === "EVALSHA") {
      const sha = String(args[1]);
      const key = String(args[3]);
      if (sha === "sha-incr") {
        const windowMs = Number(args[5] || 900000);
        const now = Date.now();
        let entry = sharedCounts.get(key);
        if (!entry || entry.expiresAt <= now) {
          entry = { count: 1, expiresAt: now + windowMs };
          sharedCounts.set(key, entry);
          return [1, windowMs];
        }
        entry.count += 1;
        return [entry.count, Math.max(1, entry.expiresAt - now)];
      }
      const entry = sharedCounts.get(key);
      if (!entry || entry.expiresAt <= Date.now()) {
        return [false, -2];
      }
      return [entry.count, Math.max(1, entry.expiresAt - Date.now())];
    }
    if (cmd === "DECR") {
      const key = String(args[1]);
      const entry = sharedCounts.get(key);
      if (entry) entry.count = Math.max(0, entry.count - 1);
      return entry ? entry.count : 0;
    }
    if (cmd === "DEL") {
      sharedCounts.delete(String(args[1]));
      return 1;
    }
    throw new Error(`Unsupported mock Redis command: ${cmd}`);
  };

  client.quit = async () => {
    client.status = "end";
    return "OK";
  };
  client.disconnect = () => {
    client.status = "end";
  };
  return client;
}

function clearBackendCache() {
  const backendRoot = path.resolve(__dirname, "..");
  const nodeModulesDir = path.join(backendRoot, "node_modules");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot) && !key.startsWith(nodeModulesDir)) {
      delete require.cache[key];
    }
  }
}

test("Vercel-native backend hardening: server export, Redis signaling adapter, shared rate limiters, and upload fail-closed", async (t) => {
  const savedEnv = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
    clearBackendCache();
  });

  await t.test("1. Vercel server export fails closed if VIDEO_CONSULTATION_ENABLED=true without REDIS_URL", () => {
    delete process.env.DISABLE_SERVER_LISTEN;
    delete process.env.REDIS_URL;
    process.env.VERCEL = "1";
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.DATABASE_URL = "postgresql://user:pass@ep-test-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
    process.env.VIDEO_CONSULTATION_ENABLED = "true";

    clearBackendCache();
    assert.throws(
      () => require("../server"),
      /REDIS_URL is required for distributed video signaling/i
    );
  });

  await t.test("2. Vercel server attaches Socket.IO signaling when REDIS_URL is configured and preserves app/pool/DISABLE_SERVER_LISTEN", async () => {
    const mockPubSub = createMockPubSubHub();
    const Module = require("node:module");
    const origLoad = Module._load;

    const prevDisable = process.env.DISABLE_SERVER_LISTEN;
    delete process.env.DISABLE_SERVER_LISTEN;
    process.env.VERCEL = "1";
    process.env.NODE_ENV = "production";
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.DATABASE_URL = "postgresql://user:pass@ep-test-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
    process.env.REDIS_URL = "rediss://default:token@mock-upstash.upstash.io:6379";
    process.env.VIDEO_CONSULTATION_ENABLED = "true";

    clearBackendCache();

    Module._load = function patchedLoad(request) {
      if (request === "ioredis") {
        return function MockIORedis() {
          return mockPubSub.createClient();
        };
      }
      return origLoad.apply(this, arguments);
    };

    let exportedVercelServer = null;
    try {
      exportedVercelServer = require("../server");
      assert.equal(exportedVercelServer instanceof http.Server, true);
      assert.equal(typeof exportedVercelServer.app, "function");
      assert.ok(exportedVercelServer.pool);
      assert.ok(exportedVercelServer.io);
      assert.equal(exportedVercelServer.io.redisState?.enabled, true);
      assert.equal(exportedVercelServer.io.redisState?.mandatory, true);
    } finally {
      Module._load = origLoad;
      if (exportedVercelServer?.io) {
        await new Promise((resolve) => exportedVercelServer.io.close(() => resolve()));
      }
      const { closeRateLimitRedis } = require("../middleware/rateLimitMiddleware");
      await closeRateLimitRedis();
      if (prevDisable !== undefined) process.env.DISABLE_SERVER_LISTEN = prevDisable;
    }

    // DISABLE_SERVER_LISTEN=true preserves direct Express app export for tests
    process.env.DISABLE_SERVER_LISTEN = "true";
    delete process.env.VERCEL;
    delete process.env.NODE_ENV;
    delete process.env.REDIS_URL;
    clearBackendCache();
    const testExport = require("../server");
    assert.equal(typeof testExport, "function");
    assert.equal(testExport.app, testExport);
  });

  await t.test("3. parseRedisUrl enforces TLS (rediss://) in deployed environments and allows optional Redis in local/test", () => {
    delete process.env.VERCEL;
    delete process.env.NODE_ENV;
    clearBackendCache();
    const { parseRedisUrl } = require("../services/signalingService");

    assert.equal(parseRedisUrl("", { requireTls: true }), null);
    assert.equal(parseRedisUrl("redis://127.0.0.1:6379", { requireTls: false }), "redis://127.0.0.1:6379");
    assert.equal(
      parseRedisUrl("rediss://default:tok@example.upstash.io:6379", { requireTls: true }),
      "rediss://default:tok@example.upstash.io:6379"
    );
    assert.throws(() => parseRedisUrl("redis://default:tok@example.upstash.io:6379", { requireTls: true }), /rediss:\/\//i);
    assert.throws(() => parseRedisUrl("not-a-url", { requireTls: true }), /Invalid REDIS_URL/i);
  });

  await t.test("4. Cross-instance signalingService Pub/Sub relays signaling and HTTP-triggered emits across instances", async () => {
    delete process.env.VERCEL;
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.VIDEO_CONSULTATION_ENABLED = "true";
    process.env.DATABASE_URL = "";

    const mockPubSub = createMockPubSubHub();
    const clientsCreated = [];
    const createMockClient = () => {
      const c = mockPubSub.createClient();
      clientsCreated.push(c);
      return c;
    };

    const mockPool = {
      on() {},
      async query(sql, params) {
        const text = String(sql);
        if (text.includes("FROM public.users u")) {
          const userId = Number(params?.[0]);
          return {
            rows: [
              {
                id: userId,
                role: userId === 10 ? "doctor" : "patient",
                password_hash: "mock",
                token_version: 1,
                doctor_verification_status: userId === 10 ? "approved" : null,
              },
            ],
          };
        }
        if (text.includes("FROM public.appointments a")) {
          const pktNow = new Date(Date.now() + 5 * 3600 * 1000);
          const pktDate = pktNow.toISOString().slice(0, 10);
          const pktTime = `${pktNow.toISOString().slice(11, 16)}:00`;
          return {
            rows: [
              {
                id: 777,
                patient_id: 20,
                patient_user_id: 20,
                doctor_id: 10,
                doctor_user_id: 10,
                patient_name: "Test Patient",
                doctor_name: "Dr. Test",
                consultation_mode: "online_video",
                status: "confirmed",
                doctor_is_verified: true,
                doctor_verification_status: "approved",
                appointment_date: pktDate,
                appointment_time: pktTime,
                is_future: false,
                video_call_status: "waiting",
                video_doctor_ready_at: null,
                video_patient_waiting_at: new Date().toISOString(),
                in_join_window: true,
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const origLoad = Module._load;
    Module._load = function patchedLoad(request) {
      if (request === "pg") {
        return {
          Pool: function MockPgPool() {
            return mockPool;
          },
        };
      }
      return origLoad.apply(this, arguments);
    };

    const serverA = http.createServer();
    const serverB = http.createServer();
    await Promise.all([
      new Promise((r) => serverA.listen(0, "127.0.0.1", r)),
      new Promise((r) => serverB.listen(0, "127.0.0.1", r)),
    ]);

    const portA = serverA.address().port;
    const portB = serverB.address().port;
    let ioA;
    let ioB;
    let sockDoctor;
    let sockPatient;

    try {
      clearBackendCache();
      const sigA = require("../services/signalingService");
      ioA = sigA.attachVideoSignaling(serverA, {
        jwtSecret: TEST_JWT_SECRET,
        redisUrl: "rediss://default:tok@mock.upstash.io:6379",
        requireRedis: true,
        createRedisClient: createMockClient,
      });

      clearBackendCache();
      const sigB = require("../services/signalingService");
      ioB = sigB.attachVideoSignaling(serverB, {
        jwtSecret: TEST_JWT_SECRET,
        redisUrl: "rediss://default:tok@mock.upstash.io:6379",
        requireRedis: true,
        createRedisClient: createMockClient,
      });

      const { computeSessionVersion } = require("../utils/jwtUtils");
      const sv = computeSessionVersion("mock", 1);
      const doctorToken = jwt.sign({ id: 10, role: "doctor", sv }, TEST_JWT_SECRET);
      const patientToken = jwt.sign({ id: 20, role: "patient", sv }, TEST_JWT_SECRET);

      sockDoctor = ioClient(`http://127.0.0.1:${portA}/video-signaling`, {
        path: "/socket.io",
        transports: ["websocket"],
        auth: { token: doctorToken },
      });
      await new Promise((resolve, reject) => {
        sockDoctor.once("connect", resolve);
        sockDoctor.once("connect_error", reject);
      });

      const docJoinAck = await new Promise((resolve) =>
        sockDoctor.emit("consultation:join", { appointmentId: 777 }, resolve)
      );
      assert.equal(docJoinAck.ok, true);
      assert.equal(docJoinAck.peerPresent, false);

      const peerJoinedPromise = new Promise((resolve) =>
        sockDoctor.once("peer:joined", resolve)
      );
      const signalPromise = new Promise((resolve) =>
        sockDoctor.once("webrtc:signal", resolve)
      );
      const doctorReadyPromise = new Promise((resolve) =>
        sockDoctor.once("consultation:doctor_ready", resolve)
      );
      const endedPromise = new Promise((resolve) =>
        sockDoctor.once("consultation:ended", resolve)
      );

      // Patient connects to Instance B (sigB)
      sockPatient = ioClient(`http://127.0.0.1:${portB}/video-signaling`, {
        path: "/socket.io",
        transports: ["websocket"],
        auth: { token: patientToken },
      });
      await new Promise((resolve, reject) => {
        sockPatient.once("connect", resolve);
        sockPatient.once("connect_error", reject);
      });

      const patJoinAck = await new Promise((resolve) =>
        sockPatient.emit("consultation:join", { appointmentId: 777 }, resolve)
      );
      assert.equal(patJoinAck.ok, true);
      assert.equal(patJoinAck.peerPresent, true);

      const peerJoined = await peerJoinedPromise;
      assert.equal(peerJoined.role, "patient");

      sockPatient.emit("webrtc:signal", {
        appointmentId: 777,
        description: { type: "offer", sdp: "v=0-cross-instance" },
      });
      const relayedSignal = await signalPromise;
      assert.equal(relayedSignal.fromRole, "patient");
      assert.equal(relayedSignal.description.sdp, "v=0-cross-instance");

      // HTTP-triggered emits from Instance B reach Doctor on Instance A
      sigB.emitDoctorReady(777, { doctorName: "Dr. Test" });
      const doctorReadyPayload = await doctorReadyPromise;
      assert.equal(doctorReadyPayload.appointmentId, 777);

      await sigB.emitConsultationEnded(777, "completed");
      const endedPayload = await endedPromise;
      assert.equal(endedPayload.reason, "completed");

      // Mandatory Redis failure (client status === 'end') fails closed on consultation:join
      clientsCreated[0].status = "end";
      const failJoinAck = await new Promise((resolve) =>
        sockDoctor.emit("consultation:join", { appointmentId: 777 }, resolve)
      );
      assert.equal(failJoinAck.ok, false);
      assert.equal(failJoinAck.code, "SIGNALING_UNAVAILABLE");
    } finally {
      Module._load = origLoad;
      sockDoctor?.disconnect();
      sockPatient?.disconnect();
      if (ioA) await new Promise((r) => ioA.close(() => r()));
      if (ioB) await new Promise((r) => ioB.close(() => r()));
      await Promise.all(clientsCreated.map((c) => c.quit()));
      if (serverA.listening) await new Promise((r) => serverA.close(r));
      if (serverB.listening) await new Promise((r) => serverB.close(r));
    }
  });

  await t.test("5. Shared rate limiters enforce limits across instances, fail closed on store error/missing Redis, and keep polling off Redis", async () => {
    delete process.env.VERCEL;
    process.env.NODE_ENV = "test";
    clearBackendCache();
    const {
      createRateLimiters,
      pollingIpLimiter,
      authenticatedPollingLimiter,
      generalLimiter,
      closeRateLimitRedis,
    } = require("../middleware/rateLimitMiddleware");

    // A. Two separate limiter instances share OTP counter (5 / 15m) via shared mock Redis
    const sharedCounts = new Map();
    const mockClients = [];
    const createClient = () => {
      const c = createSharedMockRedisCommandClient(sharedCounts);
      mockClients.push(c);
      return c;
    };

    const instance1 = createRateLimiters({
      redisUrl: "rediss://default:tok@mock.upstash.io:6379",
      requireRedis: true,
      createRedisClient: createClient,
    });
    const instance2 = createRateLimiters({
      redisUrl: "rediss://default:tok@mock.upstash.io:6379",
      requireRedis: true,
      createRedisClient: createClient,
    });

    const app1 = express();
    app1.post("/api/guest/request-otp", instance1.otpRequestLimiter, (req, res) => res.json({ ok: true }));
    const app2 = express();
    app2.post("/api/guest/request-otp", instance2.otpRequestLimiter, (req, res) => res.json({ ok: true }));
    app2.get("/api/notifications", pollingIpLimiter, (req, res, next) => {
      req.user = { id: 42 };
      next();
    }, authenticatedPollingLimiter, (req, res) => res.json({ ok: true }));
    app2.get("/api/doctors", generalLimiter, (req, res) => res.json({ ok: true }));

    const s1 = http.createServer(app1);
    const s2 = http.createServer(app2);
    await Promise.all([
      new Promise((r) => s1.listen(0, "127.0.0.1", r)),
      new Promise((r) => s2.listen(0, "127.0.0.1", r)),
    ]);

    try {
      const url1 = `http://127.0.0.1:${s1.address().port}`;
      const url2 = `http://127.0.0.1:${s2.address().port}`;

      // 3 requests on instance1 + 2 on instance2 = 5 allowed; 6th on instance2 MUST 429
      for (let i = 0; i < 3; i += 1) {
        const res = await fetch(`${url1}/api/guest/request-otp`, { method: "POST" });
        assert.equal(res.status, 200);
      }
      for (let i = 0; i < 2; i += 1) {
        const res = await fetch(`${url2}/api/guest/request-otp`, { method: "POST" });
        assert.equal(res.status, 200);
      }
      const blockedRes = await fetch(`${url2}/api/guest/request-otp`, { method: "POST" });
      assert.equal(blockedRes.status, 429);

      // Polling & general GET routes MUST NOT send any commands to Redis
      const callsBeforePolling = mockClients.reduce((sum, c) => sum + c.callCalls.length, 0);
      const pollRes = await fetch(`${url2}/api/notifications`);
      const docRes = await fetch(`${url2}/api/doctors`);
      assert.equal(pollRes.status, 200);
      assert.equal(docRes.status, 200);
      const callsAfterPolling = mockClients.reduce((sum, c) => sum + c.callCalls.length, 0);
      assert.equal(callsAfterPolling, callsBeforePolling);

      // B. Redis failure MUST fail closed with 503 (never pass through)
      const brokenClient = createSharedMockRedisCommandClient(sharedCounts);
      brokenClient.call = async (...args) => {
        if (String(args[0]).toUpperCase() === "SCRIPT") return "sha-broken";
        throw new Error("Redis connection reset");
      };
      const brokenLimiters = createRateLimiters({
        redisUrl: "rediss://default:tok@mock.upstash.io:6379",
        requireRedis: true,
        createRedisClient: () => brokenClient,
      });
      const appBroken = express();
      appBroken.post("/api/auth/login", brokenLimiters.authLimiter, (req, res) => res.json({ ok: true }));
      const sBroken = http.createServer(appBroken);
      await new Promise((r) => sBroken.listen(0, "127.0.0.1", r));
      try {
        const failClosedRes = await fetch(`http://127.0.0.1:${sBroken.address().port}/api/auth/login`, {
          method: "POST",
        });
        assert.equal(failClosedRes.status, 503);
      } finally {
        await new Promise((r) => sBroken.close(r));
      }

      // C. Missing Redis when requireRedis=true MUST fail closed with 503 (never fall back to MemoryStore)
      const missingRedisLimiters = createRateLimiters({
        redisUrl: "",
        requireRedis: true,
      });
      const appMissing = express();
      appMissing.post("/api/auth/login", missingRedisLimiters.authLimiter, (req, res) => res.json({ ok: true }));
      const sMissing = http.createServer(appMissing);
      await new Promise((r) => sMissing.listen(0, "127.0.0.1", r));
      try {
        const missingRes = await fetch(`http://127.0.0.1:${sMissing.address().port}/api/auth/login`, {
          method: "POST",
        });
        assert.equal(missingRes.status, 503);
      } finally {
        await new Promise((r) => sMissing.close(r));
      }
    } finally {
      await new Promise((r) => s1.close(r));
      await new Promise((r) => s2.close(r));
      await closeRateLimitRedis();
    }
  });

  await t.test("6. Profile and private uploads fail closed with 503 in deployed mode without writing to ephemeral disk", async () => {
    process.env.VERCEL = "1";
    process.env.NODE_ENV = "production";
    clearBackendCache();

    const { persistProfileImage } = require("../services/uploadService");
    const { storePrivateDocumentFile, validateUploadedPrivateDocumentFile } = require("../services/privateStorage");

    const tmpUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "dm-vercel-upload-check-"));
    try {
      const pngFile = {
        originalname: "avatar.png",
        mimetype: "image/png",
        size: PNG_MAGIC_BYTES.length,
        buffer: PNG_MAGIC_BYTES,
      };

      await assert.rejects(
        () =>
          persistProfileImage(pngFile, {
            isDeployed: true,
            hasCloudinary: false,
            uploadDir: tmpUploadDir,
          }),
        (err) => err.statusCode === 503
      );

      const validatedDoc = validateUploadedPrivateDocumentFile(pngFile);
      assert.equal(validatedDoc.ok, true);
      await assert.rejects(
        () =>
          storePrivateDocumentFile({
            file: pngFile,
            validatedFile: validatedDoc,
            ownerId: 1,
            bucket: "medical_record",
            isProduction: true,
            hasCloudinary: false,
            cloudinary: null,
            localDir: tmpUploadDir,
          }),
        (err) => err.statusCode === 503
      );

      assert.deepEqual(fs.readdirSync(tmpUploadDir), []);
    } finally {
      fs.rmSync(tmpUploadDir, { recursive: true, force: true });
    }
  });

  await t.test("7. Phase 1B Rate limiter handles Redis cold-start queue, timeouts, and permanent outages fail-closed", async () => {
    delete process.env.VERCEL;
    process.env.NODE_ENV = "test";
    clearBackendCache();

    const { createRateLimiters, closeRateLimitRedis } = require("../middleware/rateLimitMiddleware");

    // Helper: creates a mock ioredis client supporting connecting -> ready transition with queued offline commands
    function createColdStartMockRedisClient(sharedCounts, { connectDelayMs = 60, hangCommands = false, permanentOutage = false } = {}) {
      const delegate = createSharedMockRedisCommandClient(sharedCounts);
      const client = new EventEmitter();
      client.status = permanentOutage ? "end" : connectDelayMs > 0 ? "connecting" : "ready";
      const offlineQueue = [];
      let timer = null;

      function flushQueue() {
        while (offlineQueue.length > 0) {
          const item = offlineQueue.shift();
          Promise.resolve(delegate.call(...item.args)).then(item.resolve, item.reject);
        }
      }

      if (!permanentOutage && connectDelayMs > 0) {
        timer = setTimeout(() => {
          if (client.status === "end") return;
          client.status = "ready";
          client.emit("connect");
          client.emit("ready");
          flushQueue();
        }, connectDelayMs);
        timer.unref();
      }

      client.call = (...args) => {
        if (hangCommands) {
          return new Promise(() => {});
        }
        if (client.status === "end" || permanentOutage) {
          return Promise.reject(new Error("Connection is closed."));
        }
        if (client.status !== "ready") {
          return new Promise((resolve, reject) => {
            offlineQueue.push({ args, resolve, reject });
          });
        }
        return delegate.call(...args);
      };

      client.quit = async () => {
        if (timer) clearTimeout(timer);
        client.status = "end";
        while (offlineQueue.length > 0) {
          offlineQueue.shift().reject(new Error("Connection is closed."));
        }
        return "OK";
      };

      client.disconnect = () => {
        if (timer) clearTimeout(timer);
        client.status = "end";
        while (offlineQueue.length > 0) {
          offlineQueue.shift().reject(new Error("Connection is closed."));
        }
      };

      return client;
    }

    // A. Delayed cold-start (connecting -> ready): first login and OTP requests during cold start succeed and enforce limits
    const coldCounts = new Map();
    const coldLimiters = createRateLimiters({
      redisUrl: "rediss://default:tok@mock.upstash.io:6379",
      requireRedis: true,
      createRedisClient: () => createColdStartMockRedisClient(coldCounts, { connectDelayMs: 60 }),
      commandTimeoutMs: 1000,
    });
    const appCold = express();
    appCold.post("/api/auth/login", coldLimiters.authLimiter, (req, res) => res.json({ ok: true }));
    appCold.post("/api/guest/request-otp", coldLimiters.otpRequestLimiter, (req, res) => res.json({ ok: true }));
    const sCold = http.createServer(appCold);
    await new Promise((r) => sCold.listen(0, "127.0.0.1", r));

    try {
      const base = `http://127.0.0.1:${sCold.address().port}`;
      // Fire first login and first OTP simultaneously while Redis client is still in "connecting" state
      const [firstLoginRes, firstOtpRes] = await Promise.all([
        fetch(`${base}/api/auth/login`, { method: "POST" }),
        fetch(`${base}/api/guest/request-otp`, { method: "POST" }),
      ]);
      assert.equal(firstLoginRes.status, 200);
      assert.equal(firstOtpRes.status, 200);

      // 4 more OTP requests (total 5) succeed; 6th returns 429 proving shared cold-start counts were recorded
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${base}/api/guest/request-otp`, { method: "POST" });
        assert.equal(res.status, 200);
      }
      const otpBlocked = await fetch(`${base}/api/guest/request-otp`, { method: "POST" });
      assert.equal(otpBlocked.status, 429);
    } finally {
      await new Promise((r) => sCold.close(r));
      await coldLimiters.sharedRedisClient.quit();
    }

    // B. Permanent outage (status === "end") fails closed with 503
    const deadLimiters = createRateLimiters({
      redisUrl: "rediss://default:tok@mock.upstash.io:6379",
      requireRedis: true,
      createRedisClient: () => createColdStartMockRedisClient(new Map(), { permanentOutage: true }),
      commandTimeoutMs: 250,
    });
    const appDead = express();
    appDead.post("/api/auth/login", deadLimiters.authLimiter, (req, res) => res.json({ ok: true }));
    appDead.post("/api/guest/request-otp", deadLimiters.otpRequestLimiter, (req, res) => res.json({ ok: true }));
    const sDead = http.createServer(appDead);
    await new Promise((r) => sDead.listen(0, "127.0.0.1", r));

    try {
      const base = `http://127.0.0.1:${sDead.address().port}`;
      const deadLogin = await fetch(`${base}/api/auth/login`, { method: "POST" });
      const deadOtp = await fetch(`${base}/api/guest/request-otp`, { method: "POST" });
      assert.equal(deadLogin.status, 503);
      assert.equal(deadOtp.status, 503);
    } finally {
      await new Promise((r) => sDead.close(r));
      await deadLimiters.sharedRedisClient.quit();
    }

    // C. Command timeout fails closed quickly with 503 instead of hanging
    const hangLimiters = createRateLimiters({
      redisUrl: "rediss://default:tok@mock.upstash.io:6379",
      requireRedis: true,
      createRedisClient: () => createColdStartMockRedisClient(new Map(), { connectDelayMs: 0, hangCommands: true }),
      commandTimeoutMs: 120,
    });
    const appHang = express();
    appHang.post("/api/auth/login", hangLimiters.authLimiter, (req, res) => res.json({ ok: true }));
    const sHang = http.createServer(appHang);
    await new Promise((r) => sHang.listen(0, "127.0.0.1", r));

    try {
      const t0 = Date.now();
      const hangRes = await fetch(`http://127.0.0.1:${sHang.address().port}/api/auth/login`, {
        method: "POST",
      });
      const elapsed = Date.now() - t0;
      assert.equal(hangRes.status, 503);
      assert.ok(elapsed < 600, `Expected bounded timeout < 600ms, got ${elapsed}ms`);
    } finally {
      await new Promise((r) => sHang.close(r));
      await hangLimiters.sharedRedisClient.quit();
      await closeRateLimitRedis();
    }
  });

  await t.test("8. Phase 1B Signaling awaits pub/sub & subscription readiness before fetchSockets and fails closed on outage", async () => {
    delete process.env.VERCEL;
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.VIDEO_CONSULTATION_ENABLED = "true";
    process.env.DATABASE_URL = "";

    const mockPool = {
      on() {},
      async query(sql, params) {
        const text = String(sql);
        if (text.includes("FROM public.users u")) {
          const userId = Number(params?.[0]);
          return {
            rows: [
              {
                id: userId,
                role: userId === 10 ? "doctor" : "patient",
                password_hash: "mock",
                token_version: 1,
                doctor_verification_status: userId === 10 ? "approved" : null,
              },
            ],
          };
        }
        if (text.includes("FROM public.appointments a")) {
          const pktNow = new Date(Date.now() + 5 * 3600 * 1000);
          const pktDate = pktNow.toISOString().slice(0, 10);
          const pktTime = `${pktNow.toISOString().slice(11, 16)}:00`;
          return {
            rows: [
              {
                id: 777,
                patient_id: 20,
                patient_user_id: 20,
                doctor_id: 10,
                doctor_user_id: 10,
                patient_name: "Test Patient",
                doctor_name: "Dr. Test",
                consultation_mode: "online_video",
                status: "confirmed",
                doctor_is_verified: true,
                doctor_verification_status: "approved",
                appointment_date: pktDate,
                appointment_time: pktTime,
                is_future: false,
                video_call_status: "waiting",
                video_doctor_ready_at: null,
                video_patient_waiting_at: new Date().toISOString(),
                in_join_window: true,
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const origLoad = Module._load;
    Module._load = function patchedLoad(request) {
      if (request === "pg") {
        return {
          Pool: function MockPgPool() {
            return mockPool;
          },
        };
      }
      return origLoad.apply(this, arguments);
    };

    try {
      const { computeSessionVersion } = require("../utils/jwtUtils");
      const sv = computeSessionVersion("mock", 1);
      const doctorToken = jwt.sign({ id: 10, role: "doctor", sv }, TEST_JWT_SECRET);
      const patientToken = jwt.sign({ id: 20, role: "patient", sv }, TEST_JWT_SECRET);

      // A. Delayed pubClient + subClient + subscribe/psubscribe: fetchSockets runs ONLY after readiness settles
      const hub = createMockPubSubHub();
      const orderEvents = [];
      let createdCount = 0;

      function createDelayedAdapterPubSubClient() {
        const base = hub.createClient();
        const role = createdCount % 2 === 0 ? "pub" : "sub";
        createdCount += 1;

        base.duplicate = () => createDelayedAdapterPubSubClient();
        base.status = "connecting";
        const delayMs = role === "pub" ? 30 : 70;
        const readyTimer = setTimeout(() => {
          if (base.status === "end") return;
          base.status = "ready";
          orderEvents.push(`${role}:ready`);
          base.emit("connect");
          base.emit("ready");
        }, delayMs);
        readyTimer.unref();

        const origSub = base.subscribe.bind(base);
        base.subscribe = async (...args) => {
          await new Promise((r) => setTimeout(r, 90));
          const res = await origSub(...args);
          orderEvents.push(`${role}:subscribe_settled`);
          return res;
        };

        const origPsub = base.psubscribe.bind(base);
        base.psubscribe = async (...args) => {
          await new Promise((r) => setTimeout(r, 90));
          const res = await origPsub(...args);
          orderEvents.push(`${role}:psubscribe_settled`);
          return res;
        };

        return base;
      }

      const sA = http.createServer();
      const sB = http.createServer();
      await Promise.all([
        new Promise((r) => sA.listen(0, "127.0.0.1", r)),
        new Promise((r) => sB.listen(0, "127.0.0.1", r)),
      ]);

      let ioA;
      let ioB;
      let docSock;
      let patSock;

      try {
        clearBackendCache();
        ioA = require("../services/signalingService").attachVideoSignaling(sA, {
          jwtSecret: TEST_JWT_SECRET,
          redisUrl: "rediss://default:tok@mock.upstash.io:6379",
          requireRedis: true,
          redisReadyTimeoutMs: 1500,
          createRedisClient: createDelayedAdapterPubSubClient,
        });

        clearBackendCache();
        ioB = require("../services/signalingService").attachVideoSignaling(sB, {
          jwtSecret: TEST_JWT_SECRET,
          redisUrl: "rediss://default:tok@mock.upstash.io:6379",
          requireRedis: true,
          redisReadyTimeoutMs: 1500,
          createRedisClient: createDelayedAdapterPubSubClient,
        });

        // Spy on instance A fetchSockets order
        const nspA = ioA.of("/video-signaling");
        const origFetchSocketsA = nspA.adapter.fetchSockets.bind(nspA.adapter);
        nspA.adapter.fetchSockets = async (...args) => {
          orderEvents.push("adapterA:fetchSockets");
          return origFetchSocketsA(...args);
        };

        docSock = ioClient(`http://127.0.0.1:${sA.address().port}/video-signaling`, {
          path: "/socket.io",
          transports: ["websocket"],
          auth: { token: doctorToken },
        });
        await new Promise((resolve, reject) => {
          docSock.once("connect", resolve);
          docSock.once("connect_error", reject);
        });

        const docAck = await new Promise((resolve) =>
          docSock.emit("consultation:join", { appointmentId: 777 }, resolve)
        );
        assert.equal(docAck.ok, true);

        const fetchIdx = orderEvents.indexOf("adapterA:fetchSockets");
        const subReadyIdx = orderEvents.indexOf("sub:ready");
        const subIdx = orderEvents.indexOf("sub:subscribe_settled");
        const psubIdx = orderEvents.indexOf("sub:psubscribe_settled");
        assert.ok(fetchIdx > -1 && subReadyIdx > -1 && subIdx > -1 && psubIdx > -1);
        assert.ok(
          fetchIdx > subReadyIdx && fetchIdx > subIdx && fetchIdx > psubIdx,
          `Expected fetchSockets after sub ready/subscribe/psubscribe, got ${JSON.stringify(orderEvents)}`
        );

        // Patient joins on instance B and sees doctor from instance A
        patSock = ioClient(`http://127.0.0.1:${sB.address().port}/video-signaling`, {
          path: "/socket.io",
          transports: ["websocket"],
          auth: { token: patientToken },
        });
        await new Promise((resolve, reject) => {
          patSock.once("connect", resolve);
          patSock.once("connect_error", reject);
        });
        const patAck = await new Promise((resolve) =>
          patSock.emit("consultation:join", { appointmentId: 777 }, resolve)
        );
        assert.equal(patAck.ok, true);
        assert.equal(patAck.peerPresent, true);
      } finally {
        docSock?.disconnect();
        patSock?.disconnect();
        if (ioA) await new Promise((r) => ioA.close(() => r()));
        if (ioB) await new Promise((r) => ioB.close(() => r()));
        await new Promise((r) => sA.close(r));
        await new Promise((r) => sB.close(r));
      }

      // B. Unreachable / hanging Redis readiness fails closed with SIGNALING_UNAVAILABLE within bounded timeout
      const sDead = http.createServer();
      await new Promise((r) => sDead.listen(0, "127.0.0.1", r));
      let ioDead;
      let deadSock;
      let deadFetchCalled = false;

      try {
        clearBackendCache();
        ioDead = require("../services/signalingService").attachVideoSignaling(sDead, {
          jwtSecret: TEST_JWT_SECRET,
          redisUrl: "rediss://default:tok@mock.upstash.io:6379",
          requireRedis: true,
          redisReadyTimeoutMs: 150,
          createRedisClient: () => {
            const makeStuck = () => {
              const client = hub.createClient();
              client.status = "connecting"; // never becomes ready
              client.duplicate = makeStuck;
              return client;
            };
            return makeStuck();
          },
        });
        const nspDead = ioDead.of("/video-signaling");
        const origDeadFetch = nspDead.adapter.fetchSockets.bind(nspDead.adapter);
        nspDead.adapter.fetchSockets = async (...args) => {
          deadFetchCalled = true;
          return origDeadFetch(...args);
        };

        deadSock = ioClient(`http://127.0.0.1:${sDead.address().port}/video-signaling`, {
          path: "/socket.io",
          transports: ["websocket"],
          auth: { token: doctorToken },
        });
        await new Promise((resolve, reject) => {
          deadSock.once("connect", resolve);
          deadSock.once("connect_error", reject);
        });

        const t0 = Date.now();
        const deadAck = await new Promise((resolve) =>
          deadSock.emit("consultation:join", { appointmentId: 777 }, resolve)
        );
        const elapsed = Date.now() - t0;
        assert.equal(deadAck.ok, false);
        assert.equal(deadAck.code, "SIGNALING_UNAVAILABLE");
        assert.equal(deadFetchCalled, false);
        assert.ok(elapsed < 600, `Expected bounded readiness failure < 600ms, got ${elapsed}ms`);
      } finally {
        deadSock?.disconnect();
        if (ioDead) await new Promise((r) => ioDead.close(() => r()));
        await new Promise((r) => sDead.close(r));
      }

      // C. Local dev mode (no REDIS_URL, requireRedis=false) joins normally without Redis
      const sLocal = http.createServer();
      await new Promise((r) => sLocal.listen(0, "127.0.0.1", r));
      let ioLocal;
      let localSock;

      try {
        clearBackendCache();
        ioLocal = require("../services/signalingService").attachVideoSignaling(sLocal, {
          jwtSecret: TEST_JWT_SECRET,
          redisUrl: "",
          requireRedis: false,
        });
        localSock = ioClient(`http://127.0.0.1:${sLocal.address().port}/video-signaling`, {
          path: "/socket.io",
          transports: ["websocket"],
          auth: { token: doctorToken },
        });
        await new Promise((resolve, reject) => {
          localSock.once("connect", resolve);
          localSock.once("connect_error", reject);
        });
        const localAck = await new Promise((resolve) =>
          localSock.emit("consultation:join", { appointmentId: 777 }, resolve)
        );
        assert.equal(localAck.ok, true);
        assert.equal(ioLocal.redisState.enabled, false);
      } finally {
        localSock?.disconnect();
        if (ioLocal) await new Promise((r) => ioLocal.close(() => r()));
        await new Promise((r) => sLocal.close(r));
      }
    } finally {
      Module._load = origLoad;
    }
  });

  await t.test("9. Phase 1B Cross-instance tab takeover delivers consultation:superseded before REMOTE_DISCONNECT", async () => {
    delete process.env.VERCEL;
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.VIDEO_CONSULTATION_ENABLED = "true";
    process.env.DATABASE_URL = "";

    const mockPool = {
      on() {},
      async query(sql, params) {
        const text = String(sql);
        if (text.includes("FROM public.users u")) {
          const userId = Number(params?.[0]);
          return {
            rows: [
              {
                id: userId,
                role: "doctor",
                password_hash: "mock",
                token_version: 1,
                doctor_verification_status: "approved",
              },
            ],
          };
        }
        if (text.includes("FROM public.appointments a")) {
          const pktNow = new Date(Date.now() + 5 * 3600 * 1000);
          const pktDate = pktNow.toISOString().slice(0, 10);
          const pktTime = `${pktNow.toISOString().slice(11, 16)}:00`;
          return {
            rows: [
              {
                id: 777,
                patient_id: 20,
                patient_user_id: 20,
                doctor_id: 10,
                doctor_user_id: 10,
                patient_name: "Test Patient",
                doctor_name: "Dr. Test",
                consultation_mode: "online_video",
                status: "confirmed",
                doctor_is_verified: true,
                doctor_verification_status: "approved",
                appointment_date: pktDate,
                appointment_time: pktTime,
                is_future: false,
                video_call_status: "waiting",
                video_doctor_ready_at: null,
                video_patient_waiting_at: new Date().toISOString(),
                in_join_window: true,
              },
            ],
          };
        }
        return { rows: [] };
      },
    };

    const origLoad = Module._load;
    Module._load = function patchedLoad(request) {
      if (request === "pg") {
        return {
          Pool: function MockPgPool() {
            return mockPool;
          },
        };
      }
      return origLoad.apply(this, arguments);
    };

    const hub = createMockPubSubHub();
    const sA = http.createServer();
    const sB = http.createServer();
    await Promise.all([
      new Promise((r) => sA.listen(0, "127.0.0.1", r)),
      new Promise((r) => sB.listen(0, "127.0.0.1", r)),
    ]);

    let ioA;
    let ioB;
    let tab1;
    let tab2;

    try {
      clearBackendCache();
      ioA = require("../services/signalingService").attachVideoSignaling(sA, {
        jwtSecret: TEST_JWT_SECRET,
        redisUrl: "rediss://default:tok@mock.upstash.io:6379",
        requireRedis: true,
        createRedisClient: () => hub.createClient(),
      });

      clearBackendCache();
      ioB = require("../services/signalingService").attachVideoSignaling(sB, {
        jwtSecret: TEST_JWT_SECRET,
        redisUrl: "rediss://default:tok@mock.upstash.io:6379",
        requireRedis: true,
        createRedisClient: () => hub.createClient(),
      });

      const { computeSessionVersion } = require("../utils/jwtUtils");
      const sv = computeSessionVersion("mock", 1);
      const doctorToken = jwt.sign({ id: 10, role: "doctor", sv }, TEST_JWT_SECRET);

      tab1 = ioClient(`http://127.0.0.1:${sA.address().port}/video-signaling`, {
        path: "/socket.io",
        transports: ["websocket"],
        auth: { token: doctorToken },
      });
      await new Promise((resolve, reject) => {
        tab1.once("connect", resolve);
        tab1.once("connect_error", reject);
      });
      const ack1 = await new Promise((resolve) =>
        tab1.emit("consultation:join", { appointmentId: 777 }, resolve)
      );
      assert.equal(ack1.ok, true);

      const tab1Timeline = [];
      let tab1SupersededPayload = null;
      const tab1Done = new Promise((resolve) => {
        tab1.on("consultation:superseded", (payload) => {
          tab1SupersededPayload = payload;
          tab1Timeline.push("consultation:superseded");
        });
        tab1.once("disconnect", (reason) => {
          tab1Timeline.push(`disconnect:${reason}`);
          resolve(reason);
        });
      });

      tab2 = ioClient(`http://127.0.0.1:${sB.address().port}/video-signaling`, {
        path: "/socket.io",
        transports: ["websocket"],
        auth: { token: doctorToken },
      });
      let tab2Superseded = false;
      tab2.on("consultation:superseded", () => {
        tab2Superseded = true;
      });
      await new Promise((resolve, reject) => {
        tab2.once("connect", resolve);
        tab2.once("connect_error", reject);
      });
      const ack2 = await new Promise((resolve) =>
        tab2.emit("consultation:join", { appointmentId: 777 }, resolve)
      );
      assert.equal(ack2.ok, true);

      const disconnectReason = await tab1Done;
      assert.equal(disconnectReason, "io server disconnect");
      assert.equal(tab1SupersededPayload?.appointmentId, 777);
      assert.deepEqual(tab1Timeline, ["consultation:superseded", "disconnect:io server disconnect"]);
      assert.equal(tab2.connected, true);
      assert.equal(tab2Superseded, false);
    } finally {
      tab1?.disconnect();
      tab2?.disconnect();
      if (ioA) await new Promise((r) => ioA.close(() => r()));
      if (ioB) await new Promise((r) => ioB.close(() => r()));
      await new Promise((r) => sA.close(r));
      await new Promise((r) => sB.close(r));
      Module._load = origLoad;
    }
  });
});
