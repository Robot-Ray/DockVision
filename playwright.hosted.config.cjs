const { defineConfig, devices } = require("@playwright/test");
module.exports = defineConfig({
  testDir: "./e2e",
  testMatch: "hosted-docker.spec.js",
  outputDir: "./test-results/hosted",
  workers: 1,
  use: { baseURL: "http://localhost:5175", ...devices["Desktop Chrome"], trace: "retain-on-failure" },
  webServer: {
    command: "npm run dev -w client -- --mode hosted --host 127.0.0.1 --port 5175 --strictPort",
    url: "http://127.0.0.1:5175", reuseExistingServer: false,
  },
});