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
  const callbackSlots = [];
  const effects = [];
  let stateCursor = 0;
  let refCursor = 0;
  let callbackCursor = 0;
  let effectCursor = 0;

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
    useCallback(fn, deps) {
      const idx = callbackCursor++;
      const prev = callbackSlots[idx];
      const changed =
        !prev ||
        !deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        callbackSlots[idx] = { fn, deps: deps || [] };
      }
      return callbackSlots[idx].fn;
    },
    useMemo(fn) {
      return fn();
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
      callbackCursor = 0;
      effectCursor = 0;
      return fn();
    },
    cleanup() {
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

test("Phase 8 API Contract & isRoutePendingResponse Domain 404 Regression", async (t) => {
  const calls = [];
  let responder = async () => ({
    status: 200,
    ok: true,
    json: async () => ({ success: true }),
  });

  const store = { doctorMarkazToken: "jwt-phase8-test" };
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  const origLocalStorage = globalThis.localStorage;
  const origFormData = globalThis.FormData;

  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
  globalThis.FormData = class MockFormData {
    constructor() {
      this.entriesList = [];
    }
    append(k, v) {
      this.entriesList.push([k, v]);
    }
  };
  const wrapFetchResponse = (raw) => ({
    ...raw,
    text: raw.text
      ? raw.text
      : async () => JSON.stringify(raw.json ? await raw.json() : {}),
  });
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return wrapFetchResponse(await responder(url, options));
  };

  try {
    const apiMod = loadTsModule("lib/marketplaceApi.ts", {
      "./api": { API_URL: "http://localhost:5000" },
      "@/lib/api": { API_URL: "http://localhost:5000" },
    });

    await t.test("1. Domain JSON 404s set backendPending=false while Route-not-found / 501 set backendPending=true", async () => {
      responder = async () => ({
        status: 404,
        ok: false,
        json: async () => ({ success: false, message: "Pharmacy order not found." }),
      });
      const domain404 = await apiMod.cancelPatientPharmacyOrder(999);
      assert.equal(domain404.ok, false);
      assert.equal(domain404.status, 404);
      assert.equal(domain404.backendPending, false);
      assert.equal(domain404.message, "Pharmacy order not found.");

      responder = async () => ({
        status: 404,
        ok: false,
        json: async () => ({ success: false, message: "Linked prescription not found." }),
      });
      const rx404 = await apiMod.placePharmacyOrder({
        pharmacy_id: 1,
        prescription_id: 888,
        fulfillment_mode: "home_delivery",
        payment_method: "cash_on_delivery",
        location_consent_granted: false,
        items: [{ listing_id: 10, quantity: 1 }],
      });
      assert.equal(rx404.backendPending, false);

      responder = async () => ({
        status: 404,
        ok: false,
        json: async () => ({ success: false, message: "Route not found." }),
      });
      const routeNotFound = await apiMod.listPublicPharmacies({});
      assert.equal(routeNotFound.ok, false);
      assert.equal(routeNotFound.backendPending, true);

      responder = async () => ({
        status: 501,
        ok: false,
        json: async () => ({ success: false, message: "Not implemented yet." }),
      });
      const notImplemented = await apiMod.getAdminMarketplaceOverview();
      assert.equal(notImplemented.backendPending, true);
    });

    await t.test("2. All key marketplace requests route cleanly with expected paths, methods, and auth headers", async () => {
      calls.length = 0;
      responder = async () => ({
        status: 200,
        ok: true,
        json: async () => ({ success: true, areas: [], pharmacies: [], laboratories: [] }),
      });

      await apiMod.fetchPeshawarAreas();
      await apiMod.listPublicPharmacies({ area: "Hayatabad", search: "Panadol" });
      await apiMod.listPublicLaboratories({ area: "Saddar", home_collection_only: true });
      await apiMod.savePatientDeliveryLocation({
        address: "Phase 2 Hayatabad, Peshawar",
        latitude: 33.9965,
        longitude: 71.4342,
        consent_granted: true,
      });
      await apiMod.revokePatientLocationSharing();
      await apiMod.createLaboratoryBranch({
        branch_name: "Main Dabgari",
        address: "Dabgari Gardens, Peshawar",
        latitude: 34.0091,
        longitude: 71.5632,
      });
      await apiMod.uploadLaboratoryReportFile(12, new Blob(["pdf"]), "report.pdf", "Normal");
      await apiMod.submitMarketplaceComplaint({
        target_type: "order",
        target_id: 5,
        subject: "Late dispatch",
        description: "Order delayed over two hours.",
      });
      await apiMod.updateAdminMarketplacePartnerStatus("pharmacies", 4, "approved", "Verified");
      await apiMod.updateAdminComplaintStatus(7, "resolved", "Refund issued");

      const requestedUrls = calls.map((c) => `${c.options.method || "GET"} ${c.url}`);
      assert.ok(requestedUrls.includes("GET http://localhost:5000/api/public/areas"));
      assert.ok(
        requestedUrls.includes(
          "GET http://localhost:5000/api/public/pharmacies?area=Hayatabad&search=Panadol"
        )
      );
      assert.ok(
        requestedUrls.includes(
          "GET http://localhost:5000/api/public/laboratories?area=Saddar&home_collection=true"
        )
      );
      assert.ok(requestedUrls.includes("PUT http://localhost:5000/api/patient/location-preference"));
      assert.ok(requestedUrls.includes("POST http://localhost:5000/api/patient/location-preference/revoke"));
      assert.ok(requestedUrls.includes("POST http://localhost:5000/api/laboratory/branches"));
      assert.ok(requestedUrls.includes("POST http://localhost:5000/api/laboratory/bookings/12/report"));
      assert.ok(requestedUrls.includes("POST http://localhost:5000/api/marketplace/complaints"));
      assert.ok(
        requestedUrls.includes("PATCH http://localhost:5000/api/admin/marketplace/pharmacies/4/status")
      );
      assert.ok(
        requestedUrls.includes("PATCH http://localhost:5000/api/admin/marketplace/complaints/7")
      );

      const authCall = calls.find((c) => c.url.includes("/api/patient/location-preference"));
      assert.equal(authCall.options.headers.Authorization, "Bearer jwt-phase8-test");
    });

    await t.test("3. Unauthorized 401 returns unauthorized=true", async () => {
      responder = async () => ({
        status: 401,
        ok: false,
        json: async () => ({ success: false, message: "Session expired." }),
      });
      const unauth = await apiMod.listPatientPharmacyOrders();
      assert.equal(unauth.ok, false);
      assert.equal(unauth.unauthorized, true);
    });
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
    globalThis.localStorage = origLocalStorage;
    globalThis.FormData = origFormData;
  }
});

