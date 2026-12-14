const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * Maximum verification file upload size (4 MB) to stay safely under Vercel serverless body limits.
 */
const MAX_VERIFICATION_FILE_BYTES = 4 * 1024 * 1024;

const ALLOWED_DOCUMENT_TYPES = new Set([
  "pmdc_certificate",
  "medical_degree",
  "specialty_certificate",
  "cnic_front",
  "cnic_back",
  "clinic_license",
  "other",
]);

const EXT_TO_MIME = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const MIME_TO_CANONICAL_EXT = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const LOCAL_PRIVATE_VERIFICATION_DIR = path.join(
  __dirname,
  "..",
  "private_uploads",
  "verification"
);

/**
 * Inspect raw binary header bytes to detect genuine PDF, JPEG, PNG, or WEBP signatures.
 * Returns canonical MIME type or null if unrecognized.
 */
function detectMagicMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // %PDF- (25 50 44 46 2D)
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return "application/pdf";
  }

  // JPEG (FF D8 FF)
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG (89 50 4E 47 0D 0A 1A 0A)
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  // WEBP (RIFF....WEBP)
  if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
}

function sanitizeDisplayFilename(rawName, fallbackExt) {
  const base = path.basename(String(rawName || "document")).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.slice(0, 120) || `document${fallbackExt}`;
}

/**
 * Validate uploaded verification document: size, extension, client MIME, and magic bytes.
 */
function validateUploadedVerificationFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size <= 0) {
    return { ok: false, status: 400, message: "Please select a valid document file." };
  }

  if (file.size > MAX_VERIFICATION_FILE_BYTES) {
    return {
      ok: false,
      status: 400,
      message: "File exceeds the 4 MB maximum size limit.",
    };
  }

  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const expectedMimeFromExt = EXT_TO_MIME[ext];
  if (!expectedMimeFromExt) {
    return {
      ok: false,
      status: 400,
      message: "Only PDF, JPG, JPEG, PNG, and WEBP files are allowed.",
    };
  }

  const declaredMime = String(file.mimetype || "").toLowerCase();
  if (declaredMime !== expectedMimeFromExt) {
    return {
      ok: false,
      status: 400,
      message: "File MIME type does not match its file extension.",
    };
  }

  const detectedMime = detectMagicMime(file.buffer);
  if (!detectedMime || detectedMime !== expectedMimeFromExt) {
    return {
      ok: false,
      status: 400,
      message:
        "Uploaded file content failed security verification (invalid PDF/image signature).",
    };
  }

  return {
    ok: true,
    canonicalMime: detectedMime,
    canonicalExt: MIME_TO_CANONICAL_EXT[detectedMime] || ext,
    resourceType: detectedMime === "application/pdf" ? "raw" : "image",
    safeDisplayFilename: sanitizeDisplayFilename(
      file.originalname,
      MIME_TO_CANONICAL_EXT[detectedMime] || ext
    ),
  };
}

/**
 * Persist a verification document strictly in private storage.
 * Never falls back to public `/uploads` or public unsigned Cloudinary assets.
 */
async function storePrivateVerificationFile({
  file,
  validatedFile,
  doctorId,
  isProduction,
  hasCloudinary,
  cloudinary,
  localDir = LOCAL_PRIVATE_VERIFICATION_DIR,
}) {
  const randomToken = crypto.randomUUID();

  if (isProduction || process.env.FORCE_CLOUDINARY_PRIVATE === "true") {
    if (!hasCloudinary || !cloudinary) {
      const err = new Error(
        "Private document storage is temporarily unavailable because Cloudinary credentials are not configured."
      );
      err.statusCode = 503;
      throw err;
    }

    if (
      validatedFile.canonicalMime === "application/pdf" &&
      process.env.CLOUDINARY_ALLOW_PRIVATE_PDF !== "true"
    ) {
      const err = new Error(
        "Private PDF uploads are disabled in production until Cloudinary PDF delivery is verified for this account. Please upload JPG, PNG, or WEBP images instead."
      );
      err.statusCode = 503;
      throw err;
    }

    const publicId = `doc-${doctorId}-${randomToken}`;
    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: "doctor-markaz/private-verification",
          public_id: publicId,
          type: "authenticated",
          resource_type: validatedFile.resourceType,
          use_filename: false,
          unique_filename: false,
          overwrite: false,
        },
        (error, result) => {
          if (error) return reject(error);
          resolve(result);
        }
      );
      stream.end(file.buffer);
    });

    return {
      storage_provider: "cloudinary_auth",
      storage_key: uploadResult.public_id,
      resource_type: validatedFile.resourceType,
    };
  }

  // Local development: store strictly outside Express `/uploads` public directory.
  await fs.promises.mkdir(localDir, { recursive: true });
  const safeKey = `doc-${doctorId}-${randomToken}${validatedFile.canonicalExt}`;
  const fullPath = path.join(localDir, safeKey);
  await fs.promises.writeFile(fullPath, file.buffer, { flag: "wx", mode: 0o600 });

  return {
    storage_provider: "local_private",
    storage_key: safeKey,
    resource_type: validatedFile.resourceType,
  };
}

/**
 * Stream/read an authorized verification document for an owning doctor or admin.
 * Rejects any path traversal attempts and never exposes raw storage keys externally.
 */
async function readPrivateVerificationFileBuffer({
  doc,
  hasCloudinary,
  cloudinary,
  localDir = LOCAL_PRIVATE_VERIFICATION_DIR,
}) {
  if (!doc || typeof doc.storage_key !== "string" || !doc.storage_key) {
    const err = new Error("Verification file record is invalid.");
    err.statusCode = 404;
    throw err;
  }

  if (doc.storage_provider === "local_private") {
    if (
      doc.storage_key.includes("..") ||
      doc.storage_key.includes("/") ||
      doc.storage_key.includes("\\")
    ) {
      const err = new Error("Invalid file storage key.");
      err.statusCode = 400;
      throw err;
    }

    const resolvedDir = path.resolve(localDir);
    const resolvedFile = path.resolve(resolvedDir, doc.storage_key);
    if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
      const err = new Error("Invalid file storage path.");
      err.statusCode = 400;
      throw err;
    }

    try {
      return await fs.promises.readFile(resolvedFile);
    } catch {
      const err = new Error("Verification file not found on disk.");
      err.statusCode = 404;
      throw err;
    }
  }

  if (doc.storage_provider === "cloudinary_auth") {
    if (!hasCloudinary || !cloudinary) {
      const err = new Error("Private document storage is unavailable.");
      err.statusCode = 503;
      throw err;
    }

    const ext = MIME_TO_CANONICAL_EXT[doc.mime_type]?.replace(".", "") || "jpg";
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const signedUrl = cloudinary.utils.private_download_url(
      doc.storage_key,
      ext,
      {
        resource_type: doc.resource_type || "image",
        type: "authenticated",
        expires_at: expiresAt,
      }
    );

    const upstream = await fetch(signedUrl);
    if (!upstream.ok) {
      const err = new Error("Failed to fetch private verification file from storage.");
      err.statusCode = 502;
      throw err;
    }

    const arrayBuf = await upstream.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  const err = new Error("Unsupported document storage provider.");
  err.statusCode = 500;
  throw err;
}

module.exports = {
  MAX_VERIFICATION_FILE_BYTES,
  ALLOWED_DOCUMENT_TYPES,
  LOCAL_PRIVATE_VERIFICATION_DIR,
  detectMagicMime,
  validateUploadedVerificationFile,
  storePrivateVerificationFile,
  readPrivateVerificationFileBuffer,
};
