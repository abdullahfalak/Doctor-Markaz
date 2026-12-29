import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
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

function loadTsModule(relPath, mocks = {}, extraGlobals = {}) {
  const { fullPath, compiled } = transpileTsFile(relPath);
  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    return require(specifier);
  };

  const sandbox = {
    exports: mod.exports,
    require: customRequire,
    module: mod,
    __filename: fullPath,
    __dirname: path.dirname(fullPath),
    process,
    Buffer,
    console,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Error,
    RegExp,
    URL,
    queueMicrotask,
    setTimeout: extraGlobals.setTimeout || setTimeout,
    clearTimeout: extraGlobals.clearTimeout || clearTimeout,
    setInterval: extraGlobals.setInterval || setInterval,
    clearInterval: extraGlobals.clearInterval || clearInterval,
    ...extraGlobals,
  };

  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${compiled}\n})`;
  const fn = vm.runInNewContext(wrapped, sandbox, { filename: fullPath });
  fn(mod.exports, customRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

async function flushMicrotasks(turns = 16) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createFakeTimers() {
  let now = 1_750_000_000_000;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();

  return {
    nowFn: () => now,
    setTimeoutFn: (fn, ms = 0) => {
      const id = nextId++;
      timeouts.set(id, { id, runAt: now + Math.max(0, ms), fn });
      return id;
    },
    clearTimeoutFn: (id) => {
      timeouts.delete(id);
    },
    setIntervalFn: (fn, ms = 1000) => {
      const id = nextId++;
      intervals.set(id, { id, intervalMs: Math.max(1, ms), runAt: now + Math.max(1, ms), fn });
      return id;
    },
    clearIntervalFn: (id) => {
      intervals.delete(id);
    },
    pendingTimeouts: () => timeouts.size,
    async advanceBy(ms) {
      const target = now + ms;
      while (true) {
        const nextTimeout = [...timeouts.values()]
          .filter((t) => t.runAt <= target)
          .sort((a, b) => a.runAt - b.runAt)[0];
        if (!nextTimeout) break;
        timeouts.delete(nextTimeout.id);
        now = nextTimeout.runAt;
        nextTimeout.fn();
        await flushMicrotasks();
      }
      now = target;
    },
  };
}

function createMockReactRuntime() {
  let componentFn = null;
  let componentProps = null;
  let hookCursor = 0;
  const hookSlots = [];
  const pendingEffects = [];
  const activeCleanups = new Map();
  let lastTree = null;

  function mockUseState(initial) {
    const idx = hookCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = typeof initial === "function" ? initial() : initial;
    }
    const setState = (updater) => {
      const next = typeof updater === "function" ? updater(hookSlots[idx]) : updater;
      if (!Object.is(hookSlots[idx], next)) {
        hookSlots[idx] = next;
      }
    };
    return [hookSlots[idx], setState];
  }

  function mockUseRef(initial) {
    const idx = hookCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = { current: initial };
    }
    return hookSlots[idx];
  }

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function mockUseMemo(factory, deps) {
    const idx = hookCursor++;
    const slot = hookSlots[idx];
    if (!slot || depsChanged(slot.deps, deps)) {
      const value = factory();
      hookSlots[idx] = { value, deps };
      return value;
    }
    return slot.value;
  }

  function mockUseCallback(fn, deps) {
    return mockUseMemo(() => fn, deps);
  }

  function mockUseEffect(effectFn, deps) {
    const idx = hookCursor++;
    const slot = hookSlots[idx];
    if (!slot || depsChanged(slot.deps, deps)) {
      hookSlots[idx] = { deps };
      pendingEffects.push({ idx, effectFn });
    }
  }

  function createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  }

  function render() {
    hookCursor = 0;
    lastTree = componentFn(componentProps);
    while (pendingEffects.length > 0) {
      const item = pendingEffects.shift();
      const prevCleanup = activeCleanups.get(item.idx);
      if (typeof prevCleanup === "function") {
        prevCleanup();
        activeCleanups.delete(item.idx);
      }
      const nextCleanup = item.effectFn();
      if (typeof nextCleanup === "function") {
        activeCleanups.set(item.idx, nextCleanup);
      }
    }
    return lastTree;
  }

  function mount(fn, props) {
    componentFn = fn;
    componentProps = props;
    return render();
  }

  function unmount() {
    for (const cleanup of activeCleanups.values()) {
      if (typeof cleanup === "function") cleanup();
    }
    activeCleanups.clear();
  }

  function findByTestId(testId, node = lastTree) {
    if (!node || typeof node !== "object") return null;
    if (node.props?.["data-testid"] === testId) return node;
    for (const child of node.children || []) {
      if (Array.isArray(child)) {
        for (const sub of child) {
          const hit = findByTestId(testId, sub);
          if (hit) return hit;
        }
      } else {
        const hit = findByTestId(testId, child);
        if (hit) return hit;
      }
    }
    return null;
  }

  function findButtonsByText(label, node = lastTree, out = [], seen = new Set()) {
    if (!node || typeof node !== "object") return out;
    if (seen.has(node)) return out;
    seen.add(node);
    if (node.type === "button") {
      const text = extractText(node);
      if (text.includes(label)) {
        out.push(node);
      }
    }
    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) {
      if (Array.isArray(child)) {
        for (const sub of child) {
          findButtonsByText(label, sub, out, seen);
        }
      } else {
        findButtonsByText(label, child, out, seen);
      }
    }
    return out;
  }

  function extractText(node, seen = new Set()) {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (typeof node === "object") {
      if (seen.has(node)) return "";
      seen.add(node);
      if (Array.isArray(node)) {
        return node.map((item) => extractText(item, seen)).join("");
      }
      if (node.children) {
        return extractText(node.children, seen);
      }
    }
    return "";
  }

  return {
    reactMock: {
      default: {
        createElement,
        useState: mockUseState,
        useRef: mockUseRef,
        useMemo: mockUseMemo,
        useCallback: mockUseCallback,
        useEffect: mockUseEffect,
      },
      createElement,
      useState: mockUseState,
      useRef: mockUseRef,
      useMemo: mockUseMemo,
      useCallback: mockUseCallback,
      useEffect: mockUseEffect,
    },
    mount,
    render,
    unmount,
    findByTestId,
    findButtonsByText,
    extractText,
    getTree: () => lastTree,
  };
}

function createRoomHarness({ apiUrl = "https://doctor-markaz.vercel.app", politePeer = false } = {}) {
  const timers = createFakeTimers();
  const { reactMock, mount, render, unmount, findByTestId, findButtonsByText, extractText, getTree } =
    createMockReactRuntime();
  const resilienceModule = loadTsModule("lib/videoCallResilience.ts", {}, {
    setTimeout: timers.setTimeoutFn,
    clearTimeout: timers.clearTimeoutFn,
  });

  const createdTracks = [];
  let mediaStreamSeq = 0;
  class MockMediaStream {
    constructor(tracks = []) {
      this.id = `stream-${++mediaStreamSeq}`;
      this._tracks = Array.isArray(tracks) ? tracks : [];
    }
    getTracks() { return [...this._tracks]; }
    getAudioTracks() { return this._tracks.filter((t) => t.kind === "audio"); }
    getVideoTracks() { return this._tracks.filter((t) => t.kind === "video"); }
    addTrack(track) { this._tracks.push(track); }
  }

  const createdPeerConnections = [];
  class MockRTCPeerConnection {
    constructor(config) {
      this.config = config;
      this.iceConnectionState = "new";
      this.connectionState = "new";
      this.signalingState = "stable";
      this.localDescription = null;
      this.remoteDescription = null;
      this.addedTracks = [];
      this.closeCount = 0;
      this.restartIceCount = 0;
      this.setLocalDescriptionCount = 0;
      this.onicecandidate = null;
      this.onnegotiationneeded = null;
      this.ontrack = null;
      this.oniceconnectionstatechange = null;
      this.onconnectionstatechange = null;
      createdPeerConnections.push(this);
    }
    addTrack(track, stream) {
      this.addedTracks.push({ track, stream });
    }
    async setLocalDescription(desc) {
      this.setLocalDescriptionCount += 1;
      if (desc) {
        this.localDescription = desc;
      } else {
        const nextType = this.remoteDescription?.type === "offer" ? "answer" : "offer";
        this.localDescription = { type: nextType, sdp: `v=0\nm=${nextType}-${this.setLocalDescriptionCount}` };
      }
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
    }
    async addIceCandidate() {}
    restartIce() {
      this.restartIceCount += 1;
      queueMicrotask(() => {
        if (this.onnegotiationneeded) void this.onnegotiationneeded();
      });
    }
    close() {
      this.closeCount += 1;
      this.iceConnectionState = "closed";
      this.connectionState = "closed";
    }
    emitIceState(next) {
      this.iceConnectionState = next;
      if (next === "connected" || next === "completed") {
        this.connectionState = "connected";
      } else if (next === "failed") {
        this.connectionState = "failed";
      }
      this.oniceconnectionstatechange?.();
    }
  }

  const createdSockets = [];
  const ioCalls = [];
  function createMockSocket(url, opts) {
    const emitter = new EventEmitter();
    const manager = new EventEmitter();
    manager._reconnectionEnabled = opts.reconnection !== false;
    manager.reconnection = (val) => {
      if (val !== undefined) manager._reconnectionEnabled = Boolean(val);
      return manager._reconnectionEnabled;
    };

    const socket = {
      id: `sock-${createdSockets.length + 1}`,
      url,
      opts,
      io: manager,
      connected: false,
      active: true,
      emitted: [],
      removedAllListenersCount: 0,
      on(ev, fn) { emitter.on(ev, fn); return this; },
      off(ev, fn) { emitter.off(ev, fn); return this; },
      removeAllListeners() {
        this.removedAllListenersCount += 1;
        emitter.removeAllListeners();
        return this;
      },
      emit(ev, payload, ack) {
        this.emitted.push({ ev, payload, ack, socketId: this.id });
        return true;
      },
      disconnect() {
        this.connected = false;
        this.active = false;
        emitter.emit("disconnect", "io client disconnect");
      },
      serverEmit(ev, ...args) {
        if (ev === "connect") this.connected = true;
        if (ev === "disconnect") this.connected = false;
        emitter.emit(ev, ...args);
      },
      managerEmit(ev, ...args) {
        manager.emit(ev, ...args);
      },
      lastEmit(ev) {
        const matches = this.emitted.filter((e) => e.ev === ev);
        return matches[matches.length - 1] || null;
      },
      allEmits(ev) {
        return this.emitted.filter((e) => e.ev === ev);
      },
    };
    createdSockets.push(socket);
    return socket;
  }

  let getUserMediaCount = 0;
  const mockNavigator = {
    mediaDevices: {
      async getUserMedia() {
        getUserMediaCount += 1;
        const audio = { kind: "audio", readyState: "live", enabled: true, stoppedCount: 0, stop() { this.readyState = "ended"; this.stoppedCount += 1; } };
        const video = { kind: "video", readyState: "live", enabled: true, stoppedCount: 0, stop() { this.readyState = "ended"; this.stoppedCount += 1; } };
        createdTracks.push(audio, video);
        return new MockMediaStream([audio, video]);
      },
    },
  };

  const fetchCalls = [];
  const mockStorage = new Map([["doctorMarkazToken", "valid-jwt-token"]]);
  const leaveCalls = [];
  const statusUpdates = [];

  const videoRoomMod = loadTsModule(
    "components/VideoCallRoom.tsx",
    {
      react: reactMock,
      "socket.io-client": {
        io: (url, opts) => {
          ioCalls.push({ url, opts });
          return createMockSocket(url, opts);
        },
      },
      "@/lib/api": { API_URL: apiUrl },
      "@/lib/videoCallResilience": resilienceModule,
    },
    {
      window: {},
      React: reactMock.default,
      navigator: mockNavigator,
      document: {
        fullscreenElement: null,
        addEventListener() {},
        removeEventListener() {},
        exitFullscreen: async () => {},
      },
      localStorage: {
        getItem: (k) => mockStorage.get(k) ?? null,
        setItem: (k, v) => mockStorage.set(k, String(v)),
        removeItem: (k) => mockStorage.delete(k),
      },
      fetch: async (url, init) => {
        fetchCalls.push({ url, init });
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      },
      RTCPeerConnection: MockRTCPeerConnection,
      MediaStream: MockMediaStream,
      setTimeout: timers.setTimeoutFn,
      clearTimeout: timers.clearTimeoutFn,
      setInterval: timers.setIntervalFn,
      clearInterval: timers.clearIntervalFn,
    }
  );

  const sessionConfig = {
    provider: "webrtc_p2p",
    roomName: "appt-777",
    signalingNamespace: "/video-signaling",
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    hasTurn: false,
    displayName: politePeer ? "Patient Ali" : "Dr. Ahmad",
    participantRole: politePeer ? "patient" : "doctor",
    politePeer,
    isPrototype: true,
    notice: null,
  };

  mount(videoRoomMod.VideoCallRoom, {
    appointmentId: 777,
    session: sessionConfig,
    onLeave: () => leaveCalls.push(Date.now()),
    onStatusSync: (upd) => statusUpdates.push(upd),
  });

  function statusText() {
    render();
    const labelNode = findByTestId("webrtc-status-label");
    return extractText(labelNode);
  }

  return {
    timers,
    render,
    unmount,
    findButtonsByText,
    extractText,
    getTree,
    statusText,
    resilienceModule,
    ioCalls,
    createdSockets,
    createdPeerConnections,
    createdTracks,
    fetchCalls,
    leaveCalls,
    statusUpdates,
    getUserMediaCount: () => getUserMediaCount,
    currentSocket: () => createdSockets[createdSockets.length - 1],
    currentPc: () => createdPeerConnections[createdPeerConnections.length - 1],
    flush: flushMicrotasks,
  };
}

test("Phase 2 Frontend WebRTC & Socket.IO Reconnection Resilience", async (t) => {
  await t.test("1. Socket transport prefers WebSocket-only on Vercel and preserves localhost fallback", async () => {
    const resilience = loadTsModule("lib/videoCallResilience.ts");

    const vercelOpts = resilience.resolveSignalingSocketOptions("https://doctor-markaz.vercel.app");
    assert.deepEqual([...vercelOpts.transports], ["websocket"]);
    assert.equal(vercelOpts.upgrade, false);
    assert.equal(vercelOpts.reconnection, true);
    assert.equal(vercelOpts.reconnectionAttempts, resilience.MAX_SIGNALING_RECONNECT_ATTEMPTS);

    const localOpts = resilience.resolveSignalingSocketOptions("http://localhost:5000");
    assert.deepEqual([...localOpts.transports], ["websocket", "polling"]);

    const h = createRoomHarness({ apiUrl: "https://doctor-markaz-preview.vercel.app" });
    try {
      await h.flush();
      assert.equal(h.ioCalls.length, 1);
      assert.equal(h.ioCalls[0].url, "https://doctor-markaz-preview.vercel.app/video-signaling");
      assert.deepEqual([...h.ioCalls[0].opts.transports], ["websocket"]);
      assert.equal(h.ioCalls[0].opts.upgrade, false);
    } finally {
      h.unmount();
    }
  });

  await t.test("2. Temporary WebSocket disconnect reconnects, rejoins appointment & retries SIGNALING_UNAVAILABLE backoff", async () => {
    const h = createRoomHarness({ politePeer: false });
    try {
      await h.flush();
      const sock = h.currentSocket();
      assert.ok(sock);

      // Initial connect + room join (peer not present yet)
      sock.serverEmit("connect");
      await h.flush();
      const firstJoin = sock.lastEmit("consultation:join");
      assert.equal(firstJoin.payload?.appointmentId, 777);
      firstJoin.ack({ ok: true, peerPresent: false, doctorReady: true, patientWaiting: false });
      assert.equal(h.statusText(), "Waiting for Patient");

      // Transient transport disconnect + reconnect attempt + error + reconnect
      sock.serverEmit("disconnect", "transport close");
      assert.equal(h.statusText(), "Reconnecting...");

      sock.managerEmit("reconnect_attempt", 1);
      assert.equal(h.statusText(), "Reconnecting (1/6)...");

      sock.managerEmit("reconnect_error", new Error("WebSocket timeout"));
      // Must NOT falsely jump to Connection Failed while bounded attempts remain
      assert.notEqual(h.statusText(), "Connection Failed");

      sock.id = "sock-reconnected-2";
      sock.managerEmit("reconnect", 2);
      sock.serverEmit("connect");
      await h.flush();

      const rejoin = sock.lastEmit("consultation:join");
      assert.equal(sock.allEmits("consultation:join").length, 2);

      // Simulate backend returning Phase 1B SIGNALING_UNAVAILABLE on first rejoin, then succeeding on backed-off retry
      rejoin.ack({ ok: false, code: "SIGNALING_UNAVAILABLE", message: "Redis temporarily busy." });
      assert.equal(h.statusText(), "Reconnecting...");

      await h.timers.advanceBy(1500);
      const retryJoin = sock.lastEmit("consultation:join");
      assert.equal(sock.allEmits("consultation:join").length, 3);
      retryJoin.ack({ ok: true, peerPresent: true, peerRole: "patient", patientWaiting: true });
      await h.flush();

      assert.equal(h.createdPeerConnections.length, 1);
      assert.equal(h.statusText(), "Connecting...");
    } finally {
      h.unmount();
    }
  });

  await t.test("3. 300-second rollover simulation preserves RTCPeerConnection, local/remote streams & honest status", async () => {
    const h = createRoomHarness({ politePeer: false });
    try {
      await h.flush();
      const sock = h.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await h.flush();

      const pc = h.currentPc();
      assert.ok(pc);
      pc.emitIceState("connected");
      await h.flush();
      assert.equal(h.statusText(), "Connected (Encrypted P2P)");

      const initialTracks = [...h.createdTracks];
      assert.ok(initialTracks.length >= 2);
      assert.ok(initialTracks.every((tr) => tr.stoppedCount === 0));

      // Advance 300 seconds and trigger Vercel Fluid Compute WebSocket rollover disconnect
      await h.timers.advanceBy(300_000);
      sock.serverEmit("disconnect", "transport close");
      sock.managerEmit("reconnect_attempt", 1);

      // Must NOT show a false full "Connected (Encrypted P2P)" badge, nor black out active media with "Reconnecting..."
      const duringRolloverLabel = h.statusText();
      assert.notEqual(duringRolloverLabel, "Connected (Encrypted P2P)");
      assert.match(duringRolloverLabel, /P2P Active/i);
      assert.equal(pc.closeCount, 0);
      assert.equal(h.createdPeerConnections.length, 1);
      assert.ok(initialTracks.every((tr) => tr.stoppedCount === 0));

      // Socket reconnects with new socket ID and rejoins appointment
      sock.id = "sock-after-300s";
      sock.managerEmit("reconnect", 1);
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await h.flush();

      assert.equal(h.createdPeerConnections.length, 1);
      assert.equal(pc.closeCount, 0);
      assert.equal(h.statusText(), "Connected (Encrypted P2P)");

      // Peer side 300s rollover: peer:left("transport close") followed 1.2s later by peer:joined
      sock.serverEmit("peer:left", { role: "patient", reason: "transport close" });
      await h.timers.advanceBy(1200);
      assert.equal(pc.closeCount, 0, "Grace period must preserve RTCPeerConnection during peer WS rollover");

      sock.serverEmit("peer:joined", { role: "patient" });
      await h.flush();
      assert.equal(h.createdPeerConnections.length, 1);
      assert.equal(pc.closeCount, 0);
      assert.equal(h.statusText(), "Connected (Encrypted P2P)");
    } finally {
      h.unmount();
    }
  });

  await t.test("4. ICE connection state handled independently + Retry Connection keeps live camera/mic permissions", async () => {
    const h = createRoomHarness({ politePeer: false });
    try {
      await h.flush();
      const sock = h.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await h.flush();

      const pc = h.currentPc();
      pc.emitIceState("connected");
      assert.equal(h.statusText(), "Connected (Encrypted P2P)");

      // ICE drops independently while Socket.IO remains connected
      pc.emitIceState("disconnected");
      assert.equal(h.statusText(), "Reconnecting...");
      assert.equal(pc.closeCount, 0);
      assert.equal(pc.restartIceCount, 0);

      await h.timers.advanceBy(3500);
      assert.equal(pc.restartIceCount, 1);

      pc.emitIceState("connected");
      assert.equal(h.statusText(), "Connected (Encrypted P2P)");

      // If ICE fails permanently, Retry Connection creates a fresh signaling/PC session WITHOUT re-prompting getUserMedia
      pc.emitIceState("failed");
      assert.equal(h.statusText(), "Connection Failed");
      const retryButtons = h.findButtonsByText("Retry Connection", h.getTree());
      assert.equal(retryButtons.length, 1);
      const exitButtons = h.findButtonsByText("Exit to Dashboard", h.getTree());
      assert.ok(exitButtons.length >= 1);

      assert.equal(h.getUserMediaCount(), 1);
      retryButtons[0].props.onClick();
      h.render();
      await h.flush();

      assert.equal(h.getUserMediaCount(), 1, "Live camera/mic tracks must be preserved on Retry Connection");
      assert.equal(h.createdSockets.length, 2);
    } finally {
      h.unmount();
    }
  });

  await t.test("5. Duplicate events, stale acks, and orphaned peer connection callbacks are safely ignored", async () => {
    const h = createRoomHarness({ politePeer: false });
    try {
      await h.flush();
      const sock = h.currentSocket();

      // Emit connect twice before first ack settles
      sock.serverEmit("connect");
      const staleAck = sock.allEmits("consultation:join")[0].ack;
      sock.serverEmit("connect");
      const latestAck = sock.allEmits("consultation:join")[1].ack;

      // Late stale ack arrives -> must be ignored
      staleAck({ ok: false, message: "Stale timeout" });
      assert.notEqual(h.statusText(), "Connection Failed");

      latestAck({ ok: true, peerPresent: true, peerRole: "patient" });
      await h.flush();
      assert.equal(h.createdPeerConnections.length, 1);
      const pc = h.currentPc();
      const trackAdditionsBeforeDup = pc.addedTracks.length;

      // Duplicate peer:joined fires -> must NOT create second RTCPeerConnection or re-add tracks
      sock.serverEmit("peer:joined", { role: "patient" });
      sock.serverEmit("peer:joined", { role: "patient" });
      await h.flush();
      assert.equal(h.createdPeerConnections.length, 1);
      assert.equal(pc.addedTracks.length, trackAdditionsBeforeDup);

      // Simulate ICE failed -> new PC via explicit peer leave + rejoin; old PC callbacks must be detached/ignored
      pc.emitIceState("connected");
      sock.serverEmit("peer:left", { role: "patient", reason: "left" });
      assert.equal(pc.closeCount, 1);

      // Force stale event attempt on closed PC (even if manually invoked) -> active UI stays waiting_for_peer, not ended/failed
      pc.oniceconnectionstatechange?.();
      assert.equal(h.statusText(), "Waiting for Patient");
    } finally {
      h.unmount();
    }
  });

  await t.test("6. Genuine peer departure (explicit leave and expired grace timeout) tears down stale P2P cleanly", async () => {
    // Subcase A: explicit reason="left"
    const h1 = createRoomHarness({ politePeer: true });
    try {
      await h1.flush();
      const sock = h1.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "doctor" });
      await h1.flush();

      const pc = h1.currentPc();
      pc.emitIceState("connected");
      assert.equal(h1.statusText(), "Connected (Encrypted P2P)");

      sock.serverEmit("peer:left", { role: "doctor", reason: "left" });
      assert.equal(pc.closeCount, 1);
      assert.equal(h1.statusText(), "Waiting for Doctor");
      assert.ok(h1.createdTracks.every((tr) => tr.stoppedCount === 0));
    } finally {
      h1.unmount();
    }

    // Subcase B: transport drop grace timeout expires after 8s without peer:joined
    const h2 = createRoomHarness({ politePeer: false });
    try {
      await h2.flush();
      const sock = h2.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await h2.flush();

      const pc = h2.currentPc();
      pc.emitIceState("connected");
      sock.serverEmit("peer:left", { role: "patient", reason: "transport close" });
      await h2.timers.advanceBy(4000);
      assert.equal(pc.closeCount, 0);

      await h2.timers.advanceBy(4100);
      assert.equal(pc.closeCount, 1);
      assert.equal(h2.statusText(), "Waiting for Patient");
    } finally {
      h2.unmount();
    }
  });

  await t.test("7. Explicit consultation:ended, consultation:superseded, and ended rejoin rejection never revive appointment", async () => {
    // Subcase A: consultation:ended triggers cleanup + onLeave
    const hEnd = createRoomHarness({ politePeer: false });
    try {
      await hEnd.flush();
      const sock = hEnd.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await hEnd.flush();
      const pc = hEnd.currentPc();
      pc.emitIceState("connected");

      sock.serverEmit("consultation:ended");
      assert.equal(hEnd.statusText(), "Call Ended");
      assert.equal(pc.closeCount, 1);
      assert.equal(sock.io.reconnection(), false);
      assert.equal(sock.allEmits("consultation:leave").length, 0);
      assert.equal(hEnd.leaveCalls.length, 1);
      assert.ok(hEnd.createdTracks.every((tr) => tr.stoppedCount === 1));
    } finally {
      hEnd.unmount();
    }

    // Subcase B: consultation:superseded stops reconnection cleanly without calling onLeave
    const hSup = createRoomHarness({ politePeer: false });
    try {
      await hSup.flush();
      const sock = hSup.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await hSup.flush();

      sock.serverEmit("consultation:superseded", { message: "Session opened in another tab." });
      assert.equal(hSup.statusText(), "Call Ended");
      assert.equal(sock.io.reconnection(), false);
      assert.equal(hSup.leaveCalls.length, 0);
      assert.match(hSup.extractText(hSup.getTree()), /another tab/i);
    } finally {
      hSup.unmount();
    }

    // Subcase C: consultation:join returns CONSULTATION_ENDED -> must not auto-retry or show Retry Connection
    const hRevive = createRoomHarness({ politePeer: false });
    try {
      await hRevive.flush();
      const sock = hRevive.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({
        ok: false,
        code: "CONSULTATION_ENDED",
        message: "This video consultation has already ended.",
      });
      await hRevive.timers.advanceBy(10_000);
      assert.equal(hRevive.statusText(), "Call Ended");
      assert.equal(sock.io.reconnection(), false);
      assert.equal(sock.allEmits("consultation:join").length, 1);
      assert.equal(hRevive.findButtonsByText("Retry Connection", hRevive.getTree()).length, 0);
    } finally {
      hRevive.unmount();
    }
  });

  await t.test("8. Reconnection failure and auth rejection stop retrying, prevent false connected UI & expose safe exit", async () => {
    // Subcase A: reconnect_failed after bounded attempts
    const hFail = createRoomHarness({ politePeer: false });
    try {
      await hFail.flush();
      const sock = hFail.currentSocket();
      sock.serverEmit("connect");
      sock.lastEmit("consultation:join").ack({ ok: true, peerPresent: true, peerRole: "patient" });
      await hFail.flush();
      const pc = hFail.currentPc();
      pc.emitIceState("connected");

      sock.serverEmit("disconnect", "transport close");
      for (let i = 1; i <= 6; i += 1) {
        sock.managerEmit("reconnect_attempt", i);
      }
      sock.managerEmit("reconnect_failed");
      assert.equal(hFail.statusText(), "Connection Failed");
      assert.equal(pc.closeCount, 1);
      assert.equal(hFail.findButtonsByText("Retry Connection", hFail.getTree()).length, 1);
      assert.ok(hFail.findButtonsByText("Exit to Dashboard", hFail.getTree()).length >= 1);
    } finally {
      hFail.unmount();
    }

    // Subcase B: unauthorized handshake error stops reconnection and hides Retry Connection
    const hAuth = createRoomHarness({ politePeer: true });
    try {
      await hAuth.flush();
      const sock = hAuth.currentSocket();
      sock.serverEmit("connect_error", { message: "Session invalid or suspended" });
      assert.equal(hAuth.statusText(), "Connection Failed");
      assert.equal(sock.io.reconnection(), false);
      assert.equal(hAuth.findButtonsByText("Retry Connection", hAuth.getTree()).length, 0);
      assert.ok(hAuth.findButtonsByText("Exit to Dashboard", hAuth.getTree()).length >= 1);
    } finally {
      hAuth.unmount();
    }
  });
});