test("LocationPinMap: Async Revoke Lock, Confirmed-Server Banner Only & Error Guard", async () => {
  const origReact = globalThis.React;
  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;

  try {
    const { LocationPinMap } = loadTsModule("components/LocationPinMap.tsx", {
      react: harness.mockReact,
      "@/lib/marketplaceApi": {
        PESHAWAR_MAP_BOUNDS: { minLat: 33.9, maxLat: 34.1, minLng: 71.35, maxLng: 71.68 },
      },
    });

    // Case 1: onRevokeLocation returns false (failed API revoke) -> banner must NOT appear
    let tree = harness.render(() =>
      LocationPinMap({
        mode: "picker",
        coordinates: { latitude: 34.0, longitude: 71.5 },
        locationConsentGranted: true,
        onRevokeLocation: async () => false,
      })
    );
    let revokeBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).includes("Revoke")
    )[0];
    assert.ok(revokeBtn, "Revoke button should render when consent/coords exist");
    await revokeBtn.props.onClick();
    tree = harness.render(() =>
      LocationPinMap({
        mode: "picker",
        coordinates: { latitude: 34.0, longitude: 71.5 },
        locationConsentGranted: true,
        onRevokeLocation: async () => false,
      })
    );
    assert.equal(
      getText(tree).includes("Location coordinates cleared and location sharing revoked."),
      false
    );

    // Case 2: onRevokeLocation succeeds -> banner appears
    let resolveRevoke;
    const pendingRevoke = () =>
      new Promise((resolve) => {
        resolveRevoke = resolve;
      });
    tree = harness.render(() =>
      LocationPinMap({
        mode: "picker",
        coordinates: { latitude: 34.0, longitude: 71.5 },
        locationConsentGranted: true,
        onRevokeLocation: pendingRevoke,
      })
    );
    revokeBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).includes("Revoke")
    )[0];
    const clickPromise = revokeBtn.props.onClick();
    // Mid-flight: banner must still NOT be shown
    tree = harness.render(() =>
      LocationPinMap({
        mode: "picker",
        coordinates: { latitude: 34.0, longitude: 71.5 },
        locationConsentGranted: true,
        onRevokeLocation: pendingRevoke,
      })
    );
    assert.equal(
      getText(tree).includes("Location coordinates cleared and location sharing revoked."),
      false
    );
    resolveRevoke(true);
    await clickPromise;

    tree = harness.render(() =>
      LocationPinMap({
        mode: "picker",
        coordinates: null,
        locationConsentGranted: false,
        onRevokeLocation: pendingRevoke,
      })
    );
    assert.equal(
      getText(tree).includes("Location coordinates cleared and location sharing revoked."),
      true
    );
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
  }
});

