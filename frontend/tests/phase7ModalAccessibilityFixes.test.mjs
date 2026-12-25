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
  const el = {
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
  return el;
}

function createMockDomEnvironment(initialOverflow = "auto") {
  const listeners = new Map();
  let addCount = 0;
  let removeCount = 0;

  const doc = {
    activeElement: null,
    body: {
      style: {
        overflow: initialOverflow,
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      addCount += 1;
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set && set.delete(fn)) {
        removeCount += 1;
      }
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

  return doc;
}

function createMockReactHarness() {
  const instances = new Map();
  let currentId = null;
  let idCounter = 0;

  const mockReact = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        },
      };
    },
    Fragment: Symbol.for("react.fragment"),
    useId() {
      return `:sos${++idCounter}:`;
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
        inst.pendingEffects.push({ idx, deps: deps || [], fn, prev });
      }
    },
  };

  return {
    mockReact,
    renderComponent(key, fn, attachRefs = null) {
      if (!instances.has(key)) {
        instances.set(key, { refs: [], effects: [], pendingEffects: [], cursor: 0 });
      }
      const inst = instances.get(key);
      inst.cursor = 0;
      inst.pendingEffects = [];
      currentId = key;
      let tree;
      try {
        tree = fn();
      } finally {
        currentId = null;
      }
      if (attachRefs && tree) {
        attachRefs(tree);
      }
      for (const eff of inst.pendingEffects) {
        if (eff.prev?.cleanup) eff.prev.cleanup();
        const cleanup = eff.fn();
        inst.effects[eff.idx] = {
          deps: eff.deps,
          cleanup: typeof cleanup === "function" ? cleanup : null,
        };
      }
      return tree;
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

function findReactNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) findReactNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children) {
    findReactNodes(node.props.children, predicate, out);
  }
  return out;
}

