import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.join(__dirname, "..");

function transpileTsFile(relPath) {
  const fullPath = path.join(frontendRoot, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  return {
    fullPath,
    compiled: ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
        jsx: ts.JsxEmit.React,
      },
      fileName: fullPath,
    }).outputText,
  };
}

function loadTsModule(relPath, customMocks = {}) {
  const { fullPath, compiled } = transpileTsFile(relPath);
  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(customMocks, specifier)) {
      return customMocks[specifier];
    }
    return require(specifier);
  };
  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${compiled}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: fullPath });
  fn(mod.exports, customRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createFakeTimers() {
  let now = 1_700_000_000_000;
  let nextId = 1;
  const tasks = new Map();

  return {
    nowFn: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = nextId++;
      tasks.set(id, { id, runAt: now + Math.max(0, ms), delay: ms, fn });
      return id;
    },
    clearTimeoutFn: (id) => {
      tasks.delete(id);
    },
    pendingCount: () => tasks.size,
    nextScheduledDelay: () => {
      if (tasks.size === 0) return null;
      const earliest = [...tasks.values()].sort((a, b) => a.runAt - b.runAt)[0];
      return earliest.runAt - now;
    },
    async advanceBy(ms) {
      const target = now + ms;
      while (true) {
        const ready = [...tasks.values()]
          .filter((t) => t.runAt <= target)
          .sort((a, b) => a.runAt - b.runAt);
        if (ready.length === 0) break;
        const job = ready[0];
        tasks.delete(job.id);
        now = job.runAt;
        job.fn();
        await flushMicrotasks();
      }
      now = target;
    },
  };
}

