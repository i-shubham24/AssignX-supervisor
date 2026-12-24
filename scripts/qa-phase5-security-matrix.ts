/**
 * QA Phase 5: Role Permission Matrix (NFR-024 / AC-31) & Security/Leak Matrix (NFR-023 / AC-02).
 *
 * Verifies every segment boundary, object-level ownership (BOLA) check,
 * anonymity rule, and input/URL sanitization boundary.
 */

import * as db from "../src/demo/db";
import { chatPostBlockReason, CLIENT_LABEL } from "../src/lib/config";
import { parsePortalSegment } from "../src/lib/rest-auth";
import { checkWorkspaceUrl } from "../src/lib/safe-url";
import { cleanText, detectBriefPii } from "../src/lib/input-safety";

console.log("=================================================");
console.log("QA PHASE 5: PERMISSION & SECURITY MATRIX");
console.log("=================================================\n");

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message}`);
  }
}

function expectThrows(fn: () => unknown, label: string, expectedMessage?: string) {
  try {
    fn();
    failed++;
    console.error(`  ✗ FAIL: Expected rejection for ${label}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (expectedMessage && !msg.includes(expectedMessage)) {
      failed++;
      console.error(`  ✗ FAIL: ${label} threw "${msg}" instead of matching "${expectedMessage}"`);
      return;
    }
    passed++;
    console.log(`  ✓ Blocked: ${label}`);
  }
}

console.log("1. Role Permission Matrix (NFR-024 / AC-31):");
assert(parsePortalSegment("ADMIN") === null && parsePortalSegment("FOUNDER") === null, "Admin and Founder roles are refused in Supervisor Portal");
// Supervisors cannot access QQD money or admin operations.
expectThrows(
  () => db.sendQuote("p-1284", { amount: 100_00, currency: "EUR", delivery_duration_hours: 24, note: "" }, "op-kabir"),
  "Supervisor blocked from QQD sendQuote",
  "Your role can't do that.",
);
expectThrows(() => db.executePayout("pd-1", "op-kabir"), "Supervisor blocked from QQD executePayout");
expectThrows(() => db.executeRefund("rf-1", "op-kabir"), "Supervisor blocked from QQD executeRefund");
expectThrows(() => db.decideSupervisorApplication("sa-1", true, "", "op-kabir"), "Supervisor blocked from deciding supervisor applications");
expectThrows(() => db.conductDoerAction("d-1001", { action: "warning", reason: "Unauthorized attempt by supervisor" }, "op-kabir"), "Supervisor blocked from QQD conduct actions");

// Supervisors cannot read or mutate another supervisor's project (BOLA / NFR-013: same error as missing).
expectThrows(() => db.read.project("p-1224", "op-kabir"), "Cross-supervisor read returns indistinguishable missing error", "That project no longer exists.");
expectThrows(() => db.updateProgress("p-1219", 50, "Test update", "op-kabir"), "Cross-supervisor write blocked");

// Support cannot execute payouts, send offers, deliver projects, or post in internal doer chat.
expectThrows(() => db.executePayout("pd-1", "op-devika"), "Support blocked from executePayout");
expectThrows(() => db.executeRefund("rf-1", "op-devika"), "Support blocked from executeRefund");
expectThrows(() => db.deliver("p-1251", "Delivery", "op-devika"), "Support blocked from deliver");
expectThrows(() => db.sendMessage("p-1259", "internal", "Internal ping", "op-devika"), "Support blocked from internal doer chat");
expectThrows(() => db.conductDoerAction("d-1001", { action: "warning", reason: "Support cannot suspend directly" }, "op-devika"), "Support blocked from QQD conduct action");

// QQD cannot decide fault liability (supervisor decides), recommend refunds (Support decides), post in internal chat, or post in client chat after supervisor handover.
expectThrows(() => db.recommendRefund("t-412", { kind: "full", amount: 8500_00, currency: "INR", note: "QQD cannot self-recommend refund." }, "op-meera"), "QQD blocked from Support recommendRefund");
expectThrows(() => db.decideLiability("rf-1", "not_at_fault", "QQD cannot override supervisor liability.", null, "op-meera"), "QQD blocked from supervisor decideLiability");
expectThrows(() => db.sendMessage("p-1259", "internal", "Internal QQD post", "op-meera"), "QQD blocked from internal chat once supervised");
expectThrows(() => db.sendMessage("p-1259", "client", "Post after handover", "op-meera"), "QQD blocked from client chat once supervisor is assigned");

