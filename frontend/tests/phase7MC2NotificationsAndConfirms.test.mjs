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
        jsx: ts.JsxEmit.ReactJSX,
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

function createFakeTimers() {
  let now = 1_700_000_000_000;
  let nextId = 1;
  const tasks = new Map();
  let clearedCount = 0;

  return {
    nowFn: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = nextId++;
      tasks.set(id, { id, runAt: now + ms, fn });
      return id;
    },
    clearTimeoutFn: (id) => {
      if (tasks.delete(id)) clearedCount += 1;
    },
    pendingCount: () => tasks.size,
    clearedCount: () => clearedCount,
    advanceBy(ms) {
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
      }
      now = target;
    },
  };
}

function createMockReactStateHarness() {
  const instances = new Map();
  let currentKey = null;
  let idCounter = 0;

  const mockReact = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props || {}),
          children: children.length <= 1 ? children[0] : children,
        },
      };
    },
    useId() {
      return `:mc2-${++idCounter}:`;
    },
    useState(initial) {
      const inst = instances.get(currentKey);
      const idx = inst.cursor++;
      if (!(idx in inst.states)) {
        inst.states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setter = (val) => {
        inst.states[idx] = typeof val === "function" ? val(inst.states[idx]) : val;
      };
      return [inst.states[idx], setter];
    },
    useRef(initial) {
      const inst = instances.get(currentKey);
      const idx = inst.cursor++;
      if (!(idx in inst.refs)) inst.refs[idx] = { current: initial };
      return inst.refs[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const inst = instances.get(currentKey);
      const idx = inst.cursor++;
      const prev = inst.effects[idx];
      const changed =
        !prev ||
        !deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        if (prev?.cleanup) prev.cleanup();
        const cleanup = fn();
        inst.effects[idx] = {
          deps: deps || [],
          cleanup: typeof cleanup === "function" ? cleanup : null,
        };
      }
    },
  };

  return {
    mockReact,
    render(key, fn) {
      if (!instances.has(key)) {
        instances.set(key, { states: [], refs: [], effects: [], cursor: 0 });
      }
      const inst = instances.get(key);
      inst.cursor = 0;
      currentKey = key;
      try {
        return fn();
      } finally {
        currentKey = null;
      }
    },
    unmount(key) {
      const inst = instances.get(key);
      if (!inst) return;
      for (const eff of inst.effects) {
        if (eff?.cleanup) eff.cleanup();
      }
      instances.delete(key);
    },
  };
}

function collectJsxNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectJsxNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children !== undefined) {
    collectJsxNodes(node.props.children, predicate, out);
  }
  return out;
}

function createMockElement(tag, doc, attrs = {}) {
  return {
    tagName: tag.toUpperCase(),
    id: attrs.id || "",
    disabled: Boolean(attrs.disabled),
    hidden: Boolean(attrs.hidden),
    tabIndex: attrs.tabIndex ?? undefined,
    isConnected: true,
    children: [],
    parent: null,
    style: {},
    hasAttribute(name) {
      if (name === "disabled") return this.disabled;
      if (name === "hidden") return this.hidden;
      return false;
    },
    closest() {
      return null;
    },
    focus() {
      if (!this.disabled && !this.hidden) {
        doc.activeElement = this;
      }
    },
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
      return child;
    },
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      return this.children.some((c) => c.contains(target));
    },
    querySelectorAll() {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children) {
          out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out.filter((n) => !n.disabled && !n.hidden);
    },
  };
}

function createMockDoc(initialOverflow = "auto") {
  const listeners = new Map();
  return {
    activeElement: null,
    body: { style: { overflow: initialOverflow } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set) set.delete(fn);
    },
    dispatchKeyDown(key, opts = {}) {
      const evt = {
        key,
        shiftKey: Boolean(opts.shiftKey),
        preventDefault() {},
        stopPropagation() {},
      };
      for (const fn of [...(listeners.get("keydown") || [])]) {
        fn(evt);
      }
    },
    getListenerCount(type = "keydown") {
      return (listeners.get(type) || new Set()).size;
    },
  };
}

