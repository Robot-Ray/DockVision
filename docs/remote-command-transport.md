# Remote command transport: development foundation

The current opted-in observation/cancellation/artifact runtime and browser
workspace are specified in [remote review checklist](remote-review-checklist.md).
That checklist supersedes historical remaining-work notes below for these
implemented preview features; installer/security and manual acceptance remain open.

## Status

Implemented for isolated verification and explicit developer opt-in, not enabled
on staging. Normal `/api/runs` routes still return `EXECUTION_NOT_CONFIGURED`.
The normal `connector.js connect` command remains diagnostic-only. This is not a
user installer or a complete website-to-results workflow.

## Prerequisites and opt-in

Apply migrations 003, 004, 005, and `server/db/migration-006-command-completion.sql` in
order, separately from application startup. Do not use `schema.sql` to reset an
existing database. Migration 005 stores command input, including uploaded runner
and configuration text; database access and retention therefore need release
review. No migration has been applied to staging by implementation tests.

The cloud development API is enabled only with
`DOCKVISION_REMOTE_COMMANDS_PREVIEW=1`. Keep restricted staging access and HTTPS.
This flag does not enable `/api/runs/start`. The hosted Dashboard now presents the
remote workspace and its guarded command API instead of the local launch flow.

The opt-in local entry point is `server/execution/remoteService.js`. It requires
`DOCKVISION_REMOTE_EXECUTION_CONSENT=ALLOW_PAIRED_ACCOUNT_TESTS`, an existing paired
credential file, and the existing local VM configuration. Run it from the repository
root with `node server/execution/remoteService.js` only after reviewing permissions,
trusted cloud origin, existing VM/storage mapping, and execution ownership. This
command starts recovery/supervision and can admit scripts requested by the paired
account; do not run it merely to check connectivity. It does not start a stopped VM.
Do not run it alongside the backend or standalone execution service on the same
share. Set `DOCKVISION_SHARED_ROOT` before execution modules are imported.

The default journal directory is `%LOCALAPPDATA%/DockVision/commands` (or
`~/.config/DockVision/commands`). Keep it outside guest-shared storage. Windows
private ACL enforcement remains a release gate. Never delete journals to unblock
a command or automatically remove an existing execution ownership record.

## Development HTTP contract

Browser routes retain Basic staging access, active session, and same-origin writes:

- `POST /api/devices/:deviceId/commands`: JSON `{commandId, request}`. IDs must be
  UUID v4. `request` is the existing launch input, without ownership or server-owned
  fields. Maximum JSON request body: 10 MB. HTTP 202 means **durably queued in the
  cloud**, not locally admitted. The response has `{success, command,
  locallyAdmitted}`; states `admitted` and `finished` set the last field true.
- `GET /api/devices/:deviceId/commands/:commandId`: owner/device-scoped command
  status. A foreign or absent command returns 404. Status responses omit scripts.

The client must generate and preserve command identity before submission. A lost
submission response must not cause a replacement command with a new ID. Repeating
the same ID and identical input returns its existing record; changed input conflicts.
The remote workspace (also used by the hosted Dashboard) persists identity before
submission and reconciles uncertain outcomes read-only.

Exact agent POST routes bypass browser Basic auth but require the paired credential:

- `/api/device-agent/commands/poll`, body `{}`: returns `{success, command}`.
  Delivery includes command/device/owner identity, hash, original request, and expiry.
- `/api/device-agent/commands/acknowledge`, body `{commandId, receipt}`: receipts
  are `{state:"admitted", runId}`, `{state:"rejected"}`, or `{state:"indeterminate"}`.
  Admitted run IDs must equal `run-command-<commandId>`. Repeating a receipt is safe;
  conflicting receipts return 409. Acknowledgement bodies are limited to 2 KB.

Credential checks and SQL mutations require a non-revoked device and active owner.
Revocation blocks later authorization, not guest work already admitted. Concurrent
account deletion/revocation fencing still requires additional verification.

## Durable state and failure behavior

- Queueing requires an owned, connected PC reporting `GUEST_READY`. Local admission
  still revalidates the input and guest readiness; reports are not admission.
- One unresolved command per device is enforced by a partial unique PostgreSQL index.
- Undelivered queued commands expire after five minutes. Expiration is checked at
  poll time and persisted when a later submission expires the queued slot.
- Polling atomically changes `queued` to `delivered` before replying. Duplicate
  deliveries are expected. Delivered commands never auto-expire their blocking slot.
