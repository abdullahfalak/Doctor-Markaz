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
const repoRoot = path.join(frontendRoot, "..");

function transpileTsFile(relPath) {
  const fullPath = path.join(frontendRoot, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  return {
    fullPath,
    source,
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

function createInteractiveReactHarness() {
  const stateSlots = [];
  const refSlots = [];
  const effects = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let idCounter = 0;
  let currentComponentId = null;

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
      return `:av${++idCounter}:`;
    },
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (updater) => {
        stateSlots[idx] =
          typeof updater === "function" ? updater(stateSlots[idx]) : updater;
      };
      return [stateSlots[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refSlots)) {
        refSlots[idx] = { current: initial };
      }
      return refSlots[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const idx = effectCursor++;
      const prev = effects[idx];
      const changed =
        !prev ||
        !deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        if (prev?.cleanup) prev.cleanup();
        const cleanup = fn();
        effects[idx] = {
          deps: deps || [],
          cleanup: typeof cleanup === "function" ? cleanup : null,
        };
      }
    },
  };

  return {
    mockReact,
    render(fn) {
      stateCursor = 0;
      refCursor = 0;
      effectCursor = 0;
      currentComponentId = "av-root";
      try {
        return fn();
      } finally {
        currentComponentId = null;
      }
    },
    cleanup() {
      void currentComponentId;
      for (const eff of effects) {
        if (eff?.cleanup) eff.cleanup();
      }
    },
  };
}

function findNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (node.props && node.props.children) {
    findNodes(node.props.children, predicate, out);
  }
  return out;
}

function getText(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(getText).join("");
  if (typeof node === "object" && node.props) return getText(node.props.children);
  return "";
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("Phase 7M AdminVerificationSection confirmation config & backend/legacy verification safety preserved", () => {
  const src = fs.readFileSync(
    path.join(frontendRoot, "components/AdminVerificationSection.tsx"),
    "utf8"
  );
  const backendVerifSrc = fs.readFileSync(
    path.join(repoRoot, "backend/services/verificationService.js"),
    "utf8"
  );
  const adminPageSrc = fs.readFileSync(
    path.join(frontendRoot, "app/admin-dashboard/page.tsx"),
    "utf8"
  );

  // Confirm all 5 status actions route through pendingDecisionConfirm + ConfirmDialog
  assert.doesNotMatch(src, /await executeDecision\(targetStatus,\s*actionOverride\);\s*\};/);
  assert.match(src, /buildVerificationDecisionConfirm/);

  // Confirm backend PMDC rules (number + certificate) & legacy Verify untouched
  assert.match(backendVerifSrc, /Cannot approve — PMDC registration number is required\./);
  assert.match(
    backendVerifSrc,
    /Cannot approve — an active uploaded PMDC certificate is required before approval\./
  );
  assert.match(adminPageSrc, /onClick=\{\(\) => verifyDoctor\(doctor\.id,\s*true\)\}/);
});

