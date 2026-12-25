import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");

function collectTsxFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

test("All active frontend pages & components avoid native alert()/confirm() dialogs and use accessible confirmations/notices", () => {
  const files = [
    ...collectTsxFiles(path.join(frontendRoot, "app")),
    ...collectTsxFiles(path.join(frontendRoot, "components")),
  ];

  assert.ok(files.length >= 25, "Expected active TSX files to inspect");

  for (const filePath of files) {
    const source = fs.readFileSync(filePath, "utf8");
    const rel = path.relative(frontendRoot, filePath);
    assert.equal(
      /\b(?:window\.)?(?:alert|confirm)\s*\(/.test(source),
      false,
      `${rel} must not use native blocking alert() or confirm()`
    );
  }

  const patientDash = fs.readFileSync(
    path.join(frontendRoot, "app", "dashboard", "page.tsx"),
    "utf8"
  );
  assert.match(patientDash, /<ConfirmDialog/);
  assert.match(patientDash, /<AccessibleNotificationRegion/);
  assert.match(patientDash, /useAccessibleNotifications/);

  const doctorDash = fs.readFileSync(
    path.join(frontendRoot, "app", "doctor-dashboard", "page.tsx"),
    "utf8"
  );
  assert.match(doctorDash, /<ConfirmDialog/);
  assert.match(doctorDash, /<AccessibleNotificationRegion/);
  assert.match(doctorDash, /useAccessibleNotifications/);
});

test("Homepage logout uses Next.js router.refresh() rather than hard window.location.href navigation", () => {
  const homeSource = fs.readFileSync(
    path.join(frontendRoot, "app", "page.tsx"),
    "utf8"
  );
  assert.match(homeSource, /import\s*\{\s*useRouter\s*\}\s*from\s*"next\/navigation"/);
  assert.match(homeSource, /router\.refresh\(\)/);
  assert.equal(/window\.location\.href\s*=/.test(homeSource), false);
});

test("Migration README accurately reflects Phase 7 #8 and #9 status on local vs Neon", () => {
  const readmeSource = fs.readFileSync(
    path.resolve(frontendRoot, "..", "backend", "migrations", "README.md"),
    "utf8"
  );
  assert.match(readmeSource, /Migrations `#8` and `#9` have been applied to the local development database/);
  assert.match(readmeSource, /Neon staging\/production remain unapplied/);
});
