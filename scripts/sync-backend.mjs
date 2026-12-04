#!/usr/bin/env node
/**
 * Copy the portal middleware (migrations 0171+ and the Edge Functions it owns) into the
 * backend repo (assign-x), where Supabase deploys from.
 *
 *   node scripts/sync-backend.mjs ../path/to/assign-x            # dry run: shows what would change
 *   node scripts/sync-backend.mjs ../path/to/assign-x --write    # copy new and unchanged files
 *   node scripts/sync-backend.mjs ../path/to/assign-x --write --force   # also overwrite files that differ
 *
 * It never deletes anything in the target and never copies .env or secrets. Run it from a
 * clean branch in the backend repo and review the diff there before committing.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const [, , targetArg, ...flags] = process.argv;
if (!targetArg) {
  console.error("Usage: node scripts/sync-backend.mjs <path-to-assign-x-repo> [--write] [--force]");
  process.exit(1);
}
const write = flags.includes("--write");
const force = flags.includes("--force");

const source = resolve("supabase");
const target = resolve(targetArg, "supabase");
if (!existsSync(join(target, "migrations"))) {
  console.error(`No supabase/migrations folder in ${resolve(targetArg)}. Is that the assign-x repo?`);
  process.exit(1);
}

/** Portal-owned functions. Shared helpers go to a namespaced folder so they can't clash. */
const FUNCTIONS = ["portal-api", "cron-middleware", "screen-message", "check-payout-account", "send-payout-code", "client-checkout", "client-files", "portal-notify", "razorpay-refund-webhook"];

function* files(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* files(full);
    else if (!/^\.env/.test(entry)) yield full;
  }
}

const plan = [];
for (const f of readdirSync(join(source, "migrations"))) {
  if (/^0(1[7-9]\d|[2-9]\d\d)_.*\.sql$/.test(f)) plan.push([join(source, "migrations", f), join(target, "migrations", f)]);
}
for (const fn of FUNCTIONS) {
  const dir = join(source, "functions", fn);
  if (!existsSync(dir)) continue;
  for (const f of files(dir)) plan.push([f, join(target, "functions", relative(join(source, "functions"), f))]);
}
for (const f of files(join(source, "functions", "_shared"))) {
  plan.push([f, join(target, "functions", "_shared", "portal", relative(join(source, "functions", "_shared"), f))]);
}

// Clash check: an existing migration number in the target with a different name.
const targetMigrations = readdirSync(join(target, "migrations"));
let blocked = false;
for (const [src] of plan.filter(([s]) => s.includes(join("supabase", "migrations")))) {
  const name = src.split(/[\\/]/).pop();
  const num = name.slice(0, 4);
  const clash = targetMigrations.find((t) => t.startsWith(num + "_") && t !== name);
  if (clash) {
    console.error(`Migration number ${num} is already used in the target by ${clash}. Renumber before syncing.`);
    blocked = true;
  }
}
if (blocked) process.exit(1);

let created = 0, same = 0, differs = 0, written = 0;
for (const [src, dst] of plan) {
  let content = readFileSync(src, "utf8");
  // Functions copied to _shared/portal must import shared helpers from there.
  if (dst.includes(join("functions", "")) && !dst.includes(join("_shared", "portal"))) {
    content = content.replaceAll('from "../_shared/', 'from "../_shared/portal/');
  }
  const exists = existsSync(dst);
  const current = exists ? readFileSync(dst, "utf8") : null;
  const rel = relative(resolve(targetArg), dst);
  if (current === content) {
    same++;
    continue;
  }
  if (exists && !force) {
    differs++;
    console.log(`DIFFERS  ${rel}  (use --force to overwrite)`);
    continue;
  }
  if (!exists) created++;
  console.log(`${exists ? "OVERWRITE" : "NEW     "} ${rel}`);
  if (write) {
    mkdirSync(dirname(dst), { recursive: true });
    writeFileSync(dst, content);
    written++;
  }
}

console.log(`\n${plan.length} files: ${created} new, ${same} unchanged, ${differs} differ.${write ? ` Wrote ${written}.` : " Dry run: nothing written. Add --write to copy."}`);
