const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Module = require("node:module");
const EventEmitter = require("node:events");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const { io: ioClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);

const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase8-suite2-32chars";
const TEST_PASSWORD_HASH = bcrypt.hashSync("TrackPass#2026", 4);

const { signAuthToken } = require("../utils/jwtUtils");

function clearBackendRequireCache() {
  const backendRoot = path.resolve(__dirname, "..");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot)) {
      delete require.cache[key];
    }
  }
}

function createMockPubSubHub() {
  const exactSubscribers = new Map();
  const patternSubscribers = new Set();

  function patternToRegex(pattern) {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".");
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
      for (const ch of subs) exactSubscribers.get(ch)?.delete(client);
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

function loadSocketHarness(queryHandler) {
  const envBackup = {
    DISABLE_SERVER_LISTEN: process.env.DISABLE_SERVER_LISTEN,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    VERCEL: process.env.VERCEL,
    APP_ENV: process.env.APP_ENV,
    VIDEO_CONSULTATION_ENABLED: process.env.VIDEO_CONSULTATION_ENABLED,
    REQUIRE_SHARED_REDIS: process.env.REQUIRE_SHARED_REDIS,
  };

  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  delete process.env.DATABASE_URL;
  delete process.env.NEON_DATABASE_URL;
  delete process.env.REDIS_URL;
  delete process.env.VERCEL;
  delete process.env.APP_ENV;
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
    const signalingService = require("../services/signalingService");
    const deliveryTrackingService = require("../services/deliveryTrackingService");
    const marketplaceService = require("../services/marketplaceService");
    loaded = { app, signalingService, deliveryTrackingService, marketplaceService };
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

function makeJwt({ id, role, name, phone, tokenVersion = "1" }) {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  try {
    return signAuthToken({
      id,
      role,
      name,
      phone,
      password: TEST_PASSWORD_HASH,
      token_version: tokenVersion,
    });
  } finally {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
}

function connectSocket(baseUrl, namespacePath, token) {
  return new Promise((resolve, reject) => {
    const sock = ioClient(`${baseUrl}${namespacePath}`, {
      path: "/socket.io",
      transports: ["websocket"],
      upgrade: false,
      reconnection: false,
      auth: token ? { token } : undefined,
    });
    const timer = setTimeout(() => {
      sock.disconnect();
      reject(new Error(`Timeout connecting ${namespacePath}`));
    }, 3000);
    sock.once("connect", () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("connect_error", (err) => {
      clearTimeout(timer);
      sock.disconnect();
      reject(err);
    });
  });
}

function emitAck(sock, event, payload) {
  return new Promise((resolve) => {
    sock.emit(event, payload, (res) => resolve(res));
  });
}

function waitForEvent(sock, eventName, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${eventName}`)), timeoutMs);
    sock.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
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
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

function createStatefulTrackingWorld() {
  const state = {
    users: {
      10: { id: 10, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
      11: { id: 11, role: "patient", password_hash: TEST_PASSWORD_HASH, token_version: "1" },
      20: { id: 20, role: "pharmacy", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
      40: { id: 40, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
      41: { id: 41, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "approved" },
      42: { id: 42, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "pending" },
      43: { id: 43, role: "rider", password_hash: TEST_PASSWORD_HASH, token_version: "1", partnerStatus: "suspended" },
      60: { id: 60, role: "doctor", password_hash: TEST_PASSWORD_HASH, token_version: "1", doctor_verification_status: "approved" },
    },
    patientsByUser: { 10: 100, 11: 101 },
    pharmacies: {
      7: {
        id: 7,
        user_id: 20,
        pharmacy_name: "Khyber Pharmacy",
        address: "Saddar, Peshawar",
        latitude: 34.0056,
        longitude: 71.5453,
        verification_status: "approved",
        is_active: true,
      },
    },
    riders: {
      201: { id: 201, user_id: 40, full_name: "Rider One", phone: "03001112201", verification_status: "approved", is_available: true, service_type: "both" },
      202: { id: 202, user_id: 41, full_name: "Rider Two", phone: "03001112202", verification_status: "approved", is_available: true, service_type: "both" },
      203: { id: 203, user_id: 42, full_name: "Pending Rider", phone: "03001112203", verification_status: "pending", is_available: true, service_type: "both" },
      204: { id: 204, user_id: 43, full_name: "Suspended Rider", phone: "03001112204", verification_status: "suspended", is_available: false, service_type: "both" },
    },
    locationPrefs: {
      100: {
        address: "Hayatabad Phase 2, Peshawar",
        latitude: 33.9965,
        longitude: 71.4342,
        consent_granted: true,
        consent_granted_at: "2026-12-30T10:00:00Z",
        revoked_at: null,
        updated_at: "2026-12-30T10:00:00Z",
      },
    },
    orders: {
      501: {
        id: 501,
        order_reference: "RXORD-501",
        patient_id: 100,
        pharmacy_id: 7,
        fulfillment_mode: "home_delivery",
        delivery_address: "Hayatabad Phase 2, Peshawar",
        delivery_latitude: 33.9965,
        delivery_longitude: 71.4342,
        location_sharing_enabled: true,
        assigned_rider_id: 201,
        status: "rider_assigned",
        created_at: "2026-12-30T10:05:00Z",
      },
    },
    bookings: {},
    assignments: {
      9001: {
        id: 9001,
        assignment_type: "pharmacy_delivery",
        reference_id: 501,
        reference_code: "RXORD-501",
        rider_id: 201,
        patient_id: 100,
        partner_name: "Khyber Pharmacy",
        pickup_address: "Saddar, Peshawar",
        pickup_latitude: 34.0056,
        pickup_longitude: 71.5453,
        destination_address: "Hayatabad Phase 2, Peshawar",
        destination_latitude: 33.9965,
        destination_longitude: 71.4342,
        patient_location_shared: true,
        rider_latitude: null,
        rider_longitude: null,
        rider_location_updated_at: null,
        tracking_stopped_at: null,
        status: "in_transit",
        scheduled_window: "ASAP",
        created_at: "2026-12-30T10:06:00Z",
        updated_at: "2026-12-30T10:06:00Z",
      },
    },
  };

  async function queryHandler(sql, params = []) {
    if (sql.includes("FROM public.users u")) {
      const u = state.users[Number(params[0])];
      return { rows: u ? [u] : [] };
    }
    if (sql.includes("SELECT verification_status FROM public.")) {
      const u = state.users[Number(params[0])];
      return { rows: u?.partnerStatus ? [{ verification_status: u.partnerStatus }] : [] };
    }
    if (/SELECT id FROM (?:public\.)?patients WHERE user_id/i.test(sql)) {
      const pid = state.patientsByUser[Number(params[0])];
      return { rows: pid ? [{ id: pid }] : [] };
    }
    if (/FROM public\.pharmacies(?:\s+ph)?[\s\S]*ph\.?user_id = \$1/i.test(sql)) {
      const ph = Object.values(state.pharmacies).find((p) => p.user_id === Number(params[0]));
      return { rows: ph ? [ph] : [] };
    }
    if (/FROM public\.delivery_riders(?:\s+r)?[\s\S]*r\.?user_id = \$1/i.test(sql)) {
      const r = Object.values(state.riders).find((item) => item.user_id === Number(params[0]));
      return { rows: r ? [r] : [] };
    }
    // authorizeTrackingJoin
    if (
      sql.includes("FROM public.delivery_assignments da") &&
      sql.includes("INNER JOIN public.patients pt")
    ) {
      const a = state.assignments[Number(params[0])];
      if (!a) return { rows: [] };
      const patUserId = Number(
        Object.entries(state.patientsByUser).find(([, pid]) => pid === a.patient_id)?.[0] || 0
      );
      const rider = state.riders[a.rider_id];
      return {
        rows: [
          {
            id: a.id,
            status: a.status,
            patient_location_shared: a.patient_location_shared,
            patient_user_id: patUserId,
            rider_user_id: rider?.user_id,
            rider_verification_status: rider?.verification_status,
          },
        ],
      };
    }
    // Patient location preference SELECT
    if (sql.includes("FROM public.patient_location_preferences")) {
      const pref = state.locationPrefs[Number(params[0])];
      return { rows: pref ? [pref] : [] };
    }
    // Patient location preference revoke/save upsert
    if (sql.includes("INSERT INTO public.patient_location_preferences")) {
      const patientId = Number(params[0]);
      const prev = state.locationPrefs[patientId] || {};
      const isRevoke = sql.includes("FALSE");
      state.locationPrefs[patientId] = isRevoke
        ? {
            address: params[1] || prev.address || null,
            latitude: null,
            longitude: null,
            consent_granted: false,
            consent_granted_at: prev.consent_granted_at || null,
            revoked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }
        : {
            address: params[1] || prev.address || null,
            latitude: params[2],
            longitude: params[3],
            consent_granted: true,
            consent_granted_at: new Date().toISOString(),
            revoked_at: null,
            updated_at: new Date().toISOString(),
          };
      return { rows: [], rowCount: 1 };
    }
    // Revocation cleanup on pharmacy_orders
    if (sql.includes("UPDATE public.pharmacy_orders") && sql.includes("location_sharing_enabled = FALSE")) {
      const patientId = Number(params[0]);
      for (const ord of Object.values(state.orders)) {
        if (
          ord.patient_id === patientId &&
          !["delivered", "cancelled", "rejected"].includes(ord.status)
        ) {
          ord.location_sharing_enabled = false;
          ord.delivery_latitude = null;
          ord.delivery_longitude = null;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE public.laboratory_bookings") && sql.includes("location_sharing_enabled = FALSE")) {
      return { rows: [], rowCount: 0 };
    }
    // Revocation cleanup on delivery_assignments RETURNING id
    if (
      sql.includes("UPDATE public.delivery_assignments") &&
      sql.includes("SET patient_location_shared = FALSE")
    ) {
      const patientId = Number(params[0]);
      const affected = [];
      for (const a of Object.values(state.assignments)) {
        if (a.patient_id === patientId && !["completed", "cancelled"].includes(a.status)) {
          a.patient_location_shared = false;
          a.destination_latitude = null;
          a.destination_longitude = null;
          affected.push({ id: a.id });
        }
      }
      return { rows: affected, rowCount: affected.length };
    }
    // Patient REST active tracking list (mirrors SQL CASE masking)
    if (
      sql.includes("FROM public.delivery_assignments") &&
      sql.includes("WHERE patient_id = $1") &&
      sql.includes("ORDER BY updated_at DESC")
    ) {
      const patientId = Number(params[0]);
      const rows = Object.values(state.assignments)
        .filter((a) => a.patient_id === patientId)
        .map((a) => {
          const isTerm = a.status === "completed" || a.status === "cancelled";
          return {
            ...a,
            destination_latitude:
              isTerm || !a.patient_location_shared ? null : a.destination_latitude,
            destination_longitude:
              isTerm || !a.patient_location_shared ? null : a.destination_longitude,
            rider_latitude: isTerm ? null : a.rider_latitude,
            rider_longitude: isTerm ? null : a.rider_longitude,
          };
        });
      return { rows };
    }
    // Rider dashboard
    if (sql.includes("FROM public.delivery_assignments") && sql.includes("WHERE rider_id = $1")) {
      const riderId = Number(params[0]);
      const rows = Object.values(state.assignments)
        .filter((a) => a.rider_id === riderId)
        .map((a) => {
          const isTerm = a.status === "completed" || a.status === "cancelled";
          return {
            ...a,
            destination_latitude:
              isTerm || !a.patient_location_shared ? null : a.destination_latitude,
            destination_longitude:
              isTerm || !a.patient_location_shared ? null : a.destination_longitude,
            rider_latitude: isTerm ? null : a.rider_latitude,
            rider_longitude: isTerm ? null : a.rider_longitude,
          };
        });
      return { rows };
    }
    // updateRiderAssignmentLocation
    if (
      sql.includes("UPDATE public.delivery_assignments") &&
      sql.includes("SET rider_latitude = $3")
    ) {
      const [id, riderId, lat, lng] = params;
      const a = state.assignments[Number(id)];
      if (
        !a ||
        a.rider_id !== Number(riderId) ||
        !["accepted", "picking_up", "in_transit", "arrived"].includes(a.status)
      ) {
        return { rows: [] };
      }
      a.rider_latitude = lat;
      a.rider_longitude = lng;
      a.rider_location_updated_at = new Date().toISOString();
      return {
        rows: [
          {
            id: a.id,
            status: a.status,
            rider_location_updated_at: a.rider_location_updated_at,
          },
        ],
      };
    }
    // updateRiderAssignmentStatus lock
    if (
      sql.includes("SELECT * FROM public.delivery_assignments WHERE id = $1 AND rider_id = $2 FOR UPDATE")
    ) {
      const a = state.assignments[Number(params[0])];
      return { rows: a && a.rider_id === Number(params[1]) ? [a] : [] };
    }
    if (
      sql.includes("UPDATE public.delivery_assignments") &&
      sql.includes("SET status = $3")
    ) {
      const [id, riderId, nextStatus, isTerminal] = params;
      const a = state.assignments[Number(id)];
      if (!a || a.rider_id !== Number(riderId)) return { rows: [] };
      a.status = nextStatus;
      if (isTerminal) {
        a.patient_location_shared = false;
        a.destination_latitude = null;
        a.destination_longitude = null;
        a.rider_latitude = null;
        a.rider_longitude = null;
        a.tracking_stopped_at = new Date().toISOString();
      }
      return { rows: [{ ...a }] };
    }
    if (sql.includes("UPDATE public.pharmacy_orders") && sql.includes("WHERE id = $1 AND status NOT IN")) {
      const ord = state.orders[Number(params[0])];
      if (ord && !["delivered", "cancelled", "rejected"].includes(ord.status)) {
        ord.status = params[1];
        return { rows: [{ id: ord.id }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    // updatePharmacyOrder + rider reassignment
    if (sql.includes("FROM public.pharmacy_orders WHERE id = $1 AND pharmacy_id = $2 FOR UPDATE")) {
      const ord = state.orders[Number(params[0])];
      return { rows: ord && ord.pharmacy_id === Number(params[1]) ? [ord] : [] };
    }
    if (
      /SELECT id, status, rider_id\s+FROM public\.delivery_assignments/i.test(sql) &&
      sql.includes("assignment_type = $1 AND reference_id = $2")
    ) {
      const a = Object.values(state.assignments).find(
        (x) => x.assignment_type === params[0] && x.reference_id === Number(params[1])
      );
      return { rows: a ? [{ id: a.id, status: a.status, rider_id: a.rider_id }] : [] };
    }
    if (sql.includes("SELECT id, user_id FROM public.delivery_riders")) {
      const r = state.riders[Number(params[0])];
      return {
        rows:
          r &&
          r.verification_status === "approved" &&
          r.is_available &&
          ["pharmacy_delivery", "both"].includes(r.service_type)
            ? [{ id: r.id, user_id: r.user_id }]
            : [],
      };
    }
    if (sql.includes("SELECT user_id FROM public.delivery_riders WHERE id = $1")) {
      const r = state.riders[Number(params[0])];
      return { rows: r ? [{ user_id: r.user_id }] : [] };
    }
    if (sql.includes("INSERT INTO public.delivery_assignments")) {
      const refId = Number(params[0]);
      const existing = Object.values(state.assignments).find(
        (x) => x.assignment_type === "pharmacy_delivery" && x.reference_id === refId
      );
      const target = existing || state.assignments[9001];
      target.rider_id = Number(params[2]);
      target.destination_latitude = params[9];
      target.destination_longitude = params[10];
      target.patient_location_shared = Boolean(params[11]);
      target.rider_latitude = null;
      target.rider_longitude = null;
      target.rider_location_updated_at = null;
      target.tracking_stopped_at = null;
      target.status = "pending_acceptance";
      return { rows: [{ id: target.id }] };
    }
    if (sql.includes("UPDATE public.pharmacy_orders") && sql.includes("SET status = $3")) {
      const ord = state.orders[Number(params[0])];
      if (!ord) return { rows: [] };
      ord.status = params[2];
      ord.assigned_rider_id = params[3];
      if (params[5] === true) {
        ord.location_sharing_enabled = false;
        ord.delivery_latitude = null;
        ord.delivery_longitude = null;
      }
      return { rows: [{ ...ord }] };
    }
    return { rows: [], rowCount: 0 };
  }

  return { state, queryHandler };
}

test("Suite 2: Delivery Tracking Socket.IO Security, Consent Revocation, Reassignment & Fallback", async (t) => {
  const world = createStatefulTrackingWorld();
  const env = loadSocketHarness(world.queryHandler);
  const hub = createMockPubSubHub();
  const httpServer = http.createServer(env.app);
  const io = env.signalingService.attachVideoSignaling(httpServer, {
    jwtSecret: TEST_JWT_SECRET,
    isOriginAllowed: () => true,
    redisUrl: "rediss://default:tok@mock.upstash.io:6379",
    requireRedis: true,
    createRedisClient: hub.createClient,
  });

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  const openSockets = new Set();

  async function dial(namespace, token) {
    const sock = await connectSocket(baseUrl, namespace, token);
    openSockets.add(sock);
    return sock;
  }

  t.after(async () => {
    for (const s of openSockets) {
      try {
        s.disconnect();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(resolve));
    env.restoreEnv();
  });

  const patOwnerJwt = makeJwt({ id: 10, role: "patient", name: "Pat10", phone: "03000000010" });
  const patOtherJwt = makeJwt({ id: 11, role: "patient", name: "Pat11", phone: "03000000011" });
  const rider1Jwt = makeJwt({ id: 40, role: "rider", name: "Rider1", phone: "03001112201" });
  const rider2Jwt = makeJwt({ id: 41, role: "rider", name: "Rider2", phone: "03001112202" });
  const pendingRiderJwt = makeJwt({ id: 42, role: "rider", name: "Pending", phone: "03001112203" });
  const suspendedRiderJwt = makeJwt({ id: 43, role: "rider", name: "Suspended", phone: "03001112204" });
  const doctorJwt = makeJwt({ id: 60, role: "doctor", name: "Doc60", phone: "03000000060" });

  await t.test("1 & 2. /delivery-tracking initializes and rejects missing, invalid & suspended tokens", async () => {
    assert.ok(io._nsps.has("/delivery-tracking"));
    assert.equal(env.deliveryTrackingService.attachDeliveryTrackingNamespace(null), null);

    await assert.rejects(connectSocket(baseUrl, "/delivery-tracking", null), /Authentication required/i);
    await assert.rejects(
      connectSocket(baseUrl, "/delivery-tracking", "invalid.jwt.token"),
      /Invalid or expired authentication token/i
    );
    await assert.rejects(
      connectSocket(baseUrl, "/delivery-tracking", suspendedRiderJwt),
      /suspended/i
    );
  });

  await t.test("3, 4 & 5. Patient & approved assigned rider can join; unauthorized actors rejected", async () => {
    const sPatOwner = await dial("/delivery-tracking", patOwnerJwt);
    const sPatOther = await dial("/delivery-tracking", patOtherJwt);
    const sRider1 = await dial("/delivery-tracking", rider1Jwt);
    const sRider2 = await dial("/delivery-tracking", rider2Jwt);
    const sPendingRider = await dial("/delivery-tracking", pendingRiderJwt);
    const sDoctor = await dial("/delivery-tracking", doctorJwt);

    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, true);
    assert.equal((await emitAck(sRider1, "tracking:join", { assignmentId: 9001 })).ok, true);

    assert.equal((await emitAck(sPatOther, "tracking:join", { assignmentId: 9001 })).ok, false);
    assert.equal((await emitAck(sRider2, "tracking:join", { assignmentId: 9001 })).ok, false);
    assert.equal((await emitAck(sPendingRider, "tracking:join", { assignmentId: 9001 })).ok, false);
    assert.equal((await emitAck(sDoctor, "tracking:join", { assignmentId: 9001 })).ok, false);
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 999999 })).ok, false);
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: "bad" })).ok, false);

    // Live GPS push reaches patient in room, NOT other patient
    let otherSawLocation = false;
    sPatOther.once("tracking:location", () => {
      otherSawLocation = true;
    });
    const locPromise = waitForEvent(sPatOwner, "tracking:location");
    await env.marketplaceService.updateRiderAssignmentLocation({
      userId: 40,
      assignmentId: 9001,
      body: { latitude: 34.001, longitude: 71.501 },
    });
    const locEvt = await locPromise;
    assert.equal(locEvt.assignmentId, 9001);
    assert.equal(locEvt.latitude, 34.001);
    assert.equal(locEvt.longitude, 71.501);
    assert.equal(otherSawLocation, false);

    for (const s of [sPatOwner, sPatOther, sRider1, sRider2, sPendingRider, sDoctor]) {
      s.disconnect();
    }
  });

  await t.test("6. Leave-room stops subsequent tracking events to the departed client", async () => {
    const sPatOwner = await dial("/delivery-tracking", patOwnerJwt);
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, true);
    sPatOwner.emit("tracking:leave", { assignmentId: 9001 });
    await new Promise((r) => setTimeout(r, 40));

    let receivedAfterLeave = false;
    sPatOwner.once("tracking:location", () => {
      receivedAfterLeave = true;
    });
    await env.marketplaceService.updateRiderAssignmentLocation({
      userId: 40,
      assignmentId: 9001,
      body: { latitude: 34.002, longitude: 71.502 },
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(receivedAfterLeave, false);
    sPatOwner.disconnect();
  });

  await t.test("7 & 8. Location consent enforcement & revocation clear coords and push tracking:consent_revoked", async () => {
    const sPatOwner = await dial("/delivery-tracking", patOwnerJwt);
    const sRider1 = await dial("/delivery-tracking", rider1Jwt);
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, true);
    assert.equal((await emitAck(sRider1, "tracking:join", { assignmentId: 9001 })).ok, true);

    // Before revocation: REST active tracking shows destination coords
    const preTrack = await apiJson(baseUrl, "/api/patient/delivery-tracking", {
      token: patOwnerJwt,
    });
    assert.equal(preTrack.status, 200);
    assert.equal(preTrack.data.assignments[0].patient_location_shared, true);
    assert.equal(preTrack.data.assignments[0].destination_latitude, 33.9965);

    const patRevokePromise = waitForEvent(sPatOwner, "tracking:consent_revoked");
    const riderRevokePromise = waitForEvent(sRider1, "tracking:consent_revoked");

    const revokeRes = await apiJson(baseUrl, "/api/patient/location-preference/revoke", {
      method: "POST",
      token: patOwnerJwt,
    });
    assert.equal(revokeRes.status, 200);

    const [patEvt, riderEvt] = await Promise.all([patRevokePromise, riderRevokePromise]);
    assert.deepEqual(patEvt, { assignmentId: 9001, patient_location_shared: false });
    assert.deepEqual(riderEvt, { assignmentId: 9001, patient_location_shared: false });

    // After revocation: preference, order, assignment & REST endpoints return null coords
    const prefRes = await apiJson(baseUrl, "/api/patient/location-preference", {
      token: patOwnerJwt,
    });
    assert.equal(prefRes.data.preference.consent_granted, false);
    assert.equal(prefRes.data.preference.latitude, null);
    assert.equal(prefRes.data.preference.longitude, null);

    const postTrack = await apiJson(baseUrl, "/api/patient/delivery-tracking", {
      token: patOwnerJwt,
    });
    assert.equal(postTrack.data.assignments[0].patient_location_shared, false);
    assert.equal(postTrack.data.assignments[0].destination_latitude, null);
    assert.equal(postTrack.data.assignments[0].destination_longitude, null);

    sPatOwner.disconnect();
    sRider1.disconnect();
  });

  await t.test("9 & 10. Rider reassignment revokes old rider access and grants new rider access without reviving revoked coords", async () => {
    const sPatOwner = await dial("/delivery-tracking", patOwnerJwt);
    const sOldRider = await dial("/delivery-tracking", rider1Jwt);
    const sNewRider = await dial("/delivery-tracking", rider2Jwt);

    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, true);
    assert.equal((await emitAck(sOldRider, "tracking:join", { assignmentId: 9001 })).ok, true);

    const oldStoppedPromise = waitForEvent(sOldRider, "tracking:stopped");
    const patResetPromise = waitForEvent(sPatOwner, "tracking:status");
    const newRiderStatusPromise = waitForEvent(sNewRider, "tracking:status");

    await env.marketplaceService.updatePharmacyOrder({
      userId: 20,
      orderId: 501,
      body: { rider_id: 202 },
    });

    const [oldStopped, patReset, newStatus] = await Promise.all([
      oldStoppedPromise,
      patResetPromise,
      newRiderStatusPromise,
    ]);

    assert.equal(oldStopped.assignmentId, 9001);
    assert.equal(oldStopped.rider_reassigned, true);
    assert.equal(patReset.rider_reassigned, true);
    assert.equal(patReset.rider_latitude, null);
    assert.equal(patReset.patient_location_shared, false);
    assert.equal(patReset.destination_latitude, null);
    assert.equal(newStatus.assignmentId, 9001);
    assert.equal(newStatus.status, "pending_acceptance");

    // Old rider can no longer join or push GPS; new rider CAN join & push GPS
    assert.equal((await emitAck(sOldRider, "tracking:join", { assignmentId: 9001 })).ok, false);
    await assert.rejects(
      env.marketplaceService.updateRiderAssignmentLocation({
        userId: 40,
        assignmentId: 9001,
        body: { latitude: 34.01, longitude: 71.51 },
      }),
      (err) => err.statusCode === 409
    );

    assert.equal((await emitAck(sNewRider, "tracking:join", { assignmentId: 9001 })).ok, true);
    await env.marketplaceService.updateRiderAssignmentStatus({
      userId: 41,
      assignmentId: 9001,
      body: { status: "accepted" },
    });

    let oldRiderSawNewLocation = false;
    sOldRider.once("tracking:location", () => {
      oldRiderSawNewLocation = true;
    });
    const newLocPromise = waitForEvent(sPatOwner, "tracking:location");
    await env.marketplaceService.updateRiderAssignmentLocation({
      userId: 41,
      assignmentId: 9001,
      body: { latitude: 34.008, longitude: 71.555 },
    });
    const newLoc = await newLocPromise;
    assert.equal(newLoc.latitude, 34.008);
    assert.equal(oldRiderSawNewLocation, false);

    sPatOwner.disconnect();
    sOldRider.disconnect();
    sNewRider.disconnect();
  });

  await t.test("11. Terminal assignment status stops tracking, clears coords & blocks joins", async () => {
    if (world.state.assignments[9001].status === "pending_acceptance") {
      await env.marketplaceService.updateRiderAssignmentStatus({
        userId: 41,
        assignmentId: 9001,
        body: { status: "accepted" },
      });
    }
    const sPatOwner = await dial("/delivery-tracking", patOwnerJwt);
    const sNewRider = await dial("/delivery-tracking", rider2Jwt);
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, true);
    assert.equal((await emitAck(sNewRider, "tracking:join", { assignmentId: 9001 })).ok, true);

    const patStoppedPromise = waitForEvent(sPatOwner, "tracking:stopped");
    let completed;
    try {
      completed = await env.marketplaceService.updateRiderAssignmentStatus({
        userId: 41,
        assignmentId: 9001,
        body: { status: "completed" },
      });
    } catch (err) {
      await patStoppedPromise.catch(() => {});
      throw err;
    }
    assert.equal(completed.status, "completed");
    assert.equal(completed.rider_latitude, null);
    assert.equal(completed.destination_latitude, null);
    assert.equal(completed.patient_location_shared, false);

    const stoppedEvt = await patStoppedPromise;
    assert.equal(stoppedEvt.assignmentId, 9001);
    assert.equal(stoppedEvt.status, "completed");

    // Re-joining or pushing GPS after completion fails
    assert.equal((await emitAck(sPatOwner, "tracking:join", { assignmentId: 9001 })).ok, false);
    await assert.rejects(
      env.marketplaceService.updateRiderAssignmentLocation({
        userId: 41,
        assignmentId: 9001,
        body: { latitude: 34.009, longitude: 71.56 },
      }),
      (err) => err.statusCode === 409
    );

    sPatOwner.disconnect();
    sNewRider.disconnect();
  });

  await t.test("13. Existing /video-signaling namespace coexists and enforces JWT auth", async () => {
    await assert.rejects(connectSocket(baseUrl, "/video-signaling", null), /Authentication required/i);
    const sDoc = await dial("/video-signaling", doctorJwt);
    assert.equal(sDoc.connected, true);
    const badJoin = await emitAck(sDoc, "consultation:join", { appointmentId: "bad" });
    assert.equal(badJoin.ok, false);
    sDoc.disconnect();
  });
});

test("12. Redis unavailable behavior returns TRACKING_UNAVAILABLE & preserves REST fallback", async (t) => {
  const world = createStatefulTrackingWorld();
  const env = loadSocketHarness(world.queryHandler);
  const httpServer = http.createServer(env.app);
  const io = env.signalingService.attachVideoSignaling(httpServer, {
    jwtSecret: TEST_JWT_SECRET,
    isOriginAllowed: () => true,
  });
  // Attach tracking namespace with an unavailable Redis adapter check
  env.deliveryTrackingService.attachDeliveryTrackingNamespace(io, {
    ensureRedisReady: async () => false,
  });

  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${httpServer.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(resolve));
    env.restoreEnv();
  });

  const patOwnerJwt = makeJwt({ id: 10, role: "patient", name: "Pat10", phone: "03000000010" });
  const sock = await connectSocket(baseUrl, "/delivery-tracking", patOwnerJwt);
  try {
    const joinAck = await emitAck(sock, "tracking:join", { assignmentId: 9001 });
    assert.equal(joinAck.ok, false);
    assert.equal(joinAck.code, "TRACKING_UNAVAILABLE");

    const emitted = await env.deliveryTrackingService.emitDeliveryTrackingEvent(
      9001,
      "tracking:location",
      { assignmentId: 9001, latitude: 34.0, longitude: 71.5 }
    );
    assert.equal(emitted, false);

    // REST fallback remains operational
    const restFallback = await apiJson(baseUrl, "/api/patient/delivery-tracking", {
      token: patOwnerJwt,
    });
    assert.equal(restFallback.status, 200);
    assert.equal(restFallback.data.assignments.length, 1);
    assert.equal(restFallback.data.assignments[0].id, 9001);
  } finally {
    sock.disconnect();
  }
});
