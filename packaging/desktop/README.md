# Hosted Dashboard + local Docker package

Implementation candidate; not published or verified on a second PC. The hosted
website's `/setup` flow uses a prebuilt-image Compose download after an operator
enables a published release. See [website-led setup](../../docs/docker-website-setup.md)
for release gates and the user flow. The source build below is for developers,
not the recommended end-user onboarding. No Windows helper installer is used.
Docker Desktop and this service must be started manually.
The website keeps accounts; tests, uploaded inputs, logs and results go directly
from the browser to this PC. This is NOT the experimental cloud command queue.

## Website operator setup

From the repository root, run `node packaging/desktop/keys.cjs` in a private
terminal. It emits an Ed25519 key pair. Store the base64 PRIVATE value in the
website's secret setting `DOCKVISION_LOCAL_SIGNING_KEY`. Never commit, log, or
distribute it. The service retrieves only the public verification key from the
configured HTTPS website automatically. No user key distribution is required.
The public-key endpoint is outside the staging Basic gate; it exposes no private
material. Discovery uses system TLS verification, refuses redirects, and caches
the public key for at most 60 seconds. Rotate a disclosed private key before release.

Build the full client with `npm run build:hosted -w client` and use the existing
allowlisted cloud package/server. Only normal DockVision account sign-in is
required; the extra HTTP Basic staging prompt has been removed. The information-only website build is an
abandoned direction retained for reference, NOT the target deployment.

Prepare the source distribution using `node packaging/desktop/package.cjs` followed
by a new absolute destination outside the repository. This allowlists runtime
sources/manifests and excludes credentials, database code, VM disks and run data.
Archive that directory only after validation. It builds the backend image on first
user setup; a prebuilt registry image is a separate publishing step. The operator
must supply the real website origin through a trusted channel.

## User setup (source package)

Requirements: supported Windows 11 x64 PC, Docker Desktop using Linux containers,
nested virtualization/KVM available to Docker, adequate disk and memory for the
existing Windows guest. Windows licensing remains the user's responsibility.
Hardware capability and browser compatibility must be verified on each supported
platform; a passing backend check is not guest readiness.

1. Obtain the reviewed DockVision source package.
   A versioned downloadable image/archive has not been published yet.
2. Start Docker Desktop.
3. Create NEW persistent directories, for example `C:/DockVision/windows` and
   `C:/DockVision/artifacts`. Do not reuse live development storage.
4. Copy `packaging/desktop/.env.example` to `packaging/desktop/.env`. Set the
   exact HTTPS website origin and absolute storage paths. No keys or tokens needed.
5. From the extracted repository root:

   ```powershell
   docker compose --env-file packaging/desktop/.env -f packaging/desktop/compose.yml up -d --build
   ```

6. Visit the domain and sign in (an existing session is sufficient). Dashboard
   checks the local service automatically. Click **Allow this PC** for first use
   and allow local-device access if the browser prompts. Approval persists in the
   Docker connection volume, not browser storage. Later visits and sign-ins
   reconnect automatically. **Revoke PC access** disables new requests; it does not
   cancel accepted work. Revocation retains the owner, preventing another account
   from silently claiming the PC. Ownership transfer is not implemented. Browser
   permission cannot be approved by the application. No test launches on approval.
7. Refresh Recent Test Runs. Prepare a test normally. First launch creates/boots
   the Dockurr-based Windows service and its OEM guest agent. Initial installation
   can exceed the five-minute readiness wait. Find the current local console
   address with `docker port dockvision-desktop-vm-windows-1 8006/tcp` and open
   `http://127.0.0.1:<assigned-port>`. Wait for setup, then retry only after an
   explicit non-admission response. Never blindly retry uncertain launch acceptance.

History and all run artifacts are under the configured artifacts directory's
`runs` subdirectory. Browser folder export/download remains available as a separate
copy. Existing retention and explicit history deletion still apply to local files;
an artifacts folder is not an immutable backup. Keep exports outside that folder.

## Daily startup and shutdown

Start Docker Desktop, run the same Compose `up -d` command (without `--build`),
then sign in to the website; an approved account reconnects automatically.
Revoking access or closing a tab does NOT cancel work.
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

- API port 5001 stays fixed on 127.0.0.1. Docker allocates an available loopback
  host port for the Windows console (container TCP 8006); it can change after
  container recreation. Host RDP ports are not published: automation uses shared
  files and the guest agent, not host RDP. Do not expose the console to the LAN.
- VM status reports discovered loopback ports in `hostPorts`; absent/unpublished
  mappings are `null`, not guessed defaults. A console mapping is not proof of
  Windows or guest-agent readiness.
- Local execution requests require exact website Origin, loopback Host, persistent
  account approval and a signed 60-second account ticket bound to a one-use random
  local challenge. Challenges expire after 60 seconds and are capped at 256 pending
  entries. The challenge endpoint discloses no run data or approval identity.
- The first eligible account approved through the trusted website becomes the PC
  owner. This trusts the local browser user's consent, not an independent OS-level
  identity prompt. Do not approve a PC from an untrusted/shared browser account.
- The upgraded runtime ignores old pasted tokens and configured public keys.
  Old token files are preserved, not deleted; they do not authorize the new runtime.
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