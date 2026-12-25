const fs = require("fs");
const path = require("path");
const { isDeployedEnvironment } = require("./env");

function getRawDatabaseUrl() {
  const raw =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.NEON_DATABASE_URL;
  return raw ? raw.trim().replace(/^["']|["']$/g, "") : null;
}

function isNeonConnectionString(rawUrl) {
  if (!rawUrl) return false;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname.includes("neon.tech");
  } catch {
    return String(rawUrl).toLowerCase().includes("neon.tech");
  }
}

function isLocalDatabaseUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return (
      rawUrl.includes("localhost") ||
      rawUrl.includes("127.0.0.1") ||
      rawUrl.includes("::1")
    );
  }
}

function isLocalHostname(host) {
  const lower = String(host || "").trim().toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1";
}

function resolveTrustedCaPem() {
  const inlineCa = typeof process.env.DB_SSL_CA === "string" ? process.env.DB_SSL_CA.trim() : "";
  if (inlineCa) {
    return inlineCa.replace(/\\n/g, "\n");
  }

  const caFilePath =
    typeof process.env.DB_SSL_CA_FILE === "string" ? process.env.DB_SSL_CA_FILE.trim() : "";
  if (caFilePath) {
    const resolved = path.resolve(caFilePath);
    if (!fs.existsSync(resolved)) {
      throw new Error("Database TLS configuration error: DB_SSL_CA_FILE does not exist.");
    }
    const content = fs.readFileSync(resolved, "utf8").trim();
    if (!content) {
      throw new Error("Database TLS configuration error: DB_SSL_CA_FILE is empty.");
    }
    return content;
  }

  return null;
}

/**
 * Build TLS configuration for remote or deployed PostgreSQL connections.
 * Always enforces server certificate verification (rejectUnauthorized: true)
 * and supports optional custom CA bundles via DB_SSL_CA or DB_SSL_CA_FILE.
 */
function buildVerifiedSslConfig() {
  const ca = resolveTrustedCaPem();
  return {
    rejectUnauthorized: true,
    ...(ca ? { ca } : {}),
  };
}

const UNSAFE_SSL_MODES = new Set(["disable", "no-verify", "prefer", "allow"]);
const URL_SSL_QUERY_KEYS = new Set([
  "ssl",
  "sslmode",
  "uselibpqcompat",
  "sslrootcert",
  "sslcert",
  "sslkey",
]);

/**
 * Validate and strip connection-string SSL query parameters so node-postgres
 * cannot silently override `poolConfig.ssl` (e.g., dropping custom CA on
 * `?sslmode=require` or downgrading TLS via `?sslmode=no-verify`/`uselibpqcompat`),
 * while preserving legitimate non-SSL query options like `connect_timeout` or `application_name`.
 */
function normalizeDatabaseUrlForPool(rawUrl, { requireVerifiedSsl }) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Database configuration error: Invalid DATABASE_URL format.");
  }

  for (const [rawKey, rawVal] of parsed.searchParams.entries()) {
    const key = rawKey.toLowerCase();
    const val = String(rawVal || "").trim().toLowerCase();

    if (requireVerifiedSsl) {
      if (key === "sslmode" && UNSAFE_SSL_MODES.has(val)) {
        throw new Error(
          `Database TLS configuration error: sslmode=${val} is not permitted for deployed or remote PostgreSQL connections.`
        );
      }
      if (key === "ssl" && (val === "0" || val === "false")) {
        throw new Error(
          `Database TLS configuration error: ssl=${val} is not permitted for deployed or remote PostgreSQL connections.`
        );
      }
      if (key === "uselibpqcompat" && (val === "true" || val === "1")) {
        throw new Error(
          "Database TLS configuration error: uselibpqcompat is not permitted with enforced TLS verification."
        );
      }
      if (key === "sslrootcert" || key === "sslcert" || key === "sslkey") {
        throw new Error(
          `Database TLS configuration error: connection-string parameter '${key}' is unsupported; configure trusted CA via DB_SSL_CA or DB_SSL_CA_FILE.`
        );
      }
    }
  }

  for (const key of Array.from(parsed.searchParams.keys())) {
    if (URL_SSL_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }

  return parsed.toString();
}

function isProductionOrVercel() {
  return isDeployedEnvironment();
}