test("Phase 7M-C2 Accessible Notification System Behavior & Semantics (Cases 1-7)", () => {
  const timers = createFakeTimers();
  const harness = createMockReactStateHarness();

  const notifMod = loadTsModule("lib/notifications.ts", {
    react: harness.mockReact,
  });
  const jsxFactory = (type, props) => ({
    type,
    props: props || {},
  });
  const regionMod = loadTsModule("components/AccessibleNotification.tsx", {
    react: harness.mockReact,
    "react/jsx-runtime": {
      jsx: jsxFactory,
      jsxs: jsxFactory,
      Fragment: "Fragment",
    },
    "@/lib/notifications": notifMod,
  });

  let api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );

  // 1 & 2 & 3: success/info (polite + auto-dismiss) vs error/warning (assertive + sticky)
  const errId = api.notifyError("Doctor account deletion failed.", "Deletion Error");
  const warnId = api.notifyWarning("Pending verification items remain.", "Review Warning");
  const succId = api.notifySuccess("Doctor verified successfully.", "Doctor Verification");
  assert.ok(errId && warnId && succId);

  api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );
  assert.equal(api.notices.length, 3);

  // Deduplication prevents repeated identical notifications from flooding the stack
  api.notifyError("Doctor account deletion failed.", "Deletion Error");
  api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );
  assert.equal(api.notices.length, 3);

  // Render AccessibleNotificationRegion and verify ARIA attributes & non-focus-stealing markup
  const tree = regionMod.AccessibleNotificationRegion({
    notices: api.notices,
    onDismiss: api.dismissNotice,
  });
  const statusEls = collectJsxNodes(tree, (n) => n.props?.role === "status");
  const alertEls = collectJsxNodes(tree, (n) => n.props?.role === "alert");
  const dismissButtons = collectJsxNodes(tree, (n) => n.type === "button");

  assert.equal(statusEls.length, 1);
  assert.equal(statusEls[0].props["aria-live"], "polite");
  assert.equal(statusEls[0].props["aria-atomic"], true);
  assert.equal(statusEls[0].props.tabIndex, undefined);

  assert.equal(alertEls.length, 2);
  assert.equal(alertEls[0].props["aria-live"], "assertive");
  assert.equal(alertEls[1].props["aria-live"], "assertive");
  assert.equal(dismissButtons.length, 3);
  for (const btn of dismissButtons) {
    assert.match(btn.props["aria-label"], /^Dismiss /);
  }

  // Auto-dismiss cleans up success at 6000ms while preserving error & warning notices
  assert.equal(timers.pendingCount(), 1);
  timers.advanceBy(6000);
  api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );
  assert.equal(api.notices.length, 2);
  assert.deepEqual(
    api.notices.map((n) => n.variant),
    ["error", "warning"]
  );

  // 7: Sequential info notices exceed maxItems -> evicts lowest-priority info before active errors/warnings
  api.notifyInfo("Syncing directory.", "Directory");
  api.notifyInfo("Directory updated.", "Directory");
  api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );
  assert.equal(api.notices.length, 3);
  assert.equal(api.notices.some((n) => n.variant === "error"), true);
  assert.equal(api.notices.some((n) => n.variant === "warning"), true);

  // 4: Dismiss button removes targeted error and unmount clears remaining timers
  api.dismissNotice(errId);
  api = harness.render("notif", () =>
    notifMod.useAccessibleNotifications({ defaultAutoDismissMs: 6000, maxItems: 3, timers })
  );
  assert.equal(api.notices.some((n) => n.id === errId), false);
  harness.unmount("notif");
  assert.equal(timers.pendingCount(), 0);
});

