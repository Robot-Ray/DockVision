const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readDesktopImage, createDesktopCompose } = require("../cloud/desktopSetup");
const { createCloudApp } = require("../cloud/app");
const image = `ghcr.io/robot-ray/dockvision-local@sha256:${"a".repeat(64)}`;
const origin = "https://fixture.example";

test("desktop download accepts only pinned release images and a fixed HTTPS origin", () => {
  assert.equal(readDesktopImage(undefined), null);
  assert.equal(readDesktopImage(image), image);
  for (const value of ["latest", "ghcr.io/robot-ray/dockvision-local:0.2.0", image.replace("robot-ray", "untrusted"), `${image}\n`]) {
    assert.throws(() => readDesktopImage(value));
  }
  for (const value of ["http://fixture.example", `${origin}/path`, `${origin}/`, "https://user:pass@fixture.example", "https://$HOST.example"]) {
    assert.throws(() => createDesktopCompose({ origin: value, desktopImage: image }));
  }
});

test("download config uses prebuilt image, dedicated persistent storage, and loopback only", () => {
  const document = createDesktopCompose({ origin, desktopImage: image });
  const service = document.services.execution;
  assert.equal(service.image, image);
  assert.equal(service.build, undefined);
  assert.equal(service.environment.DOCKVISION_WEBSITE_ORIGIN, origin);
  assert.deepEqual(service.ports, ["127.0.0.1:5001:5001"]);
  assert.equal(service.restart, "no");
  assert.equal(service.environment.COMPOSE_PROJECT_NAME, "dockvision-desktop-vm");
  assert.equal(service.environment.DOCKVISION_VM_STORAGE_SOURCE, "C:/DockVision/Desktop/windows");
  assert.equal(service.environment.DOCKVISION_VM_SHARED_SOURCE, "C:/DockVision/Desktop/artifacts");
  assert.ok(service.volumes.includes("connection:/data/connection"));
  for (const mount of service.volumes.filter((item) => typeof item === "object")) assert.equal(mount.bind.create_host_path, false);
  assert.doesNotMatch(JSON.stringify(document), /SIGNING_KEY|password|session_token|build|\$\{/);
});

test("setup availability and attachment require no account, never perform database or execution work", async (t) => {
  for (const desktopImage of [null, image]) {
    const app = createCloudApp({ configuration: { origin, desktopImage }, db: { query() { assert.fail("Unexpected database request"); } } });
    const server = await new Promise((resolve) => { const listener = app.listen(0, "127.0.0.1", () => resolve(listener)); });
    t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const status = await fetch(`${base}/api/local-execution/setup`);
    assert.deepEqual(await status.json(), { available: Boolean(desktopImage) });
    const download = await fetch(`${base}/api/local-execution/compose`);
    assert.equal(download.status, desktopImage ? 200 : 503);
    assert.equal(download.headers.get("www-authenticate"), null);
    assert.equal(download.headers.get("cache-control"), "no-store");
    if (desktopImage) {
      assert.match(download.headers.get("content-disposition"), /attachment; filename="dockvision-compose.yaml"/);
      assert.deepEqual(await download.json(), createDesktopCompose({ origin, desktopImage }));
    }
    const ticket = await fetch(`${base}/api/local-execution/ticket`, { method: "POST", headers: { origin } });
    assert.equal(ticket.status, 401);
  }
});

test("downloaded JSON is accepted by Compose without contacting Docker or creating directories", (t) => {
  const available = spawnSync("docker", ["compose", "version"], { encoding: "utf8", timeout: 10000 });
  if (available.status !== 0) return t.skip("Docker Compose CLI unavailable");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "dockvision-compose-download-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "dockvision-compose.yaml");
  fs.writeFileSync(file, JSON.stringify(createDesktopCompose({ origin, desktopImage: image })));
  const result = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], { encoding: "utf8", timeout: 20000 });
  assert.equal(result.status, 0, result.stderr);
  const service = JSON.parse(result.stdout).services.execution;
  assert.equal(service.image, image);
  assert.equal(service.environment.DOCKVISION_VM_STORAGE_SOURCE, "C:/DockVision/Desktop/windows");
  assert.equal(service.ports[0].host_ip, "127.0.0.1");
});

test("displayed PowerShell setup refuses conflicts before mutation and preserves failed setup data", { skip: process.platform !== "win32" }, async () => {
  const { START_COMMAND } = await import("../../client/src/lib/dockerSetupCommand.mjs");
  for (const scenario of ["fresh", "missing-file", "storage", "engine", "project", "port", "failed-start"]) {
    // All commands with host effects are replaced. Never execute Docker or create
    // real C:\\DockVision directories when exercising the user-facing block.
    const harness = `
      $scenario = '${scenario}'
      $script:actions = @()
      function Test-Path { param($LiteralPath)
        if ($LiteralPath -eq '.\\dockvision-compose.yaml') { return $scenario -ne 'missing-file' }
        return $scenario -eq 'storage'
      }
      function docker {
        $global:LASTEXITCODE = 0
        if ($args[0] -eq 'info') {
          if ($scenario -eq 'engine') { return 'windows/amd64' }
          return 'linux/amd64'
        }
        if ($args[1] -eq 'ls') {
          if ($scenario -eq 'project') { return '[{"Name":"dockvision-desktop-vm"}]' }
          return '[]'
        }
        $script:actions += 'start'
        if ($scenario -eq 'failed-start') { $global:LASTEXITCODE = 1 }
      }
      function Get-NetTCPConnection { param($LocalPort, $State, $ErrorAction)
        if ($scenario -eq 'port') { return @{ LocalPort = 5001 } }
      }
      function New-Item { $script:actions += 'create' }
      try { & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(START_COMMAND).toString("base64")}')))); $outcome = 'success' }
      catch { $outcome = 'blocked' }
      @{ outcome = $outcome; actions = @($script:actions) } | ConvertTo-Json -Compress
    `;
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(harness, "utf16le").toString("base64")], { encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout.trim());
    assert.equal(report.outcome, scenario === "fresh" ? "success" : "blocked", scenario);
    assert.deepEqual(report.actions, ["fresh", "failed-start"].includes(scenario) ? ["create", "start"] : [], scenario);
  }
});