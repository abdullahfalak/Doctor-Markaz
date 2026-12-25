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

function readFrontendSource(relPath) {
  return fs.readFileSync(path.join(frontendRoot, relPath), "utf8");
}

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
    style: { ...(attrs.style || {}) },
    attributes: new Map(Object.entries(attrs.rawAttributes || {})),
    focusCalls: 0,
    hasAttribute(name) {
      if (name === "disabled") return this.disabled;
      if (name === "hidden") return this.hidden;
      return this.attributes.has(name);
    },
    closest() {
      let cur = this.parent;
      while (cur) {
        if (cur.hidden) return cur;
        cur = cur.parent;
      }
      return null;
    },
    focus() {
      if (!this.disabled && !this.hidden) {
        this.focusCalls += 1;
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
      return this.children.some((child) => child.contains(target));
    },
    querySelectorAll() {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out.filter((node) => {
        if (node.disabled || node.hidden) return false;
        if (
          node.tagName === "BUTTON" ||
          node.tagName === "INPUT" ||
          node.tagName === "SELECT" ||
          node.tagName === "TEXTAREA" ||
          node.tagName === "A"
        ) {
          return true;
        }
        return typeof node.tabIndex === "number" && node.tabIndex >= 0;
      });
    },
  };
}

function createMockDomEnvironment(initialOverflow = "auto") {
  const listeners = new Map();
  let addCount = 0;
  let removeCount = 0;

  return {
    activeElement: null,
    body: { style: { overflow: initialOverflow } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      addCount += 1;
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set && set.delete(fn)) removeCount += 1;
    },
    dispatchKeyDown(key, opts = {}) {
      let defaultPrevented = false;
      let propagationStopped = false;
      const event = {
        key,
        shiftKey: Boolean(opts.shiftKey),
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
      };
      for (const fn of [...(listeners.get("keydown") || [])]) {
        fn(event);
      }
      return { defaultPrevented, propagationStopped };
    },
    getListenerCount(type = "keydown") {
      return (listeners.get(type) || new Set()).size;
    },
    getStats() {
      return { addCount, removeCount, active: this.getListenerCount("keydown") };
    },
  };
}

