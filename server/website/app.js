const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

// Information-only host: deliberately never loads accounts, DB, or execution.
function createWebsiteApp({ frontendRoot } = {}) {
  const root = path.resolve(frontendRoot);
  fs.accessSync(path.join(root, "index.html"));
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Frame-Options", "DENY");
    next();
  });
  app.use("/api", (req, res) => res.status(404).json({ success: false, code: "LOCAL_APP_REQUIRED", message: "Use the installed local DockVision application. This website has no application APIs." }));
  app.get("/healthz", (req, res) => res.json({ success: true, service: "dockvision-website" }));
  app.use(express.static(root, { dotfiles: "deny", index: false, redirect: false }));
  app.get(["/", "/about", "/downloads"], (req, res) => res.sendFile(path.join(root, "index.html")));
  app.use((req, res) => res.status(404).type("text").send("Not found. Visit / for DockVision information and download availability."));
  return app;
}

module.exports = { createWebsiteApp };