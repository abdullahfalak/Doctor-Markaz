const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

// Deterministic environment precedence:
// 1. Process environment (OS / hosting runtime / Vercel)
// 2. backend/.env (local backend settings; never auto-load root .env.local so Neon URLs never leak locally)
const backendRoot = path.join(__dirname, "..");
const backendEnvPath = path.join(backendRoot, ".env");
if (fs.existsSync(backendEnvPath)) {
  dotenv.config({ path: backendEnvPath });
}

const WEAK_JWT_SECRET_VALUES = new Set([
  "secret",
  "jwt_secret",
  "your_jwt_secret",
  "your_jwt_secret_here",
  "your-jwt-secret",
  "your-jwt-secret-here",
  "change_me",
  "change-me",
  "changeme",
  "change_this",
  "change-this",
  "default",
  "default_secret",
  "default-secret",
  "password",
  "123456",
  "12345678",
  "placeholder",
  "example",
  "dev_secret",
  "dev-secret",
  "development_secret",
  "development-secret",
]);

function isProductionEnv() {
  return process.env.NODE_ENV === "production";
}

function isVercelRuntime() {
  return process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
}

/**
 * Validate JWT_SECRET safety at startup. Throws a clear error in production
 * without logging or exposing the secret value.
 */
function validateJwtSecretConfig({
  jwtSecret = process.env.JWT_SECRET,
  isProd = isProductionEnv(),
} = {}) {
  if (!isProd) {
    return { ok: true };
  }

  const trimmed = typeof jwtSecret === "string" ? jwtSecret.trim() : "";
  if (!trimmed) {
    throw new Error(
      "Startup aborted: JWT_SECRET environment variable is required in production."
    );
  }

  const normalized = trimmed.toLowerCase();
  if (
    WEAK_JWT_SECRET_VALUES.has(normalized) ||
    normalized.startsWith("your_") ||
    normalized.startsWith("your-") ||
    normalized.startsWith("replace_") ||
    normalized.startsWith("replace-") ||
    normalized.includes("placeholder") ||
    normalized.includes("changeme") ||
    normalized.includes("change_me")
  ) {
    throw new Error(
      "Startup aborted: JWT_SECRET is set to a placeholder or weak default. Configure a strong secret in production."
    );
  }

  if (trimmed.length < 32) {
    throw new Error(
      "Startup aborted: JWT_SECRET must be at least 32 characters in production."
    );
  }

  if (new Set(trimmed).size < 6) {
    throw new Error(
      "Startup aborted: JWT_SECRET has insufficient character diversity for production."
    );
  }

  return { ok: true };
}

function validateProductionStartupConfig() {
  validateJwtSecretConfig();
}

module.exports = {
  PORT: process.env.PORT || 5000,
  isProduction: isProductionEnv(),
  isProductionEnv,
  isVercelRuntime,
  validateJwtSecretConfig,
  validateProductionStartupConfig,
};