test("Phase 7M-C2 Reusable ConfirmDialog & Nested Modal Safety (Cases 8-16)", async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const doc = createMockDoc("scroll");
  globalThis.document = doc;
  globalThis.window = {
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };

  const harness = createMockReactStateHarness();

  try {
    const modalMod = loadTsModule("lib/useModalAccessibility.ts", {
      react: harness.mockReact,
    });
    const manager = modalMod.createModalStackManager();
    const jsxFactory = (type, props) => ({
      type,
      props: props || {},
    });
    const confirmMod = loadTsModule("components/ConfirmDialog.tsx", {
      react: harness.mockReact,
      "react/jsx-runtime": {
        jsx: jsxFactory,
        jsxs: jsxFactory,
        Fragment: "Fragment",
      },
      "@/lib/useModalAccessibility": {
        useModalAccessibility: (opts) =>
          modalMod.useModalAccessibility({ ...opts, manager }),
      },
    });

    // Parent modal already open on stack (simulating AdminVerificationSection Dossier)
    const outerTrigger = createMockElement("button", doc, { id: "outer-trigger" });
    doc.activeElement = outerTrigger;
    const parentDialogEl = createMockElement("div", doc, { tabIndex: -1 });
    const innerDecisionBtn = createMockElement("button", doc, { id: "approve-btn" });
    parentDialogEl.appendChild(innerDecisionBtn);
    let parentClosed = 0;

    harness.render("parentDossier", () =>
      modalMod.useModalAccessibility({
        isOpen: true,
        onClose: () => {
          parentClosed += 1;
        },
        dialogRef: { current: parentDialogEl },
        manager,
      })
    );
    innerDecisionBtn.focus();
    assert.equal(doc.body.style.overflow, "hidden");

    // Mount ConfirmDialog over open parent dialog
    let cancelCount = 0;
    let confirmCount = 0;
    let resolvePendingConfirm = null;
    let open = true;
    const onConfirmAsync = () =>
      new Promise((resolve) => {
        confirmCount += 1;
        resolvePendingConfirm = resolve;
      });

    const renderConfirm = (loadingProp = false) =>
      harness.render("confirmDlg", () =>
        confirmMod.ConfirmDialog({
          isOpen: open,
          title: "Reject Doctor Verification",
          message: "Confirm you want to reject Dr. Tariq?",
          variant: "destructive",
          confirmLabel: "Reject Application",
          cancelLabel: "Cancel",
          loadingLabel: "Submitting...",
          loading: loadingProp,
          onCancel: () => {
            cancelCount += 1;
            open = false;
          },
          onConfirm: onConfirmAsync,
        })
      );

    let confirmTree = renderConfirm(false);
    const dialogNodes = collectJsxNodes(confirmTree, (n) => n.props?.role === "dialog");
    assert.equal(dialogNodes.length, 1);
    assert.equal(dialogNodes[0].props["aria-modal"], "true");
    assert.ok(dialogNodes[0].props["aria-labelledby"]);
    assert.ok(dialogNodes[0].props["aria-describedby"]);
    assert.equal(manager.getOpenCount(), 2);

    // 10 & 16: Escape closes ONLY ConfirmDialog (never parent dossier and never runs onConfirm)
    doc.dispatchKeyDown("Escape");
    assert.equal(cancelCount, 1);
    assert.equal(confirmCount, 0);
    assert.equal(parentClosed, 0);

    // Re-render closed -> body overflow remains locked for open parent dossier & focus returns to inner trigger
    renderConfirm(false);
    assert.equal(manager.getOpenCount(), 1);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.activeElement, innerDecisionBtn);

    // Re-open ConfirmDialog and test Cancel button, Backdrop click, and Double-Submit guard
    open = true;
    cancelCount = 0;
    confirmTree = renderConfirm(false);

    // Re-collect fresh buttons and click Cancel
    let buttons = collectJsxNodes(confirmTree, (n) => n.type === "button");
    assert.equal(buttons[0].props.children, "Cancel");
    buttons[0].props.onClick();
    assert.equal(cancelCount, 1);
    assert.equal(confirmCount, 0);

    // Re-open and test backdrop click vs inner card stopPropagation
    open = true;
    cancelCount = 0;
    confirmTree = renderConfirm(false);
    const currentDialog = collectJsxNodes(confirmTree, (n) => n.props?.role === "dialog")[0];
    const fakeSelfTarget = {};
    currentDialog.props.onClick({ target: fakeSelfTarget, currentTarget: fakeSelfTarget });
    assert.equal(cancelCount, 1);
    assert.equal(confirmCount, 0);

    // 12, 13, 14: Re-open, click Confirm twice rapidly -> only 1 execution + controls disabled while loading
    open = true;
    cancelCount = 0;
    confirmTree = renderConfirm(false);
    buttons = collectJsxNodes(confirmTree, (n) => n.type === "button");
    const confirmBtn = buttons[1];
    const p1 = confirmBtn.props.onClick();
    // Second rapid click before promise settles must be ignored!
    const p2 = confirmBtn.props.onClick();
    assert.equal(confirmCount, 1);

    // Render while busy (loading = true) -> Escape & Cancel must do nothing, buttons disabled
    confirmTree = renderConfirm(true);
    const busyButtons = collectJsxNodes(confirmTree, (n) => n.type === "button");
    assert.equal(busyButtons[0].props.disabled, true);
    assert.equal(busyButtons[1].props.disabled, true);
    assert.equal(busyButtons[1].props.children, "Submitting...");
    doc.dispatchKeyDown("Escape");
    assert.equal(cancelCount, 0);

    resolvePendingConfirm();
    await Promise.all([p1, p2]);
    open = false;
    renderConfirm(false);
    harness.unmount("confirmDlg");
    harness.unmount("parentDossier");
    assert.equal(doc.body.style.overflow, "scroll");
    assert.equal(doc.getListenerCount("keydown"), 0);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});

