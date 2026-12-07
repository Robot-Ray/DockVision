# Remote execution review candidate

This is a restricted preview, **not an accepted end-user release**. Target only
`Robot-Ray/DockVision`. Do not push to, open changes against, or deploy from
`alyaver/DockVision`. Keep the preview off until its database and access controls
are reviewed. The normal `/api/runs` routes remain HTTP 503 in cloud mode.

## What's available

- Hosted `/dashboard` detects the cloud-local execution restriction and presents
  the same remote workspace as `/remote-runs`, not a second launch implementation.
  Local backends retain their existing Dashboard/Confirmation flow. Uploaded
  configuration/runner text, mode, settings and selected PC survive navigation and
  refresh in this tab; execution consent does not. Browser storage failures are
  surfaced. No cloud-local Docker or Windows status is presented as PC detection.
- The authenticated device list includes `remoteCommandsEnabled` reflecting the
  server preview flag. Absent/false capability, failed diagnostic/history refresh,
  or a refresh exceeding 15 seconds blocks new submission. Docker/guest labels
  reflect the selected PC's diagnostic code, not independent live probes; unknown
  and offline snapshots never establish readiness. The server still rechecks
  ownership, heartbeat freshness, readiness and the unresolved-command slot.

- `/devices`: account-owned pairing/revocation; `/remote-runs`: device selection,
  built-in/custom inputs, explicit PC consent, bounded options, command history,
  observation timestamps, cancellation and authenticated output downloads.
- Browser submissions persist a command identity before sending. Network/5xx
  uncertainty blocks another submission; checking history is read-only. An absent
  entry is not proof of non-admission. History is the latest 100 commands per PC.
- The opted-in execution runtime recovers existing local work, never boots a VM
  for a polled command, and reconciles durable admission journals before launch.
- Cancellation before first processing rejects the command. After admission both
  existing local cancellation markers are requested. A queued cancellation or
  revoked device does not establish that work stopped. Indeterminate commands
  remain blocked for operator review.
- Live progress and the last 12 KB of the current iteration's `task.log` are
  snapshots, not a streaming guarantee. Logs/output may contain application data;
  use only disposable inputs authorized for cloud storage.
- Proven terminal runs wait for guest artifact finalization. An exclusive private
  output journal freezes an output manifest before upload. Immutable blobs upload
  before completion releases the slot; uncertain uploads/completions are reconciled.
  Missing/corrupt journals or changed finalized files fail closed, not relaunch.

## Artifact contract

The review API caches at most 32 selected files, 4 MiB/file and 16 MiB/run in
PostgreSQL. It selects recognized JSON/text/log/PNG/JPEG/ZIP/CSV files only from
run result/log/iteration output directories. Uploaded configuration and runner
files are not selected. Selection is deterministic; oversize/unsupported and
excess files remain local, so this is **not a full export**. Local run storage
and active pointers are preserved. Relative labels are display metadata; opaque
`file-N.ext` keys, owner/device checks and realpath containment govern delivery.
Untrusted guest-controlled files are not a host security sandbox; do not run a
second writer that edits the run directory during transfer.

Downloads require the browser gate and account session, use attachment/octet-stream,
and are never public URLs. HEAD returns the same length/type without a body;
Range requests return 416 (`Accept-Ranges: none`). Before upload, a missing blob
returns 404 `ARTIFACT_NOT_AVAILABLE`. A cached blob remains downloadable while
the PC is offline. Conflicting reuploads are rejected; neither identical retries
nor manifest changes can grow a run beyond its fixed manifest quota. Run deletion
and remote account cleanup remain disabled pending an explicit retention contract.
There is no total-account quota/retention yet; restrict preview access and monitor
database size. Do not enable unrestricted enrollment.

## Database/release sequence (administrator action, not executed by tests)

1. Back up and review the actual target database and migration inventory.
2. Separately apply `server/db/migration-003-device-pairing.sql`, then 004 readiness,
   005 remote commands, 006 completion, **007 command observation**, once each in
   numeric order. Startup never migrates. Never reset an existing DB with schema.sql.
   The new command queries require 007, even when transport is disabled.
3. Validate the cloud allowlisted package. Publish a review branch only to
   `Robot-Ray/DockVision`; merging to `main` can automatically deploy Azure when
   its repository variable allows deployment. A PR validation is not a deployment.
4. Keep `DOCKVISION_REMOTE_COMMANDS_PREVIEW` unset until all migrations, restricted
   access and device-agent rate/availability protection are reviewed. To explicitly
   enable this preview use its existing value `1`.
5. Do not roll back by dropping tables/columns or deleting command journals. Disable
   remote admission first, preserve outstanding commands and settle active work
   before changing service versions. Revocation stops transport, not guest work.

## Local review runtime

Developer checkout: follow `device-pairing.md` to pair; stop competing execution
processes without deleting live storage. Set `DOCKVISION_SHARED_ROOT` before Node
imports to the reviewed guest share, keep journals outside it, and run:

```powershell
$env:DOCKVISION_REMOTE_EXECUTION_CONSENT = 'ALLOW_PAIRED_ACCOUNT_TESTS'
node server/execution/remoteService.js
```