test("Phase 7M-B Shared Polling & Backoff Utility", async (t) => {
  const { parseRetryAfterMs, computeRateLimitBackoffMs, createAdaptivePoller } =
    loadTsModule("lib/polling.ts");

  await t.test("1-3. parseRetryAfterMs handles integer seconds, HTTP dates, negative/malformed & bounds", () => {
    const baseNow = Date.UTC(2026, 11, 22, 12, 0, 0);
    assert.equal(parseRetryAfterMs("30", { nowMs: baseNow }), 30_000);
    assert.equal(parseRetryAfterMs("0", { nowMs: baseNow }), 1_000);
    assert.equal(parseRetryAfterMs("99999", { nowMs: baseNow }), 300_000);
    assert.equal(parseRetryAfterMs("-5", { nowMs: baseNow }), null);
    assert.equal(parseRetryAfterMs("1.5", { nowMs: baseNow }), null);

    const futureHttpDate = new Date(baseNow + 45_000).toUTCString();
    assert.equal(parseRetryAfterMs(futureHttpDate, { nowMs: baseNow }), 45_000);

    const pastHttpDate = new Date(baseNow - 10_000).toUTCString();
    assert.equal(parseRetryAfterMs(pastHttpDate, { nowMs: baseNow }), 1_000);

    assert.equal(parseRetryAfterMs(null, { nowMs: baseNow }), null);
    assert.equal(parseRetryAfterMs("", { nowMs: baseNow }), null);
    assert.equal(parseRetryAfterMs("not-a-date", { nowMs: baseNow }), null);
  });

  await t.test("4-6. computeRateLimitBackoffMs progresses exponentially, respects Retry-After, caps at max, and resets cleanly", () => {
    const baseNow = Date.UTC(2026, 11, 22, 12, 0, 0);

    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: "45", attempt: 0, baseDelayMs: 12_000, nowMs: baseNow }),
      45_000
    );
    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: "5", attempt: 0, baseDelayMs: 15_000, nowMs: baseNow }),
      5_000
    );
    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: "invalid", attempt: 0, baseDelayMs: 15_000, nowMs: baseNow }),
      15_000
    );
    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: null, attempt: 1, baseDelayMs: 15_000, nowMs: baseNow }),
      30_000
    );
    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: null, attempt: 2, baseDelayMs: 15_000, nowMs: baseNow }),
      60_000
    );
    assert.equal(
      computeRateLimitBackoffMs({ retryAfterHeader: null, attempt: 10, baseDelayMs: 15_000, maxDelayMs: 300_000, nowMs: baseNow }),
      300_000
    );
  });

  await t.test("9-13. createAdaptivePoller pauses on 429, blocks triggerNow during cooldown, aborts on stop, and resets after ok", async () => {
    const timers = createFakeTimers();
    let visible = true;
    const outcomes = [
      { status: "rate_limited", retryAfterHeader: "25" },
      { status: "rate_limited", retryAfterHeader: null },
      { status: "ok" },
      { status: "stop" },
    ];
    let calls = 0;
    let lastSignal = null;

    const poller = createAdaptivePoller({
      intervalMs: 12_000,
      baseBackoffMs: 12_000,
      runImmediately: false,
      isVisible: () => visible,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      nowFn: timers.nowFn,
      onPoll: async (signal) => {
        lastSignal = signal;
        return outcomes[calls++] || { status: "ok" };
      },
    });

    poller.start();
    assert.equal(timers.nextScheduledDelay(), 12_000);

    await timers.advanceBy(12_000);
    assert.equal(calls, 1);
    assert.equal(timers.nextScheduledDelay(), 25_000);

    // Visibility return during 429 cooldown must not launch duplicate request
    poller.triggerNow();
    assert.equal(calls, 1);

    await timers.advanceBy(24_000);
    assert.equal(calls, 1);
    await timers.advanceBy(1_000);
    assert.equal(calls, 2);
    // Second 429 without header escalates with baseDelayMs * 2^1 = 24000ms
    assert.equal(timers.nextScheduledDelay(), 24_000);

    await timers.advanceBy(24_000);
    assert.equal(calls, 3);
    assert.equal(poller.getState().rateLimitAttempt, 0);
    assert.equal(timers.nextScheduledDelay(), 12_000);

    // Terminal stop cancels further timers
    await timers.advanceBy(12_000);
    assert.equal(calls, 4);
    assert.equal(poller.getState().stopped, true);
    assert.equal(timers.pendingCount(), 0);
    assert.equal(lastSignal.aborted, false);

    // In-flight abort on stop()
    const slowTimers = createFakeTimers();
    let abortedObserved = false;
    const slowPoller = createAdaptivePoller({
      intervalMs: 6_000,
      runImmediately: true,
      setTimeoutFn: slowTimers.setTimeoutFn,
      clearTimeoutFn: slowTimers.clearTimeoutFn,
      nowFn: slowTimers.nowFn,
      onPoll: (signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            abortedObserved = true;
            resolve({ status: "ok" });
          });
        }),
    });
    slowPoller.start();
    await Promise.resolve();
    assert.equal(slowPoller.getState().inFlight, true);
    slowPoller.stop();
    assert.equal(abortedObserved, true);
    assert.equal(slowTimers.pendingCount(), 0);
  });
});

