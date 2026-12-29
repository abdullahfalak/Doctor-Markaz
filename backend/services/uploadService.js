const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { isDeployedEnvironment } = require("../config/env");
const { cloudinary, hasCloudinary, UPLOAD_DIR } = require("../config/cloudinary");
const { validateProfileImageUpload } = require("../utils/validationUtils");
const { AppError } = require("../utils/responseUtils");

async function persistProfileImage(
  file,
  {
    isDeployed = isDeployedEnvironment(),
    hasCloudinary: useCloudinary = hasCloudinary,
    cloudinary: cloudinaryClient = cloudinary,
    uploadDir = UPLOAD_DIR,
  } = {}
) {
  const validatedImage = validateProfileImageUpload(file);
  if (!validatedImage.ok) {
    throw new AppError(validatedImage.status, validatedImage.message);
  }

  if (useCloudinary) {
    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinaryClient.uploader.upload_stream(
        {
          folder: "doctor-markaz/doctors",
          resource_type: "image",
          transformation: [
            { width: 500, height: 500, crop: "limit", quality: "auto", fetch_format: "auto" },
          ],
        },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
      stream.end(file.buffer);
    });

    return uploadResult.secure_url;
  }

  if (isDeployed || process.env.FORCE_CLOUDINARY_PRIVATE === "true") {
    throw new AppError(
      503,
      "Image uploads are temporarily unavailable because Cloudinary credentials are not configured."
    );
  }

  // Development mode: persist verified image bytes only after magic-byte validation succeeds
  await fs.promises.mkdir(uploadDir, { recursive: true });
  const safeFilename = `${Date.now()}-${crypto.randomUUID()}${validatedImage.canonicalExt}`;
  const fullPath = path.join(uploadDir, safeFilename);
  await fs.promises.writeFile(fullPath, file.buffer, { flag: "wx" });
  return `/uploads/${safeFilename}`;
}

module.exports = {
  persistProfileImage,
};
