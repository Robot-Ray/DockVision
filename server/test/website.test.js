const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createWebsiteApp } = require("../website/app");

test("information website serves only public pages and never exposes application APIs", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-website-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, "index.html"), "<!doctype html><title>Public website fixture</title>");
  const app = createWebsiteApp({ frontendRoot: root });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const route of ["/", "/about", "/downloads"]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Public website fixture/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  }
  for (const route of ["/dashboard", "/login", "/devices", "/remote-runs", "/missing.js", "/.env"]) {
    assert.equal((await fetch(origin + route)).status, 404, route);
  }
  for (const method of ["GET", "POST", "DELETE"]) {
    for (const route of ["/api/auth/login", "/api/devices", "/api/device-agent/pair", "/api/runs/start", "/api/windows-vm/start"]) {
      const response = await fetch(origin + route, { method });
      assert.equal(response.status, 404);
      assert.equal((await response.json()).code, "LOCAL_APP_REQUIRED");
    }
  }
  assert.equal((await (await fetch(origin + "/healthz")).json()).service, "dockvision-website");
  assert.equal((await fetch(origin + "/", { method: "POST" })).status, 404);
});

test("website requires a real frontend build", () => {
  assert.throws(() => createWebsiteApp({ frontendRoot: path.join(os.tmpdir(), "dockvision-absent", "build") }));
});