test("Phase 7M-B Notification Hook (useNotifications) 401/403/429 & Unmount Behavior", async () => {
  const pollingMod = loadTsModule("lib/polling.ts");
  const cleanups = [];
  const stateSlots = [];
  const refSlots = [];
  let hookCursor = 0;

  const mockReact = {
    useState(initial) {
      const idx = hookCursor++;
      if (!(idx in stateSlots)) stateSlots[idx] = initial;
      const setter = (val) => {
        stateSlots[idx] = typeof val === "function" ? val(stateSlots[idx]) : val;
      };
      return [stateSlots[idx], setter];
    },
    useRef(initial) {
      const idx = hookCursor++;
      if (!(idx in refSlots)) refSlots[idx] = { current: initial };
      return refSlots[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    },
  };

  const storageData = new Map([
    ["doctorMarkazToken", "test-jwt-token"],
    ["doctorMarkazUser", JSON.stringify({ id: 7, role: "patient" })],
  ]);

  const origGlobals = {
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    document: globalThis.document,
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };

  const timers = createFakeTimers();
  let fetchResponder = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ success: true, notifications: [], unread_count: 0, total_count: 0, has_more: false }),
  });
  let fetchCallCount = 0;

  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (k) => storageData.get(k) ?? null,
    removeItem: (k) => storageData.delete(k),
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.fetch = async (url, init) => {
    fetchCallCount += 1;
    return fetchResponder(url, init);
  };
  globalThis.setTimeout = timers.setTimeoutFn;
  globalThis.clearTimeout = timers.clearTimeoutFn;

  try {
    const { useNotifications } = loadTsModule("lib/useNotifications.ts", {
      react: mockReact,
      "@/lib/api": { API_URL: "http://localhost:5000" },
      "@/lib/polling": pollingMod,
    });

    // Scenario A: 403 preserves credentials & stops endless polling
    let unauthorizedCalls = 0;
    fetchResponder = async () => ({
      ok: false,
      status: 403,
      headers: new Headers(),
      json: async () => ({ message: "Forbidden resource" }),
    });
    useNotifications(true, {
      onUnauthorized: () => {
        unauthorizedCalls += 1;
      },
    });
    await flushMicrotasks();
    assert.equal(fetchCallCount, 1);
    assert.equal(unauthorizedCalls, 0);
    assert.equal(storageData.get("doctorMarkazToken"), "test-jwt-token");
    assert.equal(timers.pendingCount(), 0);
    cleanups.forEach((fn) => fn());

    // Scenario B: 401 invokes onUnauthorized once & stops polling
    cleanups.length = 0;
    stateSlots.length = 0;
    refSlots.length = 0;
    hookCursor = 0;
    fetchCallCount = 0;
    unauthorizedCalls = 0;
    fetchResponder = async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ message: "Authentication required" }),
    });
    useNotifications(true, {
      onUnauthorized: () => {
        unauthorizedCalls += 1;
        storageData.delete("doctorMarkazToken");
      },
    });
    await flushMicrotasks();
    assert.equal(fetchCallCount, 1);
    assert.equal(unauthorizedCalls, 1);
    assert.equal(timers.pendingCount(), 0);
    cleanups.forEach((fn) => fn());

    // Scenario C: 429 honors Retry-After and stops cleanly on unmount
    cleanups.length = 0;
    stateSlots.length = 0;
    refSlots.length = 0;
    hookCursor = 0;
    fetchCallCount = 0;
    storageData.set("doctorMarkazToken", "test-jwt-token");
    fetchResponder = async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ "Retry-After": "40" }),
      json: async () => ({ message: "Too many polling requests." }),
    });
    useNotifications(true, { onUnauthorized: () => {} });
    await flushMicrotasks();
    assert.equal(fetchCallCount, 1);
    assert.equal(timers.nextScheduledDelay(), 40_000);
    await timers.advanceBy(20_000);
    assert.equal(fetchCallCount, 1);
    cleanups.forEach((fn) => fn());
    assert.equal(timers.pendingCount(), 0);
  } finally {
    Object.assign(globalThis, origGlobals);
  }
});

