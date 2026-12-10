const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { getWindowsVmStatus } = require("../lib/windowsVm");

test("VM status discovers assigned loopback console ports on every inspection without starting Docker", async () => {
  for (const port of [49152, 54001]) {
    const calls = [];
    const status = await getWindowsVmStatus({ readOnly: true, dockerCommand: async (args, options) => {
      calls.push(args);
      assert.equal(options.timeout, 10000);
      if (args[0] === "compose") return { stdout: "fixture-container\n" };
      assert.equal(args[0], "inspect");
      assert.equal(args[1], "fixture-container");
      return { stdout: `${JSON.stringify({ Status: "running", Running: true, StartedAt: "2026-12-09T12:00:00Z" })}\n${JSON.stringify({ "8006/tcp": [{ HostIp: "127.0.0.1", HostPort: String(port) }] })}` };
    } });
    assert.deepEqual(status.hostPorts, { webConsole: port, rdpTcp: null, rdpUdp: null });
    assert.equal(status.running, true);
    assert.equal(status.startedAt, "2026-12-09T12:00:00Z");
    assert.equal(status.runtime, null);
    assert.equal(calls.length, 2);
    assert.ok(!calls.flat().includes("up"));
  }
});

test("VM status never invents ports for missing, unbound, non-loopback or invalid mappings", async () => {
  for (const ports of [null, {}, { "8006/tcp": null }, { "8006/tcp": [{ HostIp: "0.0.0.0", HostPort: "8006" }] }, { "8006/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }] }]) {
    const status = await getWindowsVmStatus({ readOnly: true, dockerCommand: async (args) => ({ stdout: args[0] === "compose" ? "fixture" : `${JSON.stringify({ Running: false, Status: "exited" })}\n${JSON.stringify(ports)}` }) });
    assert.deepEqual(status.hostPorts, { webConsole: null, rdpTcp: null, rdpUdp: null });
    assert.equal(status.running, false);
  }
  for (const unavailable of [false, true]) {
    const status = await getWindowsVmStatus({ readOnly: true, dockerCommand: async () => {
      if (unavailable) throw new Error("Docker unavailable");
      return { stdout: "" };
    } });
    assert.equal(status.status, unavailable ? "docker-error" : "not-created");
    assert.deepEqual(status.hostPorts, { webConsole: null, rdpTcp: null, rdpUdp: null });
  }
});

test("existing explicit loopback mappings are discovered without assuming default host ports", async () => {
  const status = await getWindowsVmStatus({ readOnly: true, dockerCommand: async (args) => ({ stdout: args[0] === "compose" ? "fixture" : `${JSON.stringify({ Running: true, Status: "running" })}\n${JSON.stringify({
    "8006/tcp": [{ HostIp: "127.0.0.1", HostPort: "18006" }],
    "3389/tcp": [{ HostIp: "127.0.0.1", HostPort: "13389" }],
    "3389/udp": [{ HostIp: "::1", HostPort: "13390" }],
  })}` }) });
  assert.deepEqual(status.hostPorts, { webConsole: 18006, rdpTcp: 13389, rdpUdp: 13390 });
});

test("failed or malformed port inspection cannot report fabricated VM readiness", async () => {
  for (const output of [null, "invalid inspection", '{"Running":true}\ninvalid ports']) {
    await assert.rejects(getWindowsVmStatus({ readOnly: true, dockerCommand: async (args) => {
      if (args[0] === "compose") return { stdout: "fixture" };
      if (output === null) throw new Error("Inspection failed");
      return { stdout: output };
    } }));
  }
});

test("desktop Compose reserves neither standard RDP nor a fixed console host port", (t) => {
  const available = spawnSync("docker", ["compose", "version"], { encoding: "utf8", timeout: 10000 });
  if (available.status !== 0) return t.skip("Docker Compose CLI unavailable");
  // Config parsing only: no daemon access, containers, listeners, or live storage.
  const parsed = spawnSync("docker", ["compose", "-f", path.resolve(__dirname, "../../packaging/desktop/windows.yml"), "config", "--format", "json"], {
    env: { ...process.env, DOCKVISION_VM_STORAGE_SOURCE: "C:/fixture/windows", DOCKVISION_VM_SHARED_SOURCE: "C:/fixture/artifacts" }, encoding: "utf8", timeout: 20000,
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  const ports = JSON.parse(parsed.stdout).services.windows.ports;
  assert.equal(ports.length, 1);
  assert.equal(ports[0].target, 8006);
  assert.equal(ports[0].host_ip, "127.0.0.1");
  assert.equal(ports[0].protocol, "tcp");
  assert.ok(ports[0].published === undefined || ports[0].published === "0");
});