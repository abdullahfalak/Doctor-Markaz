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

function isProductionEnv() {
  return process.env.NODE_ENV === "production";
}

function isVercelRuntime() {
  return process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
}

module.exports = {
  PORT: process.env.PORT || 5000,
  isProduction: isProductionEnv(),
  isProductionEnv,
  isVercelRuntime,
};
