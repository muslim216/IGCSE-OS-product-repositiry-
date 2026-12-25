import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Whole-app journeys: a real browser, the built frontend, the real API and
 * worker, and a real database. Only the AI provider is a stand-in
 * (backend/tests/fake_ai_server.py).
 *
 * CI gives E2E_DATABASE_URL an empty Postgres. Without it, a run gets its own
 * SQLite file, which is enough to work on a journey but not to trust it. It is
 * not DATABASE_URL on purpose: a shell pointing at a real database must not have
 * test accounts written into it.
 */
const API = 8123;
const AI = 8124;
const WEB = 5199;

const backend = resolve(import.meta.dirname, "../backend");
const venvPython = join(backend, ".venv/bin/python");
const python = existsSync(venvPython) ? `"${venvPython}"` : "python";
// The API runs from here, not from backend/, so it never reads a developer's
// backend/.env: real provider or messaging keys must not reach a test run.
const scratch = resolve(import.meta.dirname, "e2e-results/server");

export default defineConfig({
  testDir: "./e2e",
  // Not *.spec.ts: vitest would collect that name too.
  testMatch: "*.journey.ts",
  // The journeys share one API and its one worker, as the beta does.
  workers: 1,
  // A journey that only passes on the second try is a broken journey.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  // Under the CI job's own limit, so a hang still leaves its traces behind.
  globalTimeout: 10 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [["list"], ["json", { outputFile: "e2e-results/results.json" }]],
  outputDir: "e2e-results/traces",
  use: {
    baseURL: `http://localhost:${WEB}`,
    trace: "retain-on-failure",
    launchOptions: { executablePath: process.env.E2E_BROWSER || undefined },
  },
  projects: [
    { name: "laptop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: `${python} -m tests.fake_ai_server ${AI}`,
      cwd: backend,
      url: `http://127.0.0.1:${AI}`,
    },
    {
      command: [
        `rm -rf "${scratch}" && mkdir -p "${scratch}"`,
        `${python} -m alembic upgrade head`,
        `cd "${scratch}"`,
        `${python} -m uvicorn app.main:app --app-dir "${backend}" --port ${API}`,
      ].join(" && "),
      cwd: backend,
      url: `http://127.0.0.1:${API}/api/v1/health`,
      timeout: 120_000,
      env: {
        DATABASE_URL: process.env.E2E_DATABASE_URL ?? `sqlite+aiosqlite:///${scratch}/e2e.db`,
        UPLOAD_DIR: join(scratch, "uploads"),
        JWT_SECRET: "e2e-only-secret-not-used-to-sign-anything-real",
        REFRESH_COOKIE_SECURE: "false",
        ANTHROPIC_API_KEY: "sk-ant-not-a-real-key",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${AI}`,
        // MARKING_AUTO_FINALIZE is left out on purpose. The journeys must run
        // on the app's own default, which is what the live app runs on.
      },
    },
    {
      command: `npm run build && npm run preview -- --port ${WEB} --strictPort`,
      url: `http://localhost:${WEB}`,
      timeout: 180_000,
      env: { API_URL: `http://127.0.0.1:${API}` },
    },
  ],
});
