const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { AppError } = require("../utils/responseUtils");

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

const LOCAL_PRIVATE_MEDICAL_DIR = path.join(
  __dirname,
  "..",
  "private_uploads",
  "medical_records"
);

const ALLOWED_PRIVATE_FOLDERS = Object.freeze({
  verification: "doctor-markaz/private-verification",
  medical_record: "doctor-markaz/private-medical-records",
});

const SAFE_PRIVATE_RESPONSE_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/**
 * Normalize and send a private document buffer with response-boundary filename
 * sanitization and `Content-Security-Policy: sandbox` so inline PDFs or images
 * cannot execute scripts under the API origin.
 */
function sendPrivateFileResponse(
  res,
  { buffer, mimeType, originalFilename, defaultFilename = "document" }
) {
  const normalizedMime = String(mimeType || "").trim().toLowerCase();
  const safeMime = SAFE_PRIVATE_RESPONSE_MIMES.has(normalizedMime)
    ? normalizedMime
    : "application/octet-stream";

  const leaf = String(originalFilename || defaultFilename).split(/[\\/]/).pop() || defaultFilename;
  const cleanedRaw = leaf
    .replace(/[\x00-\x1f\x7f"\\;]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  const asciiFallback =
    cleanedRaw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 120) ||
    defaultFilename;
  const encodedUtf8 = encodeURIComponent(cleanedRaw.slice(0, 120) || asciiFallback);

  res.setHeader("Content-Type", safeMime);
  res.setHeader("Content-Security-Policy", "sandbox");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`
  );
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(buffer);
}

const PRIVATE_BUCKET_DIRS = Object.freeze({
  verification: LOCAL_PRIVATE_VERIFICATION_DIR,
  medical_record: LOCAL_PRIVATE_MEDICAL_DIR,
});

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
  const leaf = String(rawName || "document").split(/[\\/]/).pop() || "document";
  const base = path
    .basename(leaf)
    .replace(/^\.+/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.slice(0, 120) || `document${fallbackExt}`;
}

/**
 * Validate uploaded private document: size, extension, client MIME, and magic bytes.
 * Supports configurable error status codes so verification endpoints keep 400
 * while medical-record uploads can return 413/415.
 */
function validateUploadedVerificationFile(
  file,
  { oversizedStatus = 400, unsupportedMediaStatus = 400 } = {}
) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.size <= 0) {
    return { ok: false, status: 400, message: "Please select a valid document file." };
  }

  if (file.size > MAX_VERIFICATION_FILE_BYTES) {
    return {
      ok: false,
      status: oversizedStatus,
      message: "File exceeds the 4 MB maximum size limit.",
    };
  }

  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const expectedMimeFromExt = EXT_TO_MIME[ext];
  if (!expectedMimeFromExt) {
    return {
      ok: false,
      status: unsupportedMediaStatus,
      message: "Only PDF, JPG, JPEG, PNG, and WEBP files are allowed.",
    };
  }

  const declaredMime = String(file.mimetype || "").toLowerCase();
  if (declaredMime !== expectedMimeFromExt) {
    return {
      ok: false,
      status: unsupportedMediaStatus,
      message: "File MIME type does not match its file extension.",
    };
  }

  const detectedMime = detectMagicMime(file.buffer);
  if (!detectedMime || detectedMime !== expectedMimeFromExt) {
    return {
      ok: false,
      status: unsupportedMediaStatus,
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
 * Persist a private document strictly inside an allowlisted private storage bucket.
 * Never falls back to public `/uploads` or public unsigned Cloudinary assets.
 */
async function storePrivateDocumentFile({
  file,
  validatedFile,
  ownerId,
  bucket = "verification",
  filePrefix,
  isProduction,
  hasCloudinary,
  cloudinary,
  localDir,
}) {
  const cloudinaryFolder = ALLOWED_PRIVATE_FOLDERS[bucket];
  const resolvedLocalDir = localDir || PRIVATE_BUCKET_DIRS[bucket];
  if (!cloudinaryFolder || !resolvedLocalDir) {
    const err = new Error("Unsupported private storage bucket.");
    err.statusCode = 500;
    throw err;
  }

  const parsedOwnerId = Number(ownerId);
  if (!Number.isInteger(parsedOwnerId) || parsedOwnerId <= 0) {
    const err = new Error("Invalid private document owner identifier.");
    err.statusCode = 400;
    throw err;
  }

  const resolvedPrefix =
    filePrefix || (bucket === "medical_record" ? "rec" : "doc");
  const randomToken = crypto.randomUUID();
  const objectBaseName = `${resolvedPrefix}-${parsedOwnerId}-${randomToken}`;

  if (isProduction || process.env.FORCE_CLOUDINARY_PRIVATE === "true") {
    if (!hasCloudinary || !cloudinary) {
      throw new AppError(
        503,
        "Private document storage is temporarily unavailable because Cloudinary credentials are not configured."
      );
    }

    if (
      validatedFile.canonicalMime === "application/pdf" &&
      process.env.CLOUDINARY_ALLOW_PRIVATE_PDF !== "true"
    ) {
      throw new AppError(
        503,
        "Private PDF uploads are disabled in production until Cloudinary PDF delivery is verified for this account. Please upload JPG, PNG, or WEBP images instead."
      );
    }

    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: cloudinaryFolder,
          public_id: objectBaseName,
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
  await fs.promises.mkdir(resolvedLocalDir, { recursive: true });
  const safeKey = `${objectBaseName}${validatedFile.canonicalExt}`;
  const fullPath = path.join(resolvedLocalDir, safeKey);
  await fs.promises.writeFile(fullPath, file.buffer, { flag: "wx", mode: 0o600 });

  return {
    storage_provider: "local_private",
    storage_key: safeKey,
    resource_type: validatedFile.resourceType,
  };
}

/**
 * Persist a doctor verification document strictly in private verification storage.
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
  return storePrivateDocumentFile({
    file,
    validatedFile,
    ownerId: doctorId,
    bucket: "verification",
    filePrefix: "doc",
    isProduction,
    hasCloudinary,
    cloudinary,
    localDir,
  });
}

function resolveValidatedLocalFilePath(storageKey, localDir) {
  if (
    typeof storageKey !== "string" ||
    !storageKey ||
    storageKey.includes("..") ||
    storageKey.includes("/") ||
    storageKey.includes("\\")
  ) {
    const err = new Error("Invalid file storage key.");
    err.statusCode = 400;
    throw err;
  }

  const resolvedDir = path.resolve(localDir);
  const resolvedFile = path.resolve(resolvedDir, storageKey);
  if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
    const err = new Error("Invalid file storage path.");
    err.statusCode = 400;
    throw err;
  }
  return resolvedFile;
}

/**
 * Best-effort cleanup of a newly uploaded private file if the surrounding transaction fails.
 */
async function deleteStoredPrivateFile({
  doc,
  hasCloudinary,
  cloudinary,
  bucket = "verification",
  localDir,
}) {
  if (!doc || !doc.storage_key) return;
  const resolvedLocalDir = localDir || PRIVATE_BUCKET_DIRS[bucket] || LOCAL_PRIVATE_VERIFICATION_DIR;

  if (doc.storage_provider === "local_private") {
    try {
      const target = resolveValidatedLocalFilePath(doc.storage_key, resolvedLocalDir);
      await fs.promises.unlink(target);
    } catch {
      // Ignore missing files or invalid keys during rollback cleanup
    }
    return;
  }

  if (doc.storage_provider === "cloudinary_auth" && hasCloudinary && cloudinary?.uploader?.destroy) {
    try {
      await cloudinary.uploader.destroy(doc.storage_key, {
        resource_type: doc.resource_type || "image",
        type: "authenticated",
        invalidate: true,
      });
    } catch {
      // Best-effort orphan cleanup
    }
  }
}

/**
 * Stream/read an authorized private document for an owning/authorized actor.
 * Rejects any path traversal attempts and never exposes raw storage keys externally.
 */
async function readPrivateVerificationFileBuffer({
  doc,
  hasCloudinary,
  cloudinary,
  bucket = "verification",
  localDir,
}) {
  if (!doc || typeof doc.storage_key !== "string" || !doc.storage_key) {
    const err = new Error("Document file record is invalid.");
    err.statusCode = 404;
    throw err;
  }

  const resolvedBaseDir =
    localDir || PRIVATE_BUCKET_DIRS[bucket] || LOCAL_PRIVATE_VERIFICATION_DIR;

  if (doc.storage_provider === "local_private") {
    const resolvedFile = resolveValidatedLocalFilePath(doc.storage_key, resolvedBaseDir);

    try {
      return await fs.promises.readFile(resolvedFile);
    } catch {
      const err = new Error("Document file not found on disk.");
      err.statusCode = 404;
      throw err;
    }
  }

  if (doc.storage_provider === "cloudinary_auth") {
    if (!hasCloudinary || !cloudinary) {
      throw new AppError(503, "Private document storage is unavailable.");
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
      throw new AppError(502, "Failed to fetch private document from storage.");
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
  ALLOWED_PRIVATE_FOLDERS,
  LOCAL_PRIVATE_VERIFICATION_DIR,
  LOCAL_PRIVATE_MEDICAL_DIR,
  detectMagicMime,
  validateUploadedVerificationFile,
  validateUploadedPrivateDocumentFile: validateUploadedVerificationFile,
  storePrivateDocumentFile,
  storePrivateVerificationFile,
  deleteStoredPrivateFile,
  readPrivateVerificationFileBuffer,
  readPrivateDocumentFileBuffer: readPrivateVerificationFileBuffer,
  sendPrivateFileResponse,
};
