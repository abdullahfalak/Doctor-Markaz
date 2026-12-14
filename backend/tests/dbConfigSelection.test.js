const test = require("node:test");
const assert = require("node:assert/strict");

const { buildPoolConfig, isNeonConnectionString } = require("../config/db");

const ENV_KEYS = [
  "NODE_ENV",
  "VERCEL",
  "VERCEL_ENV",
  "DATABASE_URL",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "NEON_DATABASE_URL",
  "DB_HOST",
  "DB_PORT",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "DB_SSL",
];

function withEnv(overrides, fn) {
  const snapshot = {};
  for (const key of ENV_KEYS) {
    snapshot[key] = process.env[key];
  }

  try {
    for (const [key, val] of Object.entries(overrides)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    return fn();
  } finally {
    for (const key of ENV_KEYS) {
      if (snapshot[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = snapshot[key];
      }
    }
  }
}

test("env.js loads backend/.env without importing root .env.local Neon variables", () => {
  delete require.cache[require.resolve("../config/env")];
  withEnv(
    {
      NODE_ENV: "development",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      DATABASE_URL: undefined,
      POSTGRES_URL: undefined,
      POSTGRES_PRISMA_URL: undefined,
      NEON_DATABASE_URL: undefined,
    },
    () => {
      require("../config/env");
      assert.equal(process.env.DB_HOST, "localhost");
      assert.equal(process.env.DB_NAME, "doctor_markaz");
      assert.equal(process.env.DATABASE_URL, undefined);
    }
  );
});

test("Local mode prioritizes DB_HOST (doctor_markaz) even if Neon DATABASE_URL is present", () => {
  const fakeNeonUrl = "postgresql://user:pass@ep-demo-123.us-east-2.aws.neon.tech/neondb?sslmode=require";

  const selected = withEnv(
    {
      NODE_ENV: "development",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      DATABASE_URL: fakeNeonUrl,
      DB_HOST: "localhost",
      DB_PORT: "5432",
      DB_NAME: "doctor_markaz",
      DB_USER: "postgres",
      DB_PASSWORD: "local-only-test-password",
      DB_SSL: undefined,
    },
    () => buildPoolConfig()
  );

  assert.equal(selected.configSource, "DB_HOST (localhost)");
  assert.equal(selected.poolConfig.host, "localhost");
  assert.equal(selected.poolConfig.port, 5432);
  assert.equal(selected.poolConfig.database, "doctor_markaz");
  assert.equal(selected.poolConfig.ssl, undefined);
  assert.equal(selected.poolConfig.connectionString, undefined);
});

test("Local mode refuses accidental Neon URL and falls back to LOCAL_FALLBACK when DB_HOST is unset", () => {
  const fakeNeonUrl = "postgresql://user:pass@ep-demo-123.us-east-2.aws.neon.tech/neondb?sslmode=require";

  const selected = withEnv(
    {
      NODE_ENV: "development",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      DATABASE_URL: fakeNeonUrl,
      POSTGRES_URL: undefined,
      POSTGRES_PRISMA_URL: undefined,
      NEON_DATABASE_URL: undefined,
      DB_HOST: undefined,
      DB_PORT: undefined,
      DB_NAME: undefined,
    },
    () => buildPoolConfig()
  );

  assert.equal(isNeonConnectionString(fakeNeonUrl), true);
  assert.equal(selected.configSource, "LOCAL_FALLBACK");
  assert.equal(selected.poolConfig.host, "127.0.0.1");
  assert.equal(selected.poolConfig.port, 5432);
  assert.equal(selected.poolConfig.database, "doctor_markaz");
});

test("Local mode supports explicit non-Neon local DATABASE_URL when DB_HOST is unset", () => {
  const localUrl = "postgresql://postgres:secret@127.0.0.1:5432/doctor_markaz";

  const selected = withEnv(
    {
      NODE_ENV: "development",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      DATABASE_URL: localUrl,
      DB_HOST: undefined,
    },
    () => buildPoolConfig()
  );

  assert.equal(isNeonConnectionString(localUrl), false);
  assert.equal(selected.configSource, "DATABASE_URL");
  assert.equal(selected.poolConfig.connectionString, localUrl);
  assert.equal(selected.poolConfig.ssl, undefined);
});

test("Production and Vercel runtimes prioritize DATABASE_URL with SSL over DB_HOST", () => {
  const fakeProdUrl = "postgresql://user:pass@ep-prod-999.us-east-2.aws.neon.tech/neondb?sslmode=require";

  const prodSelected = withEnv(
    {
      NODE_ENV: "production",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      DATABASE_URL: fakeProdUrl,
      DB_HOST: "localhost",
      DB_NAME: "doctor_markaz",
    },
    () => buildPoolConfig()
  );

  assert.equal(prodSelected.configSource, "DATABASE_URL");
  assert.equal(prodSelected.poolConfig.connectionString, fakeProdUrl);
  assert.deepEqual(prodSelected.poolConfig.ssl, { rejectUnauthorized: false });

  const vercelPreviewSelected = withEnv(
    {
      NODE_ENV: "test",
      VERCEL: "1",
      VERCEL_ENV: "preview",
      DATABASE_URL: undefined,
      POSTGRES_PRISMA_URL: fakeProdUrl,
      DB_HOST: "localhost",
    },
    () => buildPoolConfig()
  );

  assert.equal(vercelPreviewSelected.configSource, "DATABASE_URL");
  assert.equal(vercelPreviewSelected.poolConfig.connectionString, fakeProdUrl);
  assert.deepEqual(vercelPreviewSelected.poolConfig.ssl, { rejectUnauthorized: false });
});
