const patientService = require("../services/patientService");

async function getProfile(req, res, next) {
  try {
    const profile = await patientService.getProfile(req.user.id);
    return res.json({
      success: true,
      profile,
    });
  } catch (error) {
    return next(error);
  }
}

async function updateProfile(req, res, next) {
  try {
    const { user, profile, token } = await patientService.updateProfile({
      userId: req.user.id,
      body: req.body,
    });
    return res.json({
      success: true,
      message: "Profile updated successfully.",
      user,
      profile,
      token,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getProfile,
  updateProfile,
};
