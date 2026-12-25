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
      // Flat recursive order across subtree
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
        if (node.tagName === "BUTTON" || node.tagName === "INPUT" || node.tagName === "SELECT" || node.tagName === "TEXTAREA" || node.tagName === "A") {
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
    useId() {
      return `:r${++idCounter}:`;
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

test("Phase 7M-C1 Shared Modal Accessibility Hook & Stack Behavior (Cases 1-9)", () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const doc = createMockDomEnvironment("auto");
  const harness = createMockReactHarness();

  globalThis.document = doc;
  globalThis.window = {
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };

  try {
    const {
      useModalAccessibility,
      createModalStackManager,
    } = loadTsModule("lib/useModalAccessibility.ts", {
      react: harness.mockReact,
    });

    const manager = createModalStackManager();
    const triggerBtn = createMockElement("button", doc, { id: "open-trigger" });
    doc.activeElement = triggerBtn;

    // Build Parent dialog DOM with 3 focusable controls
    const parentDialog = createMockElement("div", doc, { tabIndex: -1 });
    const pFirst = createMockElement("button", doc, { id: "parent-first" });
    const pMiddle = createMockElement("input", doc, { id: "parent-input" });
    const pLast = createMockElement("button", doc, { id: "parent-last" });
    const pDisabled = createMockElement("button", doc, { id: "parent-disabled", disabled: true });
    parentDialog.appendChild(pFirst);
    parentDialog.appendChild(pMiddle);
    parentDialog.appendChild(pDisabled);
    parentDialog.appendChild(pLast);

    let parentClosedCount = 0;
    let parentOpen = true;
    const renderParent = () =>
      harness.renderComponent("parent", () => {
        const res = useModalAccessibility({
          isOpen: parentOpen,
          onClose: () => {
            parentClosedCount += 1;
            parentOpen = false;
          },
          manager,
        });
        res.dialogRef.current = parentDialog;
        return res;
      });

    // Render closed first so dialogRef attaches, then open -> wait: ref in real DOM mounts when open!
    // In our harness, pre-seed dialogRef via a parent wrapper object to match mounted dialog ref before useEffect.
    const parentDialogRef = { current: parentDialog };
    let parentRes = harness.renderComponent("parent2", () =>
      useModalAccessibility({
        isOpen: true,
        onClose: () => {
          parentClosedCount += 1;
          parentOpen = false;
        },
        dialogRef: parentDialogRef,
        manager,
      })
    );

    // unused variable silence for renderParent helper pattern check
    assert.equal(typeof renderParent, "function");

    // 1. Dialog opens and moves focus inside + locks body scroll + attaches single listener
    assert.ok(parentRes.titleId.startsWith("modal-title-"));
    assert.ok(parentRes.descriptionId.startsWith("modal-desc-"));
    assert.equal(doc.activeElement, pFirst);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);
    assert.equal(manager.getOpenCount(), 1);

    // 4. Tab cycles from last focusable element back to first
    pLast.focus();
    const tabForward = doc.dispatchKeyDown("Tab", { shiftKey: false });
    assert.equal(tabForward.defaultPrevented, true);
    assert.equal(doc.activeElement, pFirst);

    // 5. Shift+Tab cycles from first focusable element back to last
    const tabBackward = doc.dispatchKeyDown("Tab", { shiftKey: true });
    assert.equal(tabBackward.defaultPrevented, true);
    assert.equal(doc.activeElement, pLast);

    // Open Nested Child dialog while Parent remains open (trigger inside parent = pMiddle)
    pMiddle.focus();
    const childDialog = createMockElement("div", doc, { tabIndex: -1 });
    const cFirst = createMockElement("button", doc, { id: "child-first" });
    const cLast = createMockElement("button", doc, { id: "child-last" });
    childDialog.appendChild(cFirst);
    childDialog.appendChild(cLast);
    const childDialogRef = { current: childDialog };

    let childClosedCount = 0;
    let childOpen = true;
    const renderChild = () =>
      harness.renderComponent("child", () =>
        useModalAccessibility({
          isOpen: childOpen,
          onClose: () => {
            childClosedCount += 1;
            childOpen = false;
          },
          dialogRef: childDialogRef,
          manager,
        })
      );

    renderChild();
    assert.equal(manager.getOpenCount(), 2);
    assert.equal(doc.getListenerCount("keydown"), 1);
    assert.equal(doc.activeElement, cFirst);

    // Tab cycles inside nested child without escaping to parent
    cLast.focus();
    doc.dispatchKeyDown("Tab", { shiftKey: false });
    assert.equal(doc.activeElement, cFirst);

    // 3. Escape in nested dialog closes ONLY the nested dialog (not parent)
    const escNested = doc.dispatchKeyDown("Escape");
    assert.equal(escNested.defaultPrevented, true);
    assert.equal(childClosedCount, 1);
    assert.equal(parentClosedCount, 0);

    // Re-render child as closed -> 9. Body scroll stays locked while parent still open!
    renderChild();
    assert.equal(manager.getOpenCount(), 1);
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);
    // Focus restores back into parent trigger control (pMiddle)
    assert.equal(doc.activeElement, pMiddle);

    // 2. Escape closes remaining active parent dialog
    doc.dispatchKeyDown("Escape");
    assert.equal(parentClosedCount, 1);
    harness.renderComponent("parent2", () =>
      useModalAccessibility({
        isOpen: false,
        onClose: () => {},
        dialogRef: parentDialogRef,
        manager,
      })
    );

    // 6, 7, 8: Focus returns to original trigger, listener removed, body scroll restored
    assert.equal(manager.getOpenCount(), 0);
    assert.equal(doc.activeElement, triggerBtn);
    assert.equal(doc.body.style.overflow, "auto");
    assert.equal(doc.getListenerCount("keydown"), 0);
    assert.equal(manager.hasActiveKeyListener(), false);
    assert.equal(doc.getStats().addCount, doc.getStats().removeCount);

    // 7b. Unmount while open removes listeners, unlocks scroll, and restores focus
    triggerBtn.focus();
    const unmountDialog = createMockElement("div", doc, { tabIndex: -1 });
    const uBtn = createMockElement("button", doc, { id: "u-btn" });
    unmountDialog.appendChild(uBtn);
    const unmountDialogRef = { current: unmountDialog };
    harness.renderComponent("unmountModal", () =>
      useModalAccessibility({
        isOpen: true,
        onClose: () => {},
        dialogRef: unmountDialogRef,
        manager,
      })
    );
    assert.equal(doc.body.style.overflow, "hidden");
    assert.equal(doc.getListenerCount("keydown"), 1);
    harness.unmountComponent("unmountModal");
    assert.equal(doc.body.style.overflow, "auto");
    assert.equal(doc.getListenerCount("keydown"), 0);
    assert.equal(doc.activeElement, triggerBtn);

    // 10b. Disabled modal ignores Escape while busy (e.g., deletingDoctor / submittingDecision)
    const busyDialog = createMockElement("div", doc, { tabIndex: -1 });
    const cancelBtn = createMockElement("button", doc, { id: "safe-cancel" });
    busyDialog.appendChild(cancelBtn);
    let busyEscaped = 0;
    harness.renderComponent("busyModal", () =>
      useModalAccessibility({
        isOpen: true,
        onClose: () => {
          busyEscaped += 1;
        },
        disabled: true,
        dialogRef: { current: busyDialog },
        manager,
      })
    );
    doc.dispatchKeyDown("Escape");
    assert.equal(busyEscaped, 0);
    harness.unmountComponent("busyModal");
  } finally {
    globalThis.document = origDocument;
    globalThis.window = origWindow;
  }
});