test("Finding 1: EmergencySosModal closes on Escape (topmost only), focuses Cancel initially, traps focus, restores focus, and preserves Rescue 1122 dialer call", () => {
  const source = readFrontendSource("components/EmergencySosModal.tsx");
  assert.match(source, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.doesNotMatch(source, /document\.addEventListener\("keydown"/);
  assert.doesNotMatch(source, /window\.addEventListener\("keydown"/);

  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origReact = globalThis.React;
  const doc = createMockDomEnvironment("scroll");
  const harness = createMockReactHarness();

  globalThis.React = harness.mockReact;
  globalThis.document = doc;
  globalThis.window = {
    location: { href: "http://localhost:3000/dashboard" },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };

  try {
    const accessibilityMod = loadTsModule("lib/useModalAccessibility.ts", {
      react: harness.mockReact,
    });
    const sosMod = loadTsModule("components/EmergencySosModal.tsx", {
      react: harness.mockReact,
      "@/lib/useModalAccessibility": accessibilityMod,
    });

    const sosTriggerBtn = createMockElement("button", doc, { id: "sos-trigger-btn" });
    doc.activeElement = sosTriggerBtn;

    const dialogEl = createMockElement("div", doc, { id: "sos-dialog", tabIndex: -1 });
    const cancelEl = createMockElement("button", doc, { id: "sos-cancel-btn" });
    const confirmEl = createMockElement("button", doc, { id: "sos-confirm-btn" });
    dialogEl.appendChild(cancelEl);
    dialogEl.appendChild(confirmEl);

    let isOpen = true;
    let closeCount = 0;

    const renderSos = () =>
      harness.renderComponent(
        "sos-modal",
        () => sosMod.EmergencySosModal({ isOpen, onClose: () => { closeCount += 1; isOpen = false; } }),
        (tree) => {
          assert.equal(tree.props.role, "dialog");
          assert.equal(tree.props["aria-modal"], "true");
          assert.equal(tree.props.tabIndex, -1);
          assert.ok(tree.props["aria-labelledby"]?.startsWith("modal-title-"));
          assert.ok(tree.props["aria-describedby"]?.startsWith("modal-desc-"));
          if (tree.props.ref) tree.props.ref.current = dialogEl;
          const buttons = findReactNodes(tree, (n) => n.type === "button");
          assert.equal(buttons.length, 2);
          if (buttons[0].props.ref) buttons[0].props.ref.current = cancelEl;
        }
      );

    // 1. Opening focuses Cancel button inside dialog, locks body scroll, attaches single keydown listener
    const treeOpen = renderSos();
    assert.ok(treeOpen);
    assert.equal(doc.activeElement, cancelEl);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);

    // 2. Focus trap wraps Tab / Shift+Tab between Cancel and Confirm
    confirmEl.focus();
    const tabForward = doc.dispatchKeyDown("Tab", { shiftKey: false });
    assert.equal(tabForward.defaultPrevented, true);
    assert.equal(doc.activeElement, cancelEl);

    const tabBackward = doc.dispatchKeyDown("Tab", { shiftKey: true });
    assert.equal(tabBackward.defaultPrevented, true);
    assert.equal(doc.activeElement, confirmEl);

    // 3. Nested modal opened on top: Escape closes ONLY topmost nested modal, leaving SOS open
    const nestedDialog = createMockElement("div", doc, { tabIndex: -1 });
    const nestedBtn = createMockElement("button", doc, { id: "nested-btn" });
    nestedDialog.appendChild(nestedBtn);
    let nestedOpen = true;
    let nestedClosed = 0;
    const nestedDialogRef = { current: nestedDialog };
    const renderNested = () =>
      harness.renderComponent("nested-over-sos", () =>
        accessibilityMod.useModalAccessibility({
          isOpen: nestedOpen,
          onClose: () => {
            nestedClosed += 1;
            nestedOpen = false;
          },
          dialogRef: nestedDialogRef,
        })
      );
    renderNested();
    assert.equal(accessibilityMod.sharedModalStackManager.getOpenCount(), 2);
    assert.equal(doc.getListenerCount("keydown"), 1);

    doc.dispatchKeyDown("Escape");
    assert.equal(nestedClosed, 1);
    assert.equal(closeCount, 0);
    assert.equal(isOpen, true);
    renderNested();
    assert.equal(doc.body.style.overflow, "hidden");

    // 4. Escape when SOS is topmost closes SOS, restores scroll & focus to trigger, cleans listener
    const escSos = doc.dispatchKeyDown("Escape");
    assert.equal(escSos.defaultPrevented, true);
    assert.equal(escSos.propagationStopped, true);
    assert.equal(closeCount, 1);
    assert.equal(isOpen, false);

    renderSos();
    assert.equal(accessibilityMod.sharedModalStackManager.getOpenCount(), 0);
    assert.equal(doc.body.style.overflow, "scroll");
    assert.equal(doc.getListenerCount("keydown"), 0);
    assert.equal(doc.activeElement, sosTriggerBtn);
    assert.equal(doc.getStats().addCount, doc.getStats().removeCount);

    // 5. Re-open and confirm Rescue 1122 button still invokes onClose + tel:1122
    isOpen = true;
    closeCount = 0;
    const treeReopen = renderSos();
    const confirmNode = findReactNodes(treeReopen, (n) => n.type === "button")[1];
    confirmNode.props.onClick();
    assert.equal(closeCount, 1);
    assert.equal(globalThis.window.location.href, "tel:1122");
    renderSos();
  } finally {
    harness.unmountComponent("nested-over-sos");
    harness.unmountComponent("sos-modal");
    globalThis.React = origReact;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test("Finding 2: PatientFamilyMembersSection FamilyMemberModal reuses useModalAccessibility, focuses #fm-name initially, handles topmost Escape & focus restore", () => {
  const source = readFrontendSource("components/PatientFamilyMembersSection.tsx");

  assert.match(source, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.doesNotMatch(source, /window\.addEventListener\("keydown"/);
  assert.doesNotMatch(source, /document\.addEventListener\("keydown"/);

  assert.match(source, /dialogRef:\s*formDialogRef/);
  assert.match(source, /initialFocusRef:\s*fullNameInputRef/);
  assert.match(source, /ref=\{formDialogRef\}[\s\S]*tabIndex=\{-1\}[\s\S]*role="dialog"[\s\S]*aria-modal="true"[\s\S]*aria-labelledby=\{formTitleId\}/);
  assert.match(source, /ref=\{fullNameInputRef\}[\s\S]*id="fm-name"/);

  assert.match(source, /dialogRef:\s*deactivateDialogRef/);
  assert.match(source, /initialFocusRef:\s*deactivateCancelBtnRef/);
  assert.match(source, /ref=\{deactivateDialogRef\}[\s\S]*tabIndex=\{-1\}[\s\S]*role="dialog"[\s\S]*aria-modal="true"[\s\S]*aria-labelledby=\{deactivateTitleId\}/);
  assert.match(source, /ref=\{deactivateCancelBtnRef\}/);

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
    const triggerBtn = createMockElement("button", doc, { id: "add-family-trigger" });
    doc.activeElement = triggerBtn;

    const formDialog = createMockElement("div", doc, { tabIndex: -1 });
    const closeBtn = createMockElement("button", doc, { id: "fm-close-btn" });
    const nameInput = createMockElement("input", doc, { id: "fm-name" });
    const saveBtn = createMockElement("button", doc, { id: "fm-save-btn" });
    formDialog.appendChild(closeBtn);
    formDialog.appendChild(nameInput);
    formDialog.appendChild(saveBtn);

    let formOpen = true;
    let formClosed = 0;
    const formDialogRef = { current: formDialog };
    const fullNameInputRef = { current: nameInput };

    const renderForm = () =>
      harness.renderComponent("family-form", () =>
        useModalAccessibility({
          isOpen: formOpen,
          onClose: () => {
            formClosed += 1;
            formOpen = false;
          },
          initialFocusRef: fullNameInputRef,
          dialogRef: formDialogRef,
          manager,
        })
      );

    renderForm();
    // Initial focus moves directly inside FamilyMemberModal to Full Name input (instead of remaining on trigger)
    assert.equal(doc.activeElement, nameInput);
    assert.equal(formDialog.contains(doc.activeElement), true);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);

    // Tab stays trapped inside FamilyMemberModal
    saveBtn.focus();
    doc.dispatchKeyDown("Tab", { shiftKey: false });
    assert.equal(doc.activeElement, closeBtn);

    // Escape closes FamilyMemberModal and restores focus to trigger button
    doc.dispatchKeyDown("Escape");
    assert.equal(formClosed, 1);
    renderForm();
    assert.equal(doc.activeElement, triggerBtn);
    assert.equal(doc.body.style.overflow, "auto");
    assert.equal(doc.getListenerCount("keydown"), 0);
  } finally {
    harness.unmountComponent("family-form");
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test("Finding 3: PatientMedicalRecordsSection MedicalRecordModal reuses useModalAccessibility, focuses #mr-title initially, respects modal stack, and restores focus", () => {
  const source = readFrontendSource("components/PatientMedicalRecordsSection.tsx");

  assert.match(source, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.doesNotMatch(source, /window\.addEventListener\("keydown"/);
  assert.doesNotMatch(source, /document\.addEventListener\("keydown"/);

  assert.match(source, /dialogRef:\s*formDialogRef/);
  assert.match(source, /initialFocusRef:\s*titleInputRef/);
  assert.match(source, /ref=\{formDialogRef\}[\s\S]*tabIndex=\{-1\}[\s\S]*role="dialog"[\s\S]*aria-modal="true"[\s\S]*aria-labelledby=\{formTitleId\}/);
  assert.match(source, /ref=\{titleInputRef\}[\s\S]*id="mr-title"/);

  assert.match(source, /dialogRef:\s*detailDialogRef/);
  assert.match(source, /disabled:\s*Boolean\(previewState\)\s*\|\|\s*Boolean\(deleteTarget\)/);
  assert.match(source, /initialFocusRef:\s*detailCloseBtnRef/);

  assert.match(source, /dialogRef:\s*deleteDialogRef/);
  assert.match(source, /initialFocusRef:\s*deleteCancelBtnRef/);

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
    const addTrigger = createMockElement("button", doc, { id: "add-mr-trigger" });
    doc.activeElement = addTrigger;

    const mrDialog = createMockElement("div", doc, { tabIndex: -1 });
    const mrCloseBtn = createMockElement("button", doc, { id: "mr-close-btn" });
    const mrTitleInput = createMockElement("input", doc, { id: "mr-title" });
    const mrSaveBtn = createMockElement("button", doc, { id: "mr-save-btn" });
    mrDialog.appendChild(mrCloseBtn);
    mrDialog.appendChild(mrTitleInput);
    mrDialog.appendChild(mrSaveBtn);

    let mrOpen = true;
    let mrClosed = 0;
    let mrDisabled = false;
    const mrDialogRef = { current: mrDialog };
    const mrTitleRef = { current: mrTitleInput };

    const renderMrForm = () =>
      harness.renderComponent("mr-form", () =>
        useModalAccessibility({
          isOpen: mrOpen,
          onClose: () => {
            mrClosed += 1;
            mrOpen = false;
          },
          disabled: mrDisabled,
          initialFocusRef: mrTitleRef,
          dialogRef: mrDialogRef,
          manager,
        })
      );

    renderMrForm();
    // Initial focus moves directly inside MedicalRecordModal to Record Title input
    assert.equal(doc.activeElement, mrTitleInput);
    assert.equal(mrDialog.contains(doc.activeElement), true);
    assert.equal(doc.body.style.overflow, "hidden");

    // When submitting/disabled, Escape is blocked
    mrDisabled = true;
    renderMrForm();
    doc.dispatchKeyDown("Escape");
    assert.equal(mrClosed, 0);

    // When enabled again, Escape closes MedicalRecordModal without duplicate listener issues and restores focus
    mrDisabled = false;
    renderMrForm();
    doc.dispatchKeyDown("Escape");
    assert.equal(mrClosed, 1);
    renderMrForm();
    assert.equal(doc.activeElement, addTrigger);
    assert.equal(doc.body.style.overflow, "auto");
    assert.equal(doc.getListenerCount("keydown"), 0);
    assert.equal(doc.getStats().addCount, doc.getStats().removeCount);
  } finally {
    harness.unmountComponent("mr-form");
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});
