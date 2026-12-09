const express = require("express");
const { timingSafeEqual, createHash, randomBytes } = require("node:crypto");
const { verifyTicket } = require("../lib/localExecutionTicket");
const { createRunLaunchRouter } = require("../routes/RunLaunchRoutes");
const { createRunAccessRouter } = require("../routes/RunAccessRoutes");

function createBrowserExecutionApp({ execution, origin, token, publicKey, approval, resolvePublicKey, now = Date.now }) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("An exact HTTPS website origin is required.");
  }
  if (!approval && (!/^[a-f0-9]{64}$/.test(token) || !publicKey)) throw new Error("Local credentials and website verification key are required.");
  const challenges = new Map();
  const app = express();
  app.disable("x-powered-by");
  app.use(async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    if (!/^127\.0\.0\.1:\d+$/.test(req.get("host") || "") || req.get("origin") !== origin) {
      return res.status(403).json({ success: false, code: "ORIGIN_REJECTED", message: "Use the authorized DockVision website." });
    }
    res.set({ "Access-Control-Allow-Origin": origin, "Vary": "Origin" });
    if (req.method === "OPTIONS") {
      res.set({ "Access-Control-Allow-Methods": "GET,HEAD,POST,DELETE", "Access-Control-Allow-Headers": "Content-Type,Authorization,X-DockVision-Ticket", "Access-Control-Allow-Private-Network": "true" });
      return res.sendStatus(204);
    }
    if (approval) {
      if (req.method === "GET" && req.path === "/api/connection/challenge") {
        for (const [challenge, expires] of challenges) if (expires <= now()) challenges.delete(challenge);
        if (challenges.size >= 256) return res.status(429).json({ message: "Too many pending connection checks. Try again shortly." });
        const challenge = randomBytes(32).toString("hex");
        challenges.set(challenge, now() + 60000);
        return res.json({ challenge });
      }
      const challenge = (req.get("authorization") || "").replace(/^Bearer /, "");
      const expires = challenges.get(challenge);
      challenges.delete(challenge);
      if (!expires || expires <= now()) return res.status(401).json({ message: "Connection check expired. Try connecting again." });
      try {
        const key = resolvePublicKey ? await resolvePublicKey() : publicKey;
        const userId = verifyTicket(req.get("x-dockvision-ticket"), { publicKey: key, origin, token: challenge, now: now() });
        if (!userId) return res.status(401).json({ message: "Website authorization rejected. Check the website signing configuration and service clock." });
        if (req.path === "/api/connection/approve" && req.method === "POST") {
          if (!(await approval.approve(userId))) return res.status(403).json({ message: "This PC belongs to a different DockVision account." });
          return res.json({ success: true });
        }
        if (!approval.isApproved(userId)) return res.status(403).json({ code: "PC_APPROVAL_REQUIRED", message: "Allow DockVision to use this PC before connecting." });
        if (req.path === "/api/connection/approval" && req.method === "DELETE") {
          await approval.revoke(userId);
          return res.json({ success: true });
        }
        req.auth = Object.freeze({ userId });
        return next();
      } catch { return res.status(503).json({ message: "PC authorization unavailable. Check website connectivity and local approval storage." }); }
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