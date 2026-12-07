# Device pairing and connectivity preview

## Scope

This implements account-owned, one-time pairing, device listing/revocation, and
outbound connectivity and read-only guest diagnostics. Pairing and `connect` do
**not** deliver launch commands or start a VM. The separate explicitly opted-in
runtime and workspace support bounded remote review; see the
[remote review checklist](remote-review-checklist.md). The dashboard
uses the remote workspace in cloud mode and the existing local flow on a local
backend. A connected PC is not a ready guest.

This is developer preview functionality, not the downloadable local-service release.
Do not announce complete remote execution or distribute credentials with a package.

## Database and deployment

An authorized administrator must separately apply
`server/db/migration-003-device-pairing.sql` to the existing staging database before
using `/devices`. It creates two new tables and indexes inside a transaction;
startup does not run it. Never reinitialize the database with `schema.sql`.
Apply `server/db/migration-004-device-readiness.sql` after migration 003 and before
deploying the readiness-reporting code. It adds a constrained diagnostic column;
the current device listing and heartbeat SQL require it. Neither migration is
automatically applied by startup.
No staging migration or deployment is performed by the implementation tests.

The cloud allowlist includes `server/cloud/devices.js`. Browser device management
requires the existing staging gate, active account session, and same-origin writes.
Exact POST `/api/device-agent/pair`, `/api/device-agent/heartbeat`, and the
development `/api/device-agent/commands/poll` and `/commands/acknowledge` paths
use the separate agent boundary instead of the browser gate. These bodies are
limited to 2 KB. Command routes remain disabled unless explicitly opted in.
Pairing requires two distinct 256-bit tokens. The pairing token expires after ten
minutes and is consumed by a single atomic PostgreSQL statement that inserts the
device. The server stores SHA-256 hashes, never bearer token values.

Account owners create pairing tokens by naming a PC on `/devices`; they explicitly
transfer that token to a PC they control. Token generation is not PC discovery.
Deleting a device in the UI revokes future credential authentication, not already
running guest work. Pairing and the normal connector do not enable execution;
the separate development runtime requires explicit local consent.
An inactive/deleting account cannot redeem pairing or send heartbeats.

## Developer-only local setup

Requires an existing Node development checkout. The installer/packaged connector
is not implemented. Open the hosted `/devices` page while signed in, create a
token, and set the following variables in a private PowerShell session. Do not
paste real values into shared logs or commit them. The token can be read without
echo/history using `Read-Host -MaskInput` in supported PowerShell versions, or the
following compatible secure-input conversion:

```powershell
$env:DOCKVISION_CLOUD_ORIGIN = 'https://your-staging-host.example'
$secure = Read-Host 'One-time pairing token' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:DOCKVISION_PAIRING_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  node server/execution/connector.js pair
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  Remove-Item Env:DOCKVISION_PAIRING_TOKEN -ErrorAction SilentlyContinue
}
node server/execution/connector.js connect
```

Run from the repository root. The connector enforces HTTPS, rejects credentialed
URLs and redirects, and uses bounded HTTP requests. It stores the cloud origin
and candidate device credential before redemption in
`%LOCALAPPDATA%/DockVision/connection.json` (or the user's `.config` directory).
It refuses to overwrite an existing connection. A lost redemption response is
not automatically retried: try connectivity with the saved credential first.
If authorization is rejected, revoke the corresponding PC in the browser, then
explicitly archive the old credential file securely before pairing afresh.
Never send that file to support or put it in guest-shared storage.

The file is created with owner-only POSIX mode where supported. Windows mode bits
do not establish a private ACL: verify that the directory inherits an appropriate
per-user ACL before using real credentials. OS-protected credential storage and
installer ACL enforcement remain release gates.

The connector posts every twenty seconds; the list considers a non-revoked device
connected when its last server-observed heartbeat is within sixty seconds. Refresh
the PC page to see changes. Ctrl+C stops polling; it does not stop a VM.

### Read-only diagnostics

The `connect` command loads the local server environment and inspects the configured
Compose service without creating directories, writing its runtime manifest, starting
containers, claiming execution ownership, or starting recovery/supervision. Each
Docker diagnostic command has a ten-second timeout. It reuses the existing guest
preparation and fresh/idle heartbeat checks with VM startup explicitly disabled.
An unknown container start time cannot prove guest readiness.

The heartbeat accepts only an optional `readinessCode`: `UNKNOWN`,
`DOCKER_UNAVAILABLE`, `GUEST_NOT_READY`, `GUEST_PREPARING`,
`GUEST_PREPARATION_FAILED`, `AGENT_NOT_READY`, or `GUEST_READY`. Omission resets
the report to `UNKNOWN` for compatibility with connectivity-only connectors.
No raw diagnostics, host paths, container IDs, scripts, or guest logs are sent.
The owner-scoped list exposes `readiness_code`; disconnected or revoked devices
always expose `UNKNOWN`. The current PC page still shows connectivity only.

These are device-reported snapshots, not launch admission or proof of free run
storage. `GUEST_READY` only indicates that the observed guest heartbeat passed
the readiness checks; the normal connector does not deliver commands or admit runs.
Every heartbeat response continues to return `executionConfigured: false`.

An explicitly opted-in development command runtime now exists separately from
`connect`; see [remote command transport](remote-command-transport.md). It is not
enabled by pairing. The remote workspace is separate from local dashboard launch;
an explicit container overlay is available for review, not production onboarding.
Pairing alone never grants automatic local consent.

## Remaining release gates

- Hosted/second-PC acceptance of command/admission, cancellation, terminal
  summaries, bounded artifact relay and device selection; remote account cleanup.
- OS-protected secrets, installer, credential rotation, and second-PC verification.
- Durable account/IP request quotas and expired-pairing retention. High-entropy
  tokens prevent practical guessing but are not a substitute for resource-abuse
  protection. Keep this preview behind the restricted staging browser gate.
- Additional disposable-PostgreSQL verification of account-state races. Existing
  integration coverage checks concurrent redemption, expiry, rollback, inactive
  accounts, and owner isolation, but not concurrent deletion/revocation races.
  No production database is a test fixture.
- The existing Basic staging gate does not protect the exact device-agent POST
  endpoints; protect their availability at the hosting boundary before publishing.

## Verification

- Node tests cover HTTP session/origin/credential boundaries, malformed/oversized
  input, hashing, stubbed single-use redemption, revocation, local file preservation,
  uncertain pairing response, polling abort, and HTTPS URL validation.
- `server/test/remoteReadiness.test.js` checks diagnostic-only readiness with stubbed
  container status and temporary guest files. It does not call Docker or inspect
  the live guest share. Connector and HTTP tests verify bounded reporting and probe
  failures; PostgreSQL tests verify stale reports are exposed as unknown.
- Playwright covers token creation/hiding, revocation and unauthorized UI feedback.
- Pairing PostgreSQL checks use newly created databases on a local server only:
  set `DOCKVISION_POSTGRES_TEST=1`, then run
  `node --test --test-name-pattern="PostgreSQL pairing" server/test/postgresIntegration.test.js`
  from the repository root. Unset the variable afterward. The configured local
  PostgreSQL role needs permission to create databases; fixtures are dropped on
  teardown. Do not use staging or Neon credentials for these checks.
- Manually verify keyboard operation and real two-account isolation on disposable
  infrastructure before release; these checks were not performed against staging.