test("MarketplaceComplaintSection: Client Validation, Unauthorized Callback & Submission", async () => {
  const origReact = globalThis.React;
  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;

  const submittedPayloads = [];
  let nextComplaintRes = {
    ok: true,
    status: 201,
    data: { success: true, message: "Complaint recorded." },
  };
  let unauthCalled = false;

  try {
    const { MarketplaceComplaintSection } = loadTsModule(
      "components/MarketplaceComplaintSection.tsx",
      {
        react: harness.mockReact,
        "@/lib/marketplaceApi": {
          submitMarketplaceComplaint: async (payload) => {
            submittedPayloads.push(payload);
            return nextComplaintRes;
          },
        },
      }
    );

    const renderComp = () =>
      harness.render(() =>
        MarketplaceComplaintSection({
          actorRole: "patient",
          onUnauthorized: () => {
            unauthCalled = true;
          },
        })
      );

    let tree = renderComp();
    let form = findNodes(tree, (n) => n.type === "form")[0];
    assert.ok(form, "Complaint form renders");

    // Empty subject/description stops before API call
    await form.props.onSubmit({ preventDefault() {} });
    tree = renderComp();
    assert.equal(submittedPayloads.length, 0);
    assert.ok(getText(tree).includes("min 3 characters"));

    // Fill subject & description, test 401 forwarding
    const subjectInput = findNodes(
      tree,
      (n) => n.type === "input" && n.props?.id === "cmp-subj"
    )[0];
    const descArea = findNodes(
      tree,
      (n) => n.type === "textarea" && n.props?.id === "cmp-desc"
    )[0];
    subjectInput.props.onChange({ target: { value: "Wrong medicine" } });
    descArea.props.onChange({ target: { value: "Received wrong dosage box." } });
    tree = renderComp();

    nextComplaintRes = { ok: false, status: 401, unauthorized: true, message: "Expired" };
    form = findNodes(tree, (n) => n.type === "form")[0];
    await form.props.onSubmit({ preventDefault() {} });
    assert.equal(unauthCalled, true);

    // Test successful submit
    nextComplaintRes = {
      ok: true,
      status: 201,
      data: { success: true, message: "Complaint recorded." },
    };
    tree = renderComp();
    form = findNodes(tree, (n) => n.type === "form")[0];
    await form.props.onSubmit({ preventDefault() {} });
    assert.equal(submittedPayloads.length, 2);
    assert.equal(submittedPayloads[1].subject, "Wrong medicine");
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
  }
});

