# Website-led Docker setup

## Scope

`/setup` guides a Windows user from the hosted website to a Docker-only local
installation. No executable installer, Git checkout, Node install, source build,
signing certificate purchase, or user-copied secret is required. Docker Desktop
must already be installed, using a Linux x64 engine. Browser local-device access
and explicit account approval remain separate, user-controlled actions.

This is a release candidate, not verified general availability. A downloaded
Compose document pins the execution image digest and fixed website origin.
Windows hardware compatibility, licensing and guest readiness are not established
by a successful service connection. Existing launch admission is unchanged.

## Operator release order

1. Review and publish the implementation to `Robot-Ray/DockVision` main only with
   authorization. The website may deploy with downloads disabled.
2. Run `.github/workflows/publish-desktop.yml` on main with a NEW numeric semantic
   version, for example `0.2.0`. It tests the server and Compose configurations,
   checks anonymous access to the existing Windows base image, builds Linux amd64,
   publishes `ghcr.io/robot-ray/dockvision-local`, and smoke-tests module imports in
   a disposable container without network, Docker socket, storage or VM access.
   Never reuse a version. A failed smoke test means the published candidate must
   not be enabled. No guest is started by this workflow.
3. First GHCR publication is normally private. In GitHub package settings, make
   the execution package public. Users must not need a registry account or token.
   Confirm anonymous access with an empty temporary Docker configuration on a
   release machine (do not erase the operator's existing Docker credentials).
   Both the execution image and Windows base must be anonymously accessible.
4. Copy the immutable `ghcr.io/robot-ray/dockvision-local@sha256:...` reference
   from the workflow summary. Configure `DOCKVISION_DESKTOP_IMAGE` in Azure App
   Service settings. This is public release metadata, NOT a signing key. A value
   outside this exact repository or without a SHA256 digest fails startup.
   Updating an App Service setting restarts the website; coordinate the change.
5. Verify `/api/local-execution/setup` reports `available: true` and the attachment
   from `/api/local-execution/compose` uses that image and the configured HTTPS
   origin. No browser input, query string or request Host selects either value.
6. Perform the clean-PC gates below before announcing general availability.

Without `DOCKVISION_DESKTOP_IMAGE`, availability is false and download is HTTP 503.
The page does not advertise a broken download or offer installation commands.
The approved-PC connection path remains available in either state.

## User flow

1. Sign in and open Dashboard. A connection check runs when the authenticated
   dashboard mounts, including refresh or session restoration. An approved PC
   stays compact; an unapproved or unreachable PC opens the connection panel.
   Approval is explicit and never starts a test. Browser local-device permission
   is separate from account approval. `/setup` redirects to
   `/dashboard?connect=1`, opening the popup. The dashboard has one Connect this PC
   entry point; detailed requirements and commands are under Help. The native modal
   contains keyboard focus; Escape or Not now dismisses and restores the button.
2. Existing users should start their existing service and check connection, not
   use this as an upgrade. Never replace another installation's Compose file.
3. Select No, download, then Download DockVision (.cmd). Keep `dockvision-start.cmd`
   in a permanent folder and open it explicitly. This is a batch script, not an
   `.exe` or a silent installation. Browser and Windows security warnings must be
   reviewed; do not bypass security policy. It embeds the pinned configuration,
   writes `dockvision-compose.yaml` beside itself using exclusive file creation,
   and runs the same guarded PowerShell setup shown in Help. No pasted commands
   are needed. The public `/api/local-execution/launcher` attachment is disabled
   with HTTP 503 when no image is published; the old Compose endpoint is retained.
   It refuses an existing Compose file and an existing
   `C:\DockVision\Desktop` directory, existing DockVision Compose projects,
   occupied API port, unsupported engine or missing download before creating
   new dedicated storage.
   Docker pulls the prebuilt image and starts the local execution service only.
4. If setup fails, preserve the folders and inspect the error; this initial-setup
   launcher refuses reruns over existing files/storage. The daily startup
   command reuses the downloaded configuration; do not delete storage to retry.
   Port conflicts, existing Compose projects or uncertain ownership require
   diagnosis, not forced takeover.
5. Approve browser local access when requested, retry the connection, and select
   Allow this PC when the service reports account approval is required. An
   unreachable service may be stopped, missing, or blocked by browser permissions;
   the UI does not infer which from a failed request. Check connection again is
   read-only and never launches or cancels a run.
6. Not now collapses the panel for that account in this tab's session. Refresh
   still checks connectivity without reopening a dismissed prompt. A successful
   explicit sign-in or sign-out clears dismissal; another account does not inherit
   it. The Connect this PC control and navigation's This PC link reopen the
   controls, install/start help, retries, and revocation. Approval itself remains
   saved locally, not in this UI dismissal state.
7. Refresh dashboard readiness after connecting. Existing Windows preparation and
   run admission apply. Revocation does not cancel an accepted run.

The Compose project is `dockvision-desktop`; its Windows project remains
`dockvision-desktop-vm`. API port 5001 remains fixed on loopback. In the next local
image release, Docker allocates an available loopback host port for the Windows
console (container TCP 8006); host RDP is no longer published. Discover the console
with `docker port dockvision-desktop-vm-windows-1 8006/tcp`; use its assigned port
in `http://127.0.0.1:<assigned-port>`, not a hard-coded 8006. Status `hostPorts`
reports actual loopback mappings, with `null` for unpublished/unavailable ports.
Disks and artifacts use `C:/DockVision/Desktop/windows` and
`C:/DockVision/Desktop/artifacts`; approval uses the existing project connection
volume. Startup is manual and restart policy stays `no` to avoid silently
reclaiming uncertain execution ownership. Docker socket access grants powerful
local authority; the user must trust the package and website.

## Verification and remaining gates

### Port-allocation release and existing installations

This port change is bundled in the local execution image; deploying only the
website does not update installed PCs or the currently pinned download image.
Publish a new immutable desktop image using the existing release workflow, then
enable its digest only after release validation. Existing 0.2.0 installations
retain their old mappings until explicitly upgraded; the initial-setup `.cmd`
is not an upgrade tool and must not be run over them.

For an existing installation, first confirm no active/indeterminate run, preserve
the Compose file, project names, bind sources, connection volume and all run data,
then coordinate an explicit execution-image update. Applying the new VM Compose
configuration on a later start can recreate the VM container and change the
console port. Do not interrupt an active guest or force takeover of execution
ownership; retain disks/artifacts and never delete volumes or active pointers as
an upgrade step. No automatic upgrade or VM restart is provided by this change.

Before release, verify on a disposable second PC with host ports 3389 and 8006
already occupied: VM creation must not reserve either fixed host port, its console
must be reachable only on its Docker-assigned loopback port, and the existing
services must remain untouched. Repeat console discovery after container
recreation. This is a manual acceptance gate, not exercised by routine tests.

Automated commands from the repository root:

```powershell
node --test server/test/desktopSetup.test.js server/test/cloud.test.js server/test/cloudPackaging.test.js
npm test -w server
npx playwright test --config playwright.hosted.config.cjs
npm run build -w client
npm run build:hosted -w client
node packaging/desktop/validate.cjs
```

The Compose parse test is read-only and skips explicitly if the CLI is absent.
Browser fixtures intercept localhost requests; they do not prove real browser
local-access permissions, hardware acceleration, image access or Windows readiness.

Manual release gates: anonymous image pulls; download on a clean second Windows
PC; verify no source tools needed; deny/allow browser access; approve account;
prepare fresh Windows; run a representative test; preview/download results;
restart and reconnect; verify account-switch isolation and unchanged old disks.
Also check an existing working installation never needs new setup. Never start a
real guest or test merely as routine automated verification. Updates, ownership
transfer, automatic boot startup and arbitrary storage migration are not delivered
by this release. Do not claim all-user compatibility until supported configurations
have actually passed these checks.