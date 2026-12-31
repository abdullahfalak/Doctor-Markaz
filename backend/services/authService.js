const bcrypt = require("bcryptjs");
const defaultDb = require("../config/db");
const userModel = require("../models/userModel");
const patientModel = require("../models/patientModel");
const doctorModel = require("../models/doctorModel");
const specializationModel = require("../models/specializationModel");
const areaModel = require("../models/areaModel");
const verificationModel = require("../models/verificationModel");
const { createNotification, NOTIFICATION_TYPES } = require("./notificationService");
const {
  VERIFICATION_STATUSES,
  VERIFICATION_NOTIFICATION_TYPES,
  recordVerificationAuditLog,
  notifyVerificationEvent,
} = require("./verificationService");
const {
  validateRegistrationInput,
  validateLoginInput,
  validateDoctorRegistrationInput,
} = require("../utils/validationUtils");
const { signAuthToken } = require("../utils/jwtUtils");
const { AppError } = require("../utils/responseUtils");

async function registerPatient(body) {
  const validated = validateRegistrationInput(body || {});
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const existing = await userModel.findByPhoneOrEmailCandidates({
    phoneCandidates: validated.phoneCandidates,
    email: validated.email,
  });

  if (existing) {
    const emailConflict =
      validated.email &&
      existing.email &&
      String(existing.email).toLowerCase() === validated.email.toLowerCase();

    throw new AppError(
      409,
      emailConflict
        ? "An account with this email address already exists."
        : "An account with this phone number already exists."
    );
  }

  const hashedPassword = await bcrypt.hash(validated.password, 10);

  try {
    const user = await userModel.createUser({
      name: validated.name,
      email: validated.email,
      phone: validated.phone,
      hashedPassword,
      role: "patient",
    });

    await patientModel.createPatientProfile({ userId: user.id });

    const token = signAuthToken({
      ...user,
      password: hashedPassword,
    });
    return { token, user };
  } catch (error) {
    if (error && error.code === "23505") {
      const detail = String(error.constraint || error.detail || "").toLowerCase();
      throw new AppError(
        409,
        detail.includes("email")
          ? "An account with this email address already exists."
          : "An account with this phone number already exists."
      );
    }
    throw error;
  }
}

async function registerDoctor({ body, clientIp }) {
  const validated = validateDoctorRegistrationInput(body || {});
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const spec = await specializationModel.findById(validated.specialization_id, client);
    if (!spec) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Selected specialization does not exist.");
    }

    const area = await areaModel.findById(validated.area_id, client);
    if (!area) {
      await client.query("ROLLBACK");
      throw new AppError(400, "Selected service area does not exist.");
    }

    const dupUser = await userModel.findByPhoneOrEmailCandidates(
      { phoneCandidates: validated.phoneCandidates, email: validated.email },
      client
    );
    if (dupUser) {
      await client.query("ROLLBACK");
      const isEmailDup =
        validated.email &&
        dupUser.email &&
        String(dupUser.email).toLowerCase() === validated.email.toLowerCase();
      throw new AppError(
        409,
        isEmailDup
          ? "An account with this email address already exists."
          : "An account with this phone number already exists."
      );
    }

    const dupPmdc = await verificationModel.findDoctorByPmdcNumber(
      { pmdcNumber: validated.pmdc_number },
      client
    );
    if (dupPmdc) {
      await client.query("ROLLBACK");
      throw new AppError(409, "This PMDC registration number is already registered on Doctor Markaz.");
    }

    const hashedPassword = await bcrypt.hash(validated.password, 10);

    const user = await userModel.createUser(
      {
        name: validated.name,
        email: validated.email,
        phone: validated.phone,
        hashedPassword,
        role: "doctor",
      },
      client
    );

    const doctor = await verificationModel.createSelfRegisteredDoctor(
      {
        userId: user.id,
        specializationId: validated.specialization_id,
        areaId: validated.area_id,
        qualification: validated.qualification,
        experience: validated.experience,
        consultationFee: validated.consultation_fee,
        clinicName: validated.clinic_name,
        address: validated.address,
        bio: validated.bio,
        pmdcNumber: validated.pmdc_number,
        pmdcIssueDate: validated.pmdc_issue_date || null,
        pmdcExpiryDate: validated.pmdc_expiry_date || null,
      },
      client
    );

    await recordVerificationAuditLog(client, {
      doctorId: doctor.id,
      actorUserId: user.id,
      actorRole: "doctor",
      action: "submitted",
      previousStatus: null,
      newStatus: VERIFICATION_STATUSES.PENDING,
      reason: "Self-registered doctor account created pending PMDC verification.",
      metadata: {
        pmdc_number: doctor.pmdc_number,
        pmdc_expiry_date: doctor.pmdc_expiry_date,
      },
      ipAddress: clientIp,
    });

    await client.query("COMMIT");

    const token = signAuthToken({
      ...user,
      password: hashedPassword,
    });

    try {
      await notifyVerificationEvent(defaultDb, {
        userId: user.id,
        type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
        title: "Doctor Registration Submitted — Upload PMDC Certificate",
        message:
          "Your account is pending PMDC verification. Please upload your PMDC registration certificate and supporting documents so an administrator can verify your profile.",
        dedupKey: `doc_reg_submitted:doctor:${doctor.id}`,
      });

      const adminIds = await userModel.findAdminIds(defaultDb);
      for (const adminId of adminIds) {
        await notifyVerificationEvent(defaultDb, {
          userId: adminId,
          type: VERIFICATION_NOTIFICATION_TYPES.SUBMITTED,
          title: `New Doctor Pending Verification: Dr. ${user.name}`,
          message: `Dr. ${user.name} (PMDC: ${doctor.pmdc_number}) registered and awaits credential review.`,
          dedupKey: `doc_reg_submitted:admin:${adminId}:doc:${doctor.id}`,
        });
      }
    } catch (notifErr) {
      console.error("Doctor register notification warning:", notifErr.message);
    }

    return { token, user, doctor };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error && error.code === "23505") {
      const detail = String(error.constraint || error.detail || "").toLowerCase();
      throw new AppError(
        409,
        detail.includes("pmdc")
          ? "This PMDC registration number is already registered on Doctor Markaz."
          : detail.includes("email")
          ? "An account with this email address already exists."
          : "An account with this phone number already exists."
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

async function loginUser(body) {
  const validated = validateLoginInput(body || {});
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const rows = await userModel.findForLogin(validated.lookupCandidates);
  if (rows.length === 0) {
    throw new AppError(401, "Invalid phone or password");
  }

  // Prefer exact raw match first to preserve compatibility with any legacy stored phone format.
  const user =
    rows.find((row) => row.phone === validated.rawPhone) ||
    rows.find((row) => row.phone === validated.compactPhone) ||
    rows[0];

  const passwordMatch = await bcrypt.compare(validated.password, user.password);
  if (!passwordMatch) {
    throw new AppError(401, "Invalid phone or password");
  }

  if (user.role === "doctor") {
    const docStatus = await doctorModel.findVerificationStatusByUserId(user.id);
    if (docStatus && docStatus.verification_status === VERIFICATION_STATUSES.SUSPENDED) {
      throw new AppError(
        403,
        "Your doctor account has been suspended. Please contact an administrator."
      );
    }
  } else if (["pharmacy", "laboratory", "rider"].includes(user.role)) {
    const tableByRole = {
      pharmacy: "public.pharmacies",
      laboratory: "public.laboratories",
      rider: "public.delivery_riders",
    };
    const partnerRes = await defaultDb.query(
      `SELECT verification_status FROM ${tableByRole[user.role]} WHERE user_id = $1 LIMIT 1`,
      [user.id]
    );
    if (partnerRes.rows[0]?.verification_status === VERIFICATION_STATUSES.SUSPENDED) {
      throw new AppError(
        403,
        `Your ${user.role} account has been suspended. Please contact an administrator.`
      );
    }
  }

  const token = signAuthToken(user);
  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
    },
  };
}

