// Explicit development entry point. Importing does not load execution or start IO.
async function runRemoteService({
  consent = process.env.DOCKVISION_REMOTE_EXECUTION_CONSENT,
  file,
  journalRoot,
  sharedRoot,
  signal,
  log = console.log,
  fetchFn = fetch,
  preflight = () => require("./preflight").checkLocalPrerequisites(),
  claimOwnership = (root) => require("./ownership").claimExecutionOwnership({ sharedRoot: root }),
  createExecution,
  reportReadiness,
  wait = (abortSignal) => new Promise((resolve) => {
    const done = () => { clearTimeout(timer); abortSignal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, 5000);
    abortSignal?.addEventListener("abort", done, { once: true });
    if (abortSignal?.aborted) done();
  }),
} = {}) {
  if (consent !== "ALLOW_PAIRED_ACCOUNT_TESTS") throw new Error("Explicit local remote-execution consent is required.");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const os = require("node:os");
  const { heartbeat, exchangeCommand, exchangeObservations, credentialPath } = require("./connector");
  const { COMMAND_ID } = require("../lib/remoteCommand");
  sharedRoot = path.resolve(sharedRoot || process.env.DOCKVISION_SHARED_ROOT || path.resolve(__dirname, "../../WindowsVm/shared"));
  file = path.resolve(file || credentialPath());
  journalRoot = path.resolve(journalRoot || process.env.DOCKVISION_COMMAND_JOURNAL_ROOT || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".config"), "DockVision", "commands"));
  const relative = path.relative(sharedRoot, journalRoot);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("Command journals must be outside guest-shared storage.");
  }
  const credentialRelative = path.relative(sharedRoot, file);
  if (!credentialRelative || (!credentialRelative.startsWith(`..${path.sep}`) && credentialRelative !== ".." && !path.isAbsolute(credentialRelative))) {
    throw new Error("Device credentials must be outside guest-shared storage.");
  }
  if (!createExecution) {
    const { DEFAULT_SHARED_ROOT } = require("../lib/launchStore");
    // Supervision/recovery resolve the environment-selected root at import time.
    // A caller-only override cannot silently point admission at a different root.
    if (path.resolve(DEFAULT_SHARED_ROOT) !== sharedRoot) {
      throw new Error("Set DOCKVISION_SHARED_ROOT before importing the remote runtime.");
    }
  }
  // Authorize connectivity before claiming any execution/storage authority.
  const paired = await heartbeat({ file, fetchFn, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
  if (!COMMAND_ID.test(paired.deviceId) || paired.executionConfigured !== false) throw new Error("Unsupported device protocol.");
  if (signal?.aborted) return;
  if ((await preflight())?.ok !== true) throw new Error("Local prerequisites failed.");
  if (signal?.aborted) return;
  await claimOwnership(sharedRoot);
  await fs.mkdir(journalRoot, { recursive: true, mode: 0o700 });
  // Remote polling never starts a stopped VM. The developer must start it through
  // the established local workflow separately. Local admission rechecks readiness.
  const execution = createExecution ? createExecution() : (() => {
    const { createLocalExecution } = require("./localExecution");
    const { createLaunchService } = require("../lib/launchService");
    const { createLaunchStore } = require("../lib/launchStore");
    const { createGuestReadiness } = require("../lib/guestReadiness");
    const { getWindowsVmStatus } = require("../lib/windowsVm");
    return createLocalExecution({ admit: createLaunchService({
      store: createLaunchStore({ sharedRoot }),
      readiness: createGuestReadiness({ sharedRoot, allowStart: false,
        getStatus: () => getWindowsVmStatus({ readOnly: true }) }),
    }) });
  })();
  const { createCommandProcessor } = require("./commandProcessor");
  const processCommand = createCommandProcessor({ journalRoot, sharedRoot, execution, deviceId: paired.deviceId });
  const readCompletion = require("./commandCompletion").createCommandCompletionReader({ journalRoot, sharedRoot, deviceId: paired.deviceId });
  const observe = require("./commandObservation").createCommandObserver({ journalRoot, sharedRoot,
    deviceId: paired.deviceId, execution, readCompletion });
  reportReadiness ||= require("./readiness").createReadinessReporter({ sharedRoot });
  try {
    await execution.start();
    while (!signal?.aborted) {
      try {
        let readinessCode = "UNKNOWN";
        try { readinessCode = await reportReadiness(); } catch { /* Never reuse stale readiness. */ }
        if (signal?.aborted) break;
        await heartbeat({ file, fetchFn, readinessCode,
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : undefined });
        await exchangeCommand({ file, fetchFn, signal, processCommand });
        await exchangeObservations({ file, fetchFn, signal, observe });
        log("Remote connector synchronized commands, cancellation, bounded outputs and terminal summaries.");
      } catch (error) {
        if (signal?.aborted) break;
        if (error.status === 401 || error.status === 409) throw error;
        // Redelivery is safe only through the durable command processor. Never
        // resubmit a browser launch or create a replacement command here.
        log("Remote development connection unavailable; preserving command state.");
      }
      await wait(signal);
    }
  } finally {
    await execution.stop();
  }
}

if (require.main === module) {
  require("dotenv").config({ path: require("node:path").resolve(__dirname, "../.env"), quiet: true });
  const controller = new AbortController();
  // The supervisor has no drain API. Match the execution CLI: stop maintenance,
  // then exit this process without cancelling guest work or clearing run pointers.
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  runRemoteService({ signal: controller.signal }).catch(() => {
    console.error("Remote development service stopped. Check consent, pairing, prerequisites, and ownership; preserve all journals.");
    process.exitCode = 1;
  }).finally(() => {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    process.exit(process.exitCode || 0);
  });
}

module.exports = { runRemoteService };