test("Phase 7M-C2 Zero In-Scope Native Dialogs, Zero Roman Urdu, Workflow Preservation & Scope Integrity (Cases 17-22)", () => {
  const adminSrc = fs.readFileSync(path.join(frontendRoot, "app/admin-dashboard/page.tsx"), "utf8");
  const adminVerifSrc = fs.readFileSync(
    path.join(frontendRoot, "components/AdminVerificationSection.tsx"),
    "utf8"
  );
  const doctorVerifSrc = fs.readFileSync(
    path.join(frontendRoot, "components/DoctorVerificationSection.tsx"),
    "utf8"
  );

  // Case 22: Zero native alert()/confirm()/prompt() calls in all 3 target files
  const nativeCallPattern = /\b(window\.)?(alert|confirm|prompt)\(/;
  for (const [label, src] of [
    ["admin-dashboard/page.tsx", adminSrc],
    ["AdminVerificationSection.tsx", adminVerifSrc],
    ["DoctorVerificationSection.tsx", doctorVerifSrc],
  ]) {
    assert.doesNotMatch(src, nativeCallPattern, `${label} still contains a native dialog call`);
  }

  // Zero Roman Urdu user-facing copy in all 3 target files
  const romanUrduPattern =
    /(karein|karna|gaya|gayi|saka|saki|nahi|sirf|taaruf|intezar|mukhtasar|tamam|naye|naya|usay|pehle|zaroor|apni|apna|waqai|ghalat|rahi|raha|chahiye|ya WEBP|ka size|aur area|aur verify)/i;
  assert.doesNotMatch(adminSrc, romanUrduPattern, "admin-dashboard/page.tsx still has Roman Urdu copy");
  assert.doesNotMatch(adminVerifSrc, romanUrduPattern);
  assert.doesNotMatch(doctorVerifSrc, romanUrduPattern);

  // Case 17 & 18: Admin delete & deactivate flows + notifications + ConfirmDialog for specializations/areas
  assert.match(adminSrc, /<AccessibleNotificationRegion notices=\{notices\} onDismiss=\{dismissNotice\} \/>/);
  assert.match(adminSrc, /notifyError\(/);
  assert.match(adminSrc, /<ConfirmDialog[\s\S]*onConfirm=\{executeCatalogDelete\}/);
  assert.match(adminSrc, /\/api\/admin\/specializations\/\$\{id\}/);
  assert.match(adminSrc, /\/api\/admin\/areas\/\$\{id\}/);
  assert.match(adminSrc, /\/api\/admin\/doctors\/\$\{deleteConfirm\.doctorId\}\/deactivate/);
  assert.match(adminSrc, /\/api\/admin\/doctors\/\$\{deleteConfirm\.doctorId\}`/);

  // Case 19: Password reset preserves validation & submission
  assert.match(adminSrc, /\/api\/admin\/users\/\$\{resetTarget\.userId\}\/reset-password/);
  assert.match(adminSrc, /Temporary password must be between 8 and 128 characters\./);

  // Case 20 & 21: Verification decisions & doc removal preserve validation, confirmation & API contracts
  assert.match(adminVerifSrc, /<ConfirmDialog/);
  assert.match(adminVerifSrc, /Confirm you want to \$\{pendingDecisionConfirm\.actionVerb\} \$\{pendingDecisionConfirm\.doctorName\}\?/);
  assert.match(adminVerifSrc, /\/api\/admin\/verification\/doctors\/\$\{dossier\.doctor\.id\}\/status/);
  assert.match(adminVerifSrc, /handleConfirmDecision/);
  assert.match(doctorVerifSrc, /<ConfirmDialog/);
  assert.match(doctorVerifSrc, /Remove this verification document from your active submission\?/);
  assert.match(doctorVerifSrc, /\/api\/doctor\/verification\/documents\/\$\{docId\}/);

  // Patient and Doctor dashboards were later upgraded to accessible ConfirmDialog & notifications too
  const patientDashSrc = fs.readFileSync(path.join(frontendRoot, "app/dashboard/page.tsx"), "utf8");
  const doctorDashSrc = fs.readFileSync(path.join(frontendRoot, "app/doctor-dashboard/page.tsx"), "utf8");
  assert.doesNotMatch(patientDashSrc, nativeCallPattern);
  assert.doesNotMatch(doctorDashSrc, nativeCallPattern);
  assert.match(patientDashSrc, /<ConfirmDialog/);
  assert.match(doctorDashSrc, /<ConfirmDialog/);
});
