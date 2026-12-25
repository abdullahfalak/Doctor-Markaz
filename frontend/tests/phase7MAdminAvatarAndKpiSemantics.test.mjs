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
  vm.runInThisContext(wrapped, { filename: fullPath })(
    mod.exports,
    require,
    mod,
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

test("Issue A: Admin Doctor Management avatar uses eager loading, preserves getImageUrl resolution, and supports fallback avatar", () => {
  const adminSrc = fs.readFileSync(
    path.join(frontendRoot, "app/admin-dashboard/page.tsx"),
    "utf8"
  );

  assert.match(
    adminSrc,
    /getImageUrl\(doctor\.profile_image\)\s*&&\s*!brokenAvatarIds\[doctor\.id\][\s\S]*?<Image[\s\S]*?loading="eager"[\s\S]*?unoptimized[\s\S]*?onError=/
  );
  assert.match(
    adminSrc,
    /doctor\.name\?\.charAt\(0\)\?\.toUpperCase\(\)\s*\|\|\s*"D"/
  );

  const origNextApi = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "http://localhost:5000";
  try {
    const { getImageUrl } = loadTsModule("lib/api.ts");
    assert.equal(
      getImageUrl("/uploads/1793606379790-851990143.jpg"),
      "http://localhost:5000/uploads/1793606379790-851990143.jpg"
    );
    assert.equal(getImageUrl(null), null);
    assert.equal(getImageUrl("   "), null);
  } finally {
    if (origNextApi === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = origNextApi;
  }
});

test("Issue B: Admin KPI stat cards use non-heading semantic elements while preserving section heading hierarchy", () => {
  const adminSrc = fs.readFileSync(
    path.join(frontendRoot, "app/admin-dashboard/page.tsx"),
    "utf8"
  );

  const statsBlockMatch = adminSrc.match(
    /\{\/\*\s*Statistics\s*\*\/\}[\s\S]*?<\/section>/
  );
  assert.ok(statsBlockMatch, "Statistics section should exist");
  const statsBlock = statsBlockMatch[0];

  assert.doesNotMatch(statsBlock, /<h[1-6]\b/);
  assert.match(statsBlock, /<p className=\{`mt-1 sm:mt-2 text-xl sm:text-3xl font-black \$\{item\.color\}`\}>/);
  assert.match(adminSrc, /<h1 className="text-base sm:text-xl font-extrabold[\s\S]*?Doctor <span[^>]*>Markaz<\/span>/);
  assert.match(adminSrc, /<h2 className="text-lg sm:text-xl font-bold text-\[#1E293B\]">\s*Doctor Management\s*<\/h2>/);
  assert.match(adminSrc, /<h2 className="text-lg sm:text-xl font-bold text-\[#1E293B\]">\s*Patients\s*<\/h2>/);
  assert.match(adminSrc, /<h2 className="text-lg sm:text-xl font-bold text-\[#1E293B\]">\s*All Appointments\s*<\/h2>/);
});
