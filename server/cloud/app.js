const express = require("express");
const { createPublicKey } = require("node:crypto");
const { createApp } = require("../app");
const { createDeviceRouters } = require("./devices");
const cookieParser = require("cookie-parser");
const { createRequireAuthenticatedUser } = require("../middleware/requireAuthenticatedUser");
const { issueTicket } = require("../lib/localExecutionTicket");
const { createDesktopCompose, createDesktopLauncher } = require("./desktopSetup");

const UNAVAILABLE = {
  success: false, code: "EXECUTION_NOT_CONFIGURED",
  message: "PC execution is not connected in this staging release. No command was queued.",
  fieldErrors: [],
};

function createCloudApp({ db, configuration, frontendRoot, mail, deviceStore, commandStore, observationStore } = {}) {
  if (!configuration?.origin) throw new Error("Cloud configuration is required.");
  const app = express();
  app.disable("x-powered-by");
  // Public verification material only; local services never need staging credentials.
  app.get("/api/local-execution/public-key", (req, res) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    try {
      const privateKey = Buffer.from(process.env.DOCKVISION_LOCAL_SIGNING_KEY || "", "base64").toString();
      return res.json({ publicKey: createPublicKey(privateKey).export({ type: "spki", format: "pem" }) });
    } catch { return res.status(503).json({ message: "Website authorization is not configured." }); }
  });
  const devices = createDeviceRouters({ db, store: deviceStore, commandStore, observationStore, commandsEnabled: configuration.remoteCommandsEnabled === true });
  // Exact device routes have separate authentication, never browser sessions.
  app.use("/api/device-agent", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST" && (["/pair", "/heartbeat", "/commands/poll", "/commands/acknowledge",
      "/commands/pending-completions", "/commands/complete", "/commands/sync"].includes(req.path) ||
      /^\/commands\/[0-9a-f-]{36}\/artifacts\/file-[0-9]{1,3}\.(json|txt|log|png|jpg|jpeg|zip|csv)$/.test(req.path))) {
      return devices.agent(req, res, next);
    }
    return next();
  });
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Frame-Options", "DENY");
    return next();
  });
  app.use("/api", (req, res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("origin") !== configuration.origin) {
      return res.status(403).json({ success: false, code: "ORIGIN_REJECTED", message: "A same-origin request is required." });
    }
    return next();
  });
  app.get("/api/local-execution/setup", (req, res) => {
    res.json({ available: Boolean(configuration.desktopImage) });
  });
  app.get("/api/local-execution/compose", (req, res) => {
    if (!configuration.desktopImage) return res.status(503).json({ message: "The Docker setup download is not published yet." });
    res.set("Content-Disposition", 'attachment; filename="dockvision-compose.yaml"');
    // JSON is valid YAML and avoids a second serializer for this Compose document.
    return res.json(createDesktopCompose(configuration));
  });
  app.get("/api/local-execution/launcher", async (req, res, next) => {
    if (!configuration.desktopImage) return res.status(503).json({ message: "The Docker setup download is not published yet." });
    try {
      const launcher = await createDesktopLauncher(configuration);
      res.set("Content-Disposition", 'attachment; filename="dockvision-start.cmd"');
      return res.type("application/octet-stream").send(launcher);
    } catch (error) { return next(error); }
  });
  app.post("/api/local-execution/ticket", cookieParser(), createRequireAuthenticatedUser({ db }), express.json({ limit: "2kb" }), (req, res) => {
    const encodedKey = process.env.DOCKVISION_LOCAL_SIGNING_KEY;
    if (!encodedKey) return res.status(503).json({ success: false, message: "Local Docker authorization is not configured on this website." });
    try {
      const ticket = issueTicket({ privateKey: Buffer.from(encodedKey, "base64").toString(), userId: Number(req.auth.userId), origin: configuration.origin, tokenHash: req.body?.tokenHash });
      return res.json({ success: true, ticket });
    } catch {
      return res.status(400).json({ success: false, message: "Cannot authorize this local connection." });
    }
  });
  // Block before body parsing, authentication changes, or account-deletion jobs.
  app.use("/api/devices", devices.browser);
  // These routes must not appear to operate on an empty cloud-local run store.
  app.use([
    "/api/runs", "/api/docker", "/api/windows-vm", "/api/storage",
    "/api/auth/delete-account", "/api/auth/deletion-status",
  ], (req, res) => res.status(503).json(UNAVAILABLE));
  const unavailable = async () => {
    const error = new Error(UNAVAILABLE.message);
    error.code = UNAVAILABLE.code;
    throw error;
  };
  const execution = Object.fromEntries([
    "launch", "list", "readOwned", "cancelOwned", "cancelOwned2", "deleteRun", "getArtifact",
    "cleanupAccountRuns", "pingDocker", "getWindowsVmStatus", "ensureWindowsVmRunning", "hasStorageSpace",
  ].map((method) => [method, unavailable]));
  app.use(createApp({
    db, execution, mail,
    config: { clientOrigin: configuration.origin, secureCookies: true, frontendRoot },
  }));
  return app;
}

module.exports = { createCloudApp };