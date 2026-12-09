# Local-first deployment direction

> Superseded: the accepted direction is now the full hosted Dashboard with local
> Docker execution. See [Docker package setup](../packaging/desktop/README.md).
> The information-only candidate below is retained as historical context, not the
> deployment target. No installer or public deployment was performed.

This supersedes the paired-PC preview as the intended product deployment model.
The preview source and journals are preserved; do not delete user data or undo
database migrations to change direction.

## User flow

The public domain provides information and verified downloads only. Each user's
installed local application contains the browser interface, backend and Windows
test environment together. Local accounts and existing local execution remain
local. There is no hosted sign-in, device pairing or remote command requirement.

The original local Dashboard/Confirmation routes remain. The experimental Devices
and RemoteRuns sources are retained but are no longer mounted in the client router.
Their preview test suites are archived outside normal test discovery.

## Website candidate (not deployed)

From the repository root:

```powershell
npm run build:website -w client
node server/website/index.js
```

The site listens on PORT (default 8080), using `client/dist-website`. It never loads
the cloud account application, database, connector or local execution. Its API
paths return 404 LOCAL_APP_REQUIRED. Only /, /about and /downloads are public page
routes; /healthz is an information-site health response. Application deep links
such as /dashboard and /devices return 404 on this server.

The default `npm run build -w client` still builds the local application to
`client/dist`. Do not serve that build as the public website. Do not use the old
cloud allowlisted package or `server/cloud/index.js` for the information site.
The Azure workflow still targets the old restricted cloud application and must
be reviewed/replaced before publishing this candidate. No Azure settings, existing
cloud accounts or migrations have been changed by this work.

## Remaining release work

- Build and verify a local distributable; none exists as an accepted public installer.
- Preserve the local database/account and Windows execution behavior while packaging.
- Verify fresh setup and actual execution on a second PC, including prerequisites.
- Decide installer prerequisites and guest licensing without silently replacing the runtime.
- Prepare the information-site deployment artifact and reviewed Azure switch/rollback.
- Only then add a real verified download with version and installation instructions.

## Verification

```powershell
node --test server/test/website.test.js
npx playwright test --config playwright.website.config.cjs
npm run build:website -w client
npm run build -w client
```

Browser fixtures and builds do not establish successful installation or guest boot.