test("AdminMarketplaceSection: Silent Refresh, Partner Disabled State, Confirm Error Preservation & Complaint Lock", async () => {
  const origReact = globalThis.React;
  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;

  const partnerUpdateCalls = [];
  const complaintUpdateCalls = [];
  let overviewCalls = 0;
  let nextPartnerRes = {
    ok: false,
    status: 409,
    message: "Partner license check failed.",
  };

  try {
    const { AdminMarketplaceSection } = loadTsModule(
      "components/AdminMarketplaceSection.tsx",
      {
        react: harness.mockReact,
        "@/lib/api": { formatCurrencyPkr: (v) => `Rs ${v}` },
        "./ConfirmDialog": {
          ConfirmDialog: (props) =>
            props.isOpen
              ? harness.mockReact.createElement("div", { "data-confirm-dialog": true, ...props })
              : null,
        },
        "@/lib/marketplaceApi": {
          getAdminMarketplaceOverview: async () => {
            overviewCalls += 1;
            return {
              ok: true,
              status: 200,
              data: {
                success: true,
                pharmacies: [
                  {
                    id: 11,
                    pharmacy_name: "Khyber Meds",
                    license_number: "DSL-101",
                    verification_status: "approved",
                    delivery_available: true,
                    delivery_fee_pkr: 150,
                    phone: "03001112233",
                  },
                ],
                laboratories: [],
                riders: [],
                orders: [],
                bookings: [],
                assignments: [],
                complaints: [
                  {
                    id: 77,
                    reporter_role: "patient",
                    target_type: "order",
                    subject: "Slow delivery",
                    description: "Took 3 hours",
                    status: "investigating",
                    created_at: "2026-12-30T10:00:00Z",
                  },
                ],
                medicine_listings: [],
                test_listings: [],
                audit_logs: [],
              },
            };
          },
          updateAdminMarketplacePartnerStatus: async (type, id, status, reason) => {
            partnerUpdateCalls.push({ type, id, status, reason });
            return nextPartnerRes;
          },
          updateAdminComplaintStatus: async (id, status, note) => {
            complaintUpdateCalls.push({ id, status, note });
            return { ok: true, status: 200, data: { success: true, message: "Complaint updated." } };
          },
        },
      }
    );

    const handleUnauth = () => {};
    const renderAdmin = () =>
      harness.render(() =>
        AdminMarketplaceSection({
          onUnauthorized: handleUnauth,
        })
      );

    renderAdmin();
    await flush();
    let tree = renderAdmin();
    assert.equal(overviewCalls >= 1, true);
    assert.ok(getText(tree).includes("Khyber Meds"));

    // Approved button is disabled when verification_status === "approved"
    const approveBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Approve"
    )[0];
    assert.equal(approveBtn.props.disabled, true);

    // Click Suspend -> opens ConfirmDialog -> Confirm fails -> error preserved inside modal
    const suspendBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Suspend"
    )[0];
    assert.equal(Boolean(suspendBtn.props.disabled), false);
    suspendBtn.props.onClick();
    tree = renderAdmin();

    let dialog = findNodes(
      tree,
      (n) => Boolean(n.props?.isOpen && typeof n.props?.onConfirm === "function")
    )[0];
    assert.ok(dialog, "Partner moderation opens ConfirmDialog");
    await dialog.props.onConfirm();
    tree = renderAdmin();

    assert.equal(partnerUpdateCalls.length, 1);
    dialog = findNodes(
      tree,
      (n) => Boolean(n.props?.isOpen && typeof n.props?.onConfirm === "function")
    )[0];
    assert.ok(dialog, "Failed partner moderation keeps ConfirmDialog open");
    assert.equal(dialog.props.error, "Partner license check failed.");

    // Cancel dialog and switch to Complaints tab
    dialog.props.onCancel();
    tree = renderAdmin();
    const complaintsTab = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).includes("Complaints")
    )[0];
    complaintsTab.props.onClick();
    tree = renderAdmin();

    // Mark Investigating must be disabled because status === "investigating"
    const investigatingBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Mark Investigating"
    )[0];
    assert.equal(investigatingBtn.props.disabled, true);

    const resolveBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).trim() === "Resolve"
    )[0];
    await resolveBtn.props.onClick();
    assert.equal(complaintUpdateCalls.length, 1);
    assert.deepEqual(complaintUpdateCalls[0], {
      id: 77,
      status: "resolved",
      note: undefined,
    });
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
  }
});

