const http = require("http");
const { PORT, isVercelRuntime } = require("./config/env");
const db = require("./config/db");

// Re-bind the singleton DB pool if a test harness reloaded server.js with a mocked `pg` module.
db.initPoolForServerReload();

const app = require("./app");
const { attachVideoSignaling } = require("./services/signalingService");

if (process.env.DISABLE_SERVER_LISTEN !== "true" && !isVercelRuntime()) {
  const httpServer = http.createServer(app);
  attachVideoSignaling(httpServer, {
    isOriginAllowed: app.isOriginAllowed,
  });
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Doctor Markaz Backend + WebRTC Signaling running on port ${PORT}`);
  });
}

// Export the Express application directly as a callable handler for Vercel while
// preserving `{ app, pool }` destructuring for tests and internal scripts.
app.app = app;
app.pool = db.getPool();
app.attachVideoSignaling = attachVideoSignaling;
module.exports = app;
