const { test, expect } = require("@playwright/test");
const { stubAuthenticatedDashboard, stubExportStorage } = require("./support/apiStubs");
const challenge = "a".repeat(64);

test.beforeEach(async ({ page }) => {
  await stubAuthenticatedDashboard(page);
  await stubExportStorage(page);
});

async function connection(page, { approved = false, signedIn = true, artifact = false, reject = false } = {}) {
  const requests = [];
  const hostedExecution = [];
  await page.route("**/api/local-execution/ticket", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(route.request().postData()).not.toContain(challenge);
    return route.fulfill(signedIn ? { json: { ticket: "signed-fixture" } } : { status: 401, json: { message: "Sign in again." } });
  });
  await page.route("http://localhost:5175/api/runs**", (route) => { hostedExecution.push(route.request().url()); return route.fulfill({ status: 503, json: {} }); });
  await page.route("http://127.0.0.1:5001/**", async (route) => {
    const request = route.request();
    expect(request.headers().cookie).toBeUndefined();
    if (request.url().endsWith("/api/connection/challenge")) return route.fulfill({ json: { challenge } });
    requests.push({ url: request.url(), method: request.method() });
    expect(request.headers().authorization).toBe(`Bearer ${challenge}`);
    expect(request.headers()["x-dockvision-ticket"]).toBe("signed-fixture");
    if (reject) return route.fulfill({ status: 401, json: { message: "Website authorization rejected." } });
    if (request.url().endsWith("/api/connection/approve")) approved = true;
    else if (!approved) return route.fulfill({ status: 403, json: { code: "PC_APPROVAL_REQUIRED", message: "Allow DockVision to use this PC before connecting." } });
    if (request.url().endsWith("/api/connection/approval")) approved = false;
    if (request.url().includes("/files/")) return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64") });
    return route.fulfill({ json: artifact
      ? { run: { runId: "run-fixture", ownerUserId: 331, status: "completed", artifacts: { screenshot: { url: "/api/runs/run-fixture/files/screenshot.png", relativePath: "screenshot.png" } } } }
      : { success: true, runs: [], windowsVm: { status: "stopped" } } });
  });
  return { requests, hostedExecution };
}

test("permission approval replaces token entry, reconnects on refresh and revokes without starting work", async ({ page }) => {
  const { requests, hostedExecution } = await connection(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Allow DockVision");
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Allow this PC", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Connected.");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start Test Run" })).toBeEnabled({ timeout: 10000 });
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Connected.");
  await page.getByRole("button", { name: "Connect this PC", exact: true }).click();
  await page.getByRole("button", { name: "Revoke PC access" }).click();
  await expect(page.getByRole("status")).toContainText("no cancellation was sent");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Allow DockVision");
  expect(requests.filter((r) => r.method !== "GET").map((r) => r.url.split("5001")[1])).toEqual(["/api/connection/approve", "/api/connection/approval"]);
  expect(hostedExecution).toEqual([]);
});

test("approved account previews local artifacts through authorized blobs without pasted credentials", async ({ page }) => {
  await connection(page, { approved: true, artifact: true });
  await page.goto("/running-test/run-fixture");
  await expect(page.getByAltText("Latest screenshot for run-fixture")).toHaveAttribute("src", /^blob:/);
  await expect(page.getByRole("link", { name: "Open Full Size" })).toHaveAttribute("href", /^blob:/);
  expect(await page.locator("body").innerHTML()).not.toContain(challenge);
});

