const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const { ensurePatientOrDoctor } = require("../middleware/roleMiddleware");
const { pollingIpLimiter, authenticatedPollingLimiter } = require("../middleware/rateLimitMiddleware");
const notificationController = require("../controllers/notificationController");

const router = express.Router();

router.get(
  "/api/notifications",
  pollingIpLimiter,
  authenticateToken,
  ensurePatientOrDoctor,
  authenticatedPollingLimiter,
  notificationController.getNotifications
);
router.patch(
  "/api/notifications/read-all",
  authenticateToken,
  ensurePatientOrDoctor,
  notificationController.markAllRead
);
router.patch(
  "/api/notifications/:id/read",
  authenticateToken,
  ensurePatientOrDoctor,
  notificationController.markOneRead
);

module.exports = router;
