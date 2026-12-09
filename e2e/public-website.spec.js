const { test, expect } = require("@playwright/test");

test("public website explains local use without account, pairing or execution requests", async ({ page }) => {
  const apiRequests = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url()); });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "DockVision", exact: true })).toBeVisible();
  await expect(page.getByText("It does not run tests, pair computers, or upload your test files.", { exact: false })).toBeVisible();
  await page.getByRole("link", { name: "Downloads", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Download DockVision" })).toBeVisible();
  await expect(page.getByText("A public Windows installer is not available yet.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: /sign in|register|dashboard|pair/i })).toHaveCount(0);
  await expect(page.locator('input[type="file"], a[download]')).toHaveCount(0);
  expect(apiRequests).toEqual([]);
});