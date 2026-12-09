const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { createCommandProcessor } = require("../execution/commandProcessor");
const { createLaunchStore } = require("../lib/launchStore");
const { createLaunchService } = require("../lib/launchService");
const { requestHash, validateRemoteRequest, validateReceipt } = require("../lib/remoteCommand");
const { exchangeCommand } = require("../execution/connector");
const { createCloudApp } = require("../cloud/app");

const request = { executionMode: "custom", testName: "Remote fixture", configFileName: "fixture.json",
  configContent: '\uFEFF{ "custom": "世界" }\r\n', runnerScriptName: "fixture.py",
  runnerScriptLanguage: "python", runnerScriptContent: "# preserved, never executed\r\n" };

async function fixture(t, launch) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dockvision-command-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sharedRoot = path.join(root, "shared");
  const journalRoot = path.join(root, "journal");
  const deviceId = randomUUID();
  const command = { command_id: randomUUID(), device_id: deviceId, owner_user_id: 7,
    request: structuredClone(request), request_hash: requestHash(request), expires_at: "2030-01-01T00:00:00Z" };
  const options = { sharedRoot, journalRoot, deviceId, execution: { launch } };
  return { root, sharedRoot, journalRoot, command, options, processor: createCommandProcessor(options) };
}

test("remote request digest preserves text, ignores object key order and rejects authority fields", () => {
  assert.equal(validateRemoteRequest(request), requestHash(Object.fromEntries(Object.entries(request).reverse())));
  assert.notEqual(requestHash(request), requestHash({ ...request, configContent: request.configContent.trim() }));
  for (const extra of [{ ownerUserId: 8 }, { plan: {} }, { unexpected: true }]) {
    assert.throws(() => validateRemoteRequest({ ...request, ...extra }));
  }
  assert.throws(() => validateRemoteRequest({ ...request, runnerScriptContent: "x".repeat(10 * 1024 * 1024) }));
  assert.equal(validateReceipt({ state: "admitted", runId: `run-command-${randomUUID()}` }), true);
  assert.equal(validateReceipt({ state: "admitted", runId: "../secret" }), false);
});

test("command processing preserves inputs and admits once across duplicate delivery and restart", async (t) => {
  let attempts = 0;
  const f = await fixture(t, async (input, options) => {
    attempts++;
    const admit = createLaunchService({ store: createLaunchStore({ sharedRoot: f.sharedRoot }),
      readiness: async () => ({ containerId: "fixture-container" }) });
    return admit(input, options);
  });
  const receipt = await f.processor(f.command);
  assert.deepEqual(receipt, { state: "admitted", runId: `run-command-${f.command.command_id}` });
  assert.deepEqual(await createCommandProcessor(f.options)(f.command), receipt);
  assert.equal(attempts, 1);
  const runRoot = path.join(f.sharedRoot, "runs", receipt.runId);
  assert.equal(await fs.readFile(path.join(runRoot, "uploaded-runner.py"), "utf8"), request.runnerScriptContent);
  assert.equal(await fs.readFile(path.join(runRoot, "uploaded-config.json"), "utf8"), request.configContent);
  const meta = JSON.parse(await fs.readFile(path.join(runRoot, "meta.json"), "utf8"));
  assert.equal(meta.remoteCommand.commandId, f.command.command_id);
  assert.equal(meta.ownerUserId, 7);
  // Simulate a crash after pointer publication but before the receipt write.
  // This is a disposable fixture, never an operator recovery procedure.
  await fs.unlink(path.join(f.journalRoot, f.command.command_id, "receipt.json"));
  assert.deepEqual(await createCommandProcessor(f.options)(f.command), receipt);
  assert.equal(attempts, 1);
  const conflict = { ...f.command, request: { ...request, testName: "Changed" } };
  conflict.request_hash = requestHash(conflict.request);
  await assert.rejects(f.processor(conflict), /identity conflict/);
  assert.equal(attempts, 1);
});

test("lost local acknowledgement reconciles published pointer without executing again", async (t) => {
  const f = await fixture(t, async () => assert.fail("Must not replay"));
  const intentRoot = path.join(f.journalRoot, f.command.command_id);
  await fs.mkdir(intentRoot, { recursive: true });
  await fs.writeFile(path.join(intentRoot, "intent.json"), JSON.stringify({ commandId: f.command.command_id,
    requestHash: f.command.request_hash, ownerUserId: 7, deviceId: f.command.device_id }));
  assert.deepEqual(await f.processor(f.command), { state: "indeterminate" });
  await fs.mkdir(path.join(f.sharedRoot, "active"), { recursive: true });
  const runId = `run-command-${f.command.command_id}`;
  const prefix = `runs/${runId}/iterations/1`;
  await fs.mkdir(path.join(f.sharedRoot, "runs", runId), { recursive: true });
  await fs.writeFile(path.join(f.sharedRoot, "runs", runId, "meta.json"), JSON.stringify({ runId, ownerUserId: 7,
    remoteCommand: { commandId: f.command.command_id, requestHash: f.command.request_hash } }));
  await fs.writeFile(path.join(f.sharedRoot, "active", "current-run.json"), JSON.stringify({
    runId, ownerUserId: 7, iterationNumber: 1,
    channel: { taskPath: `${prefix}/task.json`, resultPath: `${prefix}/result.json`,
      logsDir: `${prefix}/logs`, screenshotsDir: `${prefix}/screenshots`, artifactsDir: `${prefix}/artifacts` },
    remoteCommand: { commandId: f.command.command_id, requestHash: f.command.request_hash },
  }));
  assert.equal((await f.processor(f.command)).state, "admitted");
});

