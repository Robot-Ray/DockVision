const { createGuestReadiness } = require("../lib/guestReadiness");
const { getWindowsVmStatus } = require("../lib/windowsVm");

// Diagnostic only: no recovery, ownership claim, VM start, or launch admission.
function createReadinessReporter({ getStatus = () => getWindowsVmStatus({ readOnly: true }), sharedRoot, io, now } = {}) {
  return async function reportReadiness() {
    let status;
    try {
      status = await getStatus();
    } catch {
      return "DOCKER_UNAVAILABLE";
    }
    if (!status?.available) return "DOCKER_UNAVAILABLE";
    if (!status.running || !status.containerId) return "GUEST_NOT_READY";
    // Never use a heartbeat to prove readiness for an unknown container boot.
    if (!Number.isFinite(Date.parse(status.startedAt))) return "AGENT_NOT_READY";
    try {
      await createGuestReadiness({ sharedRoot, io, now, getStatus: async () => status, allowStart: false })();
      return "GUEST_READY";
    } catch (error) {
      return ["GUEST_PREPARING", "GUEST_PREPARATION_FAILED", "AGENT_NOT_READY"].includes(error.code)
        ? error.code : "AGENT_NOT_READY";
    }
  };
}

module.exports = { createReadinessReporter };