function createMockReactHarness() {
  const instances = new Map();
  let currentId = null;
  let idCounter = 0;

  const mockReact = {
    useId() {
      const inst = instances.get(currentId);
      const idx = inst.cursor++;
      if (!(idx in inst.refs)) inst.refs[idx] = `:dcd${++idCounter}:`;
      return inst.refs[idx];
    },
    useRef(initial) {
      const inst = instances.get(currentId);
      const idx = inst.cursor++;
      if (!(idx in inst.refs)) inst.refs[idx] = { current: initial };
      return inst.refs[idx];
    },
    useEffect(fn, deps) {
      const inst = instances.get(currentId);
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
    renderComponent(key, fn) {
      if (!instances.has(key)) {
        instances.set(key, { refs: [], effects: [], cursor: 0 });
      }
      const inst = instances.get(key);
      inst.cursor = 0;
      currentId = key;
      try {
        return fn();
      } finally {
        currentId = null;
      }
    },
    unmountComponent(key) {
      const inst = instances.get(key);
      if (!inst) return;
      for (const eff of inst.effects) {
        if (eff?.cleanup) eff.cleanup();
      }
      instances.delete(key);
    },
  };
}

test("Defect #1: DoctorClinicalDrawer uses shared useModalAccessibility with initial focus, Tab trap, Escape, focus restoration, nested precedence, and scroll-lock cleanup", () => {
  const source = readFrontendSource("components/DoctorClinicalDrawer.tsx");

  assert.match(source, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.doesNotMatch(source, /window\.addEventListener\("keydown"/);
  assert.doesNotMatch(source, /document\.addEventListener\("keydown"/);

  assert.match(source, /dialogRef:\s*drawerDialogRef/);
  assert.match(source, /titleId:\s*drawerTitleId/);
  assert.match(source, /descriptionId:\s*drawerDescriptionId/);
  assert.match(source, /initialFocusRef:\s*closeDrawerBtnRef/);
  assert.match(
    source,
    /disabled:\s*Boolean\(previewState\)\s*\|\|\s*submitting\s*\|\|\s*voiding/
  );
  assert.match(
    source,
    /ref=\{drawerDialogRef\}[\s\S]*tabIndex=\{-1\}[\s\S]*role="dialog"[\s\S]*aria-modal="true"[\s\S]*aria-labelledby=\{drawerTitleId\}[\s\S]*aria-describedby=\{drawerDescriptionId\}/
  );
  assert.match(source, /ref=\{closeDrawerBtnRef\}/);

  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const doc = createMockDomEnvironment("auto");
  const harness = createMockReactHarness();

  globalThis.document = doc;
  globalThis.window = {
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };

  try {
    const { useModalAccessibility, createModalStackManager } = loadTsModule(
      "lib/useModalAccessibility.ts",
      { react: harness.mockReact }
    );
    const manager = createModalStackManager();
    const triggerBtn = createMockElement("button", doc, { id: "view-history-trigger" });
    doc.activeElement = triggerBtn;

    const drawerEl = createMockElement("div", doc, { tabIndex: -1 });
    const closeBtn = createMockElement("button", doc, { id: "drawer-close-btn" });
    const historyTabBtn = createMockElement("button", doc, { id: "drawer-history-tab" });
    const rxTabBtn = createMockElement("button", doc, { id: "drawer-rx-tab" });
    drawerEl.appendChild(closeBtn);
    drawerEl.appendChild(historyTabBtn);
    drawerEl.appendChild(rxTabBtn);

    let drawerOpen = true;
    let drawerDisabled = false;
    let drawerCloseCalls = 0;
    const drawerRef = { current: drawerEl };
    const closeBtnRef = { current: closeBtn };

    const renderDrawer = () =>
      harness.renderComponent("doctor-clinical-drawer", () =>
        useModalAccessibility({
          isOpen: drawerOpen,
          onClose: () => {
            drawerCloseCalls += 1;
            drawerOpen = false;
          },
          disabled: drawerDisabled,
          initialFocusRef: closeBtnRef,
          dialogRef: drawerRef,
          manager,
        })
      );

    // 1. Initial focus moves inside drawer onto Close button & locks scroll
    const res = renderDrawer();
    assert.ok(res.titleId.startsWith("modal-title-"));
    assert.ok(res.descriptionId.startsWith("modal-desc-"));
    assert.equal(doc.activeElement, closeBtn);
    assert.equal(drawerEl.contains(doc.activeElement), true);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);

    // 2. Tab focus trap cycles forward & backward inside drawer
    rxTabBtn.focus();
    const fwd = doc.dispatchKeyDown("Tab", { shiftKey: false });
    assert.equal(fwd.defaultPrevented, true);
    assert.equal(doc.activeElement, closeBtn);

    const bwd = doc.dispatchKeyDown("Tab", { shiftKey: true });
    assert.equal(bwd.defaultPrevented, true);
    assert.equal(doc.activeElement, rxTabBtn);

    // 3. Nested modal/preview precedence: when previewState disables outer Escape, outer does not close
    drawerDisabled = true;
    renderDrawer();
    doc.dispatchKeyDown("Escape");
    assert.equal(drawerCloseCalls, 0);

    // And when a nested modal using shared stack manager is on top, Escape closes ONLY nested modal
    drawerDisabled = false;
    renderDrawer();
    const nestedEl = createMockElement("div", doc, { tabIndex: -1 });
    const nestedBtn = createMockElement("button", doc, { id: "nested-close" });
    nestedEl.appendChild(nestedBtn);
    let nestedOpen = true;
    let nestedClosed = 0;
    const nestedRef = { current: nestedEl };
    const renderNested = () =>
      harness.renderComponent("nested-modal", () =>
        useModalAccessibility({
          isOpen: nestedOpen,
          onClose: () => {
            nestedClosed += 1;
            nestedOpen = false;
          },
          dialogRef: nestedRef,
          manager,
        })
      );
    renderNested();
    assert.equal(manager.getOpenCount(), 2);
    assert.equal(doc.activeElement, nestedBtn);

    doc.dispatchKeyDown("Escape");
    assert.equal(nestedClosed, 1);
    assert.equal(drawerCloseCalls, 0);
    renderNested();
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.activeElement, rxTabBtn);

    // 4. Escape when drawer is topmost closes drawer, restores scroll lock, removes listener & restores trigger focus
    const escDrawer = doc.dispatchKeyDown("Escape");
    assert.equal(escDrawer.defaultPrevented, true);
    assert.equal(escDrawer.propagationStopped, true);
    assert.equal(drawerCloseCalls, 1);

    harness.unmountComponent("doctor-clinical-drawer");
    assert.equal(manager.getOpenCount(), 0);
    assert.equal(doc.body.style.overflow, "auto");
    assert.equal(doc.getListenerCount("keydown"), 0);
    assert.equal(doc.activeElement, triggerBtn);
    assert.equal(doc.getStats().addCount, doc.getStats().removeCount);
  } finally {
    harness.unmountComponent("nested-modal");
    harness.unmountComponent("doctor-clinical-drawer");
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test("Defect #2: DoctorClinicalDrawer resolves prescription state from medical-context without 404 console noise while preserving real errors", () => {
  const drawerSource = readFrontendSource("components/DoctorClinicalDrawer.tsx");
  assert.doesNotMatch(drawerSource, /getDoctorAppointmentPrescription\(/);
  assert.match(drawerSource, /resolveDoctorPrescriptionFromContextResult\(/);
  assert.match(
    drawerSource,
    /No prescription has been created for this appointment yet\./
  );

  const apiMod = loadTsModule("lib/api.ts");
  const clinicalMod = loadTsModule("lib/clinicalApi.ts", {
    "./api": apiMod,
    "@/lib/api": apiMod,
  });

  const { resolveDoctorPrescriptionFromContextResult } = clinicalMod;

  const baseAppointment = {
    id: 113,
    appointment_date: "2026-12-14",
    appointment_time: "11:30:00",
    status: "completed",
    consultation_mode: "video",
    reason: null,
    token_number: null,
    family_member_id: null,
  };
  const baseSubject = {
    scope: "self",
    patient_id: 1,
    family_member_id: null,
    full_name: "Test Patient",
    relationship: "self",
    age_years: 30,
    gender: "male",
    can_view_records: true,
  };

  // 1. No prescription exists -> empty state with zero error message
  const emptyRes = resolveDoctorPrescriptionFromContextResult({
    ok: true,
    status: 200,
    data: {
      appointment: baseAppointment,
      subject_patient: baseSubject,
      records_access_restricted: false,
      records: [],
      records_total: 0,
      prior_prescriptions: [],
      current_prescription: null,
    },
  });
  assert.deepEqual(emptyRes, {
    kind: "empty",
    existingRx: null,
    errorMessage: "",
  });

  // 2. Prescription exists -> loaded state preserves prescription object
  const mockRx = {
    id: 42,
    appointment_id: 113,
    status: "issued",
    chief_complaint: "Dry cough",
    diagnosis: "URI",
    vitals_json: {},
    clinical_notes: null,
    general_instructions: null,
    follow_up_date: null,
    version_number: 1,
    items: [],
  };
  const loadedRes = resolveDoctorPrescriptionFromContextResult({
    ok: true,
    status: 200,
    data: {
      appointment: baseAppointment,
      subject_patient: baseSubject,
      records_access_restricted: false,
      records: [],
      records_total: 0,
      prior_prescriptions: [],
      current_prescription: mockRx,
    },
  });
  assert.equal(loadedRes.kind, "loaded");
  assert.equal(loadedRes.existingRx.id, 42);
  assert.equal(loadedRes.errorMessage, "");

  // 3. Unauthorized response (401) -> triggers unauthorized flow
  const unauthRes = resolveDoctorPrescriptionFromContextResult({
    ok: false,
    status: 401,
    unauthorized: true,
    message: "Your session has expired. Please sign in again.",
  });
  assert.equal(unauthRes.kind, "unauthorized");
  assert.match(unauthRes.message, /session has expired/i);

  // 4. Forbidden response (403) -> surfaced visibly
  const forbiddenRes = resolveDoctorPrescriptionFromContextResult({
    ok: false,
    status: 403,
    unauthorized: false,
    message: "You are not authorized to access clinical context for this appointment.",
  });
  assert.equal(forbiddenRes.kind, "error");
  assert.match(forbiddenRes.errorMessage, /not authorized/i);

  // 5. Genuine 404 (appointment missing), 500 server error & network failure -> surfaced visibly
  const serverErrRes = resolveDoctorPrescriptionFromContextResult({
    ok: false,
    status: 500,
    unauthorized: false,
    message: "Request failed (500).",
  });
  assert.equal(serverErrRes.kind, "error");
  assert.equal(serverErrRes.errorMessage, "Request failed (500).");

  const netErrRes = resolveDoctorPrescriptionFromContextResult({
    ok: false,
    status: 0,
    unauthorized: false,
    message: "Unable to reach the server. Please check your connection and try again.",
  });
  assert.equal(netErrRes.kind, "error");
  assert.match(netErrRes.errorMessage, /Unable to reach the server/i);
});

test("Defect #3: formatDoctorDisplayName normalizes 'Dr.' prefix cleanly across all Doctor Dashboard greetings", () => {
  const { formatDoctorDisplayName } = loadTsModule("lib/api.ts");
  const dashboardSource = readFrontendSource("app/doctor-dashboard/page.tsx");

  assert.equal(formatDoctorDisplayName("Dr Abdullah falak"), "Dr. Abdullah falak");
  assert.equal(formatDoctorDisplayName("Dr. Ahmad Khan"), "Dr. Ahmad Khan");
  assert.equal(formatDoctorDisplayName("Ahmad Khan"), "Dr. Ahmad Khan");
  assert.equal(formatDoctorDisplayName("Dr. Sara Khan"), "Dr. Sara Khan");
  assert.equal(formatDoctorDisplayName("Dr. Dr Abdullah falak"), "Dr. Abdullah falak");
  assert.equal(formatDoctorDisplayName("dr.Abdullah"), "Dr. Abdullah");
  assert.equal(formatDoctorDisplayName("Drew Khan"), "Dr. Drew Khan");
  assert.equal(formatDoctorDisplayName(""), "Doctor");
  assert.equal(formatDoctorDisplayName("Dr."), "Doctor");
  assert.equal(formatDoctorDisplayName(null), "Doctor");

  assert.match(dashboardSource, /formatDoctorDisplayName\(doctorName\)/);
  assert.doesNotMatch(dashboardSource, /Welcome, Dr\. \{doctorName\}/);
  assert.doesNotMatch(dashboardSource, /<span>Dr\. \{doctorName\}<\/span>/);
});