test("expired, uncertain, rejected and malformed commands cannot cause automatic replay", async (t) => {
  let attempts = 0;
  const f = await fixture(t, async () => { attempts++; throw new Error("uncertain publication"); });
  assert.deepEqual(await f.processor(f.command), { state: "indeterminate" });
  assert.deepEqual(await f.processor(f.command), { state: "indeterminate" });
  assert.equal(attempts, 1);
  const expired = { ...f.command, command_id: randomUUID(), expires_at: "2000-01-01T00:00:00Z" };
  assert.deepEqual(await f.processor(expired), { state: "rejected" });
  const rejected = createCommandProcessor({ ...f.options, execution: { async launch() {
    const error = new Error("not ready"); error.status = 409; error.code = "GUEST_NOT_READY"; throw error;
  } } });
  assert.deepEqual(await rejected({ ...f.command, command_id: randomUUID() }), { state: "rejected" });
  for (const extra of [{ command_id: "../escape" }, { device_id: randomUUID() }, { owner_user_id: 0 }, { request_hash: "bad" }]) {
    await assert.rejects(f.processor({ ...f.command, ...extra }));
  }
  assert.equal(attempts, 1);
});

test("concurrent duplicate processors launch at most once and preserve corrupt journals", async (t) => {
  let attempts = 0;
  const f = await fixture(t, async () => { attempts++; return { runId: `run-command-${f.command.command_id}` }; });
  const results = await Promise.allSettled([f.processor(f.command), createCommandProcessor(f.options)(f.command)]);
  assert.equal(attempts, 1);
  assert.ok(results.some((result) => result.status === "fulfilled" && result.value.state === "admitted"));
  const file = path.join(f.journalRoot, f.command.command_id, "receipt.json");
  await fs.writeFile(file, "{partial");
  await assert.rejects(f.processor(f.command));
  assert.equal(await fs.readFile(file, "utf8"), "{partial");
  assert.equal(attempts, 1);
});

test("deterministic command run folder collision never deletes existing data", async (t) => {
  const f = await fixture(t, async () => {});
  const root = path.join(f.sharedRoot, "runs", `run-command-${f.command.command_id}`);
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, "keep.txt"), "existing data");
  const store = createLaunchStore({ sharedRoot: f.sharedRoot });
  const { validateLaunchRequest } = require("../lib/launchRequest");
  await assert.rejects(store.publish(validateLaunchRequest(request), "fixture", 7,
    { commandId: f.command.command_id, requestHash: f.command.request_hash }), { code: "EEXIST" });
  assert.equal(await fs.readFile(path.join(root, "keep.txt"), "utf8"), "existing data");
});

test("lost cloud receipt response redelivers command without second local launch", async (t) => {
  let launches = 0;
  const f = await fixture(t, async () => { launches++; return { runId: `run-command-${f.command.command_id}` }; });
  const file = path.join(f.root, "connection.json");
  await fs.writeFile(file, JSON.stringify({ version: 1, origin: "https://fixture.example", credential: "a".repeat(43) }));
  let acknowledgements = 0;
  const fetchFn = async (url, options) => {
    assert.equal(options.redirect, "error");
    if (url.endsWith("/poll")) return new Response(JSON.stringify({ command: f.command }));
    assert.equal(JSON.parse(options.body).receipt.state, "admitted");
    if (++acknowledgements === 1) throw new Error("lost response");
    return new Response(JSON.stringify({ success: true }));
  };
  await assert.rejects(exchangeCommand({ file, fetchFn, processCommand: f.processor }));
  assert.equal((await exchangeCommand({ file, fetchFn, processCommand: f.processor })).state, "admitted");
  assert.equal(launches, 1);
});

