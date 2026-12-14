const path = require("path");
const fs = require("fs");
const cloudinary = require("cloudinary").v2;
const { isProduction } = require("./env");

const hasCloudinary = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

// In production, log informational message if Cloudinary is not configured
if (isProduction && !hasCloudinary) {
  console.log(
    "INFO: Cloudinary credentials not configured. Image uploads are disabled in this production deployment."
  );
}

if (hasCloudinary) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

// In production, do not create or write to the local uploads directory
const UPLOAD_DIR = path.join(__dirname, "..", "uploads");
if (!isProduction) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

module.exports = {
  cloudinary,
  hasCloudinary,
  UPLOAD_DIR,
};
