const defaultDb = require("../config/db");
const familyMemberModel = require("../models/familyMemberModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const { AppError } = require("../utils/responseUtils");
const { requirePatientIdByUserId } = require("../utils/clinicalHelpers");

async function listMembers({ userId, includeInactive = false, limit = 50, offset = 0 }) {
  const patientId = await requirePatientIdByUserId(userId);
  return familyMemberModel.listByPatientId(patientId, {
    includeInactive,
    limit,
    offset,
  });
}

async function createMember({ userId, data, clientIp }) {
  return medicalRecordModel.withTransaction(defaultDb, async (client) => {
    const patientId = await requirePatientIdByUserId(userId, client);
    const created = await familyMemberModel.createMember(
      {
        patientId,
        ...data,
      },
      client
    );

    await medicalRecordModel.insertAuditLog(
      {
        actorUserId: userId,
        actorRole: "patient",
        patientId,
        familyMemberId: created.id,
        resourceType: "family_member",
        resourceId: created.id,
        action: "created",
        ipAddress: clientIp,
      },
      client
    );

    return created;
  });
}

async function updateMember({ userId, memberId, data, clientIp }) {
  return medicalRecordModel.withTransaction(defaultDb, async (client) => {
    const patientId = await requirePatientIdByUserId(userId, client);
    const existing = await familyMemberModel.findOwnedById(
      { memberId, patientId, activeOnly: false },
      client
    );
    if (!existing) {
      throw new AppError(404, "Family member profile not found.");
    }
    if (!existing.is_active) {
      throw new AppError(400, "Inactive family member profiles cannot be modified.");
    }

    const updated = await familyMemberModel.updateOwnedMember(
      {
        memberId,
        patientId,
        fullName: data.fullName !== undefined ? data.fullName : existing.full_name,
        relationship:
          data.relationship !== undefined ? data.relationship : existing.relationship,
        dateOfBirth:
          data.dateOfBirth !== undefined ? data.dateOfBirth : existing.date_of_birth,
        gender: data.gender !== undefined ? data.gender : existing.gender,
        bloodGroup: data.bloodGroup !== undefined ? data.bloodGroup : existing.blood_group,
        phone: data.phone !== undefined ? data.phone : existing.phone,
        allergiesSummary:
          data.allergiesSummary !== undefined
            ? data.allergiesSummary
            : existing.allergies_summary,
        chronicConditionsSummary:
          data.chronicConditionsSummary !== undefined
            ? data.chronicConditionsSummary
            : existing.chronic_conditions_summary,
        canViewRecords:
          data.canViewRecords !== undefined
            ? data.canViewRecords
            : existing.can_view_records,
        canBookAppointments:
          data.canBookAppointments !== undefined
            ? data.canBookAppointments
            : existing.can_book_appointments,
        consentConfirmed:
          data.consentConfirmed !== undefined
            ? data.consentConfirmed
            : existing.consent_confirmed,
      },
      client
    );

    if (!updated) {
      throw new AppError(404, "Family member profile not found.");
    }

    await medicalRecordModel.insertAuditLog(
      {
        actorUserId: userId,
        actorRole: "patient",
        patientId,
        familyMemberId: updated.id,
        resourceType: "family_member",
        resourceId: updated.id,
        action: "updated",
        ipAddress: clientIp,
      },
      client
    );

    return updated;
  });
}

async function deactivateMember({ userId, memberId, clientIp }) {
  return medicalRecordModel.withTransaction(defaultDb, async (client) => {
    const patientId = await requirePatientIdByUserId(userId, client);
    const existing = await familyMemberModel.findOwnedById(
      { memberId, patientId, activeOnly: false },
      client
    );
    if (!existing) {
      throw new AppError(404, "Family member profile not found.");
    }
    if (!existing.is_active) {
      return { member: existing, alreadyInactive: true };
    }

    const deactivated = await familyMemberModel.deactivateOwnedMember(
      { memberId, patientId },
      client
    );
    if (!deactivated) {
      throw new AppError(404, "Family member profile not found.");
    }

    await medicalRecordModel.insertAuditLog(
      {
        actorUserId: userId,
        actorRole: "patient",
        patientId,
        familyMemberId: deactivated.id,
        resourceType: "family_member",
        resourceId: deactivated.id,
        action: "deleted",
        ipAddress: clientIp,
      },
      client
    );

    return { member: deactivated, alreadyInactive: false };
  });
}

module.exports = {
  listMembers,
  createMember,
  updateMember,
  deactivateMember,
};
