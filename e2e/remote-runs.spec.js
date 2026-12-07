const { test, expect } = require("@playwright/test");
const deviceId = "c9f05023-87cf-4049-a2cd-a6b52d5cfb1d";

async function setup(page, { lost = false, ready = true, enabled = true, dashboard = false } = {}) {
  await page.clock.install();
  const commands = [];
  const submitted = [];
  await page.route("**/api/devices**", async (route) => {
    const request = route.request();
    if (request.url().endsWith("/api/devices")) return route.fulfill({ json: { remoteCommandsEnabled: enabled, devices: [
      { device_id: deviceId, device_name: "Office PC", connected: ready, readiness_code: "GUEST_READY" },
    ] } });
    if (request.url().endsWith("/cancel")) {
      commands[0].cancellation_requested_at = "2026-12-06T12:00:00Z";
      return route.fulfill({ status: 202, json: { success: true } });
    }
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      submitted.push(body);
      commands.push({ command_id: body.commandId, state: "queued", test_name: body.request.testName });
      if (lost) return route.abort("failed");
      return route.fulfill({ status: 202, json: { command: commands[0] } });
    }
    return route.fulfill({ json: { commands } });
  });
  if (dashboard) {
    const { stubAuthenticatedDashboard } = require("./support/apiStubs");
    await stubAuthenticatedDashboard(page, { readiness: { "/api/docker/ping": { code: "EXECUTION_NOT_CONFIGURED" } } });
  }
  await page.goto(dashboard ? "/dashboard" : "/remote-runs");
  await page.getByLabel("Execution PC", { exact: true }).selectOption(deviceId);
  return { commands, submitted };
}

async function fill(page) {
  await page.getByLabel("Test name", { exact: true }).fill("Remote sample");
  await page.getByLabel("Task plan / configuration JSON").setInputFiles({ name: "plan.json", mimeType: "application/json", buffer: Buffer.from('{"fixture":true}\r\n') });
  await page.getByRole("checkbox").check();
}

