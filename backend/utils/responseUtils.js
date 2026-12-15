const { isDeployedEnvironment } = require("../config/env");

/**
 * Standardized error classes and safe HTTP response helpers.
 */

class AppError extends Error {
  constructor(statusCode, message, { code = null, extra = null } = {}) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

function sendServerError(res, clientMessage, error) {
  console.error(`[Server Error] ${clientMessage}:`, error?.stack || error?.message || error);
  const payload = {
    success: false,
    message: clientMessage,
  };
  if (!isDeployedEnvironment() && error?.message) {
    payload.error = error.message;
  }
  return res.status(500).json(payload);
}

function sendError(res, statusCode, message, extra = null) {
  const payload = {
    success: false,
    message,
  };
  if (extra && typeof extra === "object") {
    Object.assign(payload, extra);
  }
  return res.status(statusCode).json(payload);
}

function sendSuccess(res, statusCode, payload = {}) {
  return res.status(statusCode).json({
    success: true,
    ...payload,
  });
}

module.exports = {
  AppError,
  sendServerError,
  sendError,
  sendSuccess,
};
