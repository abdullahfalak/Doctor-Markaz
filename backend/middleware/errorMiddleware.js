const { AppError, sendServerError } = require("../utils/responseUtils");

function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    message: "Route not found.",
  });
}

// Express 5 error handler (4 arguments)
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  // Handle malformed JSON payloads safely without leaking internal parser details
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON request body.",
    });
  }

  if (err instanceof AppError || (err && Number.isInteger(err.statusCode) && err.statusCode < 500)) {
    const payload = {
      success: false,
      message: err.message,
    };
    if (err.code) payload.code = err.code;
    if (err.extra && typeof err.extra === "object") {
      Object.assign(payload, err.extra);
    }
    return res.status(err.statusCode).json(payload);
  }

  return sendServerError(res, err?.clientMessage || "Internal server error.", err);
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
