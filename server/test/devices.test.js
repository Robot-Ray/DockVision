const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createCloudApp } = require("../cloud/app");
const { createDeviceStore } = require("../cloud/devices");

const origin = "https://staging.example.com";
const password = "fixture-staging-password-not-live";
const basic = `Basic ${Buffer.from(`staging:${password}`).toString("base64")}`;
const pairingToken = "a".repeat(43);
const credential = "b".repeat(43);
const deviceId = "cf8d338a-f66d-4aad-a28e-d48cb7c03c3a";

async function serve(t, commandsEnabled = false) {
  let consumed = false;
  let revoked = false;
  const owners = [];
  const reports = [];
  const app = createCloudApp({
    configuration: { origin, stagingPassword: password, remoteCommandsEnabled: commandsEnabled },
    db: { async query(sql, args) {
      assert.match(sql, /FROM sessions/);
      return { rows: args[0] === "session-fixture" ? [{ user_id: 7, deletion_status: "active" }] : [] };
    } },
    deviceStore: {
      async createPairing(owner, name) { owners.push(owner); return { pairingToken, expiresAt: "2030-01-01T00:10:00Z" }; },
      async redeem(token, secret) {
        assert.equal(secret, credential);
        if (consumed || token !== pairingToken) return null;
        consumed = true;
        return { device_id: deviceId, device_name: "My PC" };
      },
      async list(owner) { owners.push(owner); return [{ device_id: deviceId, revoked_at: revoked ? "2030-01-01" : null }]; },
      async revoke(owner, id) { owners.push(owner); revoked = id === deviceId; return revoked; },
      async heartbeat(secret, code) { reports.push(code); return !revoked && secret === credential ? { device_id: deviceId } : null; },
    },
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, method = "GET", body, headers = {}) => fetch(`${base}${route}`, {
    method, headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { request, owners, reports };
}

const browserHeaders = { authorization: basic, cookie: "session_token=session-fixture", origin };

test("authenticated PC listing reports transport capability without enabling legacy launch", async (t) => {
  for (const enabled of [false, true]) {
    const { request } = await serve(t, enabled);
    const response = await request("/api/devices", "GET", undefined, browserHeaders);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).remoteCommandsEnabled, enabled);
    assert.equal((await request("/api/devices", "GET", undefined, { authorization: basic })).status, 401);
    assert.equal((await request("/api/runs/start", "POST", {}, browserHeaders)).status, 503);
  }
});

test("device pairing requires same origin and active session without a staging gate", async (t) => {
  const { request, owners } = await serve(t);
  const route = "/api/devices/pairings";
  assert.equal((await request(route, "POST", { deviceName: "My PC" })).status, 403);
  assert.equal((await request(route, "POST", { deviceName: "My PC" }, { authorization: basic })).status, 403);
  assert.equal((await request(route, "POST", { deviceName: "My PC" }, { authorization: basic, origin })).status, 401);
  for (const deviceName of ["", " ", "x".repeat(81), "bad\nname", 12]) {
    assert.equal((await request(route, "POST", { deviceName }, browserHeaders)).status, 400);
  }
  const result = await request(route, "POST", { deviceName: "My PC", ownerUserId: 99 }, browserHeaders);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).pairingToken, pairingToken);
  assert.deepEqual(owners, [7]);
});

test("device pairing is single-use and revocation rejects subsequent heartbeats", async (t) => {
  const { request, owners } = await serve(t);
  const results = await Promise.all([1, 2].map(() => request("/api/device-agent/pair", "POST", { pairingToken, credential })));
  assert.deepEqual(results.map((response) => response.status).sort(), [201, 401]);
  const heartbeat = () => request("/api/device-agent/heartbeat", "POST", {}, { authorization: `Bearer ${credential}` });
  const online = await heartbeat();
  assert.equal(online.status, 200);
  assert.equal((await online.json()).executionConfigured, false);
  assert.equal((await request("/api/devices", "GET", undefined, browserHeaders)).status, 200);
  assert.equal((await request(`/api/devices/${deviceId}`, "DELETE", undefined, browserHeaders)).status, 200);
  assert.equal((await heartbeat()).status, 401);
  assert.deepEqual(owners, [7, 7]);
});

test("device routes reject malformed payloads and cannot bypass browser guards", async (t) => {
  const { request } = await serve(t);
  assert.equal((await request("/api/device-agent/pair", "POST", { pairingToken, credential: pairingToken })).status, 400);
  assert.equal((await request("/api/device-agent/pair", "POST", { pairingToken: "bad", credential })).status, 400);
  assert.equal((await request("/api/device-agent/heartbeat", "POST")).status, 401);
  assert.equal((await request("/api/device-agent/pair", "GET")).status, 404);
  assert.equal((await request("/api/device-agent/unknown", "POST", {})).status, 403);
  assert.equal((await request("/api/devices", "GET", undefined, { authorization: `Bearer ${credential}` })).status, 401);
  assert.equal((await request("/api/device-agent/pair", "POST", { padding: "x".repeat(3000) })).status, 413);
  const execution = await request("/api/runs/start", "POST", {}, browserHeaders);
  assert.equal(execution.status, 503);
  assert.equal((await execution.json()).code, "EXECUTION_NOT_CONFIGURED");
});

test("device store hashes secrets and scopes all owner operations", async () => {
  const calls = [];
  const db = { async query(sql, values) { calls.push({ sql, values }); return { rows: [{ expires_at: "fixture", device_id: deviceId }] }; } };
  const store = createDeviceStore(db);
  const pairing = await store.createPairing(7, "My PC");
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  assert.equal(calls[0].values[0], hash(pairing.pairingToken));
  assert.equal(calls[0].values[1], 7);
  await store.redeem(pairingToken, credential);
  assert.deepEqual([calls[1].values[0], calls[1].values[2]], [hash(pairingToken), hash(credential)]);
  assert.match(calls[1].sql, /DELETE FROM execution_pairings/);
  assert.match(calls[1].sql, /expires_at > CURRENT_TIMESTAMP/);
  await store.list(7);
  await store.revoke(7, deviceId);
  assert.deepEqual(calls[3].values, [7, deviceId]);
  await store.heartbeat(credential);
  assert.equal(calls[4].values[0], hash(credential));
  assert.match(calls[4].sql, /revoked_at IS NULL/);
  assert.match(calls[4].sql, /deletion_status = 'active'/);
});

test("heartbeat accepts bounded readiness diagnostics without enabling execution", async (t) => {
  const { request, reports } = await serve(t);
  const headers = { authorization: `Bearer ${credential}` };
  for (const body of [{ readinessCode: "GUEST_READY" }, {}]) {
    const response = await request("/api/device-agent/heartbeat", "POST", body, headers);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).executionConfigured, false);
  }
  assert.deepEqual(reports, ["GUEST_READY", "UNKNOWN"]);
  for (const body of [{ readinessCode: "ready" }, { readinessCode: null }, { readinessCode: {} },
    { readinessCode: "GUEST_READY", hostPath: "secret" }, []]) {
    const response = await request("/api/device-agent/heartbeat", "POST", body, headers);
    assert.equal(response.status, 400);
    assert.equal(JSON.stringify(await response.json()).includes("secret"), false);
  }
  assert.equal(reports.length, 2);
});