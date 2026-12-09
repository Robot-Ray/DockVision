// Read-only validation: never builds images, contacts the daemon, or starts a VM.
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const env = {
  ...process.env,
  DOCKVISION_WEBSITE_ORIGIN: "https://dockvision.example",
  DOCKVISION_WEBSITE_PUBLIC_KEY: "public-key-validation-fixture",
  DOCKVISION_VM_STORAGE_SOURCE: "C:/DockVision/windows",
  DOCKVISION_VM_SHARED_SOURCE: "C:/DockVision/artifacts",
};
for (const file of ["compose.yml", "windows.yml"]) {
  const result = spawnSync("docker", ["compose", "-f", path.join(__dirname, file), "config", "--quiet"], {
    env, encoding: "utf8", timeout: 20000,
  });
  console.log(`${file}: ${result.status === 0 ? "valid" : "validation blocked or failed"}`);
  if (result.status !== 0) {
    console.error(result.error?.message || result.stderr);
    process.exitCode = 1;
  }
}