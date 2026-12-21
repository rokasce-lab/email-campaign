/**
 * The web server Playwright starts: a fresh database in .e2e-data/, the demo
 * seed, a mock AI gateway, then `next dev`. Every run starts from the same
 * state, and no real key in .env.local is ever used: Next only fills a
 * variable from .env.local when it is not already set, so each one is set
 * here, to empty or to a local stand-in: mock-ai.mjs for the model, the
 * placeholder card for images, fake-braze.mjs for Braze.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { startMockAi } from "./mock-ai.mjs";

const root = path.resolve(import.meta.dirname, "..");
const port = Number(process.env.E2E_PORT ?? 3917);
const mockPort = port + 1;
const dataDir = path.join(root, ".e2e-data");

const env = {
  ...process.env,
  NODE_ENV: "development",
  DATA_DIR: dataDir,
  DATABASE_PATH: path.join(dataDir, "app.db"),

  AI_ENABLED: "ai-enabled",
  AI_PROVIDER: "nexos",
  NEXOS_API_KEY: "[REDACTED]",
  ANTHROPIC_API_KEY: "",
  OPENAI_API_KEY: "",
  AI_BASE_URL: `http://127.0.0.1:${mockPort}`,
  AI_AUTH_STYLE: "[REDACTED]",
  AI_MODEL: "e2e-mock",
  AI_OUTPUT_MODE: "",
  AI_IMAGE_PROVIDER: "placeholder",
  AI_IMAGE_BASE_URL: "",
  AI_IMAGE_MODEL: "",

  // A made-up workspace that e2e/fake-braze.mjs answers inside the server process.
  BRAZE_API_KEY: "[REDACTED]",
  BRAZE_REST_ENDPOINT: "https://rest.e2e.braze.com",
  BRAZE_WORKSPACE_NAME: "E2E fake Braze",
  BRAZE_DASHBOARD_URL: "https://dashboard-e2e.braze.com",
  BRAZE_PROD_API_KEY: "",
  BRAZE_PROD_REST_ENDPOINT: "",
  BRAZE_PROD_WORKSPACE_NAME: "",
  BRAZE_PROD_DASHBOARD_URL: "",
  BRAZE_DASHBOARD_WORKSPACE_ID: "",
  BRAZE_PROD_DASHBOARD_WORKSPACE_ID: "",
  BRAZE_CANVAS_DUPLICATE: "",
  BRAZE_APP_COPY: "",
  BRAZE_RESULTS: "",
  // The inbox test sends to the same made-up workspace, with a key of its own.
  BRAZE_TEST_SEND: process.env.E2E_TEST_SEND_OFF ? "" : "send-enabled",
  BRAZE_TEST_SEND_API_KEY: "[REDACTED]",
  BRAZE_TEST_SEND_REST_ENDPOINT: "https://rest.e2e.braze.com",
  BRAZE_TEST_SEND_WORKSPACE_NAME: "E2E fake Braze",
  BRAZE_TEST_SEND_APP_ID: "e2e-app",
  BRAZE_TEST_SEND_FROM: "E2E <e2e@example.com>",
  BRAZE_TEST_SEND_REPLY_TO: "e2e@example.com",

  CONFLUENCE_BASE_URL: "",
  CONFLUENCE_ROOT_PAGE: "",
  CONFLUENCE_EMAIL: "",
  CONFLUENCE_API_TOKEN: "",
  KNOWLEDGE_SYNC_INTERVAL_SECONDS: "",
  JIRA_SITE_URL: "",
  JIRA_PROJECT: "",
  JIRA_EMAIL: "",
  JIRA_API_TOKEN: "",
  JIRA_CLOUD_ID: "",
  SLACK_BOT_TOKEN: "",
  REPORTING_DASHBOARD_URL: "",

  DEMO_FILL_MODES: "",
  DEMO_KNOWLEDGE_HUB: "",
  BACKUP_ENABLED: "backup-disabled",
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.ADMIN_EMAIL;
delete env.ADMIN_PASSWORD;

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

for (const script of ["db:migrate", "seed:admin", "seed:demo"]) {
  const run = spawnSync("npm", ["run", "--silent", script], { cwd: root, env, stdio: "inherit" });
  if (run.status !== 0) {
    console.error(`[e2e] npm run ${script} failed`);
    process.exit(1);
  }
}

await startMockAi(mockPort);
console.log(`[e2e] mock AI gateway on :${mockPort}`);

// Turbopack, because webpack's dev server holds Aurora's whole icon set for every page and runs an 8 GB machine out of memory.
const next = spawn("npx", ["next", "dev", "--turbopack", "-p", String(port), "-H", "127.0.0.1"], {
  cwd: root,
  env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import ${path.join(root, "e2e/fake-braze.mjs")}`.trim() },
  stdio: "inherit",
});
next.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => next.kill(signal));
