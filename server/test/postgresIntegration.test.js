const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
require("dotenv").config({ path: require("node:path").join(__dirname, "..", ".env") });
const { Client } = require("pg");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const enabled = process.env.DOCKVISION_POSTGRES_TEST === "1";
const testOrSkip = enabled ? test : test.skip;

function adminConfig() {
  return {
    user: process.env.DB_USER || "postgres",
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 5432),
    password: process.env.DB_PASSWORD,
    database: process.env.DB_ADMIN_DATABASE || "postgres",
  };
}

async function withDisposableDatabase(t, callback) {
  const database = `dockvision_test_${process.pid}_${crypto.randomBytes(6).toString("hex")}`;
  const admin = new Client(adminConfig());
  let client;
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE \"${database}\"`);
    t.after(async () => {
      if (client) await client.end().catch((error) => t.diagnostic(`test connection cleanup failed: ${error.message}`));
      const cleanup = new Client(adminConfig());
      try {
        await cleanup.connect();
        await cleanup.query(`DROP DATABASE IF EXISTS \"${database}\" WITH (FORCE)`);
      } catch (error) {
        t.diagnostic(`database cleanup failed for ${database}: ${error.message}`);
        throw error;
      } finally {
        await cleanup.end().catch((error) => t.diagnostic(`cleanup connection close failed: ${error.message}`));
      }
    });
  } finally {
    await admin.end().catch((error) => t.diagnostic(`admin connection cleanup failed: ${error.message}`));
  }

  client = new Client({ ...adminConfig(), database });
  await client.connect();

  const schema = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");
  try {
    await client.query(schema);
  } catch (error) {
    t.diagnostic(`database setup failed for ${database}: ${error.message}`);
    throw error;
  }
  return callback(client);
}

testOrSkip("PostgreSQL schema enforces unique emails and cascades sessions", async (t) => {
  await withDisposableDatabase(t, async (client) => {
    const first = await client.query(
      "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING user_id",
      ["first@example.com", "hash", "First User"]
    );
    await assert.rejects(
      client.query(
        "INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)",
        ["first@example.com", "hash", "Duplicate User"]
      ),
      (error) => error.code === "23505"
    );
    await client.query("ROLLBACK");

    await client.query(
      "INSERT INTO sessions (user_id, session_token, expires_at) VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '2 hours')",
      [first.rows[0].user_id, "session-to-cascade"]
    );
    await client.query("DELETE FROM users WHERE user_id = $1", [first.rows[0].user_id]);
    const sessions = await client.query("SELECT * FROM sessions WHERE session_token = $1", ["session-to-cascade"]);
    assert.equal(sessions.rowCount, 0);
  });
});

testOrSkip("PostgreSQL transactions roll back partial account changes", async (t) => {
  await withDisposableDatabase(t, async (client) => {
    await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)", ["rollback@example.com", "hash", "Rollback User"]);
    await assert.rejects((async () => {
      await client.query("BEGIN");
      await client.query("UPDATE users SET name = $1 WHERE email = $2", ["Changed User", "rollback@example.com"]);
      await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3)", ["rollback@example.com", "hash", "Duplicate"]);
    })(), /duplicate key/i);
    await client.query("ROLLBACK");

    const result = await client.query("SELECT name FROM users WHERE email = $1", ["rollback@example.com"]);
    assert.deepEqual(result.rows, [{ name: "Rollback User" }]);
  });
});

