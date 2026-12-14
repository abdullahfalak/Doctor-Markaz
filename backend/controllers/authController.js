const authService = require("../services/authService");

function getClientIp(req) {
  return req.ip || req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() || null;
}

async function registerPatient(req, res, next) {
  try {
    const { token, user } = await authService.registerPatient(req.body);
    return res.status(201).json({
      success: true,
      message: "Registration successful",
      token,
      user,
    });
  } catch (error) {
    return next(error);
  }
}

async function registerDoctor(req, res, next) {
  try {
    const { token, user, doctor } = await authService.registerDoctor({
      body: req.body,
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message:
        "Doctor account created! Please upload your PMDC certificate in Verification & Documents for admin approval before appearing in public search.",
      token,
      user,
      doctor,
    });
  } catch (error) {
    return next(error);
  }
}

async function login(req, res, next) {
  try {
    const { token, user } = await authService.loginUser(req.body);
    return res.json({
      success: true,
      message: "Login successful",
      token,
      user,
    });
  } catch (error) {
    return next(error);
  }
}

async function changePatientPassword(req, res, next) {
  try {
    const { current_password, new_password } = req.body || {};
    await authService.changePassword({
      userId: req.user.id,
      expectedRole: "patient",
      notFoundMessage: "Patient account not found.",
      currentPassword: current_password,
      newPassword: new_password,
    });
    return res.json({
      success: true,
      message: "Password updated successfully. Please sign in again.",
      session_revoked: true,
    });
  } catch (error) {
    return next(error);
  }
}

async function changeDoctorPassword(req, res, next) {
  try {
    const { current_password, new_password } = req.body || {};
    await authService.changePassword({
      userId: req.user.id,
      expectedRole: "doctor",
      notFoundMessage: "Doctor account not found.",
      currentPassword: current_password,
      newPassword: new_password,
    });
    return res.json({
      success: true,
      message: "Password updated successfully. Please sign in again.",
      session_revoked: true,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  registerPatient,
  registerDoctor,
  login,
  changePatientPassword,
  changeDoctorPassword,
};
