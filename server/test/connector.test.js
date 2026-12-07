const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { trustedOrigin, pairDevice, heartbeat, runConnector } = require("../execution/connector");

async function temporaryFile(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-connector-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, "connection.json");
}

test("connector accepts only bare HTTPS origins", () => {
  assert.equal(trustedOrigin("https://staging.example.com/"), "https://staging.example.com");
  for (const url of ["http://localhost", "https://user:password@example.com", "https://example.com/path", "https://example.com?secret=x", "https://example.com/#x"]) {
    assert.throws(() => trustedOrigin(url));
  }
});

test("pairing persists candidate credential before exchange and never overwrites a connection", async (t) => {
  const file = await temporaryFile(t);
  let requests = 0;
  const fetchFn = async (url, options) => {
    requests++;
    assert.equal(url, "https://staging.example.com/api/device-agent/pair");
    assert.equal(options.redirect, "error");
    const stored = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(JSON.parse(options.body).credential, stored.credential);
    assert.equal(stored.origin, "https://staging.example.com");
    assert.equal(Object.hasOwn(stored, "pairingToken"), false);
    return new Response(JSON.stringify({ deviceId: "fixture-device" }), { status: 201 });
  };
  const input = { origin: "https://staging.example.com", pairingToken: "a".repeat(43), file, fetchFn };
  await pairDevice(input);
  const original = await fs.readFile(file, "utf8");
  await assert.rejects(pairDevice(input), { code: "EEXIST" });
  assert.equal(await fs.readFile(file, "utf8"), original);
  assert.equal(requests, 1);
});

test("lost pairing response preserves candidate secret without replay and allows heartbeat reconciliation", async (t) => {
  const file = await temporaryFile(t);
  let credential;
  let requests = 0;
  await assert.rejects(pairDevice({
    origin: "https://staging.example.com", pairingToken: "a".repeat(43), file,
    fetchFn: async (url, options) => {
      requests++;
      credential = JSON.parse(options.body).credential;
      throw new TypeError("uncertain response");
    },
  }));
  assert.equal(requests, 1);
  const response = await heartbeat({ file, fetchFn: async (url, options) => {
    assert.equal(options.headers.authorization, `Bearer ${credential}`);
    assert.match(url, /\/heartbeat$/);
    return new Response(JSON.stringify({ success: true, executionConfigured: false }));
  } });
  assert.equal(response.success, true);
});

test("revocation stops connector without retry or credential disclosure", async (t) => {
  const file = await temporaryFile(t);
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://staging.example.com", credential: "a".repeat(43) }));
  let requests = 0;
  const messages = [];
  await assert.rejects(runConnector({ file, log: (message) => messages.push(message), fetchFn: async () => {
    requests++;
    return new Response("{}", { status: 401 });
  } }), { status: 401 });
  assert.equal(requests, 1);
  assert.deepEqual(messages, []);
});

test("connector abort terminates polling without starting execution", async (t) => {
  const file = await temporaryFile(t);
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://staging.example.com", credential: "a".repeat(43) }));
  const controller = new AbortController();
  let requests = 0;
  await runConnector({ file, signal: controller.signal, log: () => controller.abort(), fetchFn: async () => {
    requests++;
    return new Response(JSON.stringify({ executionConfigured: false }));
  } });
  assert.equal(requests, 1);
});

test("connector sends only current readiness and reports unknown after a probe failure", async (t) => {
  const file = await temporaryFile(t);
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://staging.example.com", credential: "a".repeat(43) }));
  for (const fails of [false, true]) {
    const controller = new AbortController();
    await runConnector({ file, signal: controller.signal,
      reportReadiness: async () => { if (fails) throw new Error("private diagnostic"); return "GUEST_READY"; },
      log: () => controller.abort(),
      fetchFn: async (url, options) => {
        assert.deepEqual(JSON.parse(options.body), { readinessCode: fails ? "UNKNOWN" : "GUEST_READY" });
        return new Response(JSON.stringify({ executionConfigured: false }));
      },
    });
  }
});