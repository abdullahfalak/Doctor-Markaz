const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { cloudinary, hasCloudinary, UPLOAD_DIR } = require("../config/cloudinary");
const { validateProfileImageUpload } = require("../utils/validationUtils");
const { AppError } = require("../utils/responseUtils");

async function persistProfileImage(file) {
  const validatedImage = validateProfileImageUpload(file);
  if (!validatedImage.ok) {
    throw new AppError(validatedImage.status, validatedImage.message);
  }

  if (hasCloudinary) {
    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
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

  // Development mode: persist verified image bytes only after magic-byte validation succeeds
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  const safeFilename = `${Date.now()}-${crypto.randomUUID()}${validatedImage.canonicalExt}`;
  const fullPath = path.join(UPLOAD_DIR, safeFilename);
  await fs.promises.writeFile(fullPath, file.buffer, { flag: "wx" });
  return `/uploads/${safeFilename}`;
}

module.exports = {
  persistProfileImage,
};
