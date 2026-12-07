const fs = require("node:fs/promises");
const path = require("node:path");
const { COMMAND_ID, validateTerminalSummary } = require("../lib/remoteCommand");

async function readOptional(file) {
  try { return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// Read-only evidence collection, separate from readRun(), which can update
// metadata while constructing its browser snapshot. Never infer completion from
// connectivity, an idle guest, metadata alone, or one successful early iteration.
function createCommandCompletionReader({ sharedRoot, journalRoot, deviceId }) {
  if (!path.isAbsolute(sharedRoot || "") || !path.isAbsolute(journalRoot || "") || !COMMAND_ID.test(deviceId)) {
    throw new Error("Absolute shared/journal roots and a paired device are required.");
  }
  return async function readCompletion(command) {
    if (!command || !COMMAND_ID.test(command.command_id) || command.device_id !== deviceId ||
        !Number.isSafeInteger(command.owner_user_id) || command.owner_user_id < 1 ||
        !/^[a-f0-9]{64}$/.test(command.request_hash || "")) throw new Error("Invalid completion command identity.");
    const runId = `run-command-${command.command_id}`;
    const journal = path.join(journalRoot, command.command_id);
    const root = path.join(sharedRoot, "runs", runId);
    const [intent, receipt, meta] = await Promise.all([
      readOptional(path.join(journal, "intent.json")), readOptional(path.join(journal, "receipt.json")),
      readOptional(path.join(root, "meta.json")),
    ]);
    if (intent?.commandId !== command.command_id || intent.requestHash !== command.request_hash ||
        intent.deviceId !== deviceId || intent.ownerUserId !== command.owner_user_id ||
        (receipt && (receipt.state !== "admitted" || receipt.runId !== runId)) ||
        meta?.runId !== runId || meta.ownerUserId !== command.owner_user_id ||
        meta.remoteCommand?.commandId !== command.command_id || meta.remoteCommand.requestHash !== command.request_hash) return null;
    // Cloud only requests summaries for already acknowledged admissions. A local
    // receipt may be missing after pointer-led reconciliation; the cloud admission
    // and matching intent/meta still identify the same run without relaunching it.
    const rootResult = await readOptional(path.join(root, "result.json"));
    const terminal = new Set(["completed", "failed", "cancelled"]);
    const status = rootResult && terminal.has(rootResult.status) ? rootResult.status : meta.status;
    if (!terminal.has(status)) return null;
    const state = meta.iterationState;
    const summary = { runId, status, finishedUtc: rootResult?.finishedUtc || meta.finishedUtc,
      totalIterations: state?.total, completedIterations: state?.completed };
    if (!validateTerminalSummary(command.command_id, summary) || !Number.isSafeInteger(state?.current) ||
        state.current < 1 || state.current > state.total) return null;
    if (rootResult && terminal.has(rootResult.status)) return summary;
    // Aggregate completion needs each successful result, not merely the last one.
    for (let iteration = 1; iteration <= state.completed; iteration++) {
      const result = await readOptional(path.join(root, "iterations", String(iteration), "result.json"));
      if (result?.status !== "completed") return null;
    }
    if (status === "completed") return state.current === state.total ? summary : null;
    const result = await readOptional(path.join(root, "iterations", String(state.current), "result.json"));
    if (result?.status === status && state.current === state.completed + 1) return summary;
    // Cancellation observed between successful iterations has no cancelled guest
    // result. Require the persisted request and success at that exact boundary.
    if (status === "cancelled" && state.completed > 0 && state.current === state.completed && result?.status === "completed") {
      const cancellation = await readOptional(path.join(root, "cancel-request.json"));
      if (cancellation?.status === "requested") return summary;
    }
    return null;
  };
}

module.exports = { createCommandCompletionReader };