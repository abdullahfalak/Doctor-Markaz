const doctorService = require("../services/doctorService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");
const { parsePaginationParams } = require("../utils/clinicalHelpers");

async function listPublicDoctors(req, res, next) {
  try {
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await doctorService.listPublicDoctors(pagination);
    return res.json({
      success: true,
      ...data,
      count: data.doctors.length,
    });
  } catch (error) {
    return next(error);
  }
}

async function searchPublicDoctors(req, res, next) {
  try {
    const { area, specialization, name } = req.query;
    const pagination = parsePaginationParams(req.query, { defaultLimit: 100, maxLimit: 200 });
    const data = await doctorService.searchPublicDoctors({
      area,
      specialization,
      name,
      ...pagination,
    });
    return res.json({
      success: true,
      ...data,
      count: data.doctors.length,
    });
  } catch (error) {
    return next(error);
  }
}

async function getPublicDoctor(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const {
      video_consultation_enabled,
      video_provider,
      video_has_turn,
      video_notice,
      doctor,
    } = await doctorService.getPublicDoctor(doctorId);
    return res.json({
      success: true,
      video_consultation_enabled,
      video_provider,
      video_has_turn,
      video_notice,
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function getPublicAvailability(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const availability = await doctorService.getPublicAvailability(doctorId);
    return res.json({ success: true, availability });
  } catch (error) {
    return next(error);
  }
}

async function getPublicBookedSlots(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({ success: false, message: "Invalid doctor ID." });
    }
    const data = await doctorService.getPublicBookedSlots({
      doctorId,
      date: req.query.date,
    });
    return res.json({
      success: true,
      date: data.date,
      booked_slots: data.booked_slots,
    });
  } catch (error) {
    return next(error);
  }
}

async function getAlternativeDoctors(req, res, next) {
  try {
    const doctorId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!doctorId) {
      return res.status(400).json({
        success: false,
        message: "Invalid doctor ID. Must be a positive integer.",
      });
    }
    const data = await doctorService.getAlternativeDoctors({
      doctorId,
      date: req.query.date,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function getOwnProfile(req, res, next) {
  try {
    const profile = await doctorService.getOwnProfile(req.user.id);
    return res.json({ success: true, profile });
  } catch (error) {
    return next(error);
  }
}

async function updateOwnProfile(req, res, next) {
  try {
    const { profile, token } = await doctorService.updateOwnProfile({
      userId: req.user.id,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Doctor profile updated successfully.",
      profile,
      token,
    });
  } catch (error) {
    return next(error);
  }
}

async function getOwnAvailability(req, res, next) {
  try {
    const [availability, settings] = await Promise.all([
      doctorService.getOwnAvailability(req.user.id),
      doctorService.getOwnAvailabilitySettings(req.user.id),
    ]);
    return res.json({ success: true, availability, settings });
  } catch (error) {
    return next(error);
  }
}

async function updateAvailabilitySettings(req, res, next) {
  try {
    const settings = await doctorService.updateOwnAvailabilitySettings({
      userId: req.user.id,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Availability settings updated successfully.",
      settings,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateOwnAvailability(req, res, next) {
  try {
    const availability = await doctorService.updateOwnAvailability({
      userId: req.user.id,
      availability: req.body?.availability,
    });
    return res.json({
      success: true,
      message: "Doctor availability saved successfully",
      availability,
    });
  } catch (error) {
    return next(error);
  }
}

async function getPaymentMethods(req, res, next) {
  try {
    const payment_methods = await doctorService.getOwnPaymentMethods(req.user.id);
    return res.json({ success: true, payment_methods });
  } catch (error) {
    return next(error);
  }
}

async function savePaymentMethod(req, res, next) {
  try {
    const payment_method = await doctorService.saveOwnPaymentMethod({
      userId: req.user.id,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Payment method saved successfully.",
      payment_method,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  listPublicDoctors,
  searchPublicDoctors,
  getPublicDoctor,
  getPublicAvailability,
  getPublicBookedSlots,
  getAlternativeDoctors,
  getOwnProfile,
  updateOwnProfile,
  getOwnAvailability,
  updateAvailabilitySettings,
  updateOwnAvailability,
  getPaymentMethods,
  savePaymentMethod,
};
