const { defineConfig, devices } = require("@playwright/test");

module.exports = defineConfig({
  testDir: "./e2e",
  testMatch: "public-website.spec.js",
  outputDir: "./test-results/website",
  workers: 1,
  use: { baseURL: "http://127.0.0.1:5174", ...devices["Desktop Chrome"], headless: true },
  webServer: {
    command: "npm run dev -w client -- --mode website --host 127.0.0.1 --port 5174 --strictPort",
    url: "http://127.0.0.1:5174",
    reuseExistingServer: false,
    timeout: 120000,
  },
});