// Support cannot post in client chat without an open ticket (PRD 13.1, 4.3), and server canSend cannot loosen PRD limits.
expectThrows(() => db.sendMessage("p-1259", "client", "Unsolicited support ping", "op-devika"), "Support blocked from client chat with no open ticket");
const openTicketMsg = db.sendMessage("p-1255", "client", "Escalation check on active ticket", "op-devika");
assert(openTicketMsg.sender_role === "support", "Support allowed in client chat on project with open ticket");
assert(
  chatPostBlockReason(
    { id: "p-1259", code: "AX-001259", status: "in_progress", supervisor_id: "op-kabir", chat_can_send: { client: true, internal: true } },
    "client",
    { id: "op-meera", segment: "qqd" },
    [],
  ) !== null,
  "chatPostBlockReason does not allow server chat_can_send to loosen QQD post restriction",
);

// SPN-07: money and audit reads are role checked in the store, not only hidden in the UI.
expectThrows(() => db.read.ledger("op-kabir"), "Supervisor blocked from reading the ledger", "Your role can't do that.");
expectThrows(() => db.read.audit("op-devika"), "Support blocked from reading the audit log", "Your role can't do that.");
expectThrows(() => db.read.disbursements("op-kabir"), "Supervisor blocked from reading disbursements", "Your role can't do that.");
expectThrows(() => db.read.payoutAttention("op-devika"), "Support blocked from reading payout attention", "Your role can't do that.");
expectThrows(() => db.read.refunds("op-devika"), "Support blocked from reading the refund queue", "Your role can't do that.");
expectThrows(() => db.read.verification("op-devika"), "Support blocked from reading verification cases", "Your role can't do that.");
assert(db.read.ledger("op-meera").length > 0, "QQD can read the ledger");
expectThrows(() => db.readLanguageFlags("op-kabir"), "Supervisor blocked from reading language flags", "Your role can't do that.");
expectThrows(() => db.readLanguageFlags("op-devika"), "Support blocked from reading language flags", "Your role can't do that.");
{
  const lf = db.readLanguageFlags("op-meera")[0];
  assert(Boolean(lf), "Seed has at least one language flag for QQD review");
  if (lf) {
    expectThrows(() => db.reviewLanguageFlag(lf.id, "op-kabir"), "Supervisor blocked from reviewing language flags", "Your role can't do that.");
    const reviewed = db.reviewLanguageFlag(lf.id, "op-meera");
    assert(Boolean(reviewed.reviewed_at), "QQD can mark a language flag as reviewed");
  }
}
assert(
  db.read.refunds("op-kabir").every((r) => db.read.projects("op-kabir").some((p) => p.id === r.project.id)),
  "A supervisor only sees refunds on their own projects",
);
assert(
  db.read.tickets("op-kabir").every((t) => t.project_id !== null && db.read.projects("op-kabir").some((p) => p.id === t.project_id)),
  "A supervisor only sees tickets on their own projects",
);

// SPN-02: QQD shares sourcing, QC and delivery, but not doing the work or client progress posts.
{
  const sup = db.read.projects("op-kabir").find((p) => p.status === "in_progress" && p.supervisor_id === "op-kabir");
  assert(Boolean(sup), "Seed has an in-progress project for the supervisor");
  if (sup) {
    expectThrows(() => db.selfAssign(sup.id, "op-meera"), "QQD blocked from self-assigning work", "Only the assigned supervisor can do this.");
    expectThrows(() => db.submitOwnWork(sup.id, "op-meera"), "QQD blocked from submitting own work", "Only the assigned supervisor can do this.");
    expectThrows(() => db.updateProgress(sup.id, 40, "Draft", "op-meera"), "QQD blocked from client progress updates", "Only the assigned supervisor can do this.");
    expectThrows(() => db.postSnapshot(sup.id, "shot.png", "Draft", "op-meera"), "QQD blocked from posting client snapshots", "Only the assigned supervisor can do this.");
    const pd = sup.doers.find((d) => d.status === "accepted");
    if (pd) expectThrows(() => db.setWorkingLink(pd.id, "https://docs.google.com/document/d/x", "op-meera"), "QQD blocked from setting working links", "Only the assigned supervisor can do this.");
  }
}

console.log("\n2. Anonymity, URL & Sanitization Matrix (NFR-023 / AC-02):");
assert(CLIENT_LABEL.coordinator === "Coordinator", 'Client-facing label remains "Coordinator"');
assert(!checkWorkspaceUrl("javascript:alert(1)").ok, "Workspace validator blocks javascript: scheme");
assert(!checkWorkspaceUrl("https://127.0.0.1/workspace").ok, "Workspace validator blocks loopback SSRF IP");
assert(!checkWorkspaceUrl("https://intranet.internal/docs").ok, "Workspace validator blocks .internal hostnames");
assert(cleanText("report\u202efdp.exe\u200b", 100) === "reportfdp.exe", "cleanText strips BiDi override and zero-width markers");
assert(detectBriefPii("Reach out to oliver@agency.co.uk", "Oliver Grant").includes("email address"), "Brief PII scanner flags embedded client contact email");