async function withPairingDatabase(t, callback) {
  // Pairing verification must never inherit a cloud database target from .env.
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(adminConfig().host),
    "Pairing integration tests require a local disposable PostgreSQL database.");
  await withDisposableDatabase(t, async (client) => {
    await client.query(fs.readFileSync(path.join(__dirname, "..", "db", "migration-003-device-pairing.sql"), "utf8"));
    await client.query(fs.readFileSync(path.join(__dirname, "..", "db", "migration-004-device-readiness.sql"), "utf8"));
    await client.query(fs.readFileSync(path.join(__dirname, "..", "db", "migration-005-remote-commands.sql"), "utf8"));
    await client.query(fs.readFileSync(path.join(__dirname, "..", "db", "migration-006-command-completion.sql"), "utf8"));
    await client.query(fs.readFileSync(path.join(__dirname, "..", "db", "migration-007-command-observation.sql"), "utf8"));
    const { rows } = await client.query(`
      INSERT INTO users (email, password_hash, name) VALUES
        ('owner@example.com', 'fixture-hash', 'Owner'),
        ('other@example.com', 'fixture-hash', 'Other')
      RETURNING user_id`);
    const { createDeviceStore } = require("../cloud/devices");
    await callback({ client, store: createDeviceStore(client), owner: rows[0].user_id, other: rows[1].user_id });
  });
}

testOrSkip("PostgreSQL pairing migration preserves users and isolates device ownership, expiry and revocation", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner, other }) => {
    const pairing = await store.createPairing(owner, "Owner PC");
    const credential = crypto.randomBytes(32).toString("base64url");
    const stored = (await client.query("SELECT * FROM execution_pairings")).rows[0];
    assert.equal(stored.pairing_hash, crypto.createHash("sha256").update(pairing.pairingToken).digest("hex"));
    assert.equal(stored.owner_user_id, owner);
    const ttl = await client.query("SELECT expires_at - created_at = INTERVAL '10 minutes' AS valid FROM execution_pairings");
    assert.equal(ttl.rows[0].valid, true);
    const device = await store.redeem(pairing.pairingToken, credential);
    assert.equal(device.device_name, "Owner PC");
    assert.equal(await store.redeem(pairing.pairingToken, credential), null);
    assert.deepEqual(await store.list(other), []);
    assert.equal(await store.revoke(other, device.device_id), false);
    assert.equal((await store.list(owner))[0].connected, false);
    assert.equal((await store.heartbeat(credential, "GUEST_READY")).device_id, device.device_id);
    assert.equal((await store.list(owner))[0].connected, true);
    assert.equal((await store.list(owner))[0].readiness_code, "GUEST_READY");
    await client.query("UPDATE execution_devices SET last_seen_at = CURRENT_TIMESTAMP - INTERVAL '61 seconds'");
    assert.equal((await store.list(owner))[0].connected, false);
    assert.equal((await store.list(owner))[0].readiness_code, "UNKNOWN");
    const hash = (await client.query("SELECT credential_hash FROM execution_devices")).rows[0].credential_hash;
    assert.equal(hash, crypto.createHash("sha256").update(credential).digest("hex"));
    assert.equal(await store.revoke(owner, device.device_id), true);
    const revokedAt = (await store.list(owner))[0].revoked_at;
    assert.equal(await store.revoke(owner, device.device_id), true);
    assert.deepEqual((await store.list(owner))[0].revoked_at, revokedAt);
    assert.equal(await store.heartbeat(credential), null);
    assert.equal((await store.list(owner))[0].connected, false);

    const expired = await store.createPairing(other, "Expired PC");
    await client.query("UPDATE execution_pairings SET expires_at = CURRENT_TIMESTAMP");
    assert.equal(await store.redeem(expired.pairingToken, crypto.randomBytes(32).toString("base64url")), null);
    assert.equal((await client.query("SELECT count(*)::int AS count FROM users")).rows[0].count, 2);
    await client.query("DELETE FROM users WHERE user_id = $1", [owner]);
    assert.deepEqual(await store.list(owner), []);
  });
});

