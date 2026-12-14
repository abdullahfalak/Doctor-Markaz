const { OFFICIAL_PMDC_SEARCH_URL } = require("../services/verificationService");
const verificationRouter = require("./verificationRoutes");

module.exports = {
  OFFICIAL_PMDC_SEARCH_URL,
  createDoctorVerificationRoutes: () => verificationRouter,
};
