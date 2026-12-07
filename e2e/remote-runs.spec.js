const { test, expect } = require("@playwright/test");
const deviceId = "c9f05023-87cf-4049-a2cd-a6b52d5cfb1d";

async function setup(page, { lost = false, ready = true } = {}) {
  await page.clock.install();
  const commands = [];
  const submitted = [];
  await page.route("**/api/devices**", async (route) => {
    const request = route.request();
    if (request.url().endsWith("/api/devices")) return route.fulfill({ json: { devices: [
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
  await page.goto("/remote-runs");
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