test("Phase 7M-B Polling Client Integration & Admin Object URL Cleanup Verification", () => {
  for (const relPath of [
    "lib/useNotifications.ts",
    "app/dashboard/page.tsx",
    "app/doctor-dashboard/page.tsx",
    "app/consultation/[appointmentId]/page.tsx",
    "app/doctor/[id]/page.tsx",
  ]) {
    const src = fs.readFileSync(path.join(frontendRoot, relPath), "utf8");
    assert.match(src, /createAdaptivePoller/, `${relPath} must use createAdaptivePoller`);
    assert.match(src, /status === 429/, `${relPath} must handle HTTP 429`);
    assert.match(src, /Retry-After/, `${relPath} must read Retry-After`);
    assert.match(src, /poller\.stop\(\)/, `${relPath} must clean up poller on unmount`);
    assert.doesNotMatch(src, /setInterval\(/, `${relPath} must not use fixed unbacked-off setInterval polling`);
  }

  // VideoCallRoom call duration timer remains untouched
  const videoRoomSrc = fs.readFileSync(path.join(frontendRoot, "components/VideoCallRoom.tsx"), "utf8");
  assert.match(videoRoomSrc, /setInterval\(\(\) => \{\s*setDurationSeconds/);

  // Object URL lifecycle simulation matching admin-dashboard/page.tsx implementation
  const createdUrls = [];
  const revokedUrls = [];
  let seq = 0;
  const mockUrl = {
    createObjectURL: () => {
      const u = `blob:doctor-markaz/${++seq}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectURL: (u) => {
      revokedUrls.push(u);
    },
  };

  let activeBlobRef = null;
  let imagePreviewState = "";
  const revokeBlobPreviewUrl = () => {
    if (activeBlobRef) {
      mockUrl.revokeObjectURL(activeBlobRef);
      activeBlobRef = null;
    }
  };
  const selectAndPreviewFile = (shouldFailUpload) => {
    const previewUrl = mockUrl.createObjectURL();
    revokeBlobPreviewUrl();
    activeBlobRef = previewUrl;
    imagePreviewState = previewUrl;
    if (shouldFailUpload) {
      revokeBlobPreviewUrl();
      imagePreviewState = "";
    }
  };

  // Replace file -> revokes first before setting second
  selectAndPreviewFile(false);
  selectAndPreviewFile(false);
  assert.deepEqual(createdUrls, ["blob:doctor-markaz/1", "blob:doctor-markaz/2"]);
  assert.deepEqual(revokedUrls, ["blob:doctor-markaz/1"]);
  assert.equal(imagePreviewState, "blob:doctor-markaz/2");

  // Upload failure -> revokes new preview and clears state
  selectAndPreviewFile(true);
  assert.deepEqual(revokedUrls, ["blob:doctor-markaz/1", "blob:doctor-markaz/2", "blob:doctor-markaz/3"]);
  assert.equal(imagePreviewState, "");

  // Remote URL edit switch never revokes http(s) URL, only revokes prior blob if present
  selectAndPreviewFile(false);
  revokeBlobPreviewUrl();
  imagePreviewState = "https://res.cloudinary.com/demo/image/upload/doc.jpg";
  assert.equal(revokedUrls.includes("https://res.cloudinary.com/demo/image/upload/doc.jpg"), false);
  assert.deepEqual(revokedUrls, [
    "blob:doctor-markaz/1",
    "blob:doctor-markaz/2",
    "blob:doctor-markaz/3",
    "blob:doctor-markaz/4",
  ]);

  // Verify admin-dashboard/page.tsx actually contains all required revocation hooks
  const adminSrc = fs.readFileSync(path.join(frontendRoot, "app/admin-dashboard/page.tsx"), "utf8");
  assert.match(adminSrc, /blobPreviewUrlRef = useRef<string \| null>\(null\)/);
  assert.match(adminSrc, /URL\.revokeObjectURL\(blobPreviewUrlRef\.current\)/);
  assert.match(adminSrc, /const resetDoctorForm = \(\) => \{\s*revokeBlobPreviewUrl\(\);/);
  assert.match(adminSrc, /const openEditDoctor = async[\s\S]{0,160}revokeBlobPreviewUrl\(\);/);
  assert.match(adminSrc, /useEffect\(\(\) => \{\s*return \(\) => \{\s*revokeBlobPreviewUrl\(\);\s*\};\s*\}, \[revokeBlobPreviewUrl\]\)/);
  assert.match(adminSrc, /const previewUrl = URL\.createObjectURL\(file\);\s*revokeBlobPreviewUrl\(\);/);
  assert.match(adminSrc, /revokeBlobPreviewUrl\(\);\s*setImagePreview\(""\);/);
});
