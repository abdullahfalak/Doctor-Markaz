import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendRoot = path.resolve(__dirname, "..");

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
  const localRequire = (req) => {
    if (Object.prototype.hasOwnProperty.call(mocks, req)) {
      return mocks[req];
    }
    return require(req);
  };

  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${compiled}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: fullPath });
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const pdfMod = loadTsModule("lib/prescriptionPdf.ts", {
  "./api": {
    formatDate: (s) => `FMT(${s})`,
  },
  "./clinicalApi": {
    formatPktDateTime: (s) => `PKT(${s})`,
  },
});

const sampleVersion = {
  id: 10,
  prescription_id: 42,
  version_number: 2,
  status: "amended",
  chief_complaint: "Persistent fever and sore throat",
  diagnosis: "Acute Viral Pharyngitis",
  clinical_notes: "Hydrate well, monitor temperature twice daily.",
  vitals_json: {
    bp: "120/80 mmHg",
    temp: "100.4\u00b0F",
    pulse: "88 bpm",
  },
  general_instructions: "Return immediately if breathing difficulty develops.",
  follow_up_date: "2027-01-15",
  amendment_reason: "Added throat lozenges for symptom relief",
  doctor_snapshot: {
    doctor_name: "Dr. Tariq Mehmood",
    doctor_qualification: "MBBS, FCPS (Medicine)",
    doctor_pmdc: "PMDC-70101-P",
    clinic_name: "Hayatabad Medical Care",
    clinic_address: "Phase 4 Hayatabad, Peshawar",
  },
  patient_snapshot: {
    patient_name: "Ali Khan",
    patient_age_years: 31,
    patient_gender: "male",
  },
  items: [
    {
      id: 1,
      medicine_name: "Panadol Extra",
      dosage: "500mg",
      frequency: "Every 8 hours",
      duration: "5 days",
      route: "oral",
      timing_instruction: "After meals",
      notes: "Take with warm water",
      sort_order: 0,
    },
    {
      id: 2,
      medicine_name: "Strepsils",
      dosage: "1 lozenge",
      frequency: "TDS",
      duration: "3 days",
      route: "topical",
      timing_instruction: "Between meals",
      notes: null,
      sort_order: 1,
    },
  ],
  created_at: "2027-01-01T10:00:00.000Z",
};

test("getPrescriptionPdfFilename formats prescription id and version number", () => {
  assert.equal(pdfMod.getPrescriptionPdfFilename(sampleVersion), "Doctor-Markaz-Rx-42-v2.pdf");
});

test("buildPrescriptionPdfBytes produces standards-compliant A4 PDF-1.4 with verified clinical details", () => {
  const bytes = pdfMod.buildPrescriptionPdfBytes(sampleVersion);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 500);

  const text = Buffer.from(bytes).toString("latin1");
  assert.match(text, /^%PDF-1\.4\n/);
  assert.ok(text.includes("/MediaBox [0 0 595 842]"));
  assert.ok(text.includes("xref\n0 "));
  assert.ok(text.includes("%%EOF\n"));

  for (const expectedSnippet of [
    "DOCTOR MARKAZ - PESHAWAR DIGITAL PRESCRIPTION",
    "Dr. Tariq Mehmood",
    "Qualification: MBBS, FCPS \\(Medicine\\)",
    "PMDC Reg. No: PMDC-70101-P",
    "Clinic: Hayatabad Medical Care",
    "Patient: Ali Khan | Age: 31 years | Gender: male",
    "Chief Complaint: Persistent fever and sore throat",
    "Diagnosis: Acute Viral Pharyngitis",
    "100.4 deg F",
    "1. Panadol Extra [Route: oral] - 500mg",
    "Frequency: Every 8 hours | Duration: 5 days",
    "Instructions: After meals - Take with warm water",
    "Added throat lozenges for symptom relief",
    "Follow-up Recommendation: FMT\\(2027-01-15\\) \\(PKT\\)",
    "Digitally issued by Dr. Tariq Mehmood via Doctor Markaz",
  ]) {
    assert.ok(text.includes(expectedSnippet), `Expected PDF to include: ${expectedSnippet}`);
  }
});

test("buildPrescriptionPdfBytes omits PMDC line when doctor_pmdc is null and marks voided status clearly", () => {
  const voidedNoPmdc = {
    ...sampleVersion,
    status: "voided",
    doctor_snapshot: {
      ...sampleVersion.doctor_snapshot,
      doctor_pmdc: null,
      doctor_qualification: null,
    },
  };
  const text = Buffer.from(pdfMod.buildPrescriptionPdfBytes(voidedNoPmdc)).toString("latin1");
  assert.ok(text.includes("NOTICE: VOIDED PRESCRIPTION"));
  assert.equal(text.includes("PMDC Reg. No:"), false);
  assert.equal(text.includes("Qualification:"), false);
});

test("buildPrescriptionPdfBytes paginates across multiple A4 pages when prescription has many medicines", () => {
  const manyItems = Array.from({ length: 24 }, (_, idx) => ({
    id: idx + 1,
    medicine_name: `Medicine Item #${idx + 1}`,
    dosage: "250mg",
    frequency: "BD",
    duration: "7 days",
    route: "oral",
    timing_instruction: "After food",
    notes: "Complete full course",
    sort_order: idx,
  }));
  const text = Buffer.from(
    pdfMod.buildPrescriptionPdfBytes({ ...sampleVersion, items: manyItems })
  ).toString("latin1");

  const pageCountMatch = text.match(/\/Type \/Pages \/Kids \[[^\]]+\] \/Count (\d+)/);
  assert.ok(pageCountMatch, "Expected /Pages dictionary with page count");
  assert.ok(Number(pageCountMatch[1]) >= 2, `Expected >= 2 pages, got ${pageCountMatch[1]}`);
  assert.ok(text.includes("Medicine Item #1 "));
  assert.ok(text.includes("Medicine Item #24 "));
});

test("E-Prescription UI components expose draft preview, details toggle, manual follow-up link, pagination, and PDF download", () => {
  const drawerSrc = fs.readFileSync(
    path.join(frontendRoot, "components", "DoctorClinicalDrawer.tsx"),
    "utf8"
  );
  assert.ok(drawerSrc.includes("Preview Prescription"));
  assert.ok(drawerSrc.includes('data-testid="doctor-prescription-draft-preview"'));
  assert.ok(drawerSrc.includes("Back to Edit"));

  const patientSectionSrc = fs.readFileSync(
    path.join(frontendRoot, "components", "PatientPrescriptionsSection.tsx"),
    "utf8"
  );
  assert.ok(patientSectionSrc.includes("View Details"));
  assert.ok(patientSectionSrc.includes("Hide Details"));
  assert.ok(patientSectionSrc.includes("Book Follow-up Appointment"));
  assert.ok(patientSectionSrc.includes("Load More Prescriptions"));

  const rxPageSrc = fs.readFileSync(
    path.join(frontendRoot, "app", "prescriptions", "[id]", "page.tsx"),
    "utf8"
  );
  assert.ok(rxPageSrc.includes('data-testid="download-prescription-pdf-btn"'));
  assert.ok(rxPageSrc.includes('data-testid="print-prescription-btn"'));
  assert.ok(rxPageSrc.includes("downloadPrescriptionPdf"));
  assert.ok(rxPageSrc.includes("window.print()"));
});
