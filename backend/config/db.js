const { isProductionEnv, isVercelRuntime } = require("./env");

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

function isProductionOrVercel() {
  return isProductionEnv() || isVercelRuntime();
}

function buildHostPoolConfig(hostRaw, useProductionMode) {
  const host = hostRaw.trim();
  const lowerHost = host.toLowerCase();
  const isRemoteHost =
    lowerHost.includes("neon.tech") ||
    lowerHost.includes("aws") ||
    process.env.DB_SSL === "true" ||
    useProductionMode;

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
      ...(isRemoteHost ? { ssl: { rejectUnauthorized: false } } : {}),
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
      return {
        poolConfig: {
          connectionString: rawDatabaseUrl,
          ssl: { rejectUnauthorized: false },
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

    console.warn("WARNING: Neither DATABASE_URL nor DB_HOST is configured in production environment!");
    return {
      poolConfig: {
        host: "127.0.0.1",
        port: 5432,
        database: "doctor_markaz",
      },
      configSource: "LOCAL_FALLBACK",
    };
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
    const isLocalUrl =
      rawDatabaseUrl.includes("localhost") ||
      rawDatabaseUrl.includes("127.0.0.1") ||
      rawDatabaseUrl.includes("::1");
    return {
      poolConfig: {
        connectionString: rawDatabaseUrl,
        ...(!isLocalUrl ? { ssl: { rejectUnauthorized: false } } : {}),
        max: Number(process.env.DB_POOL_MAX || 10),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      },
      configSource: "DATABASE_URL",
    };
  }

  if (isNeonConnectionString(rawDatabaseUrl)) {
    console.warn(
      "Refusing Neon connection string in local development mode without NODE_ENV=production or VERCEL=1; using LOCAL_FALLBACK."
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