test("Phase 7M-C1 SSR Safety: useModalAccessibility handles undefined document safely", () => {
  const origDocument = globalThis.document;
  delete globalThis.document;

  try {
    const { createModalStackManager } = loadTsModule("lib/useModalAccessibility.ts", {
      react: {
        useId: () => ":ssr:",
        useRef: (v) => ({ current: v }),
        useEffect: () => {},
      },
    });
    const manager = createModalStackManager();
    assert.equal(manager.getOpenCount(), 0);
    assert.equal(manager.getTopId(), null);
    assert.equal(manager.hasActiveKeyListener(), false);
  } finally {
    if (origDocument !== undefined) globalThis.document = origDocument;
  }
});

test("Phase 7M-C1 Admin Dashboard Modals: Semantics, Labels, No Escape Deletion & Phase 7M-B Preservation (Cases 10-12, 14)", () => {
  const adminSrc = fs.readFileSync(
    path.join(frontendRoot, "app/admin-dashboard/page.tsx"),
    "utf8"
  );

  // Uses shared modal accessibility hook for all 3 modals
  assert.match(adminSrc, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.match(adminSrc, /dialogRef: deleteDialogRef,\s*titleId: deleteTitleId,\s*descriptionId: deleteDescriptionId,\s*\} = useModalAccessibility\(\{/);
  assert.match(adminSrc, /initialFocusRef: deleteCancelBtnRef/);
  assert.match(adminSrc, /dialogRef: doctorFormDialogRef,\s*titleId: doctorFormTitleId,\s*descriptionId: doctorFormDescriptionId,\s*\} = useModalAccessibility\(\{/);
  assert.match(adminSrc, /dialogRef: resetPasswordDialogRef,\s*titleId: resetPasswordTitleId,\s*descriptionId: resetPasswordDescriptionId,\s*\} = useModalAccessibility\(\{/);

  // Case 10: Admin delete confirmation modal semantics, Escape/cancel safety & double-submit prevention
  assert.match(adminSrc, /aria-labelledby=\{deleteTitleId\}/);
  assert.match(adminSrc, /aria-describedby=\{deleteDescriptionId\}/);
  assert.match(adminSrc, /const closeDeleteConfirm = useCallback\(\(\) => \{\s*if \(deletingDoctor\) return;\s*setDeleteConfirm\(null\);\s*\}/);
  assert.match(adminSrc, /const deactivateDoctor = async \(\) => \{\s*if \(!deleteConfirm \|\| deletingDoctor\) return;/);
  assert.match(adminSrc, /const permanentlyDeleteDoctor = async \(\) => \{\s*if \(!deleteConfirm \|\| deletingDoctor\) return;/);
  assert.match(adminSrc, /ref=\{deleteCancelBtnRef\}/);

  // Case 11: Add/Edit Doctor modal semantics, add/edit logic & all 13 label/input bindings
  assert.match(adminSrc, /aria-labelledby=\{doctorFormTitleId\}/);
  assert.match(adminSrc, /aria-describedby=\{doctorFormDescriptionId\}/);
  const expectedDoctorFieldIds = [
    "admin-doctor-name",
    "admin-doctor-phone",
    "admin-doctor-email",
    "admin-doctor-password",
    "admin-doctor-specialization",
    "admin-doctor-area",
    "admin-doctor-qualification",
    "admin-doctor-experience",
    "admin-doctor-fee",
    "admin-doctor-clinic-name",
    "admin-doctor-address",
    "doctor-profile-image",
    "admin-doctor-bio",
  ];
  for (const fieldId of expectedDoctorFieldIds) {
    assert.match(adminSrc, new RegExp(`htmlFor="${fieldId}"`), `Missing label htmlFor="${fieldId}"`);
    const idMatches = adminSrc.match(new RegExp(`id="${fieldId}"`, "g")) || [];
    assert.equal(idMatches.length, 1, `Expected exactly one id="${fieldId}", found ${idMatches.length}`);
  }
  assert.match(adminSrc, /onSubmit=\{saveDoctor\}/);

  // Case 12: Password reset modal semantics, labels & submission endpoint preserved without password logging
  assert.match(adminSrc, /aria-labelledby=\{resetPasswordTitleId\}/);
  assert.match(adminSrc, /aria-describedby=\{resetPasswordDescriptionId\}/);
  for (const resetFieldId of ["admin-reset-temp-password", "admin-reset-confirm-password"]) {
    assert.match(adminSrc, new RegExp(`htmlFor="${resetFieldId}"`));
    const idMatches = adminSrc.match(new RegExp(`id="${resetFieldId}"`, "g")) || [];
    assert.equal(idMatches.length, 1, `Expected unique id="${resetFieldId}"`);
  }
  assert.match(adminSrc, /onSubmit=\{handleAdminResetPassword\}/);
  assert.match(adminSrc, /\/api\/admin\/users\/\$\{resetTarget\.userId\}\/reset-password/);
  assert.doesNotMatch(adminSrc, /console\.(log|error|warn)\([^)]*resetTempPassword/);

  // Case 14: Existing Phase 7M-B object URL cleanup in admin-dashboard remains intact
  assert.match(adminSrc, /blobPreviewUrlRef = useRef<string \| null>\(null\)/);
  assert.match(adminSrc, /URL\.revokeObjectURL\(blobPreviewUrlRef\.current\)/);
  assert.match(adminSrc, /const previewUrl = URL\.createObjectURL\(file\);\s*revokeBlobPreviewUrl\(\);/);
});

test("Phase 7M-C1 Verification Dialogs: Semantics, Nested Preview Escape & Cleanup Preserved (Cases 13-14)", () => {
  const adminVerifSrc = fs.readFileSync(
    path.join(frontendRoot, "components/AdminVerificationSection.tsx"),
    "utf8"
  );
  const doctorVerifSrc = fs.readFileSync(
    path.join(frontendRoot, "components/DoctorVerificationSection.tsx"),
    "utf8"
  );

  // AdminVerificationSection: Dossier modal accessibility & nested preview Escape precedence
  assert.match(adminVerifSrc, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.match(adminVerifSrc, /dialogRef: dossierDialogRef,\s*titleId: dossierTitleId,\s*descriptionId: dossierDescriptionId,\s*\} = useModalAccessibility\(\{/);
  assert.match(adminVerifSrc, /aria-labelledby=\{dossierTitleId\}/);
  assert.match(adminVerifSrc, /aria-describedby=\{dossierDescriptionId\}/);
  assert.match(
    adminVerifSrc,
    /const handleDossierRequestClose = useCallback\(\(\) => \{\s*if \(previewDocRef\.current\) \{\s*closePreviewDoc\(\);\s*return;\s*\}\s*closeDossier\(\);\s*\}/
  );
  assert.match(adminVerifSrc, /URL\.revokeObjectURL\(previewDocRef\.current\.objectUrl\)/);
  assert.match(adminVerifSrc, /URL\.revokeObjectURL\(previewDoc\.objectUrl\)/);
  assert.match(adminVerifSrc, /submitDecision\("approved"\)/);
  assert.match(adminVerifSrc, /submitDecision\("resubmission_required", "additional_documents_requested"\)/);
  assert.match(adminVerifSrc, /submitDecision\("rejected"\)/);
  assert.match(adminVerifSrc, /submitDecision\("suspended"\)/);

  // DoctorVerificationSection: Preview modal accessibility & object URL revocation preserved
  assert.match(doctorVerifSrc, /import \{ useModalAccessibility \} from "@\/lib\/useModalAccessibility"/);
  assert.match(doctorVerifSrc, /dialogRef: previewDialogRef,\s*titleId: previewTitleId,\s*\} = useModalAccessibility\(\{/);
  assert.match(doctorVerifSrc, /aria-labelledby=\{previewTitleId\}/);
  assert.match(doctorVerifSrc, /URL\.revokeObjectURL\(previewDocRef\.current\.objectUrl\)/);
  assert.match(doctorVerifSrc, /URL\.revokeObjectURL\(previewDoc\.objectUrl\)/);
  assert.match(doctorVerifSrc, /handlePreviewDoc\(doc\)/);
});