const pack = db.buildChargebackEvidence("p-1228", "op-meera");
assert(!JSON.stringify(pack).includes("@assignx.internal"), "Chargeback evidence export excludes internal staff email addresses");

// SP-05 & SP-07 checks in demo store
const stalledList = db.read.stalled("op-meera");
assert(stalledList.some((x) => x.stall.queue === "Waiting for disbursement"), "Stalled feed detects overdue disbursement (> 24h)");
assert(db.read.notifications("qqd").some((n) => n.title.includes("SLA") || n.title.includes("Disbursement")), "SLA escalation sweep notifies QQD lead/queue");

// SP-08: live HTTP role matrix against assignX-backend. It runs when PORTAL_API_URL is set
// (base including /api/v1). If the URL is set, every role credential must be set too, or the
// suite fails: a partial run must never pass quietly. Set PORTAL_LIVE_MATRIX_REQUIRED=1 (for
// example in a CI job that has a backend) to fail when the URL itself is missing.
const LIVE_ENV = ["PORTAL_SUPERVISOR_AUTH", "PORTAL_SUPPORT_AUTH", "PORTAL_QQD_AUTH"] as const;

async function runLivePermissionMatrix() {
  const baseUrl = (process.env.PORTAL_API_URL ?? "").replace(/\/+$/, "");
  if (!baseUrl) {
    if (process.env.PORTAL_LIVE_MATRIX_REQUIRED === "1") {
      assert(false, "Live role matrix is required but PORTAL_API_URL is not set");
    } else {
      console.log("  - Live API role matrix NOT RUN: PORTAL_API_URL is not set (demo matrix above still ran)");
    }
    return;
  }
  const missing = LIVE_ENV.filter((k) => !process.env[k]);
  assert(missing.length === 0, `Live role matrix has every role credential (missing: ${missing.join(", ") || "none"})`);
  if (missing.length) return;
  // Paths are the planned ticket routes (PO-001, RF-001, PRT-008, PRT-014).
  const cases: Array<{ label: string; method: "GET" | "POST"; path: string; authEnv: (typeof LIVE_ENV)[number]; expectStatus: number[] }> = [
    { label: "Supervisor blocked from executing a payout (live)", method: "POST", path: "/portal/payouts/00000000-0000-0000-0000-000000000000/execute", authEnv: "PORTAL_SUPERVISOR_AUTH", expectStatus: [403] },
    { label: "Support blocked from executing a refund (live)", method: "POST", path: "/portal/refunds/00000000-0000-0000-0000-000000000000/execute", authEnv: "PORTAL_SUPPORT_AUTH", expectStatus: [403] },
    { label: "Support blocked from the payout queue (live)", method: "GET", path: "/portal/payouts?status=queued", authEnv: "PORTAL_SUPPORT_AUTH", expectStatus: [403] },
    { label: "Supervisor gets not-found for another project's QC (live)", method: "GET", path: "/portal/projects/00000000-0000-0000-0000-000000000000/qc", authEnv: "PORTAL_SUPERVISOR_AUTH", expectStatus: [403, 404] },
    { label: "Supervisor blocked from the verification queue (live)", method: "GET", path: "/portal/verifications?status=submitted", authEnv: "PORTAL_SUPERVISOR_AUTH", expectStatus: [403] },
  ];
  for (const tc of cases) {
    const auth = process.env[tc.authEnv] ?? "";
    const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
    if (auth.startsWith("Bearer ")) headers.Authorization = auth;
    else headers.Cookie = auth;
    const res = await fetch(`${baseUrl}${tc.path}`, { method: tc.method, headers, ...(tc.method === "POST" ? { body: "{}" } : {}) });
    assert(tc.expectStatus.includes(res.status), `${tc.label} returned ${res.status}`);
  }
}

async function main() {
  await runLivePermissionMatrix();

  // SP-14: Support stays blocked from offers, with the exact role error (not any throw).
  const inProg = db.read.projects("op-meera").find((pr) => pr.status === "in_progress");
  assert(Boolean(inProg), "Seed has an in-progress project for the offer check");
  if (inProg) {
    expectThrows(
      () => db.sendOffer(inProg.id, { doer_id: "d-1001", discipline: inProg.category, scope_note: "Attempt", payout_amount_inr: 50_000, required_module_id: null, as_additional_part: false }, "op-devika"),
      "Support blocked from the offer action",
      "Only the assigned supervisor or QQD can do this.",
    );
  }

  console.log(`\n=================================================`);
  console.log(`QA Phase 5 Summary: ${passed} passed, ${failed} failed`);
  console.log(`=================================================\n`);

  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Unhandled error during QA Phase 5:", err);
  process.exit(1);
});
