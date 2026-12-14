function parsePositiveId(rawValue) {
  const num = Number(rawValue);
  if (!Number.isInteger(num) || num <= 0) {
    return null;
  }
  return num;
}

function validateIdParam(paramName, errorMessage = "Invalid ID.") {
  return (req, res, next) => {
    const id = parsePositiveId(req.params[paramName]);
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

module.exports = {
  parsePositiveId,
  validateIdParam,
};