test("PatientMarketplaceSection: Silent Tracking Refresh & Cancellation ConfirmDialog + Rider Phone", async () => {
  const origReact = globalThis.React;
  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;

  const cancelledOrders = [];

  try {
    const { PatientMarketplaceSection } = loadTsModule(
      "components/PatientMarketplaceSection.tsx",
      {
        react: harness.mockReact,
        "next/link": ({ children, ...rest }) => harness.mockReact.createElement("a", rest, children),
        "@/lib/api": {
          formatCurrencyPkr: (v) => `Rs ${v}`,
          formatDate: (v) => v,
        },
        "@/lib/clinicalApi": {
          fetchAuthenticatedPrivateFileBlob: async () => ({ ok: true }),
          formatFileSize: (v) => `${v} B`,
          formatPktDateTime: (v) => v,
          listPatientMedicalRecords: async () => ({ ok: true, data: { records: [] } }),
          listPatientPrescriptions: async () => ({ ok: true, data: { prescriptions: [] } }),
        },
        "@/lib/useDeliveryTrackingSocket": {
          useDeliveryTrackingSocket: () => ({ socketStatus: "fallback" }),
        },
        "./ConfirmDialog": {
          ConfirmDialog: (props) =>
            props.isOpen
              ? harness.mockReact.createElement("div", { "data-cancel-dialog": true, ...props })
              : null,
        },
        "./LocationPinMap": {
          LocationPinMap: (props) =>
            harness.mockReact.createElement("div", { "data-map": true, ...props }),
        },
        "./MarketplaceComplaintSection": {
          MarketplaceComplaintSection: () => harness.mockReact.createElement("div", null),
        },
        "./PrivateDocumentPreviewModal": {
          PrivateDocumentPreviewModal: () => null,
        },
        "@/lib/marketplaceApi": {
          cancelPatientLabBooking: async () => ({ ok: true, data: { message: "Cancelled" } }),
          cancelPatientPharmacyOrder: async (id) => {
            cancelledOrders.push(id);
            return { ok: true, status: 200, data: { success: true, message: "Order cancelled." } };
          },
          getPatientDeliveryLocation: async () => ({ ok: true, data: { preference: null } }),
          listPatientActiveTracking: async () => ({
            ok: true,
            status: 200,
            data: {
              success: true,
              assignments: [
                {
                  id: 501,
                  assignment_type: "pharmacy_order",
                  status: "in_transit",
                  patient_location_shared: true,
                  destination_latitude: 34.0,
                  destination_longitude: 71.5,
                  rider_name: "Bilal Rider",
                  rider_phone: "03009998877",
                },
              ],
            },
          }),
          listPatientLabBookings: async () => ({ ok: true, data: { bookings: [] } }),
          listPatientPharmacyOrders: async () => ({
            ok: true,
            status: 200,
            data: {
              success: true,
              orders: [
                {
                  id: 88,
                  pharmacy_id: 2,
                  pharmacy_name: "Hayatabad Medicos",
                  status: "pending",
                  fulfillment_mode: "home_delivery",
                  payment_method: "cash_on_delivery",
                  payment_status: "unpaid",
                  subtotal_pkr: 400,
                  delivery_fee_pkr: 100,
                  total_pkr: 500,
                  location_sharing_enabled: false,
                  assigned_rider_name: "Bilal Rider",
                  assigned_rider_phone: "03009998877",
                  items: [{ medicine_name: "Panadol", strength: "500mg", quantity: 2, unit_price_pkr: 200, line_total_pkr: 400 }],
                  created_at: "2026-12-30T10:00:00Z",
                },
              ],
            },
          }),
          revokePatientLocationSharing: async () => ({ ok: true, data: { message: "Revoked" } }),
          savePatientDeliveryLocation: async () => ({ ok: true, data: { message: "Saved" } }),
        },
      }
    );

    const handleUnauth = () => {};
    const renderOrders = () =>
      harness.render(() =>
        PatientMarketplaceSection({
          tab: "my-orders",
          onUnauthorized: handleUnauth,
        })
      );

    renderOrders();
    await flush();
    let tree = renderOrders();

    // Renders rider phone & requires ConfirmDialog before calling cancel API
    assert.ok(getText(tree).includes("03009998877"));
    const cancelBtn = findNodes(
      tree,
      (n) => n.type === "button" && getText(n).includes("Cancel Pending Order")
    )[0];
    assert.ok(cancelBtn);
    cancelBtn.props.onClick();
    assert.equal(cancelledOrders.length, 0, "Cancel API must not execute before confirmation");

    tree = renderOrders();
    const cancelDialog = findNodes(
      tree,
      (n) => Boolean(n.props?.isOpen && typeof n.props?.onConfirm === "function")
    )[0];
    assert.ok(cancelDialog, "Cancel ConfirmDialog opens");
    assert.equal(cancelDialog.props.confirmLabel, "Cancel Request");
    await cancelDialog.props.onConfirm();
    assert.deepEqual(cancelledOrders, [88]);
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
  }
});

