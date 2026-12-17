import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3917);

export default defineConfig({
  testDir: "e2e",
  // One server and one database: tests run one at a time so no test sees another's half-made state.
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: ".e2e-report" }]],
  outputDir: ".e2e-results",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    acceptDownloads: true,
  },
  webServer: {
    command: "node e2e/serve.mjs",
    url: `http://127.0.0.1:${port}/api/health`,
    env: { E2E_PORT: String(port) },
    // E2E_REUSE=1 runs against a server already started with `node e2e/serve.mjs`, for writing tests.
    reuseExistingServer: Boolean(process.env.E2E_REUSE),
    timeout: 240_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
