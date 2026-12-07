# Per-user remote execution: implementation plan

Current review implementation, migration 007, output limits and outstanding manual
acceptance are maintained in [remote review checklist](remote-review-checklist.md).
The stage descriptions below remain the overall release goals, not a claim that
an installer or second-PC acceptance has been completed.

## Status and agreed outcome

Partially implemented; not a release guarantee. The hosted website
is deployed; cloud execution remains intentionally disabled. Each account will
pair its own Windows PC running a local DockVision execution service. Azure must
not run Windows GUI tasks or mount the user's Docker socket or guest storage.

The initial pairing/connectivity preview is described in [device pairing](device-pairing.md).
Read-only guest diagnostics now travel on authenticated heartbeats; command
delivery foundations are implemented behind explicit development opt-in; the
user-facing remote execution workflow remains incomplete. See
[command transport](remote-command-transport.md) for current scope and limitations.

Preserve the existing [launch contract](run-launch-contract.md),
[execution interface](backend-separation.md), and
[packaging constraints](local-service-packaging.md). Do not bypass the cloud
execution guard until the relevant authenticated transport is complete.

## Delivery slices and verification gates

### 1. Account-owned pairing and revocation

- Add an explicit, separately applied database migration for device records and
  pairing exchanges; never auto-migrate staging at startup.
- The current preview uses signed-in browser creation of a named-PC token and
  explicit transfer to the local connector, rather than the originally proposed
  locally initiated/browser-approval exchange. Tokens expire and are single-use;
  ownership comes from the session. Bounded attempts and a final consent/trusted
  origin experience remain release gates.
- Store only hashes of high-entropy bearer credentials on the server. Keep local
  credentials outside packages, logs, source control, and guest-shared storage.
- Provide owner-only device listing and revocation. Revocation blocks subsequent
  authentication; it must not imply that already executing guest work stopped.
- Specify exact expiry, rate limits, credential storage protection, and recovery
  behavior before implementing the exchange. Do not reuse the staging Basic
  password or browser session as a device credential.
- Verify expiry, concurrent redemption, unauthorized ownership, revocation, and
  secret redaction with isolated tests and disposable database fixtures.

### 2. Authenticated outbound readiness

Current development slice: the connector reports bounded, read-only guest
diagnostics using the existing freshness checks. Offline reports become unknown.
This does not start or integrate an execution supervisor, check storage admission,
or enable remote launches. Migration 004 is required before deploying this slice.

- The PC initiates HTTPS communication to a configured trusted cloud origin.
  Do not expose local HTTP or Docker ports to the Internet.
- Device-authenticated routes need their own narrow authentication boundary;
  preserve the existing browser staging gate and same-origin write protection.
- Publish device connectivity separately from Docker, guest preparation, fresh
  idle agent readiness, and storage readiness. An old heartbeat is not readiness.
- Integrate the existing execution-only service and cooperative ownership guard.
  Never start a second supervisor on a shared root or erase a stale guard blindly.
- Test disconnects, stale reports, cancellation of polling, shutdown, and revoked
  credentials without starting Docker or using live shared directories.

### 3. Durable launch delivery and reconciliation

Development foundation implemented: PostgreSQL command identity and queueing,
authenticated polling/immutable admission receipts, local durable intent/receipt
journals, and pointer-based admission reconciliation. The explicit local runtime
requires consent and ownership; normal cloud run routes remain disabled. Terminal
summary reconciliation is implemented behind the same preview gate, including
immutable completion and slot release; live progress, artifact relay, cancellation
transport, and frontend integration remain unimplemented. See the transport contract.

- Extend the launch contract explicitly before adding remote request/response
  fields. A durable cloud command is not local admission and must not masquerade
  as the current accepted-run response.
- Derive owner and device authorization on the server. Reuse launch validation;
  preserve submitted runner/configuration content and existing run options.
- Persist command identity before delivery and acknowledgement before reporting
  dependent progress. Define command expiry and local consent policy explicitly.
- A repeated delivery or lost acknowledgement must not execute the same command
  twice, including across process restarts. Add durable local reconciliation with
  the existing pointer-publication commit point; a journal alone does not close
  the crash window between admission and acknowledgement.
- Fail closed for uncertain admission instead of replaying a script. Do not claim
  exactly-once execution or distributed fencing without evidence.
- Verify concurrent claims, crashes before/after publication, reconnect, revocation,
  offline expiry, and ambiguous outcomes with injected failures and temporary stores.

### 4. Status, cancellation, history, and artifacts

- Keep owner/device-scoped summaries durably in PostgreSQL and detailed files on
  the PC. Reconcile updates monotonically; terminal guest results remain authoritative.
- Cancellation is an acknowledged request, not proof of process termination.
- Define authenticated bounded artifact relay behavior, including offline errors,
  streaming limits, range/HEAD behavior, and path/ownership validation. Do not
  silently replace the existing artifact delivery contract with public file URLs.
- Preserve account deletion's fail-closed remote-cleanup boundary until device
  cleanup acknowledgement and offline-device behavior are defined and tested.
- Verify cross-account isolation, out-of-order updates, interrupted transfers,
  traversal attempts, duplicate cancellation, and preservation of active data.

### 5. User setup and release acceptance

- Supply versioned downloadable local-service assets and setup checks; users must
  not need Git, Node, or a local PostgreSQL server. Preserve existing guest disks
  and run storage during installation, upgrades, and rollback.
- Document Docker/Windows prerequisites and the existing package's engine authority
  honestly. Do not label its Docker socket access a host security sandbox.
- Add dashboard pairing, device selection, readiness, offline, uncertain-command,
  progress, cancellation, and artifact states, with browser regression coverage.
- Test independently on a second Windows PC. The release acceptance path is hosted
  login -> pair PC -> built-in plan -> local guest execution -> terminal summary
  and artifact retrieval -> disconnect/reconnect without duplicate execution.
- Real guest tests, registry publication, database migrations, and deployment are
  separate authorized release actions, not routine isolated test setup.

## Initial inspection evidence

- `server/cloud/app.js` rejects execution with `EXECUTION_NOT_CONFIGURED`.
- `server/execution/service.js` has no command transport or pairing listener.
- `server/execution/localExecution.js` provides the reusable local adapter.
- The execution package is explicitly a validation package, not user onboarding.
- Baseline command: `node --test server/test/cloud.test.js server/test/launchWaiting.test.js`.
  Result: 11 passed, 0 failed. No VM/container was started and no live run storage
  was used by this check. This does not verify remote execution.