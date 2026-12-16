/**
 * Build-time gated dynamic loader for the in-memory demo store and seed data.
 * In `rest` builds `__PORTAL_DEMO__` is `false`, so Rollup tree-shakes `@/demo/*`
 * completely out of the production bundle.
 */

export async function loadDemoDb(): Promise<typeof import("./db")> {
  if (!__PORTAL_DEMO__) {
    throw new Error("Demo store is unavailable in REST builds.");
  }
  return import("./db");
}

export async function loadDemoSeed(): Promise<typeof import("./seed")> {
  if (!__PORTAL_DEMO__) {
    throw new Error("Demo seed is unavailable in REST builds.");
  }
  return import("./seed");
}
