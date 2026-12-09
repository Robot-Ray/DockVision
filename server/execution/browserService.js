const fs = require("node:fs");
const { randomBytes, createPublicKey } = require("node:crypto");
const { createBrowserExecutionApp } = require("./browserApp");

async function startBrowserService() {
  const origin = process.env.DOCKVISION_WEBSITE_ORIGIN;
  const publicKey = createPublicKey(Buffer.from(process.env.DOCKVISION_WEBSITE_PUBLIC_KEY || "", "base64").toString());
  const secretPath = "/data/connection/token";
  fs.mkdirSync("/data/connection", { recursive: true });
  try { fs.writeFileSync(secretPath, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const token = fs.readFileSync(secretPath, "utf8").trim();
  const report = await require("./preflight").checkLocalPrerequisites();
  if (!report.ok) throw new Error("Docker preflight failed. Run the preflight command for diagnostics.");
  require("./ownership").claimExecutionOwnership();
  const execution = require("./localExecution").createLocalExecution();
  const app = createBrowserExecutionApp({ execution, origin, token, publicKey });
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
  console.log("Local Docker API ready on port 5001. Connection secret is stored in /data/connection/token; it is never logged.");
  return server;
}

if (require.main === module) startBrowserService().catch(() => {
  console.error("Local Docker API startup failed. Check origin/key configuration, Docker preflight and execution ownership; no automatic takeover is performed.");
  process.exitCode = 1;
});
module.exports = { startBrowserService };