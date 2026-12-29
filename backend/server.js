const http = require("http");
const { PORT, isVercelRuntime, validateProductionStartupConfig } = require("./config/env");
const db = require("./config/db");

validateProductionStartupConfig();

// Re-bind the singleton DB pool if a test harness reloaded server.js with a mocked `pg` module.
db.initPoolForServerReload();

const app = require("./app");
const { attachVideoSignaling } = require("./services/signalingService");

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10000;

/**
 * Build an idempotent graceful shutdown handler that stops new HTTP connections,
 * closes Socket.IO rooms, drains the PostgreSQL pool, and enforces a hard timeout
 * so the process cannot hang indefinitely.
 */
function createGracefulShutdown({
  httpServer,
  io = null,
  pool = null,
  appInstance = app,
  timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS,
  logger = console,
  onComplete = (code) => process.exit(code),
} = {}) {
  let shutdownPromise = null;

  return function handleShutdown(signal = "SIGTERM") {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    if (appInstance && appInstance.locals) {
      appInstance.locals.isShuttingDown = true;
    }

    logger.log(`[Shutdown] Received ${signal}. Closing HTTP, WebRTC signaling, and database pool...`);

    shutdownPromise = (async () => {
      let exitCode = 0;
      const forceTimer = setTimeout(() => {
        logger.error(`[Shutdown] Timed out after ${timeoutMs}ms; forcing shutdown.`);
        onComplete(1);
      }, timeoutMs);
      if (typeof forceTimer.unref === "function") {
        forceTimer.unref();
      }

      try {
        if (io && typeof io.disconnectSockets === "function") {
          io.disconnectSockets(true);
        }

        if (httpServer && httpServer.listening) {
          if (typeof httpServer.closeIdleConnections === "function") {
            httpServer.closeIdleConnections();
          }

          await new Promise((resolve) => {
            if (io && typeof io.close === "function") {
              io.close(() => resolve());
            } else if (typeof httpServer.close === "function") {
              httpServer.close(() => resolve());
            } else {
              resolve();
            }
          });
        } else if (io && typeof io.close === "function") {
          await new Promise((resolve) => io.close(() => resolve()));
        }

        if (pool && typeof pool.end === "function") {
          await pool.end();
        }
      } catch (err) {
        exitCode = 1;
        logger.error("[Shutdown] Error while draining resources:", err?.message || err);
      } finally {
        clearTimeout(forceTimer);
      }

      logger.log(`[Shutdown] Cleanup complete (exit code ${exitCode}).`);
      onComplete(exitCode);
      return exitCode;
    })();

    return shutdownPromise;
  };
}

if (app.locals) {
  app.locals.isShuttingDown = false;
}

if (process.env.DISABLE_SERVER_LISTEN !== "true" && isVercelRuntime()) {
  const httpServer = http.createServer(app);
  const io = attachVideoSignaling(httpServer, {
    isOriginAllowed: app.isOriginAllowed,
  });

  const shutdownHandler = createGracefulShutdown({
    httpServer,
    io,
    pool: db.getPool(),
    appInstance: app,
  });

  process.once("SIGTERM", () => shutdownHandler("SIGTERM"));
  process.once("SIGINT", () => shutdownHandler("SIGINT"));

  httpServer.app = app;
  httpServer.pool = db.getPool();
  httpServer.io = io;
  httpServer.attachVideoSignaling = attachVideoSignaling;
  httpServer.createGracefulShutdown = createGracefulShutdown;
  module.exports = httpServer;
} else if (process.env.DISABLE_SERVER_LISTEN !== "true") {
  const httpServer = http.createServer(app);
  const io = attachVideoSignaling(httpServer, {
    isOriginAllowed: app.isOriginAllowed,
  });

  httpServer.on("error", (err) => {
    console.error("Backend server failed to start:", err?.message || err);
    process.exit(1);
  });

  const shutdownHandler = createGracefulShutdown({
    httpServer,
    io,
    pool: db.getPool(),
    appInstance: app,
  });

  process.once("SIGTERM", () => shutdownHandler("SIGTERM"));
  process.once("SIGINT", () => shutdownHandler("SIGINT"));

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Doctor Markaz Backend + WebRTC Signaling running on port ${PORT}`);
  });

  app.app = app;
  app.pool = db.getPool();
  app.httpServer = httpServer;
  app.io = io;
  app.attachVideoSignaling = attachVideoSignaling;
  app.createGracefulShutdown = createGracefulShutdown;
  module.exports = app;
} else {
  // Export the Express application directly as a callable handler for tests while
  // preserving `{ app, pool }` destructuring for tests and internal scripts.
  app.app = app;
  app.pool = db.getPool();
  app.attachVideoSignaling = attachVideoSignaling;
  app.createGracefulShutdown = createGracefulShutdown;
  module.exports = app;
}
