# Hosted Dashboard + local Docker package

Implementation candidate; not published or verified on a second PC. No Windows
helper installer is used. Docker Desktop and this service must be started manually.
The website keeps accounts; tests, uploaded inputs, logs and results go directly
from the browser to this PC. This is NOT the experimental cloud command queue.

## Website operator setup

From the repository root, run `node packaging/desktop/keys.cjs` in a private
terminal. It emits an Ed25519 key pair. Store the base64 PRIVATE value in the
website's secret setting `DOCKVISION_LOCAL_SIGNING_KEY`. Never commit, log, or
distribute it. Supply only the PUBLIC value to users as
`DOCKVISION_WEBSITE_PUBLIC_KEY`. Key rotation requires updating users' packages.

Build the full client with `npm run build:hosted -w client` and use the existing
allowlisted cloud package/server. The restricted staging gate remains; this work
does not remove it or publish the site. The information-only website build is an
abandoned direction retained for reference, NOT the target deployment.

Prepare the source distribution using `node packaging/desktop/package.cjs` followed
by a new absolute destination outside the repository. This allowlists runtime
sources/manifests and excludes credentials, database code, VM disks and run data.
Archive that directory only after validation. It builds the backend image on first
user setup; a prebuilt registry image is a separate publishing step. The operator
must supply the real website origin and public key through a trusted channel.

## User setup (source package)

Requirements: supported Windows 11 x64 PC, Docker Desktop using Linux containers,
nested virtualization/KVM available to Docker, adequate disk and memory for the
existing Windows guest. Windows licensing remains the user's responsibility.
Hardware capability and browser compatibility must be verified on each supported
platform; a passing backend check is not guest readiness.

1. Obtain the reviewed DockVision source package and the operator's public key.
   A versioned downloadable image/archive has not been published yet.
2. Start Docker Desktop.
3. Create NEW persistent directories, for example `C:/DockVision/windows` and
   `C:/DockVision/artifacts`. Do not reuse live development storage.
4. Copy `packaging/desktop/.env.example` to `packaging/desktop/.env`. Set the
   exact HTTPS website origin, public key and absolute storage paths.
5. From the extracted repository root:

   ```powershell
   docker compose --env-file packaging/desktop/.env -f packaging/desktop/compose.yml up -d --build
   docker compose --env-file packaging/desktop/.env -f packaging/desktop/compose.yml exec execution cat /data/connection/token
   ```

6. Visit the domain, sign in, open Dashboard, and paste that secret into **Connect
   this PC**. Allow local/loopback access when the browser prompts. Treat the
    secret like a password; it stays in tab session storage and is not sent to the
    website. The tab requests a fresh account ticket automatically for each local
    request and checks a saved connection when Dashboard opens. Failed connection
    checks retain the secret for retry; Disconnect clears it. Close the tab or
    logout to clear it. Browser permission cannot be approved by the application.
    A rejected website signature requires matching operator keys, not a new local
    secret or bypassing authorization. Do not paste secrets into chats.
7. Refresh Recent Test Runs. Prepare a test normally. First launch creates/boots
   the Dockurr-based Windows service and its OEM guest agent. Initial installation
   can exceed the five-minute readiness wait; inspect local Windows console at
   `http://127.0.0.1:8006`, wait for setup, then retry only after an explicit
   non-admission response. Never blindly retry uncertain launch acceptance.

History and all run artifacts are under the configured artifacts directory's
`runs` subdirectory. Browser folder export/download remains available as a separate
copy. Existing retention and explicit history deletion still apply to local files;
an artifacts folder is not an immutable backup. Keep exports outside that folder.

## Daily startup and shutdown

Start Docker Desktop, run the same Compose `up -d` command (without `--build`),
then reconnect in the website. Disconnecting/closing a tab does NOT cancel work.
The separate VM Compose project is `dockvision-desktop-vm`; stopping the execution
service alone does not stop Windows. Finish/cancel and verify terminal state before
planned shutdown. Stop commands affect work and must be deliberate:

```powershell
docker compose --env-file packaging/desktop/.env -f packaging/desktop/compose.yml stop
docker compose -p dockvision-desktop-vm stop windows
```

Do not use `down -v`, delete VM disks, remove ownership records blindly, or run two
backends on the same shared directory. A crash can leave a fail-closed ownership
record; follow `docs/execution-ownership.md`. Restart never automatically reclaims
uncertain execution ownership. Backup data before upgrades. Retain the previous
image/configuration for rollback; never roll back by wiping storage. Pulling an
image does not migrate an existing Windows disk or its guest dependencies.

## Security boundary and limits

- API and Windows console/RDP ports bind only to 127.0.0.1. Do not expose them to LAN.
- Every local request requires the exact configured website Origin, loopback Host,
  local secret, and a signed 60-second account ticket bound to that secret.
- Website account cookies are omitted on local requests. Run owners come from
  verified tickets, never a request-supplied user ID. Logout blocks new tickets;
  already issued tickets can remain valid up to 60 seconds. Accepted runs continue.
- Artifacts use authorized fetch/blob URLs, never tokens in links/query strings.
- Docker socket access is powerful host authority even with a read-only mount.
  Trust the package and website; no arbitrary Docker command endpoint is exposed.
- Account deletion remains disabled by the existing hosted boundary: the website
  cannot promise to erase offline PCs. Local run deletion is a separate explicit
  action. No cloud migration or database change is required by this transport.
- Requires an HTTPS website and browser loopback permissions. Intercepted browser
  tests do not establish real public-HTTPS-to-loopback support. Verify current
  Chrome/Edge with the actual domain; do not disable browser security to pass.

## Release verification gates

Automated: `node --test server/test/browserExecution.test.js`,
`npx playwright test --config playwright.hosted.config.cjs`, server suite,
task-plan suite, standard and hosted builds, and Compose config validation.

Before publishing: build the image on Linux; run a real domain-to-local connection
(deny then allow permission), fresh Windows install, builtin/custom guest test,
cancel, terminal artifact preview/download/export, account-switch isolation,
service restart/recovery, data-preserving upgrade, and second-PC setup. Do not
describe these as passed until actually performed.