test("useDeliveryTrackingSocket: Transport, Join, Connect Error/Disconnect Fallback, Events & Leave Cleanup", async () => {
  const origReact = globalThis.React;
  const origWindow = globalThis.window;
  const origLocalStorage = globalThis.localStorage;
  const harness = createInteractiveReactHarness();
  globalThis.React = harness.mockReact;
  globalThis.window = {};
  globalThis.localStorage = {
    getItem: (k) => (k === "doctorMarkazToken" ? "jwt-socket" : null),
  };

  const listeners = {};
  const emitted = [];
  let disconnected = false;
  let capturedIoArgs = null;

  const mockSocket = {
    connected: true,
    on(evt, fn) {
      listeners[evt] = fn;
    },
    emit(evt, payload, ack) {
      emitted.push({ evt, payload });
      if (evt === "tracking:join" && typeof ack === "function") {
        ack({ ok: true });
      }
    },
    removeAllListeners() {},
    disconnect() {
      disconnected = true;
    },
  };

  try {
    const { useDeliveryTrackingSocket } = loadTsModule("lib/useDeliveryTrackingSocket.ts", {
      react: harness.mockReact,
      "./api": { API_URL: "https://preview.example.com" },
      "@/lib/api": { API_URL: "https://preview.example.com" },
      "socket.io-client": {
        io: (url, opts) => {
          capturedIoArgs = { url, opts };
          return mockSocket;
        },
      },
    });

    const receivedLocations = [];
    const receivedStopped = [];
    const receivedRevoked = [];

    const renderHook = () =>
      harness.render(() =>
        useDeliveryTrackingSocket({
          activeAssignmentIds: [101],
          enabled: true,
          onLocationUpdate: (e) => receivedLocations.push(e),
          onStatusUpdate: () => {},
          onTrackingStopped: (e) => receivedStopped.push(e),
          onConsentRevoked: (e) => receivedRevoked.push(e),
        })
      );

    renderHook();
    await flush();
    assert.equal(capturedIoArgs.url, "https://preview.example.com/delivery-tracking");
    assert.deepEqual(capturedIoArgs.opts.transports, ["websocket"]);
    assert.equal(capturedIoArgs.opts.path, "/socket.io");

    listeners.connect();
    assert.deepEqual(emitted[0], { evt: "tracking:join", payload: { assignmentId: 101 } });

    listeners["tracking:location"]({ assignmentId: 101, latitude: 34.01, longitude: 71.55 });
    assert.equal(receivedLocations.length, 1);

    listeners["tracking:consent_revoked"]({ assignmentId: 101, patient_location_shared: false });
    assert.equal(receivedRevoked.length, 1);

    listeners["tracking:stopped"]({ assignmentId: 101, status: "completed" });
    assert.equal(receivedStopped.length, 1);

    listeners.disconnect();
    const afterDisconnect = renderHook();
    assert.equal(afterDisconnect.socketStatus, "fallback");

    harness.cleanup();
    assert.equal(disconnected, true);
  } finally {
    harness.cleanup();
    globalThis.React = origReact;
    globalThis.window = origWindow;
    globalThis.localStorage = origLocalStorage;
  }
});

