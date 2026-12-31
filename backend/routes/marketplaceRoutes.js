const express = require("express");
const { authenticateToken } = require("../middleware/authMiddleware");
const {
  authenticateAdmin,
  ensureLaboratoryRole,
  ensurePatientRole,
  ensurePharmacyRole,
  ensureRiderRole,
} = require("../middleware/roleMiddleware");
const { authLimiter } = require("../middleware/rateLimitMiddleware");
const { uploadSingleMedicalRecordFile } = require("../middleware/uploadMiddleware");
const marketplaceController = require("../controllers/marketplaceController");

const router = express.Router();

// Partner Self-Registration (rate limited under /api/auth + explicit authLimiter safety)
router.post("/api/auth/pharmacy/register", authLimiter, marketplaceController.registerPharmacy);
router.post("/api/auth/laboratory/register", authLimiter, marketplaceController.registerLaboratory);
router.post("/api/auth/rider/register", authLimiter, marketplaceController.registerRider);

// Public Verified Marketplace Discovery
router.get("/api/public/pharmacies", marketplaceController.listPublicPharmacies);
router.get("/api/public/laboratories", marketplaceController.listPublicLaboratories);

// Patient Marketplace Orders, Bookings & Consented Location Tracking
router.post(
  "/api/patient/pharmacy-orders",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.placePatientPharmacyOrder
);
router.get(
  "/api/patient/pharmacy-orders",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.listPatientPharmacyOrders
);
router.post(
  "/api/patient/pharmacy-orders/:id/cancel",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.cancelPatientPharmacyOrder
);
router.post(
  "/api/patient/laboratory-bookings",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.createPatientLabBooking
);
router.get(
  "/api/patient/laboratory-bookings",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.listPatientLabBookings
);
router.post(
  "/api/patient/laboratory-bookings/:id/cancel",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.cancelPatientLabBooking
);
router.get(
  "/api/patient/location-preference",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.getPatientLocationPreference
);
router.put(
  "/api/patient/location-preference",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.savePatientLocationPreference
);
router.post(
  "/api/patient/location-preference/revoke",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.revokePatientLocationSharing
);
router.get(
  "/api/patient/delivery-tracking",
  authenticateToken,
  ensurePatientRole,
  marketplaceController.listPatientActiveTracking
);

// Approved Pharmacy Partner Portal
router.get(
  "/api/pharmacy/dashboard",
  authenticateToken,
  ensurePharmacyRole,
  marketplaceController.getPharmacyDashboard
);
router.post(
  "/api/pharmacy/medicines",
  authenticateToken,
  ensurePharmacyRole,
  marketplaceController.createPharmacyMedicine
);
router.put(
  "/api/pharmacy/medicines/:id",
  authenticateToken,
  ensurePharmacyRole,
  marketplaceController.updatePharmacyMedicine
);
router.patch(
  "/api/pharmacy/orders/:id",
  authenticateToken,
  ensurePharmacyRole,
  marketplaceController.updatePharmacyOrder
);

// Approved Diagnostic Laboratory Portal
router.get(
  "/api/laboratory/dashboard",
  authenticateToken,
  ensureLaboratoryRole,
  marketplaceController.getLaboratoryDashboard
);
router.post(
  "/api/laboratory/branches",
  authenticateToken,
  ensureLaboratoryRole,
  marketplaceController.createLaboratoryBranch
);
router.post(
  "/api/laboratory/tests",
  authenticateToken,
  ensureLaboratoryRole,
  marketplaceController.createLaboratoryTest
);
router.put(
  "/api/laboratory/tests/:id",
  authenticateToken,
  ensureLaboratoryRole,
  marketplaceController.updateLaboratoryTest
);
router.patch(
  "/api/laboratory/bookings/:id",
  authenticateToken,
  ensureLaboratoryRole,
  marketplaceController.updateLaboratoryBooking
);
router.post(
  "/api/laboratory/bookings/:id/report",
  authenticateToken,
  ensureLaboratoryRole,
  uploadSingleMedicalRecordFile,
  marketplaceController.uploadLabBookingReport
);

// Delivery Rider & Sample Collector Portal
router.get(
  "/api/rider/dashboard",
  authenticateToken,
  ensureRiderRole,
  marketplaceController.getRiderDashboard
);
router.patch(
  "/api/rider/assignments/:id/status",
  authenticateToken,
  ensureRiderRole,
  marketplaceController.updateRiderAssignmentStatus
);
router.post(
  "/api/rider/assignments/:id/location",
  authenticateToken,
  ensureRiderRole,
  marketplaceController.updateRiderAssignmentLocation
);

// Authenticated Marketplace Complaint Submission (patient or partner)
router.post(
  "/api/marketplace/complaints",
  authenticateToken,
  marketplaceController.createMarketplaceComplaint
);

// Admin Marketplace Moderation & Monitoring
router.get(
  "/api/admin/marketplace/overview",
  authenticateToken,
  authenticateAdmin,
  marketplaceController.getAdminMarketplaceOverview
);
router.patch(
  "/api/admin/marketplace/:partnerType/:partnerId/status",
  authenticateToken,
  authenticateAdmin,
  marketplaceController.updateAdminPartnerStatus
);
router.patch(
  "/api/admin/marketplace/complaints/:id",
  authenticateToken,
  authenticateAdmin,
  marketplaceController.updateAdminComplaintStatus
);

module.exports = router;
