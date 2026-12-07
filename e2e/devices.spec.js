const { test, expect } = require("@playwright/test");

test("PC pairing token and revocation preserve explicit preview boundary", async ({ page }) => {
  let revoked = false;
  await page.route("**/api/devices**", async (route) => {
    const request = route.request();
    let body;
    if (request.url().endsWith("/pairings")) {
      expect(request.postDataJSON()).toEqual({ deviceName: "Office PC" });
      body = { success: true, pairingToken: "fixture-token", expiresAt: "2030-01-01T00:10:00Z" };
    } else if (request.method() === "DELETE") {
      revoked = true;
      body = { success: true };
    } else {
      body = { success: true, devices: [{ device_id: "fixture-device", device_name: "Office PC", connected: true, revoked_at: revoked ? "2030-01-01" : null }] };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/devices");
  await expect(page.getByRole("link", { name: "remote run workspace" })).toBeVisible();
  await page.getByLabel("PC name", { exact: true }).fill("Office PC");
  await page.getByRole("button", { name: "Create one-time pairing token" }).click();
  await expect(page.getByLabel("One-time token", { exact: true })).toHaveValue("fixture-token");
  await page.getByRole("button", { name: "Hide token" }).click();
  await expect(page.getByLabel("One-time token", { exact: true })).toHaveCount(0);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Revoke Office PC" }).click();
  await expect(page.getByText("— Revoked", { exact: false })).toBeVisible();
});

test("PC page reports unauthorized access without exposing pairing controls as successful", async ({ page }) => {
  await page.route("**/api/devices", (route) => route.fulfill({
    status: 401, contentType: "application/json", body: JSON.stringify({ message: "Authentication is required." }),
  }));
  await page.goto("/devices");
  await expect(page.getByRole("alert")).toContainText("Sign in before managing your PCs.");
  await expect(page.getByLabel("One-time token", { exact: true })).toHaveCount(0);
});