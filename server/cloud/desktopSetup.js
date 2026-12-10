// Configuration only: the website never imports or starts local execution.
const IMAGE_PATTERN = /^ghcr\.io\/robot-ray\/dockvision-local@sha256:[a-f0-9]{64}$/;

function readDesktopImage(value) {
  if (!value) return null;
  if (!IMAGE_PATTERN.test(value)) throw new Error("DOCKVISION_DESKTOP_IMAGE must be a pinned DockVision release digest.");
  return value;
}

function createDesktopCompose({ origin, desktopImage }) {
  const website = new URL(origin);
  if (website.protocol !== "https:" || website.origin !== origin || website.username || website.password || origin.includes("$")) {
    throw new Error("A bare HTTPS website origin is required.");
  }
  if (!readDesktopImage(desktopImage)) throw new Error("A published desktop image is required.");
  const storage = "C:/DockVision/Desktop/windows";
  const shared = "C:/DockVision/Desktop/artifacts";
  return {
    name: "dockvision-desktop",
    services: {
      execution: {
        image: desktopImage, platform: "linux/amd64", pull_policy: "missing",
        restart: "no", init: true, read_only: true,
        cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"], tmpfs: ["/tmp"],
        ports: ["127.0.0.1:5001:5001"],
        environment: {
          DOCKVISION_WEBSITE_ORIGIN: origin,
          COMPOSE_PROJECT_NAME: "dockvision-desktop-vm",
          DOCKVISION_VM_PROJECT: "dockvision-desktop-vm",
          DOCKVISION_VM_STORAGE_SOURCE: storage,
          DOCKVISION_VM_SHARED_SOURCE: shared,
        },
        volumes: [
          "/var/run/docker.sock:/var/run/docker.sock:ro",
          { type: "bind", source: shared, target: "/data/shared", bind: { create_host_path: false } },
          { type: "bind", source: storage, target: "/data/os", read_only: true, bind: { create_host_path: false } },
          "connection:/data/connection",
        ],
        stop_grace_period: "30s",
      },
    },
    volumes: { connection: {} },
  };
}

async function createDesktopLauncher(configuration) {
  // Share the exact guarded setup block with the optional website help.
  const { START_COMMAND } = await import("../../client/src/lib/dockerSetupCommand.mjs");
  const compose = Buffer.from(JSON.stringify(createDesktopCompose(configuration), null, 2)).toString("base64");
  const script = `$ErrorActionPreference = "Stop"
try {
  if (Test-Path -LiteralPath ".\\dockvision-compose.yaml") { throw "A setup file already exists here. Use your existing setup; do not overwrite it." }
  if (Test-Path -LiteralPath "C:\\DockVision\\Desktop") { throw "DockVision storage already exists. Use your existing setup; do not overwrite it." }
  $file = [IO.File]::Open((Join-Path (Get-Location) "dockvision-compose.yaml"), [IO.FileMode]::CreateNew)
  try {
    $bytes = [Convert]::FromBase64String('${compose}')
    $file.Write($bytes, 0, $bytes.Length)
  } finally { $file.Dispose() }
  ${START_COMMAND}
  Write-Host "DockVision service started. Return to the website, check connection and approve this PC. Windows readiness is checked separately."
} catch {
  Write-Host $_.Exception.Message
  Write-Host "Keep any setup files and storage. Do not delete data to retry."
  exit 1
}`;
  // A user-opened batch file, not a browser-executed command or policy bypass.
  return `@echo off\r\nsetlocal\r\nset "DOCKVISION_LAUNCHER=%~f0"\r\npushd "%~dp0"\r\nif errorlevel 1 exit /b 1\r\npowershell.exe -NoProfile -Command "& ([scriptblock]::Create(([IO.File]::ReadAllText($env:DOCKVISION_LAUNCHER) -split '(?m)^# DOCKVISION_SCRIPT\\r?$',2)[1]))"\r\nset "result=%errorlevel%"\r\npopd\r\npause\r\nexit /b %result%\r\n# DOCKVISION_SCRIPT\r\n${script.replace(/\r?\n/g, "\r\n")}\r\n`;
}

module.exports = { readDesktopImage, createDesktopCompose, createDesktopLauncher };