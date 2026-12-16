#!/usr/bin/env node
/**
 * Builds the Supervisor Portal in REST mode into a scratch folder and fails if any
 * demo store, seed data, or localhost fallback made it into the production bundle.
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const OUT = join(process.cwd(), ".rest-check");
const MARKERS = [
  "DEMO_IDENTITY",
  "rfnd_demo_",
  "pout_demo_FAIL1",
  "http://localhost:3000",
];

rmSync(OUT, { recursive: true, force: true });
execSync(`npx vite build --mode rest --outDir "${OUT}" --emptyOutDir --logLevel error`, {
  stdio: "inherit",
  env: {
    ...process.env,
    VITE_BACKEND_MODE: "rest",
    VITE_API_BASE_URL: "https://api.example.test/api/v1",
    VITE_APP_ENV: "production",
  },
});

const findings = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full);
      continue;
    }
    if (!/\.(js|html)$/.test(entry)) continue;
    const text = readFileSync(full, "utf8");
    for (const marker of MARKERS) {
      if (text.includes(marker)) {
        findings.push(`${full.replace(OUT, "dist")} contains "${marker}"`);
      }
    }
  }
}

if (existsSync(OUT)) {
  walk(OUT);
  rmSync(OUT, { recursive: true, force: true });
}

if (findings.length) {
  console.error("rest-build-check failed:");
  for (const f of findings) console.error("  " + f);
  process.exit(1);
}

console.log("rest-build-check: clean (no demo store, seed data or localhost fallback in the REST build)");