test("Phase 8 Structural & Safety Regression Contracts across Dashboards & Auth Redirects", () => {
  const pharmaciesSrc = fs.readFileSync(
    path.join(frontendRoot, "app/pharmacies/page.tsx"),
    "utf8"
  );
  const labsSrc = fs.readFileSync(
    path.join(frontendRoot, "app/laboratories/page.tsx"),
    "utf8"
  );
  const riderSrc = fs.readFileSync(
    path.join(frontendRoot, "app/rider-dashboard/page.tsx"),
    "utf8"
  );
  const pharmDashSrc = fs.readFileSync(
    path.join(frontendRoot, "app/pharmacy-dashboard/page.tsx"),
    "utf8"
  );
  const labDashSrc = fs.readFileSync(
    path.join(frontendRoot, "app/laboratory-dashboard/page.tsx"),
    "utf8"
  );
  const loginSrc = fs.readFileSync(path.join(frontendRoot, "app/login/page.tsx"), "utf8");
  const navSrc = fs.readFileSync(
    path.join(frontendRoot, "components/MarketplaceNavbar.tsx"),
    "utf8"
  );

  // Stock clamping & login redirect context preservation
  assert.match(pharmaciesSrc, /Math\.min\(20,\s*Math\.floor\(stock\)\)/);
  assert.match(pharmaciesSrc, /\/login\?redirect=/);
  assert.match(labsSrc, /\/login\?redirect=/);
  assert.match(loginSrc, /sanitizeInternalRedirect/);

  // Role routing coverage
  for (const rolePath of [
    "/pharmacy-dashboard",
    "/laboratory-dashboard",
    "/rider-dashboard",
    "/admin-dashboard",
  ]) {
    assert.ok(loginSrc.includes(rolePath), `login routes to ${rolePath}`);
    assert.ok(navSrc.includes(rolePath), `MarketplaceNavbar routes to ${rolePath}`);
  }

  // Pharmacy cannot mutate prescriptions
  assert.doesNotMatch(pharmDashSrc, /updatePrescription|editPrescription|voidPrescription/i);
  assert.match(pharmDashSrc, /ConfirmDialog/);
  assert.match(labDashSrc, /ConfirmDialog/);

  // Rider double-submit guard, completion confirmation, and GPS cleanup on inactive job
  assert.match(riderSrc, /updatingAssignmentId/);
  assert.match(riderSrc, /confirmCompletionTarget/);
  assert.match(riderSrc, /stopGpsWatch\(currentSharedId\)/);
  assert.match(riderSrc, /Pharmacy Delivery/);
  assert.match(riderSrc, /Lab Sample Collection/);

  // Browser QA regression fixes: registration 320px header wrap, map staggered landmarks, and form a11y
  const labRegSrc = fs.readFileSync(
    path.join(frontendRoot, "app/laboratory/register/page.tsx"),
    "utf8"
  );
  const pharmRegSrc = fs.readFileSync(
    path.join(frontendRoot, "app/pharmacy/register/page.tsx"),
    "utf8"
  );
  const riderRegSrc = fs.readFileSync(
    path.join(frontendRoot, "app/rider/register/page.tsx"),
    "utf8"
  );
  const mapSrc = fs.readFileSync(
    path.join(frontendRoot, "components/LocationPinMap.tsx"),
    "utf8"
  );

  for (const regSrc of [labRegSrc, pharmRegSrc, riderRegSrc]) {
    assert.match(regSrc, /flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2/);
  }
  assert.match(mapSrc, /@container/);
  assert.match(mapSrc, /labelClass:/);
  assert.match(pharmaciesSrc, /htmlFor="pharm-search-input"/);
  assert.match(pharmaciesSrc, /htmlFor="pharm-area-select"/);
  assert.match(labsSrc, /htmlFor="lab-search-input"/);
  assert.match(labsSrc, /htmlFor="lab-area-select"/);
  assert.match(labsSrc, /lg:grid-cols-12/);
  assert.match(loginSrc, /<h1[\s\S]*Welcome Back/);
  assert.match(loginSrc, /htmlFor="login-phone"/);
  assert.match(loginSrc, /htmlFor="login-password"/);
  assert.match(loginSrc, /autoComplete="current-password"/);
});
