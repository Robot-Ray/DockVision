const express = require("express");
const { timingSafeEqual, createHash } = require("node:crypto");
const { verifyTicket } = require("../lib/localExecutionTicket");
const { createRunLaunchRouter } = require("../routes/RunLaunchRoutes");
const { createRunAccessRouter } = require("../routes/RunAccessRoutes");

function createBrowserExecutionApp({ execution, origin, token, publicKey }) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("An exact HTTPS website origin is required.");
  }
  if (!/^[a-f0-9]{64}$/.test(token) || !publicKey) throw new Error("Local credentials and website verification key are required.");
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    if (!/^127\.0\.0\.1:\d+$/.test(req.get("host") || "") || req.get("origin") !== origin) {
      return res.status(403).json({ success: false, code: "ORIGIN_REJECTED", message: "Use the authorized DockVision website." });
    }
    res.set({ "Access-Control-Allow-Origin": origin, "Vary": "Origin" });
    if (req.method === "OPTIONS") {
      res.set({ "Access-Control-Allow-Methods": "GET,HEAD,POST,DELETE", "Access-Control-Allow-Headers": "Content-Type,Authorization,X-DockVision-Ticket", "Access-Control-Allow-Private-Network": "true" });
      return res.sendStatus(204);
    }
    const provided = (req.get("authorization") || "").replace(/^Bearer /, "");
    const digest = (value) => createHash("sha256").update(value).digest();
    if (!timingSafeEqual(digest(provided), digest(token))) return res.status(401).json({ success: false, message: "Local connection secret rejected." });
    const userId = verifyTicket(req.get("x-dockvision-ticket"), { publicKey, origin, token });
    if (!userId) return res.status(401).json({ success: false, message: "Website authorization expired or rejected. Reconnect from DockVision." });
    req.auth = Object.freeze({ userId });
    return next();
  });
  const authenticated = (req, res, next) => next();
  app.use(createRunLaunchRouter({ launch: execution.launch, requireAuthenticatedUser: authenticated }));
  app.use(createRunAccessRouter({ ...execution, requireAuthenticatedUser: authenticated }));
  app.get("/api/health", (req, res) => res.json({ success: true, message: "Local Docker service connected" }));
  for (const [route, method, key] of [
    ["/api/docker/ping", "pingDocker", "output"],
    ["/api/windows-vm/status", "getWindowsVmStatus", "windowsVm"],
    ["/api/storage/space", "hasStorageSpace", "space"],
  ]) {
    app.get(route, async (req, res, next) => {
      try {
        const value = await execution[method]();
        res.json({ success: key === "space" ? value : key === "windowsVm" ? value.available : true, [key]: value });
      } catch (error) { next(error); }
    });
  }
  app.post("/api/windows-vm/start", async (req, res, next) => {
    try { res.json({ success: true, windowsVm: await execution.ensureWindowsVmRunning() }); }
    catch (error) { next(error); }
  });
  app.use((req, res) => res.status(404).json({ success: false, message: "Local execution route not found" }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(500).json({ success: false, message: "Local execution service failed. Check Docker service logs." });
  });
  return app;
}

module.exports = { createBrowserExecutionApp };