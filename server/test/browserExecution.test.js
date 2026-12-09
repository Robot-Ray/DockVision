const { test } = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { issueTicket, verifyTicket, tokenDigest } = require("../lib/localExecutionTicket");
const { createBrowserExecutionApp } = require("../execution/browserApp");
const { createCloudApp } = require("../cloud/app");
const origin = "https://dockvision.example";
const token = "a".repeat(64);
const keys = generateKeyPairSync("ed25519");
const ticket = (userId = 17, extra = {}) => issueTicket({ privateKey: keys.privateKey, userId, origin, tokenHash: tokenDigest(token), ...extra });

async function serve(t, app) {
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test("tickets bind account, website, local secret and short expiry", () => {
  const options = { publicKey: keys.publicKey, origin, token, now: 1000 };
  const signed = ticket(17, { now: 1000 });
  assert.equal(verifyTicket(signed, options), 17);
  for (const changes of [{ origin: "https://other.example" }, { token: "b".repeat(64) }, { now: 61000 }]) {
    assert.equal(verifyTicket(signed, { ...options, ...changes }), null);
  }
  assert.equal(verifyTicket(`${signed}x`, options), null);
  assert.equal(verifyTicket(signed, { ...options, publicKey: generateKeyPairSync("ed25519").publicKey }), null);
});

test("ticket verification tolerates at most five seconds of website clock lead without accepting expired tickets", () => {
  const options = { publicKey: keys.publicKey, origin, token, now: 10000 };
  for (const lead of [1, 1000, 5000]) {
    assert.equal(verifyTicket(ticket(17, { now: options.now + lead }), options), 17);
  }
  assert.equal(verifyTicket(ticket(17, { now: options.now + 5001 }), options), null);
  const signed = ticket(17, { now: 10000 });
  assert.equal(verifyTicket(signed, { ...options, now: 69999 }), 17);
  assert.equal(verifyTicket(signed, { ...options, now: 70000 }), null);
  assert.equal(verifyTicket(signed, { ...options, now: 70001 }), null);
});

test("local API rejects unauthorized access before execution; preserves owner and route contract", async (t) => {
  const calls = [];
  const execution = {
    launch: async (body, context) => { calls.push([body, context]); return { runId: "run-fixture", containerId: "fixture" }; },
    list: async ({ ownerUserId }) => [{ ownerUserId }],
    readOwned: async (id, owner) => owner === 17 ? { runId: id, status: "completed" } : null,
    getArtifact: async (id, file, owner) => owner === 17 ? { send: (res) => res.type("text/plain").send("local artifact") } : null,
    cancelOwned: async () => ({ status: "cancelling" }),
    deleteRun: async () => ({ deleted: true }),
    pingDocker: async () => "fixture", hasStorageSpace: async () => true,
    getWindowsVmStatus: async () => ({ available: true, running: false }),
    ensureWindowsVmRunning: async () => ({ available: true, running: true }),
  };
  const base = await serve(t, createBrowserExecutionApp({ execution, origin, token, publicKey: keys.publicKey }));
  const headers = { Origin: origin, Authorization: `Bearer ${token}`, "X-DockVision-Ticket": ticket(), "Content-Type": "application/json" };
  for (const bad of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Authorization: "Bearer wrong" }, { "X-DockVision-Ticket": ticket(17, { now: 0 }) }]) {
    const response = await fetch(`${base}/api/runs/start`, { method: "POST", headers: { ...headers, ...bad }, body: "{}" });
    assert.ok([401, 403].includes(response.status), JSON.stringify(bad));
  }
  const rebound = await new Promise((resolve, reject) => {
    const request = require("node:http").get(`${base}/api/health`, { headers: { ...headers, Host: "evil.example:5001" } }, (response) => { response.resume(); resolve(response.statusCode); });
    request.on("error", reject);
  });
  assert.equal(rebound, 403);
  assert.equal(calls.length, 0);
  const preflight = await fetch(`${base}/api/runs/start`, { method: "OPTIONS", headers: { Origin: origin } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  for (const route of ["/api/runs/start", "/api/runs/start2", "/api/docker/start-smoke"]) {
    assert.equal((await fetch(`${base}${route}`, { method: "POST", headers, body: '{"testName":"same inputs"}' })).status, 202);
    assert.deepEqual(calls.at(-1), [{ testName: "same inputs" }, { ownerUserId: 17 }]);
  }
  assert.equal((await fetch(`${base}/api/runs/start`, { method: "POST", headers, body: "{" })).status, 400);
  assert.deepEqual((await (await fetch(`${base}/api/runs`, { headers })).json()).runs, [{ ownerUserId: 17 }]);
  assert.equal(await (await fetch(`${base}/api/runs/run-fixture/files/logs/task.log`, { headers })).text(), "local artifact");
  assert.equal((await fetch(`${base}/api/runs/run-fixture/files/logs/task.log`, { headers: { ...headers, "X-DockVision-Ticket": ticket(18) } })).status, 404);
  assert.equal((await fetch(`${base}/api/auth/me`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/windows-vm/start`, { method: "POST", headers })).status, 200);
  assert.equal((await fetch(`${base}/api/runs/run-fixture/cancel`, { method: "POST", headers })).status, 200);
});

test("hosted ticket endpoint requires session and same origin and uses server account identity", async (t) => {
  const old = process.env.DOCKVISION_LOCAL_SIGNING_KEY;
  process.env.DOCKVISION_LOCAL_SIGNING_KEY = Buffer.from(keys.privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
  t.after(() => { if (old === undefined) delete process.env.DOCKVISION_LOCAL_SIGNING_KEY; else process.env.DOCKVISION_LOCAL_SIGNING_KEY = old; });
  const db = { query: async (sql, values) => ({ rows: values?.[0] === "valid" ? [{ user_id: 17, deletion_status: "active" }] : [] }) };
  const base = await serve(t, createCloudApp({ db, configuration: { origin, stagingPassword: "fixture" } }));
  const keyResponse = await fetch(`${base}/api/local-execution/public-key`);
  assert.equal(keyResponse.status, 200);
  assert.deepEqual((await keyResponse.json()).publicKey, keys.publicKey.export({ type: "spki", format: "pem" }));
  const headers = { Authorization: `Basic ${Buffer.from("staging:fixture").toString("base64")}`, Origin: origin, "Content-Type": "application/json", Cookie: "session_token=valid" };
  const send = (changes = {}) => fetch(`${base}/api/local-execution/ticket`, { method: "POST", headers: { ...headers, ...changes }, body: JSON.stringify({ tokenHash: tokenDigest(token), userId: 999 }) });
  assert.equal((await send({ Origin: "https://evil.example" })).status, 403);
  assert.equal((await send({ Cookie: "session_token=expired" })).status, 401);
  const response = await send();
  assert.equal(response.status, 200);
  assert.equal(verifyTicket((await response.json()).ticket, { publicKey: keys.publicKey, origin, token }), 17);
});