const marketplaceService = require("../services/marketplaceService");
const { parsePositiveId } = require("../middleware/validationMiddleware");
const { getClientIp } = require("../utils/clinicalHelpers");

async function registerPharmacy(req, res, next) {
  try {
    const result = await marketplaceService.registerPharmacy({
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message:
        "Pharmacy registration submitted for Doctor Markaz Admin verification.",
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

async function registerLaboratory(req, res, next) {
  try {
    const result = await marketplaceService.registerLaboratory({
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message:
        "Laboratory registration submitted for Doctor Markaz Admin verification.",
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

async function registerRider(req, res, next) {
  try {
    const result = await marketplaceService.registerRider({
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message:
        "Delivery partner registration submitted for Doctor Markaz Admin verification.",
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

async function listPublicPharmacies(req, res, next) {
  try {
    const data = await marketplaceService.listPublicPharmacies(req.query || {});
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function listPublicLaboratories(req, res, next) {
  try {
    const data = await marketplaceService.listPublicLaboratories(req.query || {});
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function placePatientPharmacyOrder(req, res, next) {
  try {
    const order = await marketplaceService.placePatientPharmacyOrder({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Pharmacy order placed successfully.",
      order,
    });
  } catch (err) {
    return next(err);
  }
}

async function listPatientPharmacyOrders(req, res, next) {
  try {
    const data = await marketplaceService.listPatientPharmacyOrders({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function cancelPatientPharmacyOrder(req, res, next) {
  try {
    const orderId = parsePositiveId(req.params.id);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }
    const order = await marketplaceService.cancelPatientPharmacyOrder({
      userId: req.user.id,
      orderId,
    });
    return res.json({
      success: true,
      message: "Pharmacy order cancelled and stock restored.",
      order,
    });
  } catch (err) {
    return next(err);
  }
}

async function createPatientLabBooking(req, res, next) {
  try {
    const booking = await marketplaceService.createPatientLabBooking({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Laboratory test booking submitted successfully.",
      booking,
    });
  } catch (err) {
    return next(err);
  }
}

async function listPatientLabBookings(req, res, next) {
  try {
    const data = await marketplaceService.listPatientLabBookings({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function cancelPatientLabBooking(req, res, next) {
  try {
    const bookingId = parsePositiveId(req.params.id);
    if (!bookingId) {
      return res.status(400).json({ success: false, message: "Invalid booking ID." });
    }
    const booking = await marketplaceService.cancelPatientLabBooking({
      userId: req.user.id,
      bookingId,
    });
    return res.json({
      success: true,
      message: "Laboratory booking cancelled.",
      booking,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPharmacyDashboard(req, res, next) {
  try {
    const data = await marketplaceService.getPharmacyDashboard({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function createPharmacyMedicine(req, res, next) {
  try {
    const medicine = await marketplaceService.upsertPharmacyMedicine({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Medicine listing saved.",
      medicine,
    });
  } catch (err) {
    return next(err);
  }
}

async function updatePharmacyMedicine(req, res, next) {
  try {
    const listingId = parsePositiveId(req.params.id);
    if (!listingId) {
      return res.status(400).json({ success: false, message: "Invalid medicine listing ID." });
    }
    const medicine = await marketplaceService.upsertPharmacyMedicine({
      userId: req.user.id,
      listingId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Medicine listing updated.",
      medicine,
    });
  } catch (err) {
    return next(err);
  }
}

async function updatePharmacyOrder(req, res, next) {
  try {
    const orderId = parsePositiveId(req.params.id);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }
    const order = await marketplaceService.updatePharmacyOrder({
      userId: req.user.id,
      orderId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Pharmacy order updated.",
      order,
    });
  } catch (err) {
    return next(err);
  }
}

async function getLaboratoryDashboard(req, res, next) {
  try {
    const data = await marketplaceService.getLaboratoryDashboard({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function createLaboratoryBranch(req, res, next) {
  try {
    const branch = await marketplaceService.createLaboratoryBranch({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Laboratory branch added.",
      branch,
    });
  } catch (err) {
    return next(err);
  }
}

async function createLaboratoryTest(req, res, next) {
  try {
    const test = await marketplaceService.upsertLaboratoryTest({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Diagnostic test added.",
      test,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateLaboratoryTest(req, res, next) {
  try {
    const testId = parsePositiveId(req.params.id);
    if (!testId) {
      return res.status(400).json({ success: false, message: "Invalid test listing ID." });
    }
    const test = await marketplaceService.upsertLaboratoryTest({
      userId: req.user.id,
      testId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Diagnostic test updated.",
      test,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateLaboratoryBooking(req, res, next) {
  try {
    const bookingId = parsePositiveId(req.params.id);
    if (!bookingId) {
      return res.status(400).json({ success: false, message: "Invalid booking ID." });
    }
    const booking = await marketplaceService.updateLaboratoryBooking({
      userId: req.user.id,
      bookingId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Laboratory booking updated.",
      booking,
    });
  } catch (err) {
    return next(err);
  }
}

async function uploadLabBookingReport(req, res, next) {
  try {
    const bookingId = parsePositiveId(req.params.id);
    if (!bookingId) {
      return res.status(400).json({ success: false, message: "Invalid booking ID." });
    }
    const booking = await marketplaceService.uploadLabBookingReport({
      userId: req.user.id,
      bookingId,
      file: req.file,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message: "Laboratory report uploaded securely and linked to patient medical records.",
      booking,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPatientLocationPreference(req, res, next) {
  try {
    const data = await marketplaceService.getPatientLocationPreference({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function savePatientLocationPreference(req, res, next) {
  try {
    const data = await marketplaceService.savePatientLocationPreference({
      userId: req.user.id,
      body: req.body || {},
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
}

async function revokePatientLocationSharing(req, res, next) {
  try {
    const data = await marketplaceService.revokePatientLocationSharing({
      userId: req.user.id,
    });
    return res.json(data);
  } catch (err) {
    return next(err);
  }
}

async function listPatientActiveTracking(req, res, next) {
  try {
    const data = await marketplaceService.listPatientActiveTracking({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function getRiderDashboard(req, res, next) {
  try {
    const data = await marketplaceService.getRiderDashboard({
      userId: req.user.id,
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function updateRiderAssignmentStatus(req, res, next) {
  try {
    const assignmentId = parsePositiveId(req.params.id);
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: "Invalid assignment ID." });
    }
    const assignment = await marketplaceService.updateRiderAssignmentStatus({
      userId: req.user.id,
      assignmentId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Assignment status updated.",
      assignment,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateRiderAssignmentLocation(req, res, next) {
  try {
    const assignmentId = parsePositiveId(req.params.id);
    if (!assignmentId) {
      return res.status(400).json({ success: false, message: "Invalid assignment ID." });
    }
    const result = await marketplaceService.updateRiderAssignmentLocation({
      userId: req.user.id,
      assignmentId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Live location updated.",
      updated_at: result.rider_location_updated_at,
    });
  } catch (err) {
    return next(err);
  }
}

async function createMarketplaceComplaint(req, res, next) {
  try {
    const complaint = await marketplaceService.createMarketplaceComplaint({
      user: req.user,
      body: req.body || {},
    });
    return res.status(201).json({
      success: true,
      message: "Marketplace complaint submitted.",
      complaint,
    });
  } catch (err) {
    return next(err);
  }
}

async function getAdminMarketplaceOverview(req, res, next) {
  try {
    const data = await marketplaceService.getAdminMarketplaceOverview();
    return res.json({ success: true, ...data });
  } catch (err) {
    return next(err);
  }
}

async function updateAdminPartnerStatus(req, res, next) {
  try {
    const partnerId = parsePositiveId(req.params.partnerId);
    if (!partnerId) {
      return res.status(400).json({ success: false, message: "Invalid partner ID." });
    }
    const result = await marketplaceService.updateAdminPartnerVerificationStatus({
      adminUserId: req.user.id,
      partnerType: req.params.partnerType,
      partnerId,
      body: req.body || {},
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: `Partner status updated to ${result.verification_status}.`,
      partner: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateAdminComplaintStatus(req, res, next) {
  try {
    const complaintId = parsePositiveId(req.params.id);
    if (!complaintId) {
      return res.status(400).json({ success: false, message: "Invalid complaint ID." });
    }
    const complaint = await marketplaceService.updateAdminComplaintStatus({
      adminUserId: req.user.id,
      complaintId,
      body: req.body || {},
    });
    return res.json({
      success: true,
      message: "Complaint updated.",
      complaint,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  registerPharmacy,
  registerLaboratory,
  registerRider,
  listPublicPharmacies,
  listPublicLaboratories,
  placePatientPharmacyOrder,
  listPatientPharmacyOrders,
  cancelPatientPharmacyOrder,
  createPatientLabBooking,
  listPatientLabBookings,
  cancelPatientLabBooking,
  getPharmacyDashboard,
  createPharmacyMedicine,
  updatePharmacyMedicine,
  updatePharmacyOrder,
  getLaboratoryDashboard,
  createLaboratoryBranch,
  createLaboratoryTest,
  updateLaboratoryTest,
  updateLaboratoryBooking,
  uploadLabBookingReport,
  getPatientLocationPreference,
  savePatientLocationPreference,
  revokePatientLocationSharing,
  listPatientActiveTracking,
  getRiderDashboard,
  updateRiderAssignmentStatus,
  updateRiderAssignmentLocation,
  createMarketplaceComplaint,
  getAdminMarketplaceOverview,
  updateAdminPartnerStatus,
  updateAdminComplaintStatus,
};
