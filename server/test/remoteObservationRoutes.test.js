const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createCloudApp } = require("../cloud/app");

test("remote observation routes separate browser/device authority and bounded file transport", async (t) => {
  const deviceId = randomUUID();
  const commandId = randomUUID();
  const origin = "https://fixture.example";
  const basic = `Basic ${Buffer.from("staging:fixture-only").toString("base64")}`;
  const browserHeaders = { authorization: basic, cookie: "session_token=fixture", origin, "Content-Type": "application/json" };
  const agentHeaders = { authorization: `Bearer ${"a".repeat(43)}`, "Content-Type": "application/json" };
  let cancellations = 0;
  let uploads = 0;
  const app = createCloudApp({ configuration: { origin, stagingPassword: "fixture-only", remoteCommandsEnabled: true },
    db: { async query() { return { rows: [{ user_id: 7, deletion_status: "active" }] }; } },
    deviceStore: { async authenticate(secret) { return secret === "a".repeat(43) ? { device_id: deviceId } : null; } },
    observationStore: {
      async list(owner, device) { assert.equal(owner, 7); assert.equal(device, deviceId); return []; },
      async pending() { return []; },
      async observe() { return { command_id: commandId }; },
      async requestCancel(owner, device, id) {
        assert.equal(owner, 7); assert.equal(device, deviceId); assert.equal(id, commandId);
        cancellations++; return { command_id: id };
      },
      async upload(secret, id, name, content) {
        assert.equal(secret, "a".repeat(43)); assert.equal(id, commandId); assert.equal(name, "file-0.json");
        assert.deepEqual(content, Buffer.from("{}")); uploads++; return { artifact_name: name };
      },
      async artifact(owner, device, id, name) {
        assert.equal(owner, 7); assert.equal(device, deviceId); assert.equal(id, commandId);
        return name === "file-0.json" ? { content: Buffer.from("{}") } : null;
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const route = `${base}/api/devices/${deviceId}/commands`;
  assert.equal((await fetch(route, { headers: browserHeaders })).status, 200);
  assert.equal((await fetch(route, { headers: agentHeaders })).status, 401);
  const cancel = `${route}/${commandId}/cancel`;
  assert.equal((await fetch(cancel, { method: "POST", headers: { ...browserHeaders, origin: "https://evil.example" }, body: "{}" })).status, 403);
  assert.equal((await fetch(cancel, { method: "POST", headers: browserHeaders, body: '{"extra":true}' })).status, 400);
  assert.equal((await fetch(cancel, { method: "POST", headers: browserHeaders, body: "{}" })).status, 202);
  assert.equal(cancellations, 1);
  const artifact = `${route}/${commandId}/artifacts/file-0.json`;
  assert.equal((await fetch(artifact)).status, 401);
  const downloaded = await fetch(artifact, { headers: browserHeaders });
  assert.equal(await downloaded.text(), "{}");
  assert.equal(downloaded.headers.get("content-type"), "application/octet-stream");
  assert.match(downloaded.headers.get("content-disposition"), /attachment/);
  const head = await fetch(artifact, { method: "HEAD", headers: browserHeaders });
  assert.equal(head.headers.get("content-length"), "2");
  assert.equal(await head.text(), "");
  assert.equal((await fetch(artifact, { headers: { ...browserHeaders, range: "bytes=0-1" } })).status, 416);
  assert.equal((await fetch(`${route}/${commandId}/artifacts/file-1.json`, { headers: browserHeaders })).status, 404);
  const sync = `${base}/api/device-agent/commands/sync`;
  assert.equal((await fetch(sync, { method: "POST", headers: browserHeaders, body: "{}" })).status, 401);
  assert.equal((await fetch(sync, { method: "POST", headers: agentHeaders, body: "{}" })).status, 200);
  assert.equal((await fetch(sync, { method: "POST", headers: agentHeaders, body: "[]" })).status, 400);
  assert.equal((await fetch(sync, { method: "POST", headers: agentHeaders, body: JSON.stringify({ padding: "x".repeat(65537) }) })).status, 413);
  const upload = `${base}/api/device-agent/commands/${commandId}/artifacts/file-0.json`;
  assert.equal((await fetch(upload, { method: "POST", headers: browserHeaders, body: "{}" })).status, 401);
  assert.equal((await fetch(upload, { method: "POST", headers: { ...agentHeaders, "Content-Type": "application/octet-stream" }, body: Buffer.from("{}") })).status, 200);
  assert.equal((await fetch(upload, { method: "POST", headers: { ...agentHeaders, "Content-Type": "application/octet-stream" }, body: Buffer.alloc(4194305) })).status, 413);
  assert.equal(uploads, 1);
});