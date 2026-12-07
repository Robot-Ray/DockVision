const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createCommandCompletionReader } = require("../execution/commandCompletion");
const { exchangeCompletions } = require("../execution/connector");
const { validateTerminalSummary } = require("../lib/remoteCommand");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-completion-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sharedRoot = path.join(root, "shared");
  const journalRoot = path.join(root, "journal");
  const command = { command_id: randomUUID(), device_id: randomUUID(), owner_user_id: 7, request_hash: "a".repeat(64) };
  const runId = `run-command-${command.command_id}`;
  const runRoot = path.join(sharedRoot, "runs", runId);
  const write = async (file, value) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(value));
  };
  const meta = { runId, ownerUserId: 7,
    remoteCommand: { commandId: command.command_id, requestHash: command.request_hash },
    status: "completed", finishedUtc: "2026-12-06T12:00:00.000Z", iterationState: { total: 2, current: 2, completed: 2, failed: 0 } };
  const intent = { commandId: command.command_id, requestHash: command.request_hash, ownerUserId: 7, deviceId: command.device_id };
  const intentPath = path.join(journalRoot, command.command_id, "intent.json");
  const receiptPath = path.join(journalRoot, command.command_id, "receipt.json");
  const metaPath = path.join(runRoot, "meta.json");
  await write(intentPath, intent);
  await write(receiptPath, { state: "admitted", runId });
  await write(metaPath, meta);
  const result = (iteration, value) => write(path.join(runRoot, "iterations", String(iteration), "result.json"), value);
  const readCompletion = createCommandCompletionReader({ sharedRoot, journalRoot, deviceId: command.device_id });
  return { root, command, meta, write, result, runRoot, runId, intent, intentPath, receiptPath, metaPath, readCompletion };
}

test("terminal summary validation is bounded and rejects unknown fields and inconsistent progress", () => {
  const id = randomUUID();
  const summary = { runId: `run-command-${id}`, status: "completed", finishedUtc: "2026-12-06T12:00:00.000Z",
    completedIterations: 2, totalIterations: 2 };
  assert.equal(validateTerminalSummary(id, summary), true);
  for (const extra of [{ runId: `run-command-${randomUUID()}` }, { status: "running" }, { finishedUtc: "yesterday" },
    { finishedUtc: 1 }, { totalIterations: 31 }, { completedIterations: 1 }, { completedIterations: -1 }, { logs: "private" }]) {
    assert.equal(validateTerminalSummary(id, { ...summary, ...extra }), false);
  }
});

test("aggregate completion requires every successful iteration and does not mutate local evidence", async (t) => {
  const f = await fixture(t);
  const before = await fs.readFile(f.metaPath, "utf8");
  assert.equal(await f.readCompletion(f.command), null);
  await f.result(2, { status: "completed" });
  assert.equal(await f.readCompletion(f.command), null);
  await f.result(1, { status: "completed" });
  const summary = await f.readCompletion(f.command);
  assert.deepEqual(summary, { runId: f.runId, status: "completed", finishedUtc: f.meta.finishedUtc,
    totalIterations: 2, completedIterations: 2 });
  assert.equal(await fs.readFile(f.metaPath, "utf8"), before);
  await f.write(f.metaPath, { ...f.meta, status: "running", finishedUtc: null,
    iterationState: { total: 2, current: 1, completed: 1 } });
  assert.equal(await f.readCompletion(f.command), null);
});

test("failure and cancellation need terminal iteration or proven between-iteration cancellation", async (t) => {
  const f = await fixture(t);
  await f.write(f.metaPath, { ...f.meta, status: "failed", iterationState: { total: 2, current: 2, completed: 1 } });
  await f.result(1, { status: "completed" });
  assert.equal(await f.readCompletion(f.command), null);
  await f.result(2, { status: "failed" });
  assert.equal((await f.readCompletion(f.command)).status, "failed");
  await f.write(f.metaPath, { ...f.meta, status: "cancelled", iterationState: { total: 2, current: 1, completed: 1 } });
  assert.equal(await f.readCompletion(f.command), null);
  await f.write(path.join(f.runRoot, "cancel-request.json"), { status: "requested" });
  assert.equal((await f.readCompletion(f.command)).status, "cancelled");
  await f.result(1, { status: "cancelled" });
  await f.write(f.metaPath, { ...f.meta, status: "cancelled", iterationState: { total: 2, current: 1, completed: 0 } });
  assert.equal((await f.readCompletion(f.command)).completedIterations, 0);
});

test("root terminal result takes precedence but invalid identity and corrupt evidence fail closed", async (t) => {
  const f = await fixture(t);
  await f.write(path.join(f.runRoot, "result.json"), { status: "failed", finishedUtc: f.meta.finishedUtc });
  assert.equal((await f.readCompletion(f.command)).status, "failed");
  await f.write(f.intentPath, { ...f.intent, ownerUserId: 8 });
  assert.equal(await f.readCompletion(f.command), null);
  await f.write(f.intentPath, f.intent);
  await f.write(f.receiptPath, { state: "indeterminate" });
  assert.equal(await f.readCompletion(f.command), null);
  await fs.unlink(f.receiptPath);
  assert.equal((await f.readCompletion(f.command)).status, "failed");
  await fs.writeFile(f.metaPath, "{partial");
  await assert.rejects(f.readCompletion(f.command));
  assert.equal(await fs.readFile(f.metaPath, "utf8"), "{partial");
  await assert.rejects(f.readCompletion({ ...f.command, command_id: "../escape" }));
  await assert.rejects(f.readCompletion({ ...f.command, device_id: randomUUID() }));
});

test("lost completion response safely repeats unchanged terminal summary without executing work", async (t) => {
  const f = await fixture(t);
  await f.result(1, { status: "completed" });
  await f.result(2, { status: "completed" });
  const file = path.join(f.root, "connection.json");
  await f.write(file, { version: 1, origin: "https://fixture.example", credential: "a".repeat(43) });
  const summaries = [];
  const fetchFn = async (url, options) => {
    assert.equal(options.redirect, "error");
    if (url.endsWith("/pending-completions")) return new Response(JSON.stringify({ commands: [f.command] }));
    summaries.push(JSON.parse(options.body).summary);
    if (summaries.length === 1) throw new Error("response lost");
    return new Response(JSON.stringify({ success: true }));
  };
  await assert.rejects(exchangeCompletions({ file, fetchFn, readCompletion: f.readCompletion }));
  await exchangeCompletions({ file, fetchFn, readCompletion: f.readCompletion });
  assert.deepEqual(summaries[0], summaries[1]);
  const controller = new AbortController();
  controller.abort();
  await exchangeCompletions({ file, fetchFn, signal: controller.signal, readCompletion() { assert.fail("Aborted evidence read"); } });
  assert.equal(summaries.length, 2);
});