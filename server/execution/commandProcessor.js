const fs = require("node:fs/promises");
const path = require("node:path");
const { COMMAND_ID, validateRemoteRequest, validateReceipt } = require("../lib/remoteCommand");

async function writeExclusive(file, value) {
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readOptional(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Caller must hold the existing process-lifetime execution ownership claim.
// Exclusive intent creation additionally prevents two processors from executing
// the same command. Unknown/crashed attempts are never replayed.
function createCommandProcessor({ journalRoot, sharedRoot, execution, deviceId, now = Date.now }) {
  if (!path.isAbsolute(journalRoot || "") || !path.isAbsolute(sharedRoot || "") || !COMMAND_ID.test(deviceId)) {
    throw new Error("Absolute journal/shared roots and a paired device ID are required.");
  }
  return async function processCommand(command) {
    if (!command || !COMMAND_ID.test(command.command_id) || command.device_id !== deviceId ||
        !Number.isSafeInteger(command.owner_user_id) || command.owner_user_id < 1) {
      throw new Error("Invalid command envelope.");
    }
    const digest = validateRemoteRequest(command.request);
    if (digest !== command.request_hash || !Number.isFinite(Date.parse(command.expires_at))) {
      throw new Error("Invalid command digest or expiry.");
    }
    const identity = { commandId: command.command_id, requestHash: digest };
    const intent = { ...identity, ownerUserId: command.owner_user_id, deviceId };
    const root = path.join(journalRoot, command.command_id);
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const receiptFile = path.join(root, "receipt.json");
    let first = false;
    try {
      await writeExclusive(path.join(root, "intent.json"), intent);
      first = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const existing = await readOptional(path.join(root, "intent.json"));
      if (JSON.stringify(existing) !== JSON.stringify(intent)) throw new Error("Command identity conflict or incomplete journal.");
    }
    const runId = `run-command-${command.command_id}`;
    const previous = await readOptional(receiptFile);
    if (previous) {
      if (!validateReceipt(previous) || (previous.state === "admitted" && previous.runId !== runId)) {
        throw new Error("Invalid command receipt journal.");
      }
      return previous;
    }
    if (!first) {
      // The active pointer is the admission commit evidence. Metadata alone can
      // exist before publication and must never imply admission. If the pointer
      // moved on, lack of evidence is uncertainty, never permission to relaunch.
      const pointer = await readOptional(path.join(sharedRoot, "active", "current-run.json"));
      const meta = await readOptional(path.join(sharedRoot, "runs", runId, "meta.json"));
      const iteration = pointer?.iterationNumber;
      const prefix = `runs/${runId}/iterations/${iteration}`;
      const channel = { taskPath: `${prefix}/task.json`, resultPath: `${prefix}/result.json`,
        logsDir: `${prefix}/logs`, screenshotsDir: `${prefix}/screenshots`, artifactsDir: `${prefix}/artifacts` };
      const admitted = pointer?.runId === runId && pointer.ownerUserId === intent.ownerUserId &&
        pointer.remoteCommand?.commandId === identity.commandId && pointer.remoteCommand.requestHash === digest &&
        Number.isSafeInteger(iteration) && iteration > 0 &&
        Object.entries(channel).every(([key, value]) => pointer.channel?.[key] === value) &&
        meta?.runId === runId && meta.ownerUserId === intent.ownerUserId &&
        meta.remoteCommand?.commandId === identity.commandId && meta.remoteCommand.requestHash === digest;
      // Do not persist an indeterminate receipt here: another process may still
      // be finishing its first attempt. Returning uncertainty is fail-closed.
      return admitted ? { state: "admitted", runId } : { state: "indeterminate" };
    }
    let receipt;
    if (Date.parse(command.expires_at) <= now() || command.cancellation_requested_at) {
      receipt = { state: "rejected" };
    } else {
      try {
        const accepted = await execution.launch(command.request, { ownerUserId: intent.ownerUserId, remoteCommand: identity });
        if (accepted?.runId !== runId) throw new Error("Unexpected admission identity.");
        receipt = { state: "admitted", runId };
      } catch (error) {
        // Only explicit validation/readiness rejections prove non-admission.
        const nonAdmission = new Set(["INVALID_LAUNCH_REQUEST", "INVALID_TASK_PLAN", "NOT_AUTHENTICATED",
          "ACCOUNT_DELETION_PENDING", "RUN_ACTIVE", "ACTIVE_RUN_STATE_INVALID", "GUEST_UNAVAILABLE",
          "GUEST_NOT_READY", "GUEST_STARTING", "GUEST_START_FAILED", "AGENT_NOT_READY",
          "GUEST_PREPARING", "GUEST_PREPARATION_FAILED"]);
        receipt = { state: nonAdmission.has(error.code) ? "rejected" : "indeterminate" };
      }
    }
    await writeExclusive(receiptFile, receipt);
    return receipt;
  };
}

module.exports = { createCommandProcessor };