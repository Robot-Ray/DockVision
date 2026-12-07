const { COMMAND_ID } = require("./remoteCommand");

const ARTIFACT_NAME = /^file-[0-9]{1,3}\.(json|txt|log|png|jpg|jpeg|zip|csv)$/;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_RUN_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 32;
const ACTIVE_STATUSES = new Set(["queued", "running", "cancelling"]);

function validateObservation(commandId, value) {
  if (!COMMAND_ID.test(commandId) || !value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "artifacts,completedIterations,currentIteration,logs,runId,status,totalIterations") return false;
  if (value.runId !== `run-command-${commandId}` || !ACTIVE_STATUSES.has(value.status) ||
      !Number.isInteger(value.totalIterations) || value.totalIterations < 1 || value.totalIterations > 30 ||
      !Number.isInteger(value.currentIteration) || value.currentIteration < 1 || value.currentIteration > value.totalIterations ||
      !Number.isInteger(value.completedIterations) || value.completedIterations < 0 || value.completedIterations > value.currentIteration ||
      typeof value.logs !== "string" || Buffer.byteLength(value.logs) > 16384 ||
      !Array.isArray(value.artifacts) || value.artifacts.length > MAX_FILES) return false;
  let bytes = 0;
  const names = new Set();
  for (const file of value.artifacts) {
    if (!file || Object.keys(file).sort().join(",") !== "bytes,label,name" || !ARTIFACT_NAME.test(file.name) ||
        names.has(file.name) || typeof file.label !== "string" || !file.label || file.label.length > 160 ||
        /[\x00-\x1f\x7f]/.test(file.label) || !Number.isInteger(file.bytes) || file.bytes < 0 || file.bytes > MAX_FILE_BYTES) return false;
    names.add(file.name);
    bytes += file.bytes;
  }
  return bytes <= MAX_RUN_BYTES;
}

module.exports = { ARTIFACT_NAME, MAX_FILE_BYTES, MAX_RUN_BYTES, MAX_FILES, validateObservation };