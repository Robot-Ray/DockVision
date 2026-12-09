const { test, expect } = require("@playwright/test");
const { stubAuthenticatedDashboard, stubExportStorage } = require("./support/apiStubs");
const token = "a".repeat(64);

test.beforeEach(async ({ page }) => {
  await stubAuthenticatedDashboard(page);
  await stubExportStorage(page);
});

test("hosted Dashboard connects only execution to localhost without leaking credentials to website", async ({ page }) => {
  const local = [];
  const hostedExecution = [];
  await page.route("**/api/local-execution/ticket", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(route.request().postData()).not.toContain(token);
    await route.fulfill({ json: { ticket: "signed-fixture" } });
  });
  await page.route("http://localhost:5175/api/runs**", async (route) => { hostedExecution.push(route.request().url()); await route.fulfill({ status: 503, json: {} }); });
  await page.route("http://127.0.0.1:5001/**", async (route) => {
    const request = route.request();
    local.push(request.url());
    expect(request.headers().authorization).toBe(`Bearer ${token}`);
    expect(request.headers()["x-dockvision-ticket"]).toBe("signed-fixture");
    expect(request.headers().cookie).toBeUndefined();
    await route.fulfill({ json: request.url().endsWith("/api/runs") ? { runs: [] } : { success: true, windowsVm: { status: "stopped" } } });
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Start Test Run" })).toBeDisabled();
  await page.getByLabel("Docker connection secret").fill("wrong");
  await page.getByRole("button", { name: "Connect local Docker" }).click();
  await expect(page.getByRole("status")).toContainText("64-character");
  expect(local).toHaveLength(0);
  await page.getByLabel("Docker connection secret").fill(token);
  await page.getByRole("button", { name: "Connect local Docker" }).click();
  await expect(page.getByRole("status")).toContainText("Connected.");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start Test Run" })).toBeEnabled({ timeout: 10000 });
  expect(local.some((url) => url.endsWith("/api/runs"))).toBe(true);
  expect(hostedExecution).toEqual([]);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("no cancellation was sent");
  expect(await page.evaluate(() => sessionStorage.getItem("dockvision-local-secret"))).toBeNull();
});

test("local artifact previews use authorized blobs rather than hosted or credential-bearing URLs", async ({ page }) => {
  await page.addInitScript((value) => sessionStorage.setItem("dockvision-local-secret", value), token);
  await page.route("**/api/local-execution/ticket", (route) => route.fulfill({ json: { ticket: "fixture" } }));
  await page.route("http://127.0.0.1:5001/**", async (route) => {
    expect(route.request().headers().authorization).toBe(`Bearer ${token}`);
    if (route.request().url().includes("/files/")) {
      await route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64") });
    } else await route.fulfill({ json: { run: { runId: "run-fixture", ownerUserId: 331, status: "completed", artifacts: { screenshot: { url: "/api/runs/run-fixture/files/screenshot.png", relativePath: "screenshot.png" } } } } });
  });
  await page.goto("/running-test/run-fixture");
  await expect(page.getByAltText("Latest screenshot for run-fixture")).toHaveAttribute("src", /^blob:/);
  await expect(page.getByRole("link", { name: "Open Full Size" })).toHaveAttribute("href", /^blob:/);
  expect(await page.locator("body").innerHTML()).not.toContain(token);
});

test("saved connection authorizes automatically and reports signature rejection without dropping the secret", async ({ page }) => {
  await page.addInitScript((value) => sessionStorage.setItem("dockvision-local-secret", value), token);
  let reject = true;
  await page.route("**/api/local-execution/ticket", (route) => route.fulfill({ json: { ticket: "fresh-fixture" } }));
  await page.route("http://127.0.0.1:5001/**", (route) => {
    expect(route.request().headers()["x-dockvision-ticket"]).toBe("fresh-fixture");
    return route.fulfill(reject
      ? { status: 401, json: { message: "Website authorization expired or rejected. Reconnect from DockVision." } }
      : { json: { success: true, runs: [], windowsVm: { status: "stopped" } } });
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("status")).toContainText("Website authorization expired or rejected");
  expect(await page.evaluate(() => sessionStorage.getItem("dockvision-local-secret"))).toBe(token);
  reject = false;
  await page.getByRole("button", { name: "Connect local Docker" }).click();
  await expect(page.getByRole("status")).toContainText("Connected.");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Connected.");
});

test("website authorization failure never sends the connection secret to localhost", async ({ page }) => {
  let localRequests = 0;
  await page.route("**/api/local-execution/ticket", (route) => route.fulfill({ status: 401, json: { message: "Sign in again." } }));
  await page.route("http://127.0.0.1:5001/**", (route) => { localRequests++; return route.abort(); });
  await page.goto("/dashboard");
  await page.getByLabel("Docker connection secret").fill(token);
  await page.getByRole("button", { name: "Connect local Docker" }).click();
  await expect(page.getByRole("status")).toContainText("Sign in again.");
  expect(localRequests).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem("dockvision-local-secret"))).toBe(token);
});