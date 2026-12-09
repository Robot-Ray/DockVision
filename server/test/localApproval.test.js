const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { generateKeyPairSync } = require("node:crypto");
const { createLocalApproval, createWebsiteKeyResolver } = require("../execution/localApproval");
const { createBrowserExecutionApp } = require("../execution/browserApp");
const { issueTicket, tokenDigest } = require("../lib/localExecutionTicket");
const origin = "https://dockvision.example";
const keys = generateKeyPairSync("ed25519");

test("PC approval persists, revokes without transferring ownership, and fails closed on invalid storage", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dockvision-approval-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "approval.json");
  let approval = createLocalApproval(file);
  assert.throws(() => approval.approve(0), /Invalid approval account/);
  assert.equal(approval.isApproved(17), false);
  assert.equal(approval.approve(17), true);
  approval = createLocalApproval(file);
  assert.equal(approval.isApproved(17), true);
  assert.equal(approval.approve(18), false);
  assert.equal(approval.revoke(18), false);
  assert.equal(approval.revoke(17), true);
  assert.equal(approval.isApproved(17), false);
  assert.equal(approval.approve(18), false);
  assert.equal(approval.approve(17), true);
  fs.writeFileSync(file, "invalid");
  assert.throws(() => approval.approve(18));
  assert.equal(fs.readFileSync(file, "utf8"), "invalid");
});

test("permission challenge is one use, expires, enforces account approval, and never starts execution", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dockvision-handshake-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const approval = createLocalApproval(path.join(root, "approval.json"));
  let now = 1000;
  const app = createBrowserExecutionApp({ execution: { launch() { assert.fail("Approval must never launch work"); } }, origin, approval, publicKey: keys.publicKey, now: () => now });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function credentials(userId = 17) {
    const response = await fetch(`${base}/api/connection/challenge`, { headers: { Origin: origin } });
    const { challenge } = await response.json();
    return { Origin: origin, Authorization: `Bearer ${challenge}`, "X-DockVision-Ticket": issueTicket({
      privateKey: keys.privateKey, userId, origin, tokenHash: tokenDigest(challenge), now,
    }) };
  }
  assert.equal((await fetch(`${base}/api/connection/challenge`, { headers: { Origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(`${base}/api/health`, { headers: await credentials() })).status, 403);
  const headers = await credentials();
  assert.equal((await fetch(`${base}/api/connection/approve`, { method: "POST", headers })).status, 200);
  assert.equal((await fetch(`${base}/api/health`, { headers })).status, 401);
  assert.equal((await fetch(`${base}/api/health`, { headers: await credentials() })).status, 200);
  assert.equal((await fetch(`${base}/api/connection/approve`, { method: "POST", headers: await credentials(18) })).status, 403);
  const expired = await credentials();
  now += 60000;
  assert.equal((await fetch(`${base}/api/health`, { headers: expired })).status, 401);
  const tampered = await credentials();
  tampered["X-DockVision-Ticket"] += "bad";
  assert.equal((await fetch(`${base}/api/health`, { headers: tampered })).status, 401);
  assert.equal((await fetch(`${base}/api/connection/approval`, { method: "DELETE", headers: await credentials() })).status, 200);
  assert.equal((await fetch(`${base}/api/health`, { headers: await credentials() })).status, 403);
});

test("website key discovery uses only fixed HTTPS origin, shares requests and rejects unavailable keys", async () => {
  let calls = 0;
  const resolve = createWebsiteKeyResolver(origin, async (url, options) => {
    calls++;
    assert.equal(url, `${origin}/api/local-execution/public-key`);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    return new Response(JSON.stringify({ publicKey: keys.publicKey.export({ type: "spki", format: "pem" }) }));
  });
  await Promise.all([resolve(), resolve()]);
  await resolve();
  assert.equal(calls, 1);
  assert.throws(() => createWebsiteKeyResolver("http://evil.example"));
  await assert.rejects(createWebsiteKeyResolver(origin, async () => new Response("", { status: 503 }))());
});