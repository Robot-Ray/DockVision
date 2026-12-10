const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

test("desktop package restricts ports, preserves explicit storage and keeps signing secrets outside images", () => {
  const compose = read("packaging/desktop/compose.yml");
  const windows = read("packaging/desktop/windows.yml");
  assert.match(compose, /127\.0\.0\.1:5001:5001/);
  assert.match(compose, /create_host_path: false/);
  assert.match(compose, /connection:\/data\/connection/);
  assert.doesNotMatch(compose, /DOCKVISION_WEBSITE_PUBLIC_KEY/);
  assert.doesNotMatch(compose, /DOCKVISION_LOCAL_SIGNING_KEY/);
  assert.doesNotMatch(windows, /container_name:/);
  assert.match(windows, /target: 8006\s+host_ip: 127\.0\.0\.1\s+protocol: tcp/);
  assert.doesNotMatch(windows, /published:|3389|127\.0\.0\.1:8006:8006/);
  assert.match(windows, /ghcr\.io\/alyaver\/dockvision-windows-base:0\.1\.0/);
  const dockerfile = read("packaging/desktop/Dockerfile");
  assert.match(dockerfile, /server\/execution\/browserService.js/);
  assert.doesNotMatch(dockerfile, /COPY \. |COPY server \.\/server/);
  for (const source of ["server/execution/browserService.js", "server/routes/RunAccessRoutes.js", "server/lib/localExecutionTicket.js"]) {
    assert.ok(fs.statSync(path.join(root, source)).isFile());
  }
});

test("storage readiness checks the persistent artifacts filesystem when packaged", async (t) => {
  const previous = process.env.DOCKVISION_SHARED_ROOT;
  process.env.DOCKVISION_SHARED_ROOT = path.join(require("node:os").tmpdir(), "dockvision-storage-check-fixture");
  t.after(() => { if (previous === undefined) delete process.env.DOCKVISION_SHARED_ROOT; else process.env.DOCKVISION_SHARED_ROOT = previous; });
  let checked;
  const execution = require("../execution/localExecution").createLocalExecution({
    diskSpace: async (directory) => { checked = directory; return { free: 11 * 1024 ** 3 }; },
  });
  assert.equal(await execution.hasStorageSpace(), true);
  assert.equal(checked, process.env.DOCKVISION_SHARED_ROOT);
});

test("source distribution includes runtime only and refuses existing or repository destinations", (t) => {
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "dockvision-package-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const { prepareDesktopPackage } = require("../../packaging/desktop/package.cjs");
  const target = prepareDesktopPackage(path.join(temp, "package"));
  assert.ok(fs.existsSync(path.join(target, "server/execution/browserService.js")));
  assert.ok(fs.existsSync(path.join(target, "server/lib/test-script/readTestScript.js")));
  assert.ok(fs.existsSync(path.join(target, "packaging/desktop/.env.example")));
  for (const excluded of ["server/.env", "server/db", "WindowsVm/shared", "node_modules", "packaging/desktop/keys.cjs"]) {
    assert.equal(fs.existsSync(path.join(target, excluded)), false);
  }
  assert.throws(() => prepareDesktopPackage(target), /must not exist/);
  assert.throws(() => prepareDesktopPackage(path.join(root, "forbidden-package-output")), /outside/);
});