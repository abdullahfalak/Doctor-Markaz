const MAX_PG_INT4 = 2147483647;

function parsePositiveId(rawValue, { max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof rawValue === "number") {
    if (!Number.isSafeInteger(rawValue) || rawValue <= 0 || rawValue > max) {
      return null;
    }
    return rawValue;
  }

  if (typeof rawValue !== "string") {
    return null;
  }

  const trimmed = rawValue.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return null;
  }

  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0 || num > max) {
    return null;
  }
  return num;
}

function validateIdParam(paramName, errorMessage = "Invalid ID.", options = {}) {
  return (req, res, next) => {
    const id = parsePositiveId(req.params[paramName], options);
    if (!id) {
      return res.status(400).json({
        success: false,
        message: errorMessage,
      });
    }
    req.validatedParams = req.validatedParams || {};
    req.validatedParams[paramName] = id;
    next();
  };
}

function resolveBoundedPagination(
  optionsOrDb,
  maybeDb = null,
  { defaultLimit = 100, maxLimit = 200 } = {}
) {
  const isDbLike =
    optionsOrDb &&
    typeof optionsOrDb.query === "function" &&
    optionsOrDb.limit === undefined &&
    optionsOrDb.offset === undefined;

  const db = isDbLike ? optionsOrDb : maybeDb;
  const opts = isDbLike ? {} : optionsOrDb || {};
  const rawLimit = Number(opts.limit);
  const rawOffset = Number(opts.offset);
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(maxLimit, rawLimit) : defaultLimit;
  const offset =
    Number.isInteger(rawOffset) && rawOffset >= 0 ? Math.min(MAX_PG_INT4, rawOffset) : 0;
  const withMeta = Boolean(opts.withMeta);
  return { limit, offset, db, withMeta };
}

function buildPaginatedResult(key, rows, total, { limit, offset }) {
  const normalizedTotal = Math.max(0, Number(total) || 0);
  return {
    [key]: rows,
    total: normalizedTotal,
    limit,
    offset,
    has_more: offset + rows.length < normalizedTotal,
  };
}

module.exports = {
  MAX_PG_INT4,
  parsePositiveId,
  validateIdParam,
  resolveBoundedPagination,
  buildPaginatedResult,
};
