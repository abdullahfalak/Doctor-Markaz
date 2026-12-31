function authenticateAdmin(req, res, next) {
  if (req.user?.role !== "admin") {
    return res.status(403).json({
      success: false,
      message: "Admin access required",
    });
  }
  next();
}

function ensureDoctorRole(req, res, next) {
  if (req.user?.role !== "doctor") {
    return res.status(403).json({
      success: false,
      message: "Doctor access required.",
    });
  }
  next();
}

function ensurePatientRole(req, res, next) {
  if (req.user?.role !== "patient") {
    return res.status(403).json({
      success: false,
      message: "Patient access required.",
    });
  }
  next();
}

function ensurePatientOrDoctor(req, res, next) {
  if (req.user?.role !== "patient" && req.user?.role !== "doctor") {
    return res.status(403).json({
      success: false,
      message: "Notifications are only available for patients and doctors.",
    });
  }
  next();
}

function ensurePharmacyRole(req, res, next) {
  if (req.user?.role !== "pharmacy") {
    return res.status(403).json({
      success: false,
      message: "Pharmacy account access required.",
    });
  }
  next();
}

function ensureLaboratoryRole(req, res, next) {
  if (req.user?.role !== "laboratory") {
    return res.status(403).json({
      success: false,
      message: "Laboratory account access required.",
    });
  }
  next();
}

function ensureRiderRole(req, res, next) {
  if (req.user?.role !== "rider") {
    return res.status(403).json({
      success: false,
      message: "Delivery partner account access required.",
    });
  }
  next();
}

module.exports = {
  authenticateAdmin,
  ensureDoctorRole,
  ensurePatientRole,
  ensurePatientOrDoctor,
  ensurePharmacyRole,
  ensureLaboratoryRole,
  ensureRiderRole,
};