test("Phase 7M AdminVerificationSection confirmation dialogs: Mark Under Review, Request Docs, Cancel, Single Confirm, Double-Submit Lock & Error Preservation", async () => {
  const origReact = globalThis.React;
  const origFetch = globalThis.fetch;
  const origLocalStorage = globalThis.localStorage;

  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;
  globalThis.localStorage = {
    getItem(k) {
      return k === "doctorMarkazToken" ? "test-admin-jwt" : null;
    },
  };

  let currentDocStatus = "approved";
  const patchCalls = [];
  let patchMode = "success"; // "success" | "pending" | "error"
  let resolvePendingPatch = null;

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const method = (opts.method || "GET").toUpperCase();

    if (u.includes("/api/admin/verification/doctors/6") && method === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          official_pmdc_search_url: "https://verification.pmdc.pk",
          doctor: {
            id: 6,
            name: "Dr Abdullah falak",
            phone: "03001112222",
            qualification: "MBBS",
            specialization: "Cardiologist",
            area: "Peshawar",
            clinic_name: "Test Clinic",
            address: "Peshawar",
            pmdc_number: "123456-P",
            pmdc_issue_date: null,
            pmdc_expiry_date: "2028-01-01",
            is_verified: currentDocStatus === "approved",
            verification_status: currentDocStatus,
            verification_reason: null,
            correction_notes: null,
            requested_documents: [],
            verification_submitted_at: "2026-11-02",
            last_reviewed_at: null,
            verified_at: null,
            verified_by_name: null,
          },
          documents: [],
          audit_logs: [],
        }),
      };
    }

    if (u.includes("/api/admin/verification/doctors?")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          doctors: [
            {
              id: 6,
              name: "Dr Abdullah falak",
              phone: "03001112222",
              qualification: "MBBS",
              specialization: "Cardiologist",
              area: "Peshawar",
              pmdc_number: "123456-P",
              pmdc_expiry_date: "2028-01-01",
              is_verified: currentDocStatus === "approved",
              verification_status: currentDocStatus,
              verification_submitted_at: "2026-11-02",
              document_count: 0,
            },
          ],
          counts: { all: 1, pending: 0, under_review: 0, approved: currentDocStatus === "approved" ? 1 : 0, rejected: 0, suspended: 0 },
          pagination: { total_pages: 1 },
        }),
      };
    }

    if (u.includes("/api/admin/verification/doctors/6/status") && method === "PATCH") {
      const body = JSON.parse(opts.body || "{}");
      patchCalls.push(body);

      if (patchMode === "pending") {
        return await new Promise((resolve) => {
          resolvePendingPatch = () => {
            currentDocStatus = body.status;
            resolve({
              ok: true,
              status: 200,
              json: async () => ({ success: true, message: "Verification status updated." }),
            });
          };
        });
      }

      if (patchMode === "error") {
        return {
          ok: false,
          status: 400,
          json: async () => ({
            success: false,
            message: "Cannot approve — PMDC registration number is required.",
          }),
        };
      }

      currentDocStatus = body.status;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, message: "Verification status updated." }),
      };
    }

    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };

  try {
    const ConfirmDialogStub = (props) => ({ type: "ConfirmDialogStub", props });
    const mod = loadTsModule("components/AdminVerificationSection.tsx", {
      react: harness.mockReact,
      "next/image": (props) => ({ type: "img", props }),
      "@/lib/api": { API_URL: "http://localhost:5000", formatDate: (v) => String(v || "") },
      "@/lib/useModalAccessibility": {
        useModalAccessibility: () => ({
          dialogRef: { current: null },
          titleId: "t-id",
          descriptionId: "d-id",
        }),
      },
      "./ConfirmDialog": { ConfirmDialog: ConfirmDialogStub },
      "@/components/ConfirmDialog": { ConfirmDialog: ConfirmDialogStub },
    });

    const {
      AdminVerificationSection,
      buildVerificationDecisionConfirm,
    } = mod;

    // 0. Pure helper checks for status messaging and existing approvals
    const urCfg = buildVerificationDecisionConfirm({
      targetStatus: "under_review",
      doctorName: "Dr Abdullah falak",
      currentStatus: "approved",
    });
    assert.equal(urCfg.title, "Mark Under Review");
    assert.equal(urCfg.variant, "warning");
    assert.match(urCfg.detailMessage, /approved to Under Review/i);
    assert.match(urCfg.detailMessage, /pauses the doctor's public verification badge/i);

    let onVerificationChangedCalls = 0;
    const renderView = () =>
      harness.render(() =>
        AdminVerificationSection({
          onVerificationChanged: () => {
            onVerificationChangedCalls += 1;
          },
        })
      );

    // Initial load + open dossier #6
    let tree = renderView();
    await flush();
    await flush();
    tree = renderView();

    const reviewBtn = findNodes(tree, (n) => n.type === "button" && getText(n).trim() === "Review")[0];
    assert.ok(reviewBtn, "Review button should render");
    reviewBtn.props.onClick();
    await flush();
    await flush();
    tree = renderView();

    // 1. Clicking "Mark Under Review" opens ConfirmDialog & makes ZERO PATCH calls; Cancel makes ZERO PATCH calls
    const markUnderReviewBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Mark Under Review"
    )[0];
    assert.ok(markUnderReviewBtn);
    markUnderReviewBtn.props.onClick();
    tree = renderView();

    let confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.isOpen, true);
    assert.equal(confirmNode.props.title, "Mark Under Review");
    assert.match(confirmNode.props.message, /Dr Abdullah falak/);
    assert.match(confirmNode.props.message, /Under Review/);
    assert.equal(patchCalls.length, 0);

    // Cancel closes dialog with zero API requests
    confirmNode.props.onCancel();
    tree = renderView();
    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.isOpen, false);
    assert.equal(patchCalls.length, 0);
    assert.equal(currentDocStatus, "approved");

    // 2. Clicking "Request Additional Documents" requires 5-char explanation, then opens ConfirmDialog (0 PATCH calls)
    const reqDocsBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Request Additional Documents"
    )[0];
    reqDocsBtn.props.onClick();
    tree = renderView();
    assert.equal(findNodes(tree, (n) => n.type === ConfirmDialogStub)[0].props.isOpen, false);
    assert.equal(patchCalls.length, 0);

    // Enter reason >= 5 chars, click Request Additional Documents -> opens confirmation
    const reasonInput = findNodes(
      tree,
      (n) => n.type === "input" && n.props.id === "admin-verification-decision-reason"
    )[0];
    reasonInput.props.onChange({ target: { value: "Please upload renewed PMDC certificate" } });
    tree = renderView();

    findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Request Additional Documents"
    )[0].props.onClick();
    tree = renderView();

    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.isOpen, true);
    assert.equal(confirmNode.props.title, "Request Additional Documents");
    assert.match(confirmNode.props.message, /Dr Abdullah falak/);
    assert.match(confirmNode.props.message, /Resubmission Required/);
    assert.equal(patchCalls.length, 0);

    // Cancel preserves approved state & zero API calls
    confirmNode.props.onCancel();
    tree = renderView();
    assert.equal(patchCalls.length, 0);

    // 3. Pending state prevents duplicate submissions; Confirm executes EXACTLY ONE PATCH and refreshes on success
    patchMode = "pending";
    findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Mark Under Review"
    )[0].props.onClick();
    tree = renderView();
    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];

    const p1 = confirmNode.props.onConfirm();
    tree = renderView();
    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.loading, true);

    // Attempt second concurrent confirmation + cancel while pending
    const p2 = confirmNode.props.onConfirm();
    confirmNode.props.onCancel();
    assert.equal(patchCalls.length, 1);

    resolvePendingPatch();
    await Promise.all([p1, p2]);
    await flush();
    await flush();
    tree = renderView();

    assert.equal(patchCalls.length, 1);
    assert.equal(patchCalls[0].status, "under_review");
    assert.equal(currentDocStatus, "under_review");
    assert.equal(onVerificationChangedCalls, 1);
    assert.equal(findNodes(tree, (n) => n.type === ConfirmDialogStub)[0].props.isOpen, false);
    assert.match(getText(tree), /Verification status updated\./);

    // 4. API failure (e.g. Approve PMDC 400 error) preserves previous status and shows error inside dialog + dossier
    patchMode = "error";
    findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Approve Doctor"
    )[0].props.onClick();
    tree = renderView();
    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.isOpen, true);
    assert.equal(confirmNode.props.title, "Approve Doctor Verification");

    await confirmNode.props.onConfirm();
    tree = renderView();
    confirmNode = findNodes(tree, (n) => n.type === ConfirmDialogStub)[0];
    assert.equal(confirmNode.props.isOpen, true);
    assert.match(confirmNode.props.error, /PMDC registration number is required/i);
    assert.equal(currentDocStatus, "under_review");

    // Cancelling after error clears confirmation cleanly without mutating
    confirmNode.props.onCancel();
    tree = renderView();
    assert.equal(findNodes(tree, (n) => n.type === ConfirmDialogStub)[0].props.isOpen, false);
    assert.equal(currentDocStatus, "under_review");
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
    globalThis.fetch = origFetch;
    globalThis.localStorage = origLocalStorage;
  }
});
