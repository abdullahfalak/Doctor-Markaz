const uploadService = require("../services/uploadService");

async function uploadProfileImage(req, res, next) {
  try {
    const imageUrl = await uploadService.persistProfileImage(req.file);
    return res.json({
      success: true,
      message: "Image uploaded successfully.",
      imageUrl,
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  uploadProfileImage,
};