test("remote workspace queues once, preserves original input and distinguishes cancellation", async ({ page }) => {
  const { submitted } = await setup(page);
  await fill(page);
  await page.getByRole("button", { name: "Queue test on selected PC" }).click();
  await expect(page.getByRole("status")).toContainText("Local admission is not confirmed");
  expect(submitted).toHaveLength(1);
  expect(submitted[0].request.configContent).toBe('{"fixture":true}\r\n');
  expect(submitted[0].request).not.toHaveProperty("runnerScriptContent");
  await page.clock.runFor(6000);
  await expect(page.getByText("Remote sample", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Request cancellation" }).click();
  await expect(page.getByRole("status")).toContainText("work may still be running");
});

test("uncertain submission survives refresh and reconciles without a second POST", async ({ page }) => {
  const { submitted } = await setup(page, { lost: true });
  await fill(page);
  await page.getByRole("button", { name: "Queue test on selected PC" }).click();
  await expect(page.getByRole("region", { name: "Uncertain submission" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Check existing command" }).click();
  await expect(page.getByRole("status")).toContainText("Nothing was resubmitted");
  expect(submitted).toHaveLength(1);
});

test("offline PC cannot queue, and terminal artifacts appear as authenticated downloads", async ({ page }) => {
  const { commands } = await setup(page, { ready: false });
  await fill(page);
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  commands.push({ command_id: "fixture", state: "finished", test_name: "Finished sample",
    terminal_summary: { status: "completed", totalIterations: 1, completedIterations: 1 },
    observation: { artifacts: [{ name: "file-0.json", label: "iterations/1/result.json", bytes: 30 }] } });
  await page.clock.runFor(6000);
  await expect(page.getByRole("link", { name: "iterations/1/result.json (30 bytes)" })).toHaveAttribute("href", `/api/devices/${deviceId}/commands/fixture/artifacts/file-0.json`);
  await expect(page.getByRole("button", { name: "Request cancellation" })).toHaveCount(0);
});

test("hosted Dashboard uses PC readiness and preserves custom inputs and settings across refresh", async ({ page }) => {
  const { submitted } = await setup(page, { dashboard: true });
  await page.getByLabel("Test name", { exact: true }).fill("Dashboard sample");
  await page.getByLabel("Execution mode", { exact: true }).selectOption("custom");
  await page.getByLabel("Task plan / configuration JSON").setInputFiles({ name: "custom.json", mimeType: "application/json", buffer: Buffer.from('{"original":true}\r\n') });
  await page.getByLabel("Runner script (.py or .ps1)").setInputFiles({ name: "runner.py", mimeType: "text/plain", buffer: Buffer.from("# never executed\r\n") });
  await expect(page.getByText("Selected runner: runner.py")).toBeVisible();
  await page.getByLabel("Iterations", { exact: true }).fill("2");
  await page.getByLabel("Capture interval (seconds)").selectOption("30");
  await page.getByRole("checkbox").check();
  await page.reload();
  await expect(page.getByLabel("Execution PC", { exact: true })).toHaveValue(deviceId);
  await expect(page.getByLabel("Test name", { exact: true })).toHaveValue("Dashboard sample");
  await expect(page.getByLabel("Iterations", { exact: true })).toHaveValue("2");
  await expect(page.getByRole("region", { name: "Launcher readiness" })).toContainText("Windows guestReady");
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Queue test on selected PC" }).click();
  await expect(page.getByRole("status")).toContainText("Queued in the cloud");
  expect(submitted).toHaveLength(1);
  expect(submitted[0].request).toMatchObject({ executionMode: "custom", configContent: '{"original":true}\r\n',
    runnerScriptContent: "# never executed\r\n", runOptions: { iterations: 2, captureIntervalSeconds: 30 } });
});

test("disabled transport is explained before any submission", async ({ page }) => {
  const { submitted } = await setup(page, { enabled: false });
  await fill(page);
  await expect(page.getByRole("region", { name: "Launcher readiness" })).toContainText("Disabled by administrator");
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  expect(submitted).toHaveLength(0);
});

test("failed readiness refresh fails closed instead of reusing a ready PC", async ({ page }) => {
  const { submitted } = await setup(page);
  await fill(page);
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeEnabled();
  await page.route("**/api/devices", (route) => route.fulfill({ status: 503, json: { message: "Readiness unavailable" } }));
  await page.clock.runFor(6000);
  await expect(page.getByRole("alert")).toContainText("Readiness unavailable");
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  expect(submitted).toHaveLength(0);
});

for (const [code, docker, guest] of [
  ["DOCKER_UNAVAILABLE", "Unavailable", "Unknown"],
  ["GUEST_NOT_READY", "Ready", "Not running"],
  ["GUEST_PREPARING", "Ready", "Preparing"],
  ["GUEST_PREPARATION_FAILED", "Ready", "Preparation failed"],
  ["AGENT_NOT_READY", "Ready", "Agent not ready"],
  ["UNKNOWN", "Unknown", "Unknown"],
]) {
  test(`PC diagnostic ${code} is displayed accurately and blocks queueing`, async ({ page }) => {
    const { submitted } = await setup(page);
    await page.route("**/api/devices", (route) => route.fulfill({ json: { remoteCommandsEnabled: true,
      devices: [{ device_id: deviceId, device_name: "Office PC", connected: true, readiness_code: code }] } }));
    await page.clock.runFor(6000);
    const panel = page.getByRole("region", { name: "Launcher readiness" });
    await expect(panel.locator("dd").nth(1)).toHaveText(docker);
    await expect(panel.locator("dd").nth(2)).toHaveText(guest);
    await fill(page);
    await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
    expect(submitted).toHaveLength(0);
  });
}

test("unconfirmed command absent from history remains blocked on the hosted Dashboard", async ({ page }) => {
  const { submitted, commands } = await setup(page, { dashboard: true, lost: true });
  await fill(page);
  await page.getByRole("button", { name: "Queue test on selected PC" }).click();
  await expect(page.getByRole("region", { name: "Uncertain submission" })).toBeVisible();
  commands.length = 0;
  await page.reload();
  await page.getByRole("button", { name: "Check existing command" }).click();
  await expect(page.getByRole("alert")).toContainText("Outcome is still uncertain");
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  expect(submitted).toHaveLength(1);
});

test("stalled diagnostic refresh expires previously ready state", async ({ page }) => {
  await setup(page);
  await fill(page);
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeEnabled();
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/devices", async (route) => {
    await stalled;
    await route.fulfill({ json: { devices: [], remoteCommandsEnabled: true } }).catch(() => {});
  });
  try {
    await page.clock.runFor(21000);
    await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  } finally { release(); }
});

test("revocation removes ready authority without dropping saved inputs", async ({ page }) => {
  await setup(page);
  await fill(page);
  await page.route("**/api/devices", (route) => route.fulfill({ json: { remoteCommandsEnabled: true,
    devices: [{ device_id: deviceId, device_name: "Office PC", connected: true, readiness_code: "GUEST_READY", revoked_at: "2026-12-07T00:00:00Z" }] } }));
  await page.clock.runFor(6000);
  await expect(page.getByRole("button", { name: "Queue test on selected PC" })).toBeDisabled();
  await expect(page.getByLabel("Test name", { exact: true })).toHaveValue("Remote sample");
});