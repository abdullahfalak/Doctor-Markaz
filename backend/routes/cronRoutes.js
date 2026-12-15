const express = require("express");
const { verifyCronSecret } = require("../middleware/authMiddleware");
const cronController = require("../controllers/cronController");

const router = express.Router();

router.get("/", cronController.healthCheck);
router.get("/api/health", cronController.livenessCheck);
router.get("/api/ready", cronController.readinessCheck);
router.get("/api/db-test", cronController.dbTest);

router.get("/api/public/specializations", cronController.listPublicSpecializations);
router.get("/api/public/areas", cronController.listPublicAreas);

router.get("/api/cron/appointment-reminders", verifyCronSecret, cronController.runAppointmentReminders);
router.post("/api/cron/appointment-reminders", verifyCronSecret, cronController.runAppointmentReminders);

router.get("/api/cron/pmdc-expiry", verifyCronSecret, cronController.runPmdcExpiry);
router.post("/api/cron/pmdc-expiry", verifyCronSecret, cronController.runPmdcExpiry);

module.exports = router;
