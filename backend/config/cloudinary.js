const path = require("path");
const fs = require("fs");
const cloudinary = require("cloudinary").v2;
const { isDeployedEnvironment } = require("./env");

const hasCloudinary = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
  process.env.CLOUDINARY_API_KEY &&
  process.env.CLOUDINARY_API_SECRET
);

const isDeployed = isDeployedEnvironment();

// In deployed environments, log informational message if Cloudinary is not configured
if (isDeployed && !hasCloudinary) {
  console.log(
    "INFO: Cloudinary credentials not configured. Image uploads are disabled in this deployment."
  );
}

if (hasCloudinary) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
}

// In deployed environments, do not create or write to the local uploads directory
const UPLOAD_DIR = path.join(__dirname, "..", "uploads");
if (!isDeployed) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

module.exports = {
  cloudinary,
  hasCloudinary,
  UPLOAD_DIR,
};
