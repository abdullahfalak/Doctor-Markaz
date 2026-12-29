const server = require("../server");

const VERCEL_REWRITE_PATH = "/api/index";
const VERCEL_REWRITE_QUERY_PARAM = "__vercel_path";

/**
 * Restore the original request URL and query string when Vercel forwards
 * requests through the catch-all rewrite to `/api/index?__vercel_path=...`.
 * Attaching via `prependListener` ensures both Socket.IO and Express observe
 * the original path on both HTTP requests and WebSocket `upgrade` events.
 */
function restoreVercelRewrittenUrl(req) {
  if (!req || typeof req.url !== "string") {
    return req?.url;
  }

  let parsed;
  try {
    parsed = new URL(req.url, "http://localhost");
  } catch {
    return req.url;
  }

  if (
    (parsed.pathname !== VERCEL_REWRITE_PATH &&
      parsed.pathname !== `${VERCEL_REWRITE_PATH}/`) ||
    !parsed.searchParams.has(VERCEL_REWRITE_QUERY_PARAM)
  ) {
    return req.url;
  }

  const capturedValues = parsed.searchParams.getAll(VERCEL_REWRITE_QUERY_PARAM);
  const rawCaptured = capturedValues[0] || "";
  parsed.searchParams.delete(VERCEL_REWRITE_QUERY_PARAM);

  const normalizedPath = rawCaptured.startsWith("/") ? rawCaptured : `/${rawCaptured}`;
  const remainingQuery = parsed.searchParams.toString();
  req.url = remainingQuery ? `${normalizedPath}?${remainingQuery}` : normalizedPath;
  return req.url;
}

if (server && typeof server.prependListener === "function") {
  server.prependListener("request", (req) => {
    restoreVercelRewrittenUrl(req);
  });
  server.prependListener("upgrade", (req) => {
    restoreVercelRewrittenUrl(req);
  });
}

if (server && typeof server === "object") {
  server.restoreVercelRewrittenUrl = restoreVercelRewrittenUrl;
}

module.exports = server;
