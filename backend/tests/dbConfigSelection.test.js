const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");

const { buildPoolConfig, isNeonConnectionString } = require("../config/db");
const {
  isDeployedEnvironment,
  validateDatabaseConfig,
  validateJwtSecretConfig,
} = require("../config/env");

const ENV_KEYS = [
  "NODE_ENV",
  "APP_ENV",
  "VERCEL",
  "VERCEL_ENV",
  "RENDER",
  "RENDER_SERVICE_ID",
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
  "DB_SSL_CA",
  "DB_SSL_CA_FILE",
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

test("Production and Vercel runtimes prioritize DATABASE_URL with verified TLS over DB_HOST", () => {
  const fakeProdUrl = "postgresql://user:pass@ep-prod-999.us-east-2.aws.neon.tech/neondb?sslmode=require";

  const prodSelected = withEnv(
    {
      NODE_ENV: "production",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      RENDER: undefined,
      DATABASE_URL: fakeProdUrl,
      DB_HOST: "localhost",
      DB_NAME: "doctor_markaz",
      DB_SSL_CA: undefined,
      DB_SSL_CA_FILE: undefined,
    },
    () => buildPoolConfig()
  );

  assert.equal(prodSelected.configSource, "DATABASE_URL");
  assert.equal(
    prodSelected.poolConfig.connectionString,
    "postgresql://user:pass@ep-prod-999.us-east-2.aws.neon.tech/neondb"
  );
  assert.deepEqual(prodSelected.poolConfig.ssl, { rejectUnauthorized: true });
  assert.deepEqual(new Client(prodSelected.poolConfig).ssl, { rejectUnauthorized: true });

  const vercelPreviewSelected = withEnv(
    {
      NODE_ENV: "test",
      VERCEL: "1",
      VERCEL_ENV: "preview",
      DATABASE_URL: undefined,
      POSTGRES_PRISMA_URL: fakeProdUrl,
      DB_HOST: "localhost",
      DB_SSL_CA: undefined,
      DB_SSL_CA_FILE: undefined,
    },
    () => buildPoolConfig()
  );

  assert.equal(vercelPreviewSelected.configSource, "DATABASE_URL");
  assert.equal(
    vercelPreviewSelected.poolConfig.connectionString,
    "postgresql://user:pass@ep-prod-999.us-east-2.aws.neon.tech/neondb"
  );
  assert.deepEqual(vercelPreviewSelected.poolConfig.ssl, { rejectUnauthorized: true });
  assert.deepEqual(new Client(vercelPreviewSelected.poolConfig).ssl, { rejectUnauthorized: true });
});

test("Effective pg.Client SSL preserves CA on ?sslmode=require, keeps non-SSL options, and blocks unsafe URL params", () => {
  const customCa = "-----BEGIN CERTIFICATE-----\\nCUSTOMCA123\\n-----END CERTIFICATE-----";
  const expectedCa = "-----BEGIN CERTIFICATE-----\nCUSTOMCA123\n-----END CERTIFICATE-----";

  // 1. Remote URL with no SSL query parameter
  const noParam = withEnv(
    {
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://user:pass@db.example.com:5432/neondb",
      DB_SSL_CA: undefined,
      DB_SSL_CA_FILE: undefined,
    },
    () => buildPoolConfig()
  );
  assert.deepEqual(new Client(noParam.poolConfig).ssl, { rejectUnauthorized: true });

  // 2. Remote URL with sslmode=require, custom CA, and non-SSL query params preserved
  const requireWithCa = withEnv(
    {
      NODE_ENV: "production",
      DATABASE_URL:
        "postgresql://user:pass@ep-demo.aws.neon.tech/neondb?sslmode=require&application_name=doctor-markaz&connect_timeout=15",
      DB_SSL_CA: customCa,
      DB_SSL_CA_FILE: undefined,
    },
    () => buildPoolConfig()
  );
  const parsedUrl = new URL(requireWithCa.poolConfig.connectionString);
  assert.equal(parsedUrl.searchParams.get("sslmode"), null);
  assert.equal(parsedUrl.searchParams.get("application_name"), "doctor-markaz");
  assert.equal(parsedUrl.searchParams.get("connect_timeout"), "15");
  const effectiveRequireClient = new Client(requireWithCa.poolConfig);
  assert.deepEqual(effectiveRequireClient.ssl, { rejectUnauthorized: true, ca: expectedCa });
  assert.deepEqual(effectiveRequireClient.connectionParameters.ssl, {
    rejectUnauthorized: true,
    ca: expectedCa,
  });
  assert.equal(effectiveRequireClient.connectionParameters.application_name, "doctor-markaz");

  // 3-7. Unsafe/downgrade/conflicting TLS query parameters rejected cleanly without leaking credentials
  const forbiddenUrls = [
    "postgresql://secretuser:secretpass@db.example.com:5432/app?sslmode=no-verify",
    "postgresql://secretuser:secretpass@db.example.com:5432/app?sslmode=disable",
    "postgresql://secretuser:secretpass@db.example.com:5432/app?sslmode=prefer",
    "postgresql://secretuser:secretpass@db.example.com:5432/app?ssl=0",
    "postgresql://secretuser:secretpass@db.example.com:5432/app?uselibpqcompat=true&sslmode=require",
    "postgresql://secretuser:secretpass@db.example.com:5432/app?sslrootcert=/tmp/ca.pem",
  ];
  for (const url of forbiddenUrls) {
    assert.throws(
      () =>
        withEnv(
          {
            NODE_ENV: "production",
            DATABASE_URL: url,
            DB_SSL_CA: undefined,
            DB_SSL_CA_FILE: undefined,
          },
          () => buildPoolConfig()
        ),
      (err) =>
        /Database TLS configuration error/i.test(err.message) &&
        !err.message.includes("secretpass") &&
        !err.message.includes("secretuser")
    );
  }

  // Empty CA file rejected cleanly
  const emptyCaFile = path.join(os.tmpdir(), `dm-empty-ca-${Date.now()}.pem`);
  fs.writeFileSync(emptyCaFile, "   \n  ");
  try {
    assert.throws(
      () =>
        withEnv(
          {
            NODE_ENV: "production",
            DATABASE_URL: "postgresql://user:pass@db.example.com:5432/app",
            DB_SSL_CA: undefined,
            DB_SSL_CA_FILE: emptyCaFile,
          },
          () => buildPoolConfig()
        ),
      /DB_SSL_CA_FILE is empty/i
    );
  } finally {
    if (fs.existsSync(emptyCaFile)) fs.unlinkSync(emptyCaFile);
  }
});

test("Remote DB TLS verification supports trusted CA bundle via DB_SSL_CA and DB_SSL_CA_FILE", () => {
  const fakeRemoteUrl = "postgresql://user:pass@db.example.com:5432/doctor_markaz";

  const withInlineCa = withEnv(
    {
      NODE_ENV: "development",
      VERCEL: undefined,
      RENDER: undefined,
      DB_HOST: undefined,
      DATABASE_URL: fakeRemoteUrl,
      DB_SSL_CA: "-----BEGIN CERTIFICATE-----\\nTESTCERTDATA\\n-----END CERTIFICATE-----",
      DB_SSL_CA_FILE: undefined,
    },
    () => buildPoolConfig()
  );

  assert.deepEqual(withInlineCa.poolConfig.ssl, {
    rejectUnauthorized: true,
    ca: "-----BEGIN CERTIFICATE-----\nTESTCERTDATA\n-----END CERTIFICATE-----",
  });

  const tmpCaFile = path.join(os.tmpdir(), `dm-test-ca-${Date.now()}.pem`);
  fs.writeFileSync(tmpCaFile, "-----BEGIN CERTIFICATE-----\nFILECERTDATA\n-----END CERTIFICATE-----\n");
  try {
    const withFileCa = withEnv(
      {
        NODE_ENV: "production",
        DATABASE_URL: fakeRemoteUrl,
        DB_SSL_CA: undefined,
        DB_SSL_CA_FILE: tmpCaFile,
      },
      () => buildPoolConfig()
    );
    assert.deepEqual(withFileCa.poolConfig.ssl, {
      rejectUnauthorized: true,
      ca: "-----BEGIN CERTIFICATE-----\nFILECERTDATA\n-----END CERTIFICATE-----",
    });
  } finally {
    if (fs.existsSync(tmpCaFile)) fs.unlinkSync(tmpCaFile);
  }

  assert.throws(
    () =>
      withEnv(
        {
          NODE_ENV: "production",
          DATABASE_URL: fakeRemoteUrl,
          DB_SSL_CA: undefined,
          DB_SSL_CA_FILE: path.join(os.tmpdir(), "nonexistent-ca-file-99999.pem"),
        },
        () => buildPoolConfig()
      ),
    /DB_SSL_CA_FILE does not exist/i
  );
});

test("Deployed environments detect Render/APP_ENV and fail fast when DB credentials are missing", () => {
  withEnv(
    {
      NODE_ENV: "development",
      APP_ENV: undefined,
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      RENDER: undefined,
      RENDER_SERVICE_ID: undefined,
    },
    () => {
      assert.equal(isDeployedEnvironment(), false);
    }
  );

  withEnv(
    {
      NODE_ENV: "test",
      APP_ENV: undefined,
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      RENDER: "true",
      DATABASE_URL: undefined,
      POSTGRES_URL: undefined,
      POSTGRES_PRISMA_URL: undefined,
      NEON_DATABASE_URL: undefined,
      DB_HOST: undefined,
    },
    () => {
      assert.equal(isDeployedEnvironment(), true);
      assert.throws(
        () => validateDatabaseConfig(),
        /DATABASE_URL \(or DB_HOST\) is required in deployed environments/i
      );
      assert.throws(
        () => buildPoolConfig(),
        /DATABASE_URL \(or DB_HOST\) must be configured in deployed environments/i
      );
    }
  );

  withEnv(
    {
      NODE_ENV: undefined,
      APP_ENV: "staging",
      VERCEL: undefined,
      VERCEL_ENV: undefined,
      RENDER: undefined,
      DATABASE_URL: undefined,
      POSTGRES_URL: undefined,
      POSTGRES_PRISMA_URL: undefined,
      NEON_DATABASE_URL: undefined,
      DB_HOST: undefined,
    },
    () => {
      assert.equal(isDeployedEnvironment(), true);
      assert.throws(
        () => buildPoolConfig(),
        /DATABASE_URL \(or DB_HOST\) must be configured in deployed environments/i
      );
    }
  );
});

test("validateJwtSecretConfig rejects missing, placeholder, and weak secrets in production without leaking values", () => {
  assert.throws(
    () => validateJwtSecretConfig({ jwtSecret: "", isProd: true }),
    /JWT_SECRET environment variable is required in production/i
  );

  const placeholderValue = "your_jwt_secret_here";
  assert.throws(
    () => validateJwtSecretConfig({ jwtSecret: placeholderValue, isProd: true }),
    (err) => {
      assert.match(err.message, /placeholder or weak default/i);
      assert.equal(err.message.includes(placeholderValue), false);
      return true;
    }
  );

  const shortSecret = "short-secret-123";
  assert.throws(
    () => validateJwtSecretConfig({ jwtSecret: shortSecret, isProd: true }),
    (err) => {
      assert.match(err.message, /at least 32 characters/i);
      assert.equal(err.message.includes(shortSecret), false);
      return true;
    }
  );

  const strongSecret = "prod-strong-random-signing-key-9f3a8c7e1b2d4a6f";
  assert.deepEqual(validateJwtSecretConfig({ jwtSecret: strongSecret, isProd: true }), {
    ok: true,
  });

  // Development mode does not break local startup
  assert.deepEqual(validateJwtSecretConfig({ jwtSecret: "", isProd: false }), {
    ok: true,
  });
});