test("website session failure blocks approval and authenticated local requests", async ({ page }) => {
  const { requests } = await connection(page, { signedIn: false });
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Sign in again.");
  await expect(page.getByRole("button", { name: "Allow this PC", exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("signature rejection is shown rather than claiming connected or accepting an unsigned account", async ({ page }) => {
  await connection(page, { reject: true });
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Website authorization rejected.");
  await expect(page.getByRole("button", { name: "Start Test Run" })).toBeDisabled();
});

test("unreachable local service offers a permission retry without token input", async ({ page }) => {
  await page.route("http://127.0.0.1:5001/**", (route) => route.abort());
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("site permissions");
  await expect(page.getByRole("button", { name: "Allow this PC", exact: true })).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Help" })).toBeVisible();
  await page.getByRole("button", { name: "Yes, connect" }).click();
  await expect(page.getByRole("status")).toContainText("site permissions");
});

test("website setup shows published download, safe local startup and no executable installer", async ({ page }) => {
  await page.route("**/api/local-execution/setup", (route) => route.fulfill({ json: { available: true } }));
  const { requests } = await connection(page, { approved: true });
  await page.goto("/setup");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\?connect=1$/);
  await expect(page.getByRole("heading", { name: "Install or start DockVision", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download DockVision (.cmd)", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Install or start DockVision", exact: true }).locator("pre")).toContainText("docker compose -f .\\dockvision-compose.yaml up -d");
  await expect(page.getByRole("region", { name: "Install or start DockVision", exact: true }).locator("pre")).toContainText("Test-Path");
  await expect(page.getByRole("region", { name: "Install or start DockVision", exact: true }).locator("pre")).not.toContainText("--build");
  await expect(page.getByRole("status")).toContainText("Connected.");
  await page.getByRole("button", { name: "Check connection again" }).click();
  await expect(page.getByRole("status")).toContainText("Connected.");
  expect(requests.every((request) => request.method === "GET")).toBe(true);
  await expect(page.locator('a[href$=".exe"]')).toHaveCount(0);
});

test("unpublished setup never offers a broken download or startup command", async ({ page }) => {
  await page.route("**/api/local-execution/setup", (route) => route.fulfill({ json: { available: false } }));
  await connection(page, { approved: true });
  await page.goto("/setup");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(page.getByText("The Docker setup download is not published yet.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download DockVision (.cmd)", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Install or start DockVision", exact: true }).locator("pre")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Connected.");
});

test("setup availability failure is retryable without changing local approval", async ({ page }) => {
  let available = false;
  await page.route("**/api/local-execution/setup", (route) => route.fulfill(available
    ? { json: { available: true } } : { status: 503, json: {} }));
  const { requests } = await connection(page, { approved: true });
  await page.goto("/setup");
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await expect(page.getByText("Could not check download availability.", { exact: false })).toBeVisible();
  available = true;
  await page.getByRole("button", { name: "Check download again" }).click();
  await expect(page.getByRole("button", { name: "Download DockVision (.cmd)", exact: true })).toBeVisible();
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("approved sign-in stays compact and connection controls are keyboard accessible", async ({ page }) => {
  const { requests } = await connection(page, { approved: true });
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Connected.");
  const control = page.getByRole("button", { name: "Connect this PC", exact: true });
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Allow this PC", exact: true })).toHaveCount(0);
  await control.focus();
  await page.keyboard.press("Enter");
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Revoke PC access" })).toBeVisible();
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("Not now survives refresh, manual reopen works, and another account gets its own prompt", async ({ page }) => {
  const { requests } = await connection(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Allow this account to use this PC" })).toBeVisible();
  await page.getByRole("button", { name: "Not now", exact: true }).click();
  await page.reload();
  const control = page.getByRole("button", { name: "Connect this PC", exact: true });
  await expect(page.getByRole("status")).toHaveText("This PC is not connected.");
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.click();
  await expect(page.getByRole("button", { name: "Allow this PC", exact: true })).toBeVisible();
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: { user_id: 332, name: "Other account" } } }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Allow this account to use this PC" })).toBeVisible();
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("unreachable service recovers on retry without granting approval automatically", async ({ page }) => {
  await page.route("http://127.0.0.1:5001/**", (route) => route.abort());
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("site permissions");
  const { requests } = await connection(page);
  await page.getByRole("button", { name: "Yes, connect" }).click();
  await expect(page.getByRole("heading", { name: "Allow this account to use this PC" })).toBeVisible();
  expect(requests.every((request) => request.method === "GET")).toBe(true);
  await page.getByRole("button", { name: "Allow this PC", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Connected.");
  await expect(page.getByRole("button", { name: "Connect this PC", exact: true })).toHaveAttribute("aria-expanded", "false");
  expect(requests.filter((request) => request.method !== "GET").map((request) => request.url.split("5001")[1])).toEqual(["/api/connection/approve"]);
});

test("successful sign-in resets dismissal and opens the account approval prompt", async ({ page }) => {
  const { requests } = await connection(page);
  await page.route("**/api/auth/login", (route) => route.fulfill({ json: { success: true } }));
  await page.goto("/login");
  await page.evaluate(() => sessionStorage.setItem("dockvision-connection-dismissed", "331"));
  await page.locator('#email').fill('e2e@example.com');
  await page.locator('#password').fill('fixture-password');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Allow this account to use this PC" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("dockvision-connection-dismissed"))).toBeNull();
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("signed-out dashboard does not mount account approval controls", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, json: { message: "Not authenticated" } }));
  await page.route("http://127.0.0.1:5001/**", (route) => route.abort());
  await page.goto("/dashboard");
  await expect(page).toHaveURL('http://localhost:5175/');
  await expect(page.getByRole("region", { name: "Local Docker connection" })).toHaveCount(0);
});

test("popup traps keyboard focus, Escape dismisses and restores the dashboard button", async ({ page }) => {
  await connection(page, { approved: true });
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Connected.");
  const trigger = page.getByRole("button", { name: "Connect this PC", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("region", { name: "Install or start DockVision", exact: true })).toHaveCount(0);
  for (let index = 0; index < 12; index++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((node) => node.contains(document.activeElement) || document.activeElement === document.body)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("No download offers a user-opened non-exe file and failed download can be retried without approval", async ({ page }) => {
  const { requests } = await connection(page);
  await page.route("**/api/local-execution/setup", (route) => route.fulfill({ json: { available: true } }));
  let fail = true;
  await page.route("**/api/local-execution/launcher", (route) => route.fulfill(fail
    ? { status: 503, json: {} }
    : { contentType: "application/octet-stream", body: "@echo off\r\nrem fixture only\r\n" }));
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "No, download", exact: true }).click();
  const downloadButton = page.getByRole("button", { name: "Download DockVision (.cmd)", exact: true });
  await downloadButton.click();
  await expect(page.getByRole("alert")).toHaveText("Could not download setup. Please try again.");
  fail = false;
  const downloading = page.waitForEvent("download");
  await downloadButton.click();
  expect((await downloading).suggestedFilename()).toBe("dockvision-start.cmd");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});