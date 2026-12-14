const express = require("express");
const authController = require("../controllers/authController");

const router = express.Router();

router.post("/api/auth/register", authController.registerPatient);
router.post("/api/auth/login", authController.login);
router.post("/api/auth/doctor/register", authController.registerDoctor);

module.exports = router;
