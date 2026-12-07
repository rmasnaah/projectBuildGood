import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: "generated-artifacts/browser",
  reporter: [["list"], ["html", { outputFolder: "generated-artifacts/browser-report", open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:5000",
    browserName: "chromium",
    launchOptions: existsSync("/repl/tools/bin/chromium")
      ? { executablePath: "/repl/tools/bin/chromium" } : {},
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:5000/api/auth/status",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