testOrSkip("PostgreSQL pairing allows one concurrent redemption and rolls back failed insertion", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner, other }) => {
    const peer = new Client({ ...adminConfig(), database: client.connectionParameters.database });
    await peer.connect();
    try {
      const { createDeviceStore } = require("../cloud/devices");
      const peerStore = createDeviceStore(peer);
      const pairing = await store.createPairing(owner, "Concurrent PC");
      const credentials = [0, 1].map(() => crypto.randomBytes(32).toString("base64url"));
      const results = await Promise.all([
        store.redeem(pairing.pairingToken, credentials[0]),
        peerStore.redeem(pairing.pairingToken, credentials[1]),
      ]);
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal((await client.query("SELECT count(*)::int AS count FROM execution_devices")).rows[0].count, 1);
      assert.equal((await client.query("SELECT count(*)::int AS count FROM execution_pairings")).rows[0].count, 0);
      const winner = results[0] ? 0 : 1;
      assert.ok(await store.heartbeat(credentials[winner]));
      assert.equal(await store.heartbeat(credentials[1 - winner]), null);

      const retry = await store.createPairing(other, "Rollback PC");
      await assert.rejects(store.redeem(retry.pairingToken, credentials[winner]), { code: "23505" });
      assert.equal((await client.query("SELECT count(*)::int AS count FROM execution_pairings")).rows[0].count, 1);
      assert.ok(await store.redeem(retry.pairingToken, crypto.randomBytes(32).toString("base64url")));

      const blocked = await store.createPairing(other, "Blocked PC");
      await client.query("UPDATE users SET deletion_status = 'pending' WHERE user_id = $1", [other]);
      assert.equal(await store.createPairing(other, "Not allowed"), null);
      assert.equal(await store.redeem(blocked.pairingToken, crypto.randomBytes(32).toString("base64url")), null);
      await client.query("UPDATE users SET deletion_status = 'pending' WHERE user_id = $1", [owner]);
      assert.equal(await store.heartbeat(credentials[winner]), null);
    } finally {
      await peer.end();
    }
  });
});

testOrSkip("PostgreSQL remote commands isolate owners and preserve immutable admission across redelivery", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner, other }) => {
    const { createCommandStore } = require("../cloud/commands");
    const commands = createCommandStore(client);
    const credential = crypto.randomBytes(32).toString("base64url");
    const pairing = await store.createPairing(owner, "Command PC");
    const device = await store.redeem(pairing.pairingToken, credential);
    await store.heartbeat(credential, "GUEST_READY");
    const request = { executionMode: "custom", testName: "Fixture", configFileName: "fixture.json",
      configContent: '\uFEFF{ "preserved": "世界" }\r\n', runnerScriptName: "fixture.py",
      runnerScriptContent: "# never executed\r\n", runnerScriptLanguage: "python" };
    const id = crypto.randomUUID();
    await assert.rejects(commands.enqueue(other, device.device_id, id, request), { code: "DEVICE_NOT_READY" });
    const queued = await commands.enqueue(owner, device.device_id, id, request);
    assert.equal(queued.state, "queued");
    assert.equal((await commands.enqueue(owner, device.device_id, id, request)).command_id, id);
    await assert.rejects(commands.enqueue(owner, device.device_id, id, { ...request, testName: "Changed" }), { code: "COMMAND_ID_CONFLICT" });
    assert.equal(await commands.get(other, id), null);
    assert.equal(await commands.poll("wrong-credential"), null);
    const first = await commands.poll(credential);
    assert.deepEqual(first.request, request);
    assert.equal((await commands.poll(credential)).command_id, id);
    const receipt = { state: "admitted", runId: `run-command-${id}` };
    assert.equal((await commands.acknowledge(credential, id, receipt)).state, "admitted");
    assert.equal((await commands.acknowledge(credential, id, receipt)).state, "admitted");
    assert.equal(await commands.acknowledge(credential, id, { state: "rejected" }), null);
    assert.equal(await commands.poll(credential), null);
    await assert.rejects(commands.enqueue(owner, device.device_id, crypto.randomUUID(), request), { code: "COMMAND_CONFLICT" });
    await store.revoke(owner, device.device_id);
    assert.equal(await commands.acknowledge(credential, id, receipt), null);
    assert.equal(await store.authenticate(credential), null);
  });
});

