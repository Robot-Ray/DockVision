const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { runRemoteService } = require("../execution/remoteService");

test("remote runtime requires explicit consent before any cloud or execution access", async () => {
  for (const consent of [undefined, "1", "true"]) {
    await assert.rejects(runRemoteService({ consent, fetchFn() { assert.fail("Network without consent"); },
      preflight() { assert.fail("Probe without consent"); }, claimOwnership() { assert.fail("Ownership without consent"); } }), /consent/);
  }
});

test("remote runtime authenticates, preflights, claims ownership and runs one adapter with abort cleanup", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-remote-service-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "connection.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://fixture.example", credential: "a".repeat(43) }));
  const controller = new AbortController();
  const events = [];
  const deviceId = randomUUID();
  await runRemoteService({ consent: "ALLOW_PAIRED_ACCOUNT_TESTS", file, sharedRoot: path.join(root, "shared"),
    journalRoot: path.join(root, "journal"), signal: controller.signal,
    fetchFn: async (url) => {
      if (url.endsWith("/heartbeat")) { events.push("heartbeat"); return new Response(JSON.stringify({ deviceId, executionConfigured: false })); }
      events.push("poll");
      if (url.endsWith("/pending-completions") || url.endsWith("/sync")) return new Response(JSON.stringify({ commands: [] }));
      return new Response(JSON.stringify({ command: null }));
    },
    preflight: async () => { events.push("preflight"); return { ok: true }; },
    claimOwnership: async () => { events.push("ownership"); },
    createExecution: () => { events.push("construct"); return {
      start() { events.push("start"); }, stop() { events.push("stop"); },
      launch() { assert.fail("No command to launch"); },
    }; },
    reportReadiness: async () => "GUEST_READY", log: () => controller.abort(),
  });
  assert.deepEqual(events, ["heartbeat", "preflight", "ownership", "construct", "start", "heartbeat", "poll", "poll", "stop"]);
});

test("revoked credentials and failed preflight cannot construct execution", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-remote-start-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "connection.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://fixture.example", credential: "a".repeat(43) }));
  for (const authorized of [false, true]) {
    await assert.rejects(runRemoteService({ consent: "ALLOW_PAIRED_ACCOUNT_TESTS", file,
      sharedRoot: path.join(root, "shared"), journalRoot: path.join(root, "journal"),
      fetchFn: async () => new Response(JSON.stringify({ deviceId: randomUUID(), executionConfigured: false }), { status: authorized ? 200 : 401 }),
      preflight: async () => ({ ok: false }), claimOwnership() { assert.fail("Unexpected ownership"); },
      createExecution() { assert.fail("Unexpected execution"); },
    }));
  }
  await assert.rejects(runRemoteService({ consent: "ALLOW_PAIRED_ACCOUNT_TESTS", sharedRoot: root,
    journalRoot: path.join(root, "journal"), fetchFn() { assert.fail("Unsafe journal configuration"); } }), /outside/);
  await assert.rejects(runRemoteService({ consent: "ALLOW_PAIRED_ACCOUNT_TESTS", sharedRoot: path.join(root, "shared"),
    file: path.join(root, "shared", "connection.json"), journalRoot: path.join(root, "journal"),
    fetchFn() { assert.fail("Credentials exposed to guest"); } }), /outside/);
});