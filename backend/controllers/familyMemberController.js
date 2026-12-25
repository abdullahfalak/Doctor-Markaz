const familyMemberService = require("../services/familyMemberService");
const { parsePositiveId } = require("../middleware/validationMiddleware");
const { validateFamilyMemberInput } = require("../utils/validationUtils");
const { getClientIp, parsePaginationParams } = require("../utils/clinicalHelpers");

async function listMembers(req, res, next) {
  try {
    const includeInactive = String(req.query.include_inactive || "").toLowerCase() === "true";
    const { limit, offset } = parsePaginationParams(req.query, {
      defaultLimit: 50,
      maxLimit: 100,
    });
    const result = await familyMemberService.listMembers({
      userId: req.user.id,
      includeInactive,
      limit,
      offset,
    });
    return res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

async function createMember(req, res, next) {
  try {
    const validated = validateFamilyMemberInput(req.body || {}, { isUpdate: false });
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    const member = await familyMemberService.createMember({
      userId: req.user.id,
      data: validated.data,
      clientIp: getClientIp(req),
    });
    return res.status(201).json({
      success: true,
      message: "Family member profile added successfully.",
      member,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateMember(req, res, next) {
  try {
    const memberId = parsePositiveId(req.params.id);
    if (!memberId) {
      return res.status(400).json({
        success: false,
        message: "Invalid family member ID.",
      });
    }

    const validated = validateFamilyMemberInput(req.body || {}, { isUpdate: true });
    if (!validated.ok) {
      return res.status(400).json({
        success: false,
        message: validated.message,
      });
    }

    const member = await familyMemberService.updateMember({
      userId: req.user.id,
      memberId,
      data: validated.data,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: "Family member profile updated successfully.",
      member,
    });
  } catch (err) {
    return next(err);
  }
}

async function deactivateMember(req, res, next) {
  try {
    const memberId = parsePositiveId(req.params.id);
    if (!memberId) {
      return res.status(400).json({
        success: false,
        message: "Invalid family member ID.",
      });
    }

    const result = await familyMemberService.deactivateMember({
      userId: req.user.id,
      memberId,
      clientIp: getClientIp(req),
    });
    return res.json({
      success: true,
      message: result.alreadyInactive
        ? "Family member profile is already inactive."
        : "Family member profile deactivated successfully.",
      member: result.member,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listMembers,
  createMember,
  updateMember,
  deactivateMember,
};