- Before invoking launch, the PC exclusively creates and syncs a command intent.
  It persists a receipt after local admission. Duplicate deliveries return that
  receipt. Concurrent intents cannot both invoke launch.
- Run IDs are deterministic for commands. Command identity is stored in run metadata
  and the first active pointer. Existing run folders are never overwritten or
  deleted on an ID collision.
- If a process stops between publication and receipt persistence, matching metadata
  and a canonical active pointer can reconcile admission. Metadata alone cannot.
  Missing, unreadable, moved-on, or contradictory evidence never causes relaunch.
  Later supervisor iteration pointers currently omit remote identity; if the
  receipt is missing by then, reconciliation intentionally stays indeterminate.
- Unknown launch errors become `indeterminate`. Explicit known pre-admission
  validation/readiness errors become `rejected`. Neither automatically retries
  that command's launch. A rejected test requires a deliberate new submission.
- This is fail-closed duplicate suppression, not exactly-once execution, distributed
  fencing, or a power-loss durability guarantee. Restoring/deleting local storage
  can destroy evidence and requires operator reconciliation, not automatic replay.

`admitted` is not test completion. `admitted` blocks until terminal reconciliation;
`indeterminate` remains blocking and is never resolved by a terminal summary.
Do not manually flip rows or erase journals to make a demonstration proceed.

## Terminal summary reconciliation

Migration 006 adds immutable `terminal_summary` and `completed_at` without deleting
commands or changing admission receipts. A `finished` command retains its admitted
receipt; repeated acknowledgement cannot move it back to admitted. Owner-scoped
command reads include its summary. Finished does not mean artifacts were uploaded.

The opted-in runtime calls authenticated POST
`/api/device-agent/commands/pending-completions` with `{}` for its one admitted
command's identity. A read-only collector matches that identity against the private
intent, any existing receipt, and owner/command metadata. It requires terminal
result evidence and valid aggregate progress, not guest idleness, connectivity, or
terminal metadata alone. Every completed iteration needs a successful result.
Between-iteration cancellation additionally needs the durable cancellation request.
Incomplete or corrupt evidence never releases admission.

POST `/api/device-agent/commands/complete` takes exactly `commandId` and `summary`.
The summary contains `runId`, `status` (`completed`, `failed`, `cancelled`), canonical
ISO UTC `finishedUtc`, `totalIterations`, and `completedIterations`. Totals must match
the submitted request. The cloud permits only an admitted command belonging to
that active account/device, or an identical repeat of its finished summary.
Conflicts return HTTP 409; invalid summaries HTTP 400. Revoked credentials return
HTTP 401. Both routes retain the 2 KB body limit, preview flag, exact-route browser
gate exemption, and device bearer authentication.

A lost committed completion response is reconciled by polling: the command is no
longer pending. An uncommitted completion is retried from local evidence. Completion
and slot release happen in one database statement; the existing unique index still
serializes unresolved commands. No journals, pointers, or run files are deleted.

## Verification and remaining release gates

`server/test/remoteCommands.test.js` exercises unchanged input preservation, real
temporary-store publication, lost acknowledgements, duplicate/restarted processors,
corrupt journals, expiry, ID collisions, browser/device authentication separation,
and default-off transport. `server/test/remoteService.test.js` verifies consent,
startup ordering, failed prerequisites, revocation, and abort cleanup with injected
execution/network dependencies. No tests execute submitted scripts or start Docker.

For disposable local PostgreSQL coverage, set `DOCKVISION_POSTGRES_TEST=1` and run
`node --test --test-name-pattern="PostgreSQL (pairing|remote commands|command completion|remote HTTP)" server/test/postgresIntegration.test.js`
from the repository root; unset it afterward. Tests create and drop their own local
databases. They cover separate-connection submission races, redelivery, expiry,
immutable receipts, owner isolation, revocation, and inactive-account checks.

`server/test/commandCompletion.test.js` covers read-only terminal evidence,
aggregate results, cancellation boundaries, contradictory identity, corruption,
and safe repeat after response loss. PostgreSQL integration also exercises real
HTTP polling, admission acknowledgement loss, terminal completion response loss,
unchanged receipt preservation, and slot reuse in isolated storage with stubbed
guest readiness; it does not verify real VM execution.

Still required: live progress/results, cancellation transport, artifact relay, device
selection/command UI, account cleanup acknowledgement, quotas and retention,
OS-protected secrets, installer/package integration, second-PC and real guest
acceptance tests, and an explicitly authorized release/migration/deployment.