testOrSkip("PostgreSQL remote commands serialize submissions and never expire delivered uncertainty", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner }) => {
    const { createCommandStore } = require("../cloud/commands");
    const commands = createCommandStore(client);
    const peer = new Client({ ...adminConfig(), database: client.connectionParameters.database });
    await peer.connect();
    try {
      const peerCommands = createCommandStore(peer);
      const credential = crypto.randomBytes(32).toString("base64url");
      const pairing = await store.createPairing(owner, "Concurrency PC");
      const device = await store.redeem(pairing.pairingToken, credential);
      await store.heartbeat(credential, "GUEST_READY");
      const request = { executionMode: "custom", testName: "Fixture", configFileName: "fixture.json",
        configContent: "{}", runnerScriptName: "fixture.py", runnerScriptContent: "# fixture", runnerScriptLanguage: "python" };
      const ids = [crypto.randomUUID(), crypto.randomUUID()];
      const results = await Promise.allSettled([
        commands.enqueue(owner, device.device_id, ids[0], request),
        peerCommands.enqueue(owner, device.device_id, ids[1], request),
      ]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      const first = results.find((result) => result.status === "fulfilled").value;
      await client.query("UPDATE execution_commands SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second'");
      assert.equal(await commands.poll(credential), null);
      const nextId = crypto.randomUUID();
      await commands.enqueue(owner, device.device_id, nextId, request);
      assert.equal((await commands.get(owner, first.command_id)).state, "expired");
      const deliveries = await Promise.all([commands.poll(credential), peerCommands.poll(credential)]);
      assert.ok(deliveries.every((command) => command.command_id === nextId));
      await client.query("UPDATE execution_commands SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 day'");
      assert.equal((await commands.poll(credential)).command_id, nextId);
      await assert.rejects(commands.enqueue(owner, device.device_id, crypto.randomUUID(), request), { code: "COMMAND_CONFLICT" });
      assert.equal((await commands.acknowledge(credential, nextId, { state: "indeterminate" })).state, "indeterminate");
      await assert.rejects(commands.enqueue(owner, device.device_id, crypto.randomUUID(), request), { code: "COMMAND_CONFLICT" });
      await client.query("UPDATE users SET deletion_status = 'pending' WHERE user_id = $1", [owner]);
      assert.equal(await store.authenticate(credential), null);
      assert.equal(await commands.poll(credential), null);
      assert.equal(await commands.acknowledge(credential, nextId, { state: "indeterminate" }), null);
    } finally { await peer.end(); }
  });
});

testOrSkip("PostgreSQL command completion is immutable, owner scoped and releases only proven admission", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner, other }) => {
    const commands = require("../cloud/commands").createCommandStore(client);
    const credential = crypto.randomBytes(32).toString("base64url");
    const device = await store.redeem((await store.createPairing(owner, "Completion PC")).pairingToken, credential);
    await store.heartbeat(credential, "GUEST_READY");
    const request = { executionMode: "custom", testName: "Fixture", configFileName: "fixture.json", configContent: "{}",
      runnerScriptName: "fixture.py", runnerScriptContent: "# fixture", runnerScriptLanguage: "python" };
    const id = crypto.randomUUID();
    const summary = { runId: `run-command-${id}`, status: "completed", totalIterations: 1, completedIterations: 1,
      finishedUtc: "2026-12-06T12:00:00.000Z" };
    await commands.enqueue(owner, device.device_id, id, request);
    assert.equal(await commands.complete(credential, id, summary), null);
    await commands.poll(credential);
    assert.equal(await commands.complete(credential, id, summary), null);
    const receipt = { state: "admitted", runId: summary.runId };
    await commands.acknowledge(credential, id, receipt);
    assert.equal((await commands.pendingCompletions(credential))[0].command_id, id);
    assert.equal(await commands.complete("invalid", id, summary), null);
    assert.equal(await commands.complete(credential, id, { ...summary, totalIterations: 2, completedIterations: 2 }), null);
    assert.equal((await commands.complete(credential, id, summary)).state, "finished");
    assert.equal((await commands.complete(credential, id, summary)).state, "finished");
    assert.equal(await commands.complete(credential, id, { ...summary, status: "failed" }), null);
    assert.equal((await commands.acknowledge(credential, id, receipt)).state, "finished");
    assert.deepEqual(await commands.pendingCompletions(credential), []);
    assert.deepEqual((await commands.get(owner, id)).terminal_summary, summary);
    assert.equal(await commands.get(other, id), null);
    assert.equal((await commands.enqueue(owner, device.device_id, crypto.randomUUID(), request)).state, "queued");
    await store.revoke(owner, device.device_id);
    assert.equal(await commands.complete(credential, id, summary), null);
    assert.deepEqual(await commands.pendingCompletions(credential), []);
  });
});

