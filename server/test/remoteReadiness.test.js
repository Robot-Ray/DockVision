const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createReadinessReporter } = require("../execution/readiness");
const { createGuestReadiness } = require("../lib/guestReadiness");

test("read-only readiness never starts a stopped VM or reads guest files", async () => {
  let starts = 0;
  const ready = createGuestReadiness({
    getStatus: async () => ({ running: false }), allowStart: false,
    ensureRunning: async () => { starts++; },
    io: { readFile() { assert.fail("Must not read a stopped guest"); } },
  });
  await assert.rejects(ready(), { code: "GUEST_NOT_READY" });
  assert.equal(starts, 0);
  for (const [status, expected] of [
    [{ available: false }, "DOCKER_UNAVAILABLE"],
    [{ available: true, running: false }, "GUEST_NOT_READY"],
    [{ available: true, running: true, containerId: "fixture", startedAt: "invalid" }, "AGENT_NOT_READY"],
  ]) {
    assert.equal(await createReadinessReporter({ getStatus: async () => status })(), expected);
  }
  assert.equal(await createReadinessReporter({ getStatus: async () => { throw new Error("private path"); } })(), "DOCKER_UNAVAILABLE");
});

test("remote diagnostics reuse guest preparation, freshness and idle checks without changing files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-remote-ready-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const now = Date.parse("2026-12-06T12:00:00Z");
  const status = { available: true, running: true, containerId: "private-container-id", startedAt: new Date(now - 10000).toISOString() };
  const report = createReadinessReporter({ sharedRoot: root, getStatus: async () => status, now: () => now });
  const heartbeat = path.join(root, "agent-heartbeat.json");
  const preparation = path.join(root, "guest-preparation.json");
  async function write(file, value, modified = now) {
    await fs.writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
    await fs.utimes(file, new Date(modified), new Date(modified));
  }
  assert.equal(await report(), "AGENT_NOT_READY");
  await write(heartbeat, { agent: { status: "idle", intervalSeconds: 20 } });
  assert.equal(await report(), "GUEST_READY");
  const contents = await fs.readFile(heartbeat, "utf8");
  assert.equal(await report(), "GUEST_READY");
  assert.equal(await fs.readFile(heartbeat, "utf8"), contents);
  for (const state of ["preparing", "failed"]) {
    await write(preparation, { schemaVersion: 1, state, message: "sensitive local diagnostic" });
    assert.equal(await report(), state === "preparing" ? "GUEST_PREPARING" : "GUEST_PREPARATION_FAILED");
  }
  await write(preparation, { schemaVersion: 1, state: "ready" });
  for (const agent of [{ status: "busy" }, { status: "idle", runId: "existing-run" }]) {
    await write(heartbeat, { agent });
    assert.equal(await report(), "AGENT_NOT_READY");
  }
  for (const modified of [now - 60001, now - 10001, now + 5001]) {
    await write(heartbeat, { agent: { status: "idle" } }, modified);
    assert.equal(await report(), "AGENT_NOT_READY");
  }
  await write(heartbeat, "{partial");
  assert.equal(await report(), "AGENT_NOT_READY");
  assert.deepEqual((await fs.readdir(root)).sort(), ["agent-heartbeat.json", "guest-preparation.json"]);
});