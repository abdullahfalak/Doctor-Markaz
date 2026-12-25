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

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(frontendRoot, relPath);
  const source = fs.readFileSync(fullPath, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === "./api" || specifier === "@/lib/api") {
      return {
        API_URL: mocks.API_URL || "http://localhost:5000",
      };
    }
    if (mocks[specifier]) return mocks[specifier];
    return require(specifier);
  };

  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${compiled}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: fullPath });
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

test("Phase 7E Clinical Frontend API Helpers, Validators & Auth Contract", async (t) => {
  const calls = [];
  let nextResponse = { status: 200, ok: true, json: async () => ({ success: true }), blob: async () => new Blob(["%PDF-1.4"]), headers: new Headers() };

  const store = {
    doctorMarkazToken: "test-jwt-token",
  };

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
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    return nextResponse;
  };

  const clinicalApi = loadTsModule("lib/clinicalApi.ts", {
    API_URL: "http://localhost:5000",
  });

  await t.test("1. Backend-aligned enums, upload size/type validation & PKT formatting", () => {
    assert.deepEqual(
      clinicalApi.ALLOWED_MEDICAL_RECORD_TYPES.map((x) => x.value),
      [
        "lab_report",
        "imaging",
        "prescription_scan",
        "discharge_summary",
        "vaccination",
        "vital_summary",
        "other",
      ]
    );
    assert.deepEqual(
      clinicalApi.FAMILY_RELATIONSHIPS.map((x) => x.value),
      ["child", "parent", "spouse", "sibling", "grandparent", "guardian", "other"]
    );
    assert.deepEqual(
      clinicalApi.FAMILY_GENDERS.map((x) => x.value),
      ["male", "female", "other"]
    );

    // Upload validation checks
    assert.equal(
      clinicalApi.validateMedicalUploadFile({ name: "cbc.pdf", size: 1024, type: "application/pdf" }).ok,
      true
    );
    assert.equal(
      clinicalApi.validateMedicalUploadFile({ name: "xray.webp", size: 2048, type: "image/webp" }).ok,
      true
    );
    assert.equal(
      clinicalApi.validateMedicalUploadFile({
        name: "huge.pdf",
        size: 4 * 1024 * 1024 + 1,
        type: "application/pdf",
      }).ok,
      false
    );
    assert.equal(
      clinicalApi.validateMedicalUploadFile({
        name: "script.svg",
        size: 512,
        type: "image/svg+xml",
      }).ok,
      false
    );
    assert.equal(
      clinicalApi.validateMedicalUploadFile({
        name: "empty.png",
        size: 0,
        type: "image/png",
      }).ok,
      false
    );

    assert.equal(clinicalApi.formatFileSize(2048), "2.0 KB");
    assert.equal(clinicalApi.formatRelationshipLabel("self"), "Myself");
    assert.equal(clinicalApi.formatRelationshipLabel("guardian"), "Guardian Dependent");
    assert.ok(clinicalApi.formatPktDateTime("2026-12-15T10:30:00.000Z").endsWith("PKT"));
  });

  await t.test("2. Patient medical records, family & prescription calls send Bearer JWT & safe shapes", async () => {
    calls.length = 0;
    nextResponse = {
      status: 201,
      ok: true,
      headers: new Headers(),
      json: async () => ({ success: true, record: { id: 10 } }),
    };

    const noteRes = await clinicalApi.createPatientMedicalRecord({
      title: "CBC Report",
      record_type: "lab_report",
      family_member_id: null,
      notes: "Normal range",
      share_with_doctors: true,
    });
    assert.equal(noteRes.ok, true);
    assert.equal(calls[0].url, "http://localhost:5000/api/patient/medical-records");
    assert.equal(calls[0].options.headers.Authorization, "Bearer test-jwt-token");
    assert.equal(calls[0].options.method, "POST");
    assert.equal(JSON.parse(calls[0].options.body).share_with_doctors, true);

    // Multipart upload uses FormData without manual Content-Type override
    calls.length = 0;
    const fakeFile = new File([new Uint8Array([1, 2, 3])], "scan.png", { type: "image/png" });
    await clinicalApi.createPatientMedicalRecord({
      title: "Chest Scan",
      record_type: "imaging",
      family_member_id: 5,
      share_with_doctors: false,
      file: fakeFile,
    });
    assert.ok(calls[0].options.body instanceof FormData);
    assert.equal(calls[0].options.headers["Content-Type"], undefined);
    assert.equal(calls[0].options.body.get("family_member_id"), "5");

    // 401 flags unauthorized cleanly without throwing
    nextResponse = {
      status: 401,
      ok: false,
      headers: new Headers(),
      json: async () => ({ success: false, message: "Expired" }),
    };
    const unauthRes = await clinicalApi.listPatientFamilyMembers();
    assert.equal(unauthRes.ok, false);
    assert.equal(unauthRes.unauthorized, true);

    // 403 error message propagated on doctor medical context
    nextResponse = {
      status: 403,
      ok: false,
      headers: new Headers(),
      json: async () => ({ success: false, message: "Doctor not approved" }),
    };
    const ctxRes = await clinicalApi.getDoctorAppointmentMedicalContext(99);
    assert.equal(ctxRes.ok, false);
    assert.equal(ctxRes.status, 403);
    assert.equal(ctxRes.message, "Doctor not approved");
  });

  await t.test("3. Authenticated private binary fetch & printable version endpoint routing", async () => {
    calls.length = 0;
    nextResponse = {
      status: 200,
      ok: true,
      headers: new Headers({
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="report.pdf"',
      }),
      blob: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }),
    };

    const fileRes = await clinicalApi.fetchAuthenticatedPrivateFileBlob(
      "/api/doctor/appointments/12/medical-records/8/file"
    );
    assert.equal(fileRes.ok, true);
    assert.equal(fileRes.filename, "report.pdf");
    assert.equal(fileRes.contentType, "application/pdf");
    assert.equal(
      calls[0].url,
      "http://localhost:5000/api/doctor/appointments/12/medical-records/8/file"
    );
    assert.equal(calls[0].options.headers.Authorization, "Bearer test-jwt-token");

    // Missing token prevents network request and returns unauthorized=true
    delete store.doctorMarkazToken;
    calls.length = 0;
    const missingTokenRes = await clinicalApi.getPatientPrescriptionVersions(44);
    assert.equal(missingTokenRes.ok, false);
    assert.equal(missingTokenRes.unauthorized, true);
    assert.equal(calls.length, 0);
  });

  await t.test("4. Prescription void endpoint & AbortSignal cancellation contract", async () => {
    store.doctorMarkazToken = "test-jwt-token";
    calls.length = 0;
    nextResponse = {
      status: 200,
      ok: true,
      headers: new Headers(),
      json: async () => ({ success: true, prescription: { id: 42, status: "voided", version_number: 2 } }),
    };

    const voidRes = await clinicalApi.voidDoctorPrescription(42, { reason: "Incorrect strength entered" });
    assert.equal(voidRes.ok, true);
    assert.equal(voidRes.data.prescription.status, "voided");
    assert.equal(calls[0].url, "http://localhost:5000/api/doctor/prescriptions/42/void");
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.headers.Authorization, "Bearer test-jwt-token");
    assert.equal(JSON.parse(calls[0].options.body).reason, "Incorrect strength entered");

    // AbortError flags aborted=true and forwards signal cleanly without surfacing network failure
    const controller = new AbortController();
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw Object.assign(new DOMException("Aborted", "AbortError"));
    };
    try {
      calls.length = 0;
      const abortedList = await clinicalApi.listPatientMedicalRecords({ signal: controller.signal });
      assert.equal(abortedList.ok, false);
      assert.equal(abortedList.aborted, true);
      assert.equal(abortedList.unauthorized, false);
      assert.equal(calls[0].options.signal, controller.signal);

      const abortedVersions = await clinicalApi.getPatientPrescriptionVersions(42, controller.signal);
      assert.equal(abortedVersions.ok, false);
      assert.equal(abortedVersions.aborted, true);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
