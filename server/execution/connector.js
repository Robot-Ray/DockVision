const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { randomBytes } = require("node:crypto");

function trustedOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Cloud URL must be a bare HTTPS origin.");
  }
  return url.origin;
}

function credentialPath() {
  // Deliberately outside the repository, guest share, and downloadable package.
  return process.env.DOCKVISION_CONNECTION_FILE || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".config"), "DockVision", "connection.json");
}

async function post(origin, route, body, credential, { fetchFn = fetch, signal } = {}) {
  const response = await fetchFn(`${origin}/api/device-agent/${route}`, {
    method: "POST", redirect: "error", signal: signal || AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "PC authorization was rejected. Revoke and pair again." : "Cloud connection request failed.");
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function pairDevice({ origin, pairingToken, file = credentialPath(), fetchFn = fetch }) {
  origin = trustedOrigin(origin);
  if (!/^[A-Za-z0-9_-]{43}$/.test(pairingToken || "")) throw new Error("A valid one-time pairing token is required.");
  const credential = randomBytes(32).toString("base64url");
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Persist before sending: a lost response must not lose the candidate secret.
  // Exclusive creation prevents overwriting a previous connection or uncertain pair.
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify({ version: 1, origin, credential }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Do not automatically retry a single-use pairing exchange on network failure.
  const result = await post(origin, "pair", { pairingToken, credential }, null, { fetchFn });
  return { deviceId: result.deviceId, file };
}

async function heartbeat({ file = credentialPath(), fetchFn = fetch, signal, readinessCode = "UNKNOWN" } = {}) {
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  const origin = trustedOrigin(saved.origin);
  if (saved.version !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(saved.credential || "")) throw new Error("Invalid local connection file.");
  return post(origin, "heartbeat", { readinessCode }, saved.credential, { fetchFn, signal });
}

// Dependency-injected development transport. The normal connect CLI never opts
// into processing: execution ownership and consent must be supplied by a runtime.
async function exchangeCommand({ file = credentialPath(), fetchFn = fetch, signal, processCommand }) {
  if (typeof processCommand !== "function") throw new Error("A command processor is required.");
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  const origin = trustedOrigin(saved.origin);
  if (saved.version !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(saved.credential || "")) throw new Error("Invalid local connection file.");
  const send = (route, body) => post(origin, `commands/${route}`, body, saved.credential,
    { fetchFn, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
  const { command } = await send("poll", {});
  if (!command || signal?.aborted) return null;
  const receipt = await processCommand(command);
  // Lost acknowledgements are safe to repeat: cloud receipt updates are immutable
  // and the local processor returns persisted admission evidence on redelivery.
  await send("acknowledge", { commandId: command.command_id, receipt });
  return receipt;
}

async function exchangeCompletions({ file = credentialPath(), fetchFn = fetch, signal, readCompletion }) {
  if (typeof readCompletion !== "function") throw new Error("A completion evidence reader is required.");
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  const origin = trustedOrigin(saved.origin);
  if (saved.version !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(saved.credential || "")) throw new Error("Invalid local connection file.");
  const send = (route, body) => post(origin, `commands/${route}`, body, saved.credential,
    { fetchFn, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
  const { commands } = await send("pending-completions", {});
  if (!Array.isArray(commands) || commands.length > 1) throw new Error("Invalid pending completion response.");
  for (const command of commands) {
    if (signal?.aborted) return;
    const summary = await readCompletion(command);
    if (summary && !signal?.aborted) await send("complete", { commandId: command.command_id, summary });
  }
}

async function exchangeObservations({ file = credentialPath(), fetchFn = fetch, signal, observe }) {
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  const origin = trustedOrigin(saved.origin);
  if (saved.version !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(saved.credential || "")) throw new Error("Invalid connection file.");
  const send = (body) => post(origin, "commands/sync", body, saved.credential,
    { fetchFn, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
  const { commands } = await send({});
  if (!Array.isArray(commands) || commands.length > 20) throw new Error("Invalid sync response.");
  for (const command of commands) {
    if (signal?.aborted) return;
    const report = await observe(command);
    if (!report || signal?.aborted) continue;
    if (command.state === "admitted") await send({ commandId: command.command_id, observation: report.observation });
    for (const artifact of report.files) {
      if (signal?.aborted) return;
      if (command.uploaded?.includes(artifact.name)) continue;
      const response = await fetchFn(`${origin}/api/device-agent/commands/${command.command_id}/artifacts/${artifact.name}`, {
        method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
        headers: { authorization: `Bearer ${saved.credential}`, "Content-Type": "application/octet-stream" }, body: artifact.content,
      });
      if (!response.ok) { const error = new Error("Artifact relay failed."); error.status = response.status; throw error; }
      await response.json();
    }
    if (command.state === "admitted" && report.summary && !signal?.aborted) {
      await post(origin, "commands/complete", { commandId: command.command_id, summary: report.summary }, saved.credential,
        { fetchFn, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
    }
  }
}

async function runConnector({ signal, file, log = console.log, fetchFn = fetch, reportReadiness = async () => "UNKNOWN" } = {}) {
  while (!signal?.aborted) {
    try {
      let readinessCode = "UNKNOWN";
      try { readinessCode = await reportReadiness(); } catch { /* Probe failure must not reuse old readiness. */ }
      if (signal?.aborted) return;
      const report = await heartbeat({ file, fetchFn, readinessCode, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
      if (report.executionConfigured !== false) throw new Error("Unsupported cloud execution protocol.");
      log("PC connector online. Remote execution is not implemented yet.");
    } catch (error) {
      if (signal?.aborted) return;
      if (error.status === 401) throw error;
      log("Cloud connection unavailable; will retry connectivity only.");
    }
    await new Promise((resolve) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, 20000);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted) done();
    });
  }
}

if (require.main === module) {
  const command = process.argv[2];
  if (command === "pair") {
    // Token comes from the environment, never a command-line argument/history.
    pairDevice({ origin: process.env.DOCKVISION_CLOUD_ORIGIN, pairingToken: process.env.DOCKVISION_PAIRING_TOKEN })
      .then(() => console.log("PC paired. Run the connector to report connectivity."))
      .catch(() => { console.error("Pairing could not be confirmed. Preserve the local connection file; try connectivity before pairing again. Never share this file."); process.exitCode = 1; });
  } else if (command === "connect") {
    require("dotenv").config({ path: path.resolve(__dirname, "..", ".env"), quiet: true });
    const { createReadinessReporter } = require("./readiness");
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    runConnector({ signal: controller.signal, reportReadiness: createReadinessReporter() }).catch(() => {
      console.error("Connector stopped: check pairing and local credential configuration.");
      process.exitCode = 1;
    }).finally(() => {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
    });
  } else {
    console.error("Usage: node execution/connector.js pair|connect");
    process.exitCode = 1;
  }
}

module.exports = { trustedOrigin, credentialPath, pairDevice, heartbeat, runConnector, exchangeCommand, exchangeCompletions, exchangeObservations };