async function changePassword({ userId, expectedRole, notFoundMessage, currentPassword, newPassword }) {
  if (typeof currentPassword !== "string" || currentPassword.length === 0) {
    throw new AppError(400, "Current password is required.");
  }

  if (typeof newPassword !== "string" || newPassword.length < 6 || newPassword.length > 128) {
    throw new AppError(400, "New password must be between 6 and 128 characters.");
  }

  if (newPassword === currentPassword) {
    throw new AppError(400, "New password must be different from your current password.");
  }

  const user = await userModel.findCredentialsByIdAndRole(userId, expectedRole);
  if (!user) {
    throw new AppError(404, notFoundMessage);
  }

  const passwordMatch = await bcrypt.compare(currentPassword, user.password);
  if (!passwordMatch) {
    throw new AppError(400, "Current password is incorrect.");
  }

  const hashedPassword = await bcrypt.hash(newPassword, 10);
  await userModel.updatePasswordByIdAndRole(userId, expectedRole, hashedPassword);
}

async function adminResetUserPassword({ targetUserId, newPassword }) {
  if (
    typeof newPassword !== "string" ||
    newPassword.length < 8 ||
    newPassword.length > 128 ||
    newPassword.trim().length === 0
  ) {
    throw new AppError(
      400,
      "Temporary password must be between 8 and 128 non-empty characters."
    );
  }

  const client = await defaultDb.connect();
  let updatedUser = null;
  try {
    await client.query("BEGIN");

    const target = await userModel.findByIdForAdminReset(targetUserId, client);
    if (!target) {
      await client.query("ROLLBACK");
      throw new AppError(404, "User account not found.");
    }

    if (target.role !== "patient" && target.role !== "doctor") {
      await client.query("ROLLBACK");
      throw new AppError(
        403,
        "Only patient and doctor account passwords can be reset via pilot support."
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    updatedUser = await userModel.resetPasswordByAdmin(
      targetUserId,
      hashedPassword,
      client
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  try {
    await createNotification(defaultDb, {
      userId: updatedUser.id,
      type: NOTIFICATION_TYPES.GENERAL,
      title: "Password Reset by Administrator",
      message:
        "Your account password was updated by a Doctor Markaz administrator and all previous sessions were signed out. If you did not request this change, contact support immediately.",
    });
  } catch (notifErr) {
    if (!notifErr || notifErr.code !== "42P01") {
      console.error("Admin password reset notification warning:", notifErr.message);
    }
  }

  return updatedUser;
}

module.exports = {
  registerPatient,
  registerDoctor,
  loginUser,
  changePassword,
  adminResetUserPassword,
};