Optional environment overrides: `DOCKVISION_CONNECTION_FILE` (existing private
JSON credential file) and `DOCKVISION_COMMAND_JOURNAL_ROOT` (persistent private
directory). Never put either inside guest-shared storage. Verify per-user Windows
ACLs; mode bits are not Windows credential protection. Stop with Ctrl+C; this
stops only the connector/supervisor process, not guest execution or durable state.

Container review uses the existing local validation image plus
`packaging/execution/remote.yml`. Set the existing VM project/disk/share variables
and three additional values: `DOCKVISION_CONNECTION_SOURCE` (existing credential
file), `DOCKVISION_COMMAND_JOURNAL_SOURCE` (existing private journal directory),
and the consent above. Validate only, before deciding whether to start:

```powershell
docker compose -f packaging/execution/compose.yml -f packaging/execution/remote.yml config --quiet
```

The override mounts credentials read-only and journals persistently outside the
guest share, exposes no ports, and does not enable restart. It is not a signed
download/installer. Building/pairing/startup of a real container was not exercised
by the isolated tests. It retains the existing root/Docker socket engine authority.
Do not call it a sandbox. Do not adopt another PC's disk or overwrite a credential
file as installation/repair. Packaged Windows credential enrollment and signed
versioned distributions remain release gates.

## Required manual acceptance (not yet performed)

Use a disposable account, isolated reviewed DB/share and a second Windows PC:

- Pair, select a ready PC, run a harmless built-in plan, see real iteration/log
  observations, then finalized summary and downloaded outputs.
- Run a reviewed custom fixture, comparing submitted text byte-for-byte locally.
- Disconnect before/after admission, upload and completion acknowledgements;
  reconnect/restart, verifying one execution, immutable output and slot release.
- Request cancellation before delivery and during execution; verify actual guest
  shutdown/result rather than trusting the button or connectivity.
- Confirm another account cannot list/cancel/download; check revocation and stale
  readiness. Navigate away/refresh during submission; verify no automatic POST.
- Keyboard-only inputs, labels, errors, generated-plan import, download/HEAD/Range,
  partial transfer, oversize output and offline cached retrieval.
- Preserve an active disk/run through upgrade/rollback; test fresh installation,
  secrets/ACLs, guest readiness and recovery on the second PC.

Until these, installer security, abuse/retention controls, remote cleanup and
second-PC acceptance pass, retain restricted-preview labels and deployment gates.

### Hosted Dashboard acceptance after deployment

1. Confirm the intended deployment version, numbered migrations 003–007, restricted
   account access and explicit server preview opt-in. Merging code does not apply
   migrations or configure the execution PC. Do not bypass a disabled capability.
2. Pair the PC through `/devices` following `device-pairing.md`; verify private
   credential ACLs and the existing disk/share mapping before starting the opted-in
   execution service. Start the guest locally through the established launcher;
   browser polling never starts Docker or Windows.
3. On `/dashboard`, select that PC. Verify Docker unavailable, guest not running,
   preparation/agent-not-ready and ready reports against the actual local state.
   Do not diagnose a second PC from the Azure host's Docker state.
4. With disposable authorized inputs, verify settings and exact custom source
   survive refresh, consent must be renewed, and one deliberate queue action
   produces one command. Verify real guest execution, terminal outputs, cancellation
   and disconnect/restart using the acceptance checklist above.

Browser fixture tests verify the UI contract only, not these live operational steps.

## Isolated verification of this candidate

From the repository root:

- `npm test -w server`: 274 passed, 10 PostgreSQL tests skipped by default.
- With `DOCKVISION_POSTGRES_TEST=1`,
  `node --test server/test/postgresIntegration.test.js`: 10 passed against newly
  created/dropped local databases, including observation and concurrent immutable
  uploads. No staging DB was used.
- `npm run test:task-plan`: 102 passed.
- `node --test e2e/DOCKV-335/account-deletion.test.js`: 3 passed.
- `npx playwright test e2e/run-preparation.spec.js e2e/devices.spec.js e2e/remote-runs.spec.js`:
  20 passed using browser API fixtures. The five device/remote tests were rerun
  after final frontend changes and passed. These do not prove hosted behavior.
- `npm run build -w client`: passed. Existing Vite configuration-format warning
  remains; no lint command/dependencies are configured in the client manifest.
- Cloud allowlisted package preparation and JavaScript syntax checks passed.
  Whitespace inspection uses Git's `cr-at-eol` allowance for existing CRLF files.

The HTTP/PostgreSQL round-trip uses real admission with a temporary share and
stubbed guest readiness; uploaded fixture scripts are never executed. It loses
committed admission, artifact and completion responses and confirms one launch,
stored output and slot release on reconnect. File tests cover private input
exclusion, bounded output, finalized manifests, changed-file refusal, symlink
escape and both owner-scoped cancellation markers. Route tests exercise separate
authentication, malformed/oversize bodies, offline cached downloads, HEAD/Range
and missing-file behavior. No VM/container, installer or Azure acceptance was run.