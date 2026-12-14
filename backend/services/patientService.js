const defaultDb = require("../config/db");
const userModel = require("../models/userModel");
const patientModel = require("../models/patientModel");
const { validatePatientProfileInput } = require("../utils/validationUtils");
const { signAuthToken } = require("../utils/jwtUtils");
const { AppError } = require("../utils/responseUtils");

async function getProfile(userId) {
  const profile = await patientModel.getFullProfileByUserId(userId);
  if (!profile) {
    throw new AppError(404, "Patient profile not found.");
  }
  return profile;
}

async function updateProfile({ userId, body }) {
  const validated = validatePatientProfileInput(body || {});
  if (!validated.ok) {
    throw new AppError(400, validated.message);
  }

  const client = await defaultDb.connect();
  try {
    await client.query("BEGIN");

    const lockedUser = await userModel.lockByIdAndRole(userId, "patient", client);
    if (!lockedUser) {
      await client.query("ROLLBACK");
      throw new AppError(404, "Patient profile not found.");
    }

    const conflict = await userModel.findConflictExcludingUser(
      {
        userId,
        phoneCandidates: validated.phoneCandidates,
        email: validated.email,
      },
      client
    );
    if (conflict) {
      await client.query("ROLLBACK");
      throw new AppError(
        409,
        conflict.field === "email"
          ? "This email address is already registered to another account."
          : "This phone number is already registered to another account."
      );
    }

    const updatedUser = await userModel.updateIdentityById(
      {
        userId,
        name: validated.name,
        email: validated.email,
        phone: validated.phone,
        role: "patient",
      },
      client
    );

    const existingPatient = await patientModel.lockPatientFieldsByUserId(userId, client);
    const nextDateOfBirth = validated.hasDateOfBirth
      ? validated.date_of_birth
      : existingPatient
      ? existingPatient.date_of_birth
      : null;
    const nextGender = validated.hasGender
      ? validated.gender
      : existingPatient
      ? existingPatient.gender
      : null;
    const nextAddress = validated.hasAddress
      ? validated.address
      : existingPatient
      ? existingPatient.address
      : null;

    let updatedPatientFields;
    if (existingPatient) {
      updatedPatientFields = await patientModel.updatePatientFieldsByUserId(
        {
          userId,
          dateOfBirth: nextDateOfBirth,
          gender: nextGender,
          address: nextAddress,
        },
        client
      );
    } else {
      updatedPatientFields = await patientModel.createPatientProfile(
        {
          userId,
          dateOfBirth: nextDateOfBirth,
          gender: nextGender,
          address: nextAddress,
        },
        client
      );
    }

    await client.query("COMMIT");

    const token = signAuthToken({
      ...updatedUser,
      password: lockedUser.password,
    });
    return {
      user: updatedUser,
      profile: {
        ...updatedUser,
        ...(updatedPatientFields || {
          date_of_birth: null,
          gender: null,
          address: null,
        }),
      },
      token,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error && error.code === "23505") {
      const detail = String(error.constraint || error.detail || "").toLowerCase();
      throw new AppError(
        409,
        detail.includes("email")
          ? "This email address is already registered to another account."
          : "This phone number is already registered to another account."
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  getProfile,
  updateProfile,
};
