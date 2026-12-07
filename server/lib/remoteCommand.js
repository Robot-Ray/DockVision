const { createHash } = require("node:crypto");
const { validateLaunchRequest, LaunchError } = require("./launchRequest");

const COMMAND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REQUEST_FIELDS = new Set(["executionMode", "testName", "configFileName", "configContent",
  "runnerScriptName", "runnerScriptContent", "runnerScriptLanguage", "runOptions"]);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function requestHash(request) {
  return createHash("sha256").update(JSON.stringify(canonical(request))).digest("hex");
}

function validateRemoteRequest(request) {
  validateLaunchRequest(request);
  if (Object.keys(request).some((key) => !REQUEST_FIELDS.has(key))) {
    throw new LaunchError(400, "INVALID_LAUNCH_REQUEST", "Remote requests contain only launch input fields.");
  }
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > 10 * 1024 * 1024) {
    throw new LaunchError(413, "INVALID_LAUNCH_REQUEST", "Remote launch input exceeds 10 MB.");
  }
  return requestHash(request);
}

function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return false;
  const keys = Object.keys(receipt).sort().join(",");
  if (receipt.state === "admitted") {
    return keys === "runId,state" && /^run-command-[0-9a-f-]{36}$/.test(receipt.runId || "") &&
      COMMAND_ID.test(receipt.runId.slice(12));
  }
  return ["rejected", "indeterminate"].includes(receipt.state) && keys === "state";
}

function validateTerminalSummary(commandId, summary) {
  if (!COMMAND_ID.test(commandId) || !summary || typeof summary !== "object" || Array.isArray(summary)) return false;
  if (Object.keys(summary).sort().join(",") !== "completedIterations,finishedUtc,runId,status,totalIterations") return false;
  if (summary.runId !== `run-command-${commandId}` || !["completed", "failed", "cancelled"].includes(summary.status)) return false;
  if (typeof summary.finishedUtc !== "string" || !Number.isFinite(Date.parse(summary.finishedUtc)) ||
      new Date(summary.finishedUtc).toISOString() !== summary.finishedUtc) return false;
  if (!Number.isInteger(summary.totalIterations) || summary.totalIterations < 1 || summary.totalIterations > 30 ||
      !Number.isInteger(summary.completedIterations) || summary.completedIterations < 0 ||
      summary.completedIterations > summary.totalIterations) return false;
  return summary.status !== "completed" || summary.completedIterations === summary.totalIterations;
}

module.exports = { COMMAND_ID, requestHash, validateRemoteRequest, validateReceipt, validateTerminalSummary };