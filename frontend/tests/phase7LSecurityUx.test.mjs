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

function loadTsModule(relPath) {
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
  const wrapped = `(function(exports, require, module, __filename, __dirname) {\n${compiled}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: fullPath });
  fn(mod.exports, require, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

test("Phase 7L Frontend Open Redirect Sanitizer & Homepage CTA Routes", async (t) => {
  const { sanitizeInternalRedirect } = loadTsModule("lib/api.ts");

  await t.test("1. sanitizeInternalRedirect allows only safe internal paths", () => {
    assert.equal(sanitizeInternalRedirect("/doctor/12/book?date=2026-12-25#slot"), "/doctor/12/book?date=2026-12-25#slot");
    assert.equal(sanitizeInternalRedirect("/consultation/42"), "/consultation/42");
    assert.equal(sanitizeInternalRedirect("  /dashboard?tab=records  "), "/dashboard?tab=records");

    // External URLs & dangerous schemes
    assert.equal(sanitizeInternalRedirect("https://evil.com/phish"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("http://evil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("javascript:alert(1)"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("data:text/html,<script>alert(1)</script>"), "/dashboard");

    // Protocol-relative & backslash bypasses
    assert.equal(sanitizeInternalRedirect("//evil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("///evil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("/\\evil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("\\\\evil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("\\/evil.com"), "/dashboard");

    // Malformed percent encoding & control chars
    assert.equal(sanitizeInternalRedirect("/doctor/%ZZ"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("%E0%A4%A"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("/dashboard\r\nX-Test: 1"), "/dashboard");

    // No double-decoding bypass (%2F%2Fevil.com stays blocked because leading char != '/')
    assert.equal(sanitizeInternalRedirect("%2F%2Fevil.com"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("/%2f/evil.com"), "/%2f/evil.com");

    // Empty & login loop fallback
    assert.equal(sanitizeInternalRedirect(""), "/dashboard");
    assert.equal(sanitizeInternalRedirect("   "), "/dashboard");
    assert.equal(sanitizeInternalRedirect(null), "/dashboard");
    assert.equal(sanitizeInternalRedirect(undefined), "/dashboard");
    assert.equal(sanitizeInternalRedirect("/login"), "/dashboard");
    assert.equal(sanitizeInternalRedirect("/login?redirect=/dashboard"), "/dashboard");
  });

  await t.test("2. Homepage doctor CTAs navigate to /doctor/register while patient link keeps /register", () => {
    const homepageSrc = fs.readFileSync(path.join(frontendRoot, "app", "page.tsx"), "utf8");
    const loginSrc = fs.readFileSync(path.join(frontendRoot, "app", "login", "page.tsx"), "utf8");

    assert.match(homepageSrc, /href="\/doctor\/register"[\s\S]{0,300}Join as Medical Specialist/);
    assert.match(homepageSrc, /href="\/doctor\/register"[\s\S]{0,200}Register Medical Practice/);
    assert.match(loginSrc, /href="\/register"/);
    assert.match(loginSrc, /href="\/doctor\/register"/);
  });

  await t.test("3. Consultation invalid ID exit, dashboard View Details action, and Peshawar book copy", () => {
    const consultationSrc = fs.readFileSync(
      path.join(frontendRoot, "app", "consultation", "[appointmentId]", "page.tsx"),
      "utf8"
    );
    const dashboardSrc = fs.readFileSync(
      path.join(frontendRoot, "app", "dashboard", "page.tsx"),
      "utf8"
    );
    const bookSrc = fs.readFileSync(
      path.join(frontendRoot, "app", "doctor", "[id]", "book", "page.tsx"),
      "utf8"
    );

    assert.match(consultationSrc, /const effectiveLoading = isValidAppointmentId && loading;/);
    assert.match(consultationSrc, /const effectiveErrorCode = isValidAppointmentId \? errorCode : "INVALID_APPOINTMENT_ID";/);
    assert.match(dashboardSrc, /focusAppointmentById\(nextUpcomingAppointment\.id,\s*"upcoming"\)/);
    assert.doesNotMatch(dashboardSrc, /href=\{`\/doctor\/\$\{nextUpcomingAppointment\.doctor_id\}\/book`\}[\s\S]{0,200}View Details/);
    assert.doesNotMatch(bookSrc, /Khyber Pakhtunkhwa/);
    assert.match(bookSrc, /formatPeshawarLocality\(doctor\?\.area\)/);
    const { formatPeshawarLocality } = loadTsModule("lib/api.ts");
    assert.equal(formatPeshawarLocality("Peshawar"), "Peshawar");
    assert.equal(formatPeshawarLocality("Hayatabad"), "Hayatabad, Peshawar");
    assert.equal(formatPeshawarLocality(null), "Peshawar");
  });

  await t.test("4. Pagination helpers deduplicate appended records and Load More UI renders across paginated views", () => {
    const { mergePaginatedById, resolveHasMore } = loadTsModule("lib/api.ts");

    const merged = mergePaginatedById(
      [{ id: 10, name: "A" }, { id: 9, name: "B" }],
      [{ id: 9, name: "B-dup" }, { id: 8, name: "C" }]
    );
    assert.deepEqual(
      merged.map((x) => x.id),
      [10, 9, 8]
    );
    assert.equal(merged[1].name, "B");

    const mergedPayments = mergePaginatedById(
      [{ payment_id: 501 }, { payment_id: 500 }],
      [{ payment_id: 500 }, { payment_id: 499 }],
      "payment_id"
    );
    assert.deepEqual(
      mergedPayments.map((x) => x.payment_id),
      [501, 500, 499]
    );

    assert.equal(resolveHasMore({ has_more: true, total: 150 }, 100), true);
    assert.equal(resolveHasMore({ has_more: false, total: 150 }, 150), false);
    assert.equal(resolveHasMore({ total: 120 }, 100), true);
    assert.equal(resolveHasMore({ total: 100 }, 100), false);

    for (const [relPath, labelRegex] of [
      ["app/page.tsx", /Load More Doctors/],
      ["app/dashboard/page.tsx", /Load More Appointments/],
      ["app/doctor-dashboard/page.tsx", /Load More Appointments/],
      ["app/doctor/[id]/page.tsx", /Load More Reviews/],
      ["app/admin-dashboard/page.tsx", /Load More Doctors[\s\S]*Load More Patients[\s\S]*Load More Appointments/],
      ["components/PatientPaymentsSection.tsx", /Load More Payments/],
    ]) {
      const content = fs.readFileSync(path.join(frontendRoot, relPath), "utf8");
      assert.match(content, labelRegex, `Expected Load More UI in ${relPath}`);
    }
  });
});
