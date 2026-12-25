const adminService = require("../services/adminService");
const authService = require("../services/authService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { parsePaginationParams } = require("../utils/clinicalHelpers");

async function getStats(req, res, next) {
  try {
    const stats = await adminService.getStats();
    return res.json({ success: true, stats });
  } catch (error) {
    return next(error);
  }
}

async function listDoctors(req, res, next) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await adminService.listDoctors(pagination);
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function addDoctor(req, res, next) {
  try {
    const doctor = await adminService.addDoctor({
      adminUserId: req.user.id,
      body: req.body,
    });
    return res.status(201).json({
      success: true,
      message: "Doctor added successfully",
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function editDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID" });
    }
    const doctor = await adminService.editDoctor({
      adminUserId: req.user.id,
      doctorId,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Doctor updated successfully",
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function verifyDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const doctor = await adminService.verifyDoctor({
      doctorId,
      adminUserId: req.user.id,
    });
    return res.json({
      success: true,
      message: "Doctor verified successfully",
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function unverifyDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const doctor = await adminService.unverifyDoctor({
      doctorId,
      adminUserId: req.user.id,
    });
    return res.json({
      success: true,
      message: "Doctor verification removed",
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function deactivateDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const doctor = await adminService.deactivateDoctor({
      doctorId,
      adminUserId: req.user.id,
    });
    return res.json({
      success: true,
      message:
        "Doctor deactivated. They are now hidden from public listings. All appointment history and records are preserved.",
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const { doctorName, deleted_doctor_id } = await adminService.deleteDoctor(doctorId);
    return res.json({
      success: true,
      message: `Doctor "${doctorName}" has been permanently deleted.`,
      deleted_doctor_id,
    });
  } catch (error) {
    return next(error);
  }
}

async function listPatients(req, res, next) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await adminService.listPatients(pagination);
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function listAppointments(req, res, next) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await adminService.listAppointments(pagination);
    return res.json({ success: true, ...data });
  } catch (error) {
    return next(error);
  }
}

async function updateAppointmentStatus(req, res, next) {
  try {
    const appointmentId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!appointmentId) {
      return res.status(400).json({ success: false, message: "Invalid appointment ID." });
    }
    const appointment = await adminService.updateAppointmentStatus({
      appointmentId,
      status: req.body?.status,
    });
    return res.json({
      success: true,
      message: "Appointment status updated",
      appointment,
    });
  } catch (error) {
    return next(error);
  }
}

async function listSpecializations(req, res, next) {
  try {
    const specializations = await adminService.listSpecializations();
    return res.json({ success: true, specializations });
  } catch (error) {
    return next(error);
  }
}

async function addSpecialization(req, res, next) {
  try {
    const specialization = await adminService.addSpecialization(req.body?.name);
    return res.status(201).json({
      success: true,
      message: "Specialization added successfully.",
      specialization,
    });
  } catch (error) {
    return next(error);
  }
}

async function editSpecialization(req, res, next) {
  try {
    const specId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!specId) {
      return res.status(400).json({ success: false, message: "Invalid specialization ID." });
    }
    const specialization = await adminService.editSpecialization({
      specId,
      rawName: req.body?.name,
    });
    return res.json({
      success: true,
      message: "Specialization updated successfully.",
      specialization,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteSpecialization(req, res, next) {
  try {
    const specId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!specId) {
      return res.status(400).json({ success: false, message: "Invalid specialization ID." });
    }
    const deleted = await adminService.deleteSpecialization(specId);
    return res.json({
      success: true,
      message: `Specialization "${deleted.name}" deleted successfully.`,
    });
  } catch (error) {
    return next(error);
  }
}

async function listAreas(req, res, next) {
  try {
    const areas = await adminService.listAreas();
    return res.json({ success: true, areas });
  } catch (error) {
    return next(error);
  }
}

async function addArea(req, res, next) {
  try {
    const area = await adminService.addArea(req.body?.name);
    return res.status(201).json({
      success: true,
      message: "Area added successfully.",
      area,
    });
  } catch (error) {
    return next(error);
  }
}

async function editArea(req, res, next) {
  try {
    const areaId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!areaId) {
      return res.status(400).json({ success: false, message: "Invalid area ID." });
    }
    const area = await adminService.editArea({ areaId, rawName: req.body?.name });
    return res.json({
      success: true,
      message: "Area updated successfully.",
      area,
    });
  } catch (error) {
    return next(error);
  }
}

async function deleteArea(req, res, next) {
  try {
    const areaId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!areaId) {
      return res.status(400).json({ success: false, message: "Invalid area ID." });
    }
    const deleted = await adminService.deleteArea(areaId);
    return res.json({
      success: true,
      message: `Area "${deleted.name}" deleted successfully.`,
    });
  } catch (error) {
    return next(error);
  }
}

async function resetUserPassword(req, res, next) {
  try {
    const targetUserId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!targetUserId) {
      return res.status(400).json({ success: false, message: "Invalid user ID." });
    }

    const updated = await authService.adminResetUserPassword({
      targetUserId,
      newPassword: req.body?.new_password,
    });

    return res.json({
      success: true,
      message:
        "Temporary password set successfully and existing sessions were revoked. Share the new password securely with the user.",
      user: updated,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getStats,
  listDoctors,
  addDoctor,
  editDoctor,
  verifyDoctor,
  unverifyDoctor,
  deactivateDoctor,
  deleteDoctor,
  listPatients,
  resetUserPassword,
  listAppointments,
  updateAppointmentStatus,
  listSpecializations,
  addSpecialization,
  editSpecialization,
  deleteSpecialization,
  listAreas,
  addArea,
  editArea,
  deleteArea,
};