testOrSkip("PostgreSQL remote HTTP round trip admits once and relays completion after lost response", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner }) => {
    const { createCloudApp } = require("../cloud/app");
    const { createCommandStore } = require("../cloud/commands");
    const { createCommandProcessor } = require("../execution/commandProcessor");
    const { createCommandCompletionReader } = require("../execution/commandCompletion");
    const { createLaunchService } = require("../lib/launchService");
    const { createLaunchStore } = require("../lib/launchStore");
    const { exchangeCommand, exchangeObservations } = require("../execution/connector");
    const { createCommandObserver } = require("../execution/commandObservation");
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dockvision-remote-http-"));
    const sharedRoot = path.join(root, "shared");
    const journalRoot = path.join(root, "journal");
    const file = path.join(root, "connection.json");
    const credential = crypto.randomBytes(32).toString("base64url");
    const device = await store.redeem((await store.createPairing(owner, "Round trip PC")).pairingToken, credential);
    await store.heartbeat(credential, "GUEST_READY");
    const commandStore = createCommandStore(client);
    const id = crypto.randomUUID();
    const request = { executionMode: "custom", testName: "Fixture", configFileName: "fixture.json", configContent: "{}",
      runnerScriptName: "fixture.py", runnerScriptContent: "# fixture never executed", runnerScriptLanguage: "python" };
    await commandStore.enqueue(owner, device.device_id, id, request);
    await fs.promises.writeFile(file, JSON.stringify({ version: 1, origin: "https://fixture.example", credential }));
    const app = createCloudApp({ db: client, configuration: { origin: "https://fixture.example",
      stagingPassword: "fixture-only", remoteCommandsEnabled: true } });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    let loseAcknowledgement = true;
    let loseCompletion = true;
    let loseArtifact = true;
    let launches = 0;
    const transport = async (url, options) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options);
      if (url.includes("/artifacts/") && loseArtifact) {
        loseArtifact = false;
        assert.equal(response.status, 200);
        await response.json();
        throw new Error("Simulated lost artifact response");
      }
      if ((url.endsWith("/acknowledge") && loseAcknowledgement) || (url.endsWith("/complete") && loseCompletion)) {
        if (url.endsWith("/acknowledge")) loseAcknowledgement = false;
        else loseCompletion = false;
        assert.equal(response.status, 200);
        await response.json();
        throw new Error("Simulated lost committed response");
      }
      return response;
    };
    const admit = createLaunchService({ store: createLaunchStore({ sharedRoot }), readiness: async () => ({ containerId: "fixture" }) });
    const processCommand = createCommandProcessor({ sharedRoot, journalRoot, deviceId: device.device_id,
      execution: { launch(input, options) { launches++; return admit(input, options); } } });
    const readCompletion = createCommandCompletionReader({ sharedRoot, journalRoot, deviceId: device.device_id });
    const observe = createCommandObserver({ sharedRoot, journalRoot, deviceId: device.device_id, readCompletion,
      execution: { readOwned: async () => ({ artifactsFinalized: true }) } });
    try {
      await assert.rejects(exchangeCommand({ file, fetchFn: transport, processCommand }), /lost committed response/);
      assert.equal((await commandStore.get(owner, id)).state, "admitted");
      await exchangeCommand({ file, fetchFn: transport, processCommand });
      assert.equal(launches, 1);
      await exchangeObservations({ file, fetchFn: transport, observe });
      assert.equal((await commandStore.get(owner, id)).state, "admitted");
      const runRoot = path.join(sharedRoot, "runs", `run-command-${id}`);
      const metaPath = path.join(runRoot, "meta.json");
      const meta = JSON.parse(await fs.promises.readFile(metaPath, "utf8"));
      const finishedUtc = "2026-12-06T12:00:00.000Z";
      await fs.promises.writeFile(path.join(runRoot, "iterations", "1", "result.json"), JSON.stringify({ status: "completed", finishedUtc }));
      await fs.promises.writeFile(metaPath, JSON.stringify({ ...meta, status: "completed", finishedUtc,
        iterationState: { total: 1, current: 1, completed: 1, failed: 0 } }));
      await assert.rejects(exchangeObservations({ file, fetchFn: transport, observe }), /lost artifact response/);
      assert.equal((await commandStore.get(owner, id)).state, "admitted");
      await assert.rejects(exchangeObservations({ file, fetchFn: transport, observe }), /lost committed response/);
      assert.equal((await commandStore.get(owner, id)).state, "finished");
      await exchangeObservations({ file, fetchFn: transport, observe });
      const observations = require("../cloud/observations").createObservationStore(client);
      const history = (await observations.list(owner, device.device_id))[0];
      const resultArtifact = history.observation.artifacts.find((artifact) => artifact.label === "iterations/1/result.json");
      assert.ok(resultArtifact);
      assert.deepEqual(JSON.parse((await observations.artifact(owner, device.device_id, id, resultArtifact.name)).content), { status: "completed", finishedUtc });
      assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/devices/${device.device_id}/commands/${id}/artifacts/${resultArtifact.name}`)).status, 401);
      assert.equal((await commandStore.enqueue(owner, device.device_id, crypto.randomUUID(), request)).state, "queued");
      assert.equal(launches, 1);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

testOrSkip("PostgreSQL observations preserve owner scope, monotonic progress, immutable quotas and cancellation", async (t) => {
  await withPairingDatabase(t, async ({ client, store, owner, other }) => {
    const commands = require("../cloud/commands").createCommandStore(client);
    const observations = require("../cloud/observations").createObservationStore(client);
    const credential = crypto.randomBytes(32).toString("base64url");
    const device = await store.redeem((await store.createPairing(owner, "Observation PC")).pairingToken, credential);
    await store.heartbeat(credential, "GUEST_READY");
    const request = { executionMode: "custom", testName: "Fixture", configFileName: "fixture.json", configContent: "{}",
      runnerScriptName: "fixture.py", runnerScriptContent: "# fixture", runnerScriptLanguage: "python", runOptions: { iterations: 2 } };
    const id = crypto.randomUUID();
    await commands.enqueue(owner, device.device_id, id, request);
    assert.equal(await observations.requestCancel(other, device.device_id, id), null);
    assert.ok((await observations.requestCancel(owner, device.device_id, id)).cancellation_requested_at);
    assert.ok((await commands.poll(credential)).cancellation_requested_at);
    await commands.acknowledge(credential, id, { state: "admitted", runId: `run-command-${id}` });
    assert.ok((await observations.pending(credential))[0].cancellation_requested_at);
    assert.deepEqual(await observations.list(other, device.device_id), []);
    const observation = { runId: `run-command-${id}`, status: "running", totalIterations: 2,
      currentIteration: 2, completedIterations: 1, logs: "bounded fixture log", artifacts: [{ name: "file-0.json", label: "iterations/1/result.json", bytes: 2 }] };
    assert.equal(await observations.observe("invalid", id, observation), null);
    assert.ok(await observations.observe(credential, id, observation));
    assert.equal(await observations.observe(credential, id, { ...observation, currentIteration: 1, completedIterations: 0 }), null);
    assert.equal(await observations.upload(credential, id, "file-1.json", Buffer.from("{}")), null);
    assert.equal(await observations.upload(credential, id, "file-0.json", Buffer.from("xxx")), null);
    assert.ok(await observations.upload(credential, id, "file-0.json", Buffer.from("{}")));
    assert.ok(await observations.upload(credential, id, "file-0.json", Buffer.from("{}")));
    assert.equal(await observations.upload(credential, id, "file-0.json", Buffer.from("[]")), null);
    const secondConnection = new Client({ ...adminConfig(), database: client.database });
    await secondConnection.connect();
    try {
      const competing = require("../cloud/observations").createObservationStore(secondConnection);
      const attempts = await Promise.all([observations.upload(credential, id, "file-0.json", Buffer.from("{}")),
        competing.upload(credential, id, "file-0.json", Buffer.from("[]"))]);
      assert.ok(attempts[0]);
      assert.equal(attempts[1], null);
    } finally { await secondConnection.end(); }
    assert.equal(await observations.observe(credential, id, { ...observation, artifacts: [] }), null);
    assert.equal(await observations.artifact(other, device.device_id, id, "file-0.json"), null);
    assert.equal((await observations.artifact(owner, device.device_id, id, "file-0.json")).content.toString(), "{}");
    await commands.complete(credential, id, { runId: observation.runId, status: "completed", totalIterations: 2,
      completedIterations: 2, finishedUtc: "2026-12-06T12:00:00.000Z" });
    assert.deepEqual(await observations.pending(credential), []);
    assert.equal(await observations.observe(credential, id, observation), null);
    assert.equal(await observations.requestCancel(owner, device.device_id, id), null);
    const history = (await observations.list(owner, device.device_id))[0];
    assert.equal(history.state, "finished");
    assert.equal(history.request, undefined);
    await store.revoke(owner, device.device_id);
    assert.equal(await observations.upload(credential, id, "file-0.json", Buffer.from("{}")), null);
  });
});

testOrSkip("the local entry point starts on PORT with isolated storage and a disposable database", { timeout: 30000 }, async (t) => {
  await withDisposableDatabase(t, async (client) => {
    const sharedRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dockvision-startup-integration-"));
    const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
      cwd: path.join(__dirname, ".."),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PORT: "0",
        DB_NAME: client.connectionParameters.database,
        DOCKVISION_SHARED_ROOT: sharedRoot,
        EMAIL_HOST: "",
      },
    });
    let output = "";
    child.stderr.on("data", (data) => { output += data; });
    try {
      const base = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${output}`)), 10000);
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${output}`)); });
        child.stdout.on("data", (data) => {
          output += data;
          const match = output.match(/Backend running on http:\/\/localhost:(\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(`http://127.0.0.1:${match[1]}`);
          }
        });
      });
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).success, true);
      const registered = await fetch(`${base}/api/auth/register`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Startup Test", email: "startup@example.com", password: "ValidPass1!", confirmPassword: "ValidPass1!" }),
      });
      assert.equal(registered.status, 201);
      await registered.json();
      const cookie = registered.headers.get("set-cookie").split(";")[0];
      const headers = { Cookie: cookie };
      const profile = await fetch(`${base}/api/profile`, { headers });
      assert.equal(profile.status, 200);
      assert.equal((await profile.json()).user.email, "startup@example.com");
      const history = await fetch(`${base}/api/runs`, { headers });
      assert.equal(history.status, 200);
      assert.deepEqual((await history.json()).runs, []);
      // Invalid input must fail before Docker or guest readiness is consulted.
      const rejected = await fetch(`${base}/api/runs/start`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}",
      });
      assert.equal(rejected.status, 400);
      assert.equal((await client.query("SELECT email FROM users")).rows[0].email, "startup@example.com");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill();
        await exited;
      }
      await fs.promises.rm(sharedRoot, { recursive: true, force: true });
    }
  });
});
