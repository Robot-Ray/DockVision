// The website displays this block; it is never evaluated by the browser.
export const START_COMMAND = `& {
  $ErrorActionPreference = "Stop"
  if (-not (Test-Path -LiteralPath ".\\dockvision-compose.yaml")) { throw "Open PowerShell in the folder containing dockvision-compose.yaml." }
  if (Test-Path -LiteralPath "C:\\DockVision\\Desktop") { throw "DockVision storage already exists. Use your existing setup; do not overwrite it." }
  $engine = docker info --format "{{.OSType}}/{{.Architecture}}"
  if ($LASTEXITCODE -ne 0 -or $engine -notmatch "^linux/(amd64|x86_64)$") { throw "Start Docker Desktop with a Linux x64 engine before setup." }
  $projectsJson = docker compose ls --all --format json
  if ($LASTEXITCODE -ne 0) { throw "Cannot check existing Docker projects. No folders were created." }
  $projects = $projectsJson | ConvertFrom-Json
  if ($projects | Where-Object { $_.Name -in @("dockvision-desktop", "dockvision-desktop-vm") }) { throw "An existing DockVision Docker project needs review. Use your existing setup." }
  if (Get-NetTCPConnection -LocalPort 5001 -State Listen -ErrorAction SilentlyContinue) { throw "Port 5001 is already in use. Check your existing local service." }
  New-Item -ItemType Directory -Path "C:\\DockVision\\Desktop\\windows", "C:\\DockVision\\Desktop\\artifacts" | Out-Null
  docker compose -f .\\dockvision-compose.yaml up -d
  if ($LASTEXITCODE -ne 0) { throw "Setup did not complete. Keep the folders and check Docker output; do not delete existing data." }
}`;