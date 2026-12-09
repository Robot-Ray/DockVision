const fs = require("node:fs");
const { createLocalApproval, createWebsiteKeyResolver } = require("./localApproval");
const { createBrowserExecutionApp } = require("./browserApp");

async function startBrowserService() {
  const origin = process.env.DOCKVISION_WEBSITE_ORIGIN;
  fs.mkdirSync("/data/connection", { recursive: true });
  const approval = createLocalApproval("/data/connection/approval.json");
  const resolvePublicKey = createWebsiteKeyResolver(origin);
  const report = await require("./preflight").checkLocalPrerequisites();
  if (!report.ok) throw new Error("Docker preflight failed. Run the preflight command for diagnostics.");
  require("./ownership").claimExecutionOwnership();
  const execution = require("./localExecution").createLocalExecution();
  const app = createBrowserExecutionApp({ execution, origin, approval, resolvePublicKey });
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(5001, "0.0.0.0", () => resolve(listener));
    listener.once("error", reject);
  });
  execution.start();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    execution.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10000).unref();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log("Local Docker API ready on port 5001. Approve this PC from your signed-in DockVision account; no connection secret is needed.");
  return server;
}

if (require.main === module) startBrowserService().catch(() => {
  console.error("Local Docker API startup failed. Check origin/key configuration, Docker preflight and execution ownership; no automatic takeover is performed.");
  process.exitCode = 1;
});
module.exports = { startBrowserService };