const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createCommandObserver } = require("../execution/commandObservation");
const { validateObservation, MAX_FILE_BYTES } = require("../lib/remoteObservation");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-observation-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const command = { command_id: randomUUID(), device_id: randomUUID(), owner_user_id: 7, request_hash: "a".repeat(64), state: "admitted" };
  const sharedRoot = path.join(root, "shared");
  const journalRoot = path.join(root, "journal");
  const runId = `run-command-${command.command_id}`;
  const runRoot = path.join(sharedRoot, "runs", runId);
  const journal = path.join(journalRoot, command.command_id);
  const write = async (file, value) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, value); };
  const meta = { runId, ownerUserId: 7, remoteCommand: { commandId: command.command_id, requestHash: command.request_hash },
    status: "running", iterationState: { total: 2, current: 1, completed: 0 } };
  await write(path.join(runRoot, "meta.json"), JSON.stringify(meta));
  await write(path.join(journal, "intent.json"), JSON.stringify({ commandId: command.command_id,
    deviceId: command.device_id, ownerUserId: 7, requestHash: command.request_hash }));
  const calls = [];
  let summary = null;
  let finalized = true;
  const options = { sharedRoot, journalRoot, deviceId: command.device_id, readCompletion: async () => summary,
    execution: { readOwned: async () => ({ artifactsFinalized: finalized }),
      cancelOwned: async (...args) => calls.push(["supervisor", ...args]),
      cancelOwned2: async (...args) => calls.push(["guest", ...args]) } };
  return { root, runRoot, journal, runId, command, write, meta, calls, options,
    terminal: () => { summary = { runId, status: "completed", totalIterations: 2, completedIterations: 2, finishedUtc: "2026-12-06T12:00:00.000Z" }; },
    notFinalized: () => { finalized = false; }, observe: createCommandObserver(options) };
}

test("observation validates strict shape, progress, file limits and path-free keys", () => {
  const commandId = randomUUID();
  const observation = { runId: `run-command-${commandId}`, status: "running", totalIterations: 2,
    currentIteration: 1, completedIterations: 0, logs: "hello", artifacts: [] };
  assert.equal(validateObservation(commandId, observation), true);
  for (const patch of [{ status: "completed" }, { currentIteration: 3 }, { logs: "x".repeat(16385) },
    { artifacts: [{ name: "../secret", label: "file", bytes: 1 }] },
    { artifacts: [{ name: "file-1.json", label: "file", bytes: MAX_FILE_BYTES + 1 }] }, { privatePath: "C:/secret" }]) {
    assert.equal(validateObservation(commandId, { ...observation, ...patch }), false);
  }
});

test("owner-scoped cancellation reaches both local markers without implying termination", async (t) => {
  const f = await fixture(t);
  await f.write(path.join(f.runRoot, "iterations", "1", "logs", "task.log"), "log".repeat(10000));
  const report = await f.observe({ ...f.command, cancellation_requested_at: "2026-12-06T00:00:00Z" });
  assert.equal(report.observation.status, "cancelling");
  assert.ok(Buffer.byteLength(report.observation.logs) <= 16384);
  assert.deepEqual(f.calls, [["supervisor", f.runId, 7], ["guest", f.runId, 7]]);
  assert.equal(report.summary, null);
  assert.deepEqual(report.files, []);
  assert.equal(await f.observe({ ...f.command, owner_user_id: 8 }), null);
  await assert.rejects(f.observe({ ...f.command, command_id: "../secret" }));
});

test("terminal output selection is bounded, excludes uploads and freezes names across restart", async (t) => {
  const f = await fixture(t);
  f.terminal();
  await f.write(path.join(f.runRoot, "iterations", "1", "result.json"), '{"status":"completed"}');
  await f.write(path.join(f.runRoot, "uploaded-runner.py"), "PRIVATE");
  await f.write(path.join(f.runRoot, "uploaded-config.json"), "PRIVATE");
  await f.write(path.join(f.runRoot, "iterations", "1", "artifacts", "huge.zip"), Buffer.alloc(MAX_FILE_BYTES + 1));
  const first = await f.observe(f.command);
  assert.equal(first.files.length, 1);
  assert.equal(first.observation.artifacts[0].label, "iterations/1/result.json");
  assert.equal(first.files[0].name, "file-0.json");
  await f.write(path.join(f.runRoot, "iterations", "1", "artifacts", "later.txt"), "later");
  const restarted = await createCommandObserver(f.options)({ ...f.command, state: "finished" });
  assert.deepEqual(restarted, first);
  await f.write(path.join(f.runRoot, "iterations", "1", "result.json"), "CHANGED");
  await assert.rejects(f.observe(f.command), /changed/);
});

test("unfinalized terminal output is not completed or frozen", async (t) => {
  const f = await fixture(t);
  f.terminal(); f.notFinalized();
  const report = await f.observe(f.command);
  assert.equal(report.summary, null);
  assert.deepEqual(report.files, []);
  await assert.rejects(fs.access(path.join(f.journal, "outputs.json")), { code: "ENOENT" });
});

test("symlink outputs cannot escape the run root", async (t) => {
  const f = await fixture(t);
  f.terminal();
  const outside = path.join(f.root, "outside");
  await f.write(path.join(outside, "private.json"), "secret");
  await fs.mkdir(path.join(f.runRoot, "iterations", "1"), { recursive: true });
  await fs.symlink(outside, path.join(f.runRoot, "iterations", "1", "artifacts"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual((await f.observe(f.command)).files, []);
});