function buildHostPoolConfig(hostRaw, useProductionMode) {
  const host = hostRaw.trim();
  const lowerHost = host.toLowerCase();
  const localHost = isLocalHostname(lowerHost);
  const useSsl =
    process.env.DB_SSL === "true" ||
    lowerHost.includes("neon.tech") ||
    lowerHost.includes("aws") ||
    (useProductionMode && !localHost);

  return {
    poolConfig: {
      host,
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME
        ? process.env.DB_NAME.trim()
        : useProductionMode
        ? "neondb"
        : "doctor_markaz",
      user: process.env.DB_USER ? process.env.DB_USER.trim() : undefined,
      password: process.env.DB_PASSWORD
        ? process.env.DB_PASSWORD.trim().replace(/^["']|["']$/g, "")
        : undefined,
      ...(useSsl ? { ssl: buildVerifiedSslConfig() } : {}),
      max: Number(process.env.DB_POOL_MAX || 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    },
    configSource: `DB_HOST (${host.split(".")[0]})`,
  };
}

function buildPoolConfig() {
  const useProductionMode = isProductionOrVercel();
  const rawDatabaseUrl = getRawDatabaseUrl();
  const dbHost = process.env.DB_HOST ? process.env.DB_HOST.trim() : "";

  if (useProductionMode) {
    if (rawDatabaseUrl) {
      const normalizedUrl = normalizeDatabaseUrlForPool(rawDatabaseUrl, {
        requireVerifiedSsl: true,
      });
      return {
        poolConfig: {
          connectionString: normalizedUrl,
          ssl: buildVerifiedSslConfig(),
          max: Number(process.env.DB_POOL_MAX || 10),
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 10000,
        },
        configSource: "DATABASE_URL",
      };
    }

    if (dbHost) {
      return buildHostPoolConfig(dbHost, true);
    }

    throw new Error(
      "Startup aborted: DATABASE_URL (or DB_HOST) must be configured in deployed environments."
    );
  }

  // Local development: prioritize explicit local DB_HOST settings over any DATABASE_URL.
  if (dbHost) {
    if (isNeonConnectionString(rawDatabaseUrl)) {
      console.warn(
        "Ignoring Neon connection string in local development mode; using DB_HOST configuration."
      );
    }
    return buildHostPoolConfig(dbHost, false);
  }

  if (rawDatabaseUrl && !isNeonConnectionString(rawDatabaseUrl)) {
    const isLocalUrl = isLocalDatabaseUrl(rawDatabaseUrl);
    const useSsl = !isLocalUrl || process.env.DB_SSL === "true";
    const normalizedUrl = normalizeDatabaseUrlForPool(rawDatabaseUrl, {
      requireVerifiedSsl: useSsl,
    });
    return {
      poolConfig: {
        connectionString: normalizedUrl,
        ...(useSsl ? { ssl: buildVerifiedSslConfig() } : {}),
        max: Number(process.env.DB_POOL_MAX || 10),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      },
      configSource: "DATABASE_URL",
    };
  }

  if (isNeonConnectionString(rawDatabaseUrl)) {
    console.warn(
      "Refusing Neon connection string in local development mode without NODE_ENV=production or deployed runtime markers; using LOCAL_FALLBACK."
    );
  }

  return {
    poolConfig: {
      host: "127.0.0.1",
      port: 5432,
      database: "doctor_markaz",
    },
    configSource: "LOCAL_FALLBACK",
  };
}

let activePoolCtor = null;
let activePool = null;
let activeConfigSource = "LOCAL_FALLBACK";

function initPoolForServerReload() {
  const { Pool } = require("pg");
  if (!activePool || activePoolCtor !== Pool) {
    const { poolConfig, configSource } = buildPoolConfig();
    activePoolCtor = Pool;
    activeConfigSource = configSource;
    activePool = new Pool(poolConfig);

    // Handle idle connection errors gracefully so the process does not terminate
    if (typeof activePool.on === "function") {
      activePool.on("error", (err) => {
        console.error("Unexpected error on idle database client:", err.message);
      });
    }
  }
  return activePool;
}

function getPool() {
  return activePool || initPoolForServerReload();
}

initPoolForServerReload();

module.exports = {
  query: (...args) => getPool().query(...args),
  connect: (...args) => getPool().connect(...args),
  end: (...args) => getPool().end(...args),
  on: (...args) => getPool().on(...args),
  getPool,
  initPoolForServerReload,
  getConfigSource: () => activeConfigSource,
  buildPoolConfig,
  isNeonConnectionString,
};
