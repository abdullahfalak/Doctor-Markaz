const notificationService = require("../services/notificationService");
const { MAX_PG_INT4, parsePositiveId } = require("../middleware/validationMiddleware");

async function getNotifications(req, res, next) {
  try {
    const unreadOnly = req.query.unread_only === "true";
    const parsedLimit = Number(req.query.limit);
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 50;
    const rawOffset = req.query.offset;
    let offset = 0;
    if (rawOffset !== undefined) {
      const parsedOffset = Number(rawOffset);
      if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
        return res.status(400).json({ success: false, message: "Invalid notification offset." });
      }
      offset = Math.min(parsedOffset, 10000);
    }

    const data = await notificationService.getUserNotifications({
      userId: req.user.id,
      role: req.user.role,
      unreadOnly,
      limit,
      offset,
    });

    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function markAllRead(req, res, next) {
  try {
    const data = await notificationService.markAllUserNotificationsRead({
      userId: req.user.id,
      role: req.user.role,
    });
    return res.json({
      success: true,
      ...data,
    });
  } catch (error) {
    return next(error);
  }
}

async function markOneRead(req, res, next) {
  try {
    const notificationId = parsePositiveId(req.params.id, { max: MAX_PG_INT4 });
    if (!notificationId) {
      return res.status(400).json({ success: false, message: "Invalid notification ID." });
    }

    const result = await notificationService.markOneUserNotificationRead({
      notificationId,
      userId: req.user.id,
      role: req.user.role,
    });
    if (!result) {
      return res.status(404).json({
        success: false,
        message: "Notification not found or access denied.",
      });
    }

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getNotifications,
  markAllRead,
  markOneRead,
};