test("development command HTTP routes keep browser and device authority separate", async (t) => {
  const password = "fixture-staging-password";
  const origin = "https://fixture.example";
  const deviceId = randomUUID();
  const commandId = randomUUID();
  const basic = `Basic ${Buffer.from(`staging:${password}`).toString("base64")}`;
  const headers = { authorization: basic, origin, cookie: "session_token=fixture", "Content-Type": "application/json" };
  let queues = 0;
  const app = createCloudApp({ configuration: { origin, stagingPassword: password, remoteCommandsEnabled: true },
    db: { async query() { return { rows: [{ user_id: 7, deletion_status: "active" }] }; } },
    deviceStore: { async authenticate(secret) { return secret === "a".repeat(43) ? { device_id: deviceId } : null; } },
    commandStore: {
      async enqueue(owner, device, id, input) {
        assert.equal(owner, 7); assert.equal(device, deviceId); assert.equal(id, commandId);
        assert.equal(input.runnerScriptContent.length, 3000); queues++;
        return { command_id: id, state: "queued" };
      },
      async poll() { return null; },
      async acknowledge() { return null; },
      async pendingCompletions() { return []; },
      async complete() { return null; },
      async get() { return { device_id: randomUUID() }; },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const body = JSON.stringify({ commandId, request: { ...request, runnerScriptContent: "#".repeat(3000) } });
  const route = `${base}/api/devices/${deviceId}/commands`;
  assert.equal((await fetch(route, { method: "POST", headers: {}, body })).status, 403);
  assert.equal((await fetch(route, { method: "POST", headers: { origin }, body })).status, 401);
  assert.equal((await fetch(route, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body })).status, 403);
  const queued = await fetch(route, { method: "POST", headers, body });
  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).locallyAdmitted, false);
  assert.equal(queues, 1);
  assert.equal((await fetch(`${route}/${commandId}`, { headers })).status, 404);
  const poll = `${base}/api/device-agent/commands/poll`;
  assert.equal((await fetch(poll, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await fetch(poll, { method: "POST", headers: { authorization: `Bearer ${"a".repeat(43)}`, "Content-Type": "application/json" }, body: "{}" })).status, 200);
  assert.equal((await fetch(poll)).status, 404);
  const agentHeaders = { authorization: `Bearer ${"a".repeat(43)}`, "Content-Type": "application/json" };
  for (const name of ["pending-completions", "complete"]) {
    const endpoint = `${base}/api/device-agent/commands/${name}`;
    assert.equal((await fetch(endpoint, { method: "POST", headers, body: "{}" })).status, 401);
    assert.equal((await fetch(endpoint, { method: "POST", headers: { ...agentHeaders, authorization: `Bearer ${"b".repeat(43)}` }, body: "{}" })).status, 401);
    assert.equal((await fetch(endpoint)).status, 404);
    assert.equal((await fetch(endpoint, { method: "POST", headers: agentHeaders, body: "[]" })).status, 400);
    assert.equal((await fetch(endpoint, { method: "POST", headers: agentHeaders, body: JSON.stringify({ extra: true }) })).status, 400);
    assert.equal((await fetch(endpoint, { method: "POST", headers: agentHeaders, body: JSON.stringify({ padding: "x".repeat(3000) }) })).status, 413);
  }
  assert.equal((await fetch(`${base}/api/device-agent/commands/pending-completions`, {
    method: "POST", headers: agentHeaders, body: "{}",
  })).status, 200);
  assert.equal((await fetch(`${base}/api/device-agent/commands/complete`, {
    method: "POST", headers: agentHeaders, body: JSON.stringify({ commandId, summary: {} }),
  })).status, 409);
  assert.equal((await fetch(`${base}/api/runs/start`, { method: "POST", headers, body: "{}" })).status, 503);
});

test("remote command transport is disabled by default before database access", async (t) => {
  const app = createCloudApp({ configuration: { origin: "https://fixture.example", stagingPassword: "fixture" },
    db: { query() { assert.fail("Disabled command transport queried the database"); } } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  for (const route of ["poll", "acknowledge", "pending-completions", "complete"]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/device-agent/commands/${route}`, { method: "POST" });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "EXECUTION_NOT_CONFIGURED");
  }
});

test("cancellation before first delivery rejects without invoking local launch", async (t) => {
  const f = await fixture(t, () => assert.fail("Cancelled command executed"));
  assert.deepEqual(await f.processor({ ...f.command, cancellation_requested_at: "2026-12-06T12:00:00Z" }), { state: "rejected" });
  assert.deepEqual(await createCommandProcessor(f.options)(f.command), { state: "rejected" });
  await assert.rejects(fs.access(path.join(f.sharedRoot, "active", "current-run.json")), { code: "ENOENT" });
});

test("competing remote commands share admission and preserve the first active run", async (t) => {
  const f = await fixture(t, async () => {});
  const store = createLaunchStore({ sharedRoot: f.sharedRoot });
  const execution = { launch: createLaunchService({ store, readiness: async () => ({ containerId: "fixture" }) }) };
  const processor = createCommandProcessor({ ...f.options, execution });
  const other = { ...f.command, command_id: randomUUID() };
  const receipts = await Promise.all([processor(f.command), processor(other)]);
  assert.equal(receipts.filter((receipt) => receipt.state === "admitted").length, 1);
  assert.equal(receipts.filter((receipt) => receipt.state === "rejected").length, 1);
  const before = await fs.readFile(path.join(f.sharedRoot, "active", "current-run.json"), "utf8");
  await processor(other);
  assert.equal(await fs.readFile(path.join(f.sharedRoot, "active", "current-run.json"), "utf8"), before);
  assert.equal((await fs.readdir(path.join(f.sharedRoot, "runs"))).length, 1);
});