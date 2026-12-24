/**
 * QA Phase 7: live contract. Every portal call is run in live ("rest") mode against a fetch
 * stub, and the request is checked against the exact shape in assignX-backend
 * documentation/backend-audit/backend-tickets.md (camelCase, ValidationPipe whitelist, so an
 * extra field is a 400). Mocked responses are the ticket's documented response JSON; each
 * one names its source. Calls with no ticket must fail as "not connected yet" without any
 * network request.
 *
 * The test runner has no `__PORTAL_DEMO__`, so `env.backendMode` is "rest" and the API base
 * is empty: paths come out as `/api/...`.
 */
import * as api from "../src/api/portal";
import { UNPLANNED } from "../src/api/contract";
import { mapRestHeldItem } from "../src/api/rest-adapter";
import { HELD_REASON_LABEL, categoryMeta, configureCategories, qcChecklistFor, CATEGORIES } from "../src/lib/config";
import { isNotConnected } from "../src/lib/user-error";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { messagePagesOptions } from "../src/api/hooks";
import { flattenMessagePages, type MessagePages } from "../src/api/message-pages";
import { applyChatEvent, attachSocketListeners } from "../src/lib/realtime";
import * as demoDb from "../src/demo/db";
import { messages as seedMessages } from "../src/demo/seed";

type Seen = { method: string; path: string; body: unknown; headers: Record<string, string> };
const seen: Seen[] = [];
let routes: Array<{ match: (s: Seen) => boolean; status?: number; json: unknown }> = [];

(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = init?.body;
  let body: unknown = raw;
  if (typeof raw === "string") body = JSON.parse(raw);
  else if (raw instanceof FormData) body = Object.fromEntries([...raw.entries()].map(([k, v]) => [k, typeof v === "string" ? v : `file:${(v as File).name}`]));
  const s: Seen = { method: (init?.method ?? "GET").toUpperCase(), path: String(input), body, headers: Object.fromEntries(new Headers(init?.headers).entries()) };
  seen.push(s);
  const hit = routes.find((r) => r.match(s));
  return new Response(JSON.stringify(hit ? hit.json : {}), { status: hit?.status ?? 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const reply = (method: string, path: string, json: unknown) => ({ match: (s: Seen) => s.method === method && s.path === path, json });

/** Runs one call and checks the single request it sends. */
async function expectRequest(label: string, run: () => Promise<unknown>, want: { method: string; path: string; body?: unknown; idempotent?: boolean }, response?: unknown) {
  seen.length = 0;
  routes = response === undefined ? [] : [reply(want.method, want.path, response)];
  let result: unknown;
  try {
    result = await run();
  } catch (err) {
    assert(false, `${label}: threw ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
  const req = seen.find((s) => s.method === want.method && s.path === want.path);
  assert(Boolean(req), `${label}: ${want.method} ${want.path}${req ? "" : ` (sent ${seen.map((s) => `${s.method} ${s.path}`).join(", ") || "nothing"})`}`);
  if (req && "body" in want) assert(eq(req.body, want.body), `${label}: body ${JSON.stringify(want.body)}${eq(req.body, want.body) ? "" : ` (sent ${JSON.stringify(req.body)})`}`);
  if (req && want.idempotent) assert(Boolean(req.headers["idempotency-key"]), `${label}: sends an Idempotency-Key`);
  return result;
}

const file = (name: string) => new File(["x"], name, { type: "application/pdf" });

async function main() {
  console.log("=================================================");
  console.log("QA PHASE 7: LIVE CONTRACT (backend-tickets.md)");
  console.log("=================================================\n");

  console.log("1. Held queue with the real backend item shape (SP-17, SPN-04):");
  {
    // Source: chat.service.ts listHeld (project select { id, projectCode, title, category }, no
    // status) and the message serializer, which lowercases heldReason.
    const msg = (id: string, heldReason: string) => ({
      id,
      projectId: "11111111-1111-1111-1111-111111111111",
      channel: "client",
      kind: "message",
      sender: { role: "client", label: "Client" },
      body: "call me",
      status: "held",
      heldReason,
      createdAt: "2026-12-17T10:00:00.000Z",
      moderation: { heldReason, screeningNote: null, moderatedAt: null, moderatedBy: null },
    });
    const held = {
      total: 3,
      items: [
        { project: { id: "11111111-1111-1111-1111-111111111111", projectCode: "AX-001300", title: "Logo refresh", category: "GRAPHIC_DESIGN" }, waitingMinutes: 4, message: msg("m-1", "contact_details") },
        { project: { id: "11111111-1111-1111-1111-111111111111", projectCode: "AX-001300", title: "Logo refresh", category: "GRAPHIC_DESIGN" }, waitingMinutes: 2, message: msg("m-2", "screening_unavailable") },
        { project: null, waitingMinutes: 1, message: msg("m-3", "identity_reveal") },
      ],
    };
    seen.length = 0;
    routes = [reply("GET", "/api/portal/messages/held?limit=100", held), { match: (s) => s.path.startsWith("/api/projects/"), json: { messages: [] } }];
    const items = await api.fetchHeld();
    assert(items.length === 2, "Rows without status load; a broken row is skipped, not the whole queue");
    assert(items.every((i) => i.project.status === null || i.project.status === undefined), "Missing project status maps to unknown, not an error");
    assert(items[1]?.message.held_reason === "screening_unavailable", "screening_unavailable is kept as its own reason");
    assert(HELD_REASON_LABEL.screening_unavailable === "Screening unavailable", "screening_unavailable has a plain label");
    assert(mapRestHeldItem({ project: { id: "p", projectCode: "AX-1", title: "T", category: "OTHER", status: "NOT_A_STATUS" }, message: msg("m-4", "contact_details") } as never)?.project.status === null, "Unknown status value maps to unknown");
  }

  console.log("\n2. Queues and people (PRT-001, PRT-002, PRT-003):");
  {
    // Source: backend-tickets.md PRT-001 response `{ items, total }`.
    const row = { projectId: "p-q1", code: "AX-001301", title: "Pitch deck", category: "academic_technical_writing", urgency: "URGENT", status: "AWAITING_QUOTE", enteredQueueAt: "2026-12-17T09:00:00.000Z", slaDueAt: "2026-12-17T09:30:00.000Z", slaState: "warning", flagCount: 0, deadlineUtc: null, assignee: null };
    seen.length = 0;
    routes = [
      reply("GET", "/api/portal/queues/quote?page=1&pageSize=50", { items: [row], total: 1 }),
      reply("GET", "/api/portal/queues/assignment?page=1&pageSize=50", { items: [{ ...row, projectId: "p-q2", code: "AX-001302", status: "IN_PROGRESS", category: "WEBSITE_DEVELOPMENT" }], total: 1 }),
    ];
    const projects = await api.fetchProjects("op", "qqd");
    const queueReads = () => seen.filter((s) => s.path.startsWith("/api/portal/queues/"));
    assert(queueReads().length === 2 && seen.every((s) => s.method === "GET"), "QQD reads the quote and assignment queues");
    assert(seen.some((s) => s.method === "GET" && s.path === "/api/chat/inbox"), "QQD also reads GET /chat/inbox for unread counts (CH-004)");
    assert(projects.length === 2, "Queue rows merge into one project list");
    const q1 = projects.find((p) => p.id === "p-q1");
    assert(q1?.status === "awaiting_quote" && q1.urgency === "urgent", "Queue row status and urgency map from backend enums");
    assert(q1?.out_of_scope === true && q1.category_raw === "academic_technical_writing", "Out-of-scope category is kept from the queue row (SPN-08)");
    assert(projects.find((p) => p.id === "p-q2")?.category === "it", "Backend WorkCategory maps to the portal category");

    seen.length = 0;
    routes = [reply("GET", "/api/portal/queues/active?page=1&pageSize=50", { items: [{ ...row, status: "IN_PROGRESS" }], total: 1 })];
    const sup = await api.fetchProjects("op", "supervisor");
    assert(queueReads().map((s) => s.path).join() === ["active", "sourcing", "qc"].map((q) => `/api/portal/queues/${q}?page=1&pageSize=50`).join(), "Supervisor reads active, sourcing and qc queues");
    assert(sup.length === 1, "A failing or empty queue does not hide the others");

    // Source: PRT-002 `[ { id, name, categories, activeProjects, nearCapacity, averageRating, verified } ]`.
    const ops = (await expectRequest("fetchOperators", () => api.fetchOperators(), { method: "GET", path: "/api/portal/supervisors" }, [{ id: "s-1", name: "Kabir", categories: ["design"], activeProjects: 3, nearCapacity: false, averageRating: 4.6, verified: true }])) as Awaited<ReturnType<typeof api.fetchOperators>>;
    assert(ops?.[0]?.full_name === "Kabir" && ops[0].active_project_count === 3, "Supervisor rows map");
    await expectRequest("assignSupervisor", () => api.assignSupervisor("p-1", "s-1", "op"), { method: "POST", path: "/api/portal/projects/p-1/assign-supervisor", body: { supervisorId: "s-1", note: "" } });
    await expectRequest("reassignSupervisor", () => api.reassignSupervisor("p-1", "s-2", "Out sick", "op"), { method: "PUT", path: "/api/portal/projects/p-1/assign-supervisor", body: { supervisorId: "s-2", reason: "Out sick" } });

    // Source: PRT-003 row `{ doerId, doerCode, disciplines, subCategories, level, averageRating, projectsCompleted, currentLoad, availability, verificationStatus, previouslyWorkedWith, levelCutPct }`.
    const doerRow = { doerId: "d-1", doerCode: "DX-0001", disciplines: ["design"], subCategories: ["logo"], level: 2, averageRating: 4.8, projectsCompleted: 12, currentLoad: 1, availability: "available", verificationStatus: "verified", previouslyWorkedWith: true, levelCutPct: 30 };
    const doers = (await expectRequest("fetchDoers", () => api.fetchDoers(), { method: "GET", path: "/api/portal/doers?availability=any&page=1&pageSize=50" }, { items: [doerRow], total: 1 })) as Awaited<ReturnType<typeof api.fetchDoers>>;
    assert(doers?.[0]?.level === 2 && doers[0].worked_with_me && doers[0].fields[0] === "design", "Doer rows map");
    await expectRequest("fetchDoer", () => api.fetchDoer("d-1"), { method: "GET", path: "/api/portal/doers/d-1" }, doerRow);
    await expectRequest("conductDoerAction promoted", () => api.conductDoerAction("d-1", { action: "promoted", level: 3, reason: "Consistent quality" }, "op"), { method: "POST", path: "/api/portal/doers/d-1/level", body: { level: 3, reason: "Consistent quality" } });
  }

  console.log("\n3. Quotes (QT-001, QT-002):");
  {
    await expectRequest(
      "sendQuote",
      () => api.sendQuote("p-1", { amount: 12_000_00, currency: "INR", delivery_duration_hours: 72, note: "Source files included." }, "op", undefined, 2),
      { method: "POST", path: "/api/portal/projects/p-1/quote", body: { amountMinor: 12_000_00, deliveryDurationHours: 72, note: "Source files included.", expectedDoerCostInrMinor: 3_960_00, expectedVersion: 2 }, idempotent: true },
    );
    await expectRequest("declineProject", () => api.declineProject("p-1", "Academic coursework.", "op"), { method: "POST", path: "/api/portal/projects/p-1/cancel", body: { reason: "out_of_scope", clientMessage: "Academic coursework." } });
    // Source: QT-002 `{ category, currency, rows: [ { scopeBand, lowMinor, typicalMinor, highMinor } ], updatedAt }`.
    seen.length = 0;
    routes = [{ match: (s) => s.path.startsWith("/api/portal/rate-reference?category=design&"), json: { category: "design", currency: "INR", rows: [{ scopeBand: "Logo", lowMinor: 5_000_00, typicalMinor: 8_000_00, highMinor: 15_000_00 }], updatedAt: "2026-12-01T00:00:00.000Z" } }];
    const bands = await api.fetchRateBands();
    assert(seen.length === Object.keys(CATEGORIES).length && seen.every((s) => /^\/api\/portal\/rate-reference\?category=[a-z-]+&currency=INR$/.test(s.path)), "Rate reference is read per category in INR");
    assert(bands.some((b) => b.category === "design" && b.typical === 8_000_00), "Rate rows map");
  }

  console.log("\n4. Sourcing and work (PRT-004 to PRT-007):");
  {
    await expectRequest(
      "sendOffer",
      () => api.sendOffer("p-1", { doer_id: "d-1", discipline: "design", payout_amount_inr: 4_000_00, scope_note: "Logo only", required_module_id: "tm-1", as_additional_part: false }, "op"),
      { method: "POST", path: "/api/portal/projects/p-1/offer-doer", body: { doerId: "d-1", discipline: "Design", payoutAmountInrMinor: 4_000_00, scopeNote: "Logo only", partName: "Design", requiredTrainingModuleIds: ["tm-1"] } },
    );
    await expectRequest("withdrawOffer", () => api.withdrawOffer("o-1", "op", "Scope changed"), { method: "POST", path: "/api/portal/offers/o-1/withdraw", body: { reason: "Scope changed" } });
    await expectRequest("openToPool", () => api.openToPool("p-1", "op", { payout_amount_inr: 3_000_00, discipline: "writing", scope_note: "Blog post" }), { method: "POST", path: "/api/portal/projects/p-1/open-pool", body: { payoutAmountInrMinor: 3_000_00, discipline: "Writing", scopeNote: "Blog post" } });
    await expectRequest("selfAssign", () => api.selfAssign("p-1", "op", "No doer accepted"), { method: "POST", path: "/api/portal/projects/p-1/self-assign", body: { reason: "No doer accepted" } });
    await expectRequest("updateDoerBrief", () => api.updateDoerBrief("p-1", { doer_brief: "Make a logo", attachment_visibility: { "f-1": true, "f-2": false } }, "op"), {
      method: "PUT",
      path: "/api/portal/projects/p-1/doer-brief",
      body: { brief: "Make a logo", answers: [], attachments: [{ sourceFileId: "f-1", include: true, redactedFileId: null }, { sourceFileId: "f-2", include: false, redactedFileId: null }] },
    });
    // Source: PRT-006 `[ { id, handle, status } ]`.
    const logins = (await expectRequest("fetchWorkspaceLogins", () => api.fetchWorkspaceLogins(), { method: "GET", path: "/api/portal/workspace-identities" }, [{ id: "wi-1", handle: "expert-01@workspace.assignx.in", status: "in_use" }, { id: "wi-2", handle: "expert-02@workspace.assignx.in", status: "free" }])) as Awaited<ReturnType<typeof api.fetchWorkspaceLogins>>;
    assert(logins?.length === 2 && logins[0]?.in_use !== null && logins[1]?.in_use === null, "Workspace identities map");
    await expectRequest("setWorkingLink", () => api.setWorkingLink("pd-1", "https://docs.google.com/document/d/abc", "op", { projectId: "p-1", workspaceIdentityId: "wi-1" }), {
      method: "POST",
      path: "/api/portal/projects/p-1/working-link",
      body: { projectDoerId: "pd-1", url: "https://docs.google.com/document/d/abc", workspaceIdentityId: "wi-1", shared: false },
    });
    await expectRequest("updateProgress", () => api.updateProgress("p-1", 60, "First draft", "op"), { method: "POST", path: "/api/portal/projects/p-1/progress", body: { percent: 60, label: "First draft" } });
    await expectRequest("postSnapshot", () => api.postSnapshot("p-1", file("shot.png"), "Header done", "op"), { method: "POST", path: "/api/portal/projects/p-1/snapshots", body: { file: "file:shot.png", note: "Header done" } });
  }

  console.log("\n5. Quality check and delivery (PRT-008, PRT-009, PRT-010 to PRT-012):");
  {
    // Source: PRT-008 GET `{ items: [ { key, label, checked, requiresAttachment? } ], notes, completedAt }`.
    const tpl = (await expectRequest("fetchQcTemplate", () => api.fetchQcTemplate("p-1"), { method: "GET", path: "/api/portal/projects/p-1/qc" }, { items: [{ key: "brand", label: "Matches brand", checked: true }, { key: "files", label: "Source files", checked: false, requiresAttachment: "deliverable" }], notes: "", completedAt: null })) as Awaited<ReturnType<typeof api.fetchQcTemplate>>;
    assert(tpl?.items.length === 2 && tpl.checks.brand === true && tpl.items[1]?.requires_attachment === "deliverable", "QC template maps");
    await expectRequest("saveQc", () => api.saveQc("p-1", { checks: { brand: true, files: false }, custom_checks: [], notes: "ok" }, "op"), { method: "PUT", path: "/api/portal/projects/p-1/qc", body: { items: [{ key: "brand", checked: true }, { key: "files", checked: false }], notes: "ok" } });
    await expectRequest("addDeliverable report", () => api.addDeliverable("p-1", file("report.pdf"), "quality_report", "op"), { method: "POST", path: "/api/portal/projects/p-1/quality-reports", body: { file: "file:report.pdf" } });
    await expectRequest("addDeliverable", () => api.addDeliverable("p-1", file("final.zip"), "deliverable", "op"), { method: "POST", path: "/api/portal/projects/p-1/deliverables", body: { file: "file:final.zip" } });
    await expectRequest("removeAttachment", () => api.removeAttachment("p-1", "f-9", "op"), { method: "DELETE", path: "/api/portal/projects/p-1/deliverables/f-9" });
    await expectRequest("deliver", () => api.deliver("p-1", "Here it is", "op"), { method: "POST", path: "/api/portal/projects/p-1/deliver", body: { note: "Here it is" } });
    await expectRequest("sendBack", () => api.sendBack("p-1", "Fix the colours", "op", "pd-1"), { method: "POST", path: "/api/portal/projects/p-1/bounce", body: { projectDoerId: "pd-1", reason: "Fix the colours" } });
    await expectRequest("releasePayout", () => api.releasePayout("p-1", "op", "No reply in 14 days"), { method: "POST", path: "/api/portal/projects/p-1/release-payout", body: { reason: "No reply in 14 days" } });
    await expectRequest("rateDoer", () => api.rateDoer("p-1", { project_doer_id: "pd-1", quality: 5, timeliness: 4, communication: 5, notes: "Great" }, "op"), { method: "POST", path: "/api/portal/projects/p-1/doer-ratings", body: { projectDoerId: "pd-1", quality: 5, timeliness: 4, communication: 5, comment: "Great" } });
    await expectRequest("respondToFlag", () => api.respondToFlag("p-1", "fl-2", "Here is the plan", "op", 2), { method: "POST", path: "/api/portal/projects/p-1/flags/2/respond", body: { message: "Here is the plan", isPlan: true } });
    await expectRequest("replaceDoer", () => api.replaceDoer("pd-1", "Missed two deadlines", "op", "p-1"), { method: "POST", path: "/api/portal/projects/p-1/doers/pd-1/remove", body: { reason: "Missed two deadlines", liabilityNote: "Missed two deadlines" } });
  }

  console.log("\n6. Verification, staff and training (PRT-014 to PRT-016):");
  {
    // Source: PRT-014 row `{ doerId, doerCode, fullName, submittedAt, documents: [ { id, type, status } ], payoutMethod: { type, nameMatch } }`.
    const cases = (await expectRequest("fetchVerification", () => api.fetchVerification("op"), { method: "GET", path: "/api/portal/verifications?status=submitted" }, { items: [{ doerId: "d-7", doerCode: "DX-0007", fullName: "Asha R", submittedAt: "2026-12-16T10:00:00.000Z", documents: [{ id: "doc-1", type: "PAN", status: "submitted" }], payoutMethod: { type: "UPI", nameMatch: true } }] })) as Awaited<ReturnType<typeof api.fetchVerification>>;
    assert(cases?.[0]?.id === "d-7" && cases[0].payout_method === "upi" && cases[0].documents[0]?.kind === "pan", "Verification rows map");
    await expectRequest("assignOnboarding", () => api.assignOnboarding("d-7", "s-1", "op"), { method: "POST", path: "/api/portal/verifications/d-7/document-check", body: { decision: "ok", reason: null, assignSupervisorId: "s-1" } });
    await expectRequest("decideVerification doc reject", () => api.decideVerification("d-7", false, "Blurry PAN", "op", "document_check"), { method: "POST", path: "/api/portal/verifications/d-7/document-check", body: { decision: "reject", reason: "Blurry PAN", assignSupervisorId: null } });
    await expectRequest("decideVerification identity", () => api.decideVerification("d-7", true, "Call done", "op", "supervisor_call"), { method: "POST", path: "/api/portal/verifications/d-7/confirm-identity", body: { decision: "verified", notes: "Call done", reason: null } });
    await expectRequest("appointOperator", () => api.appointOperator({ full_name: "Neha", email: "neha@assignx.in", segment: "supervisor", categories: ["design", "it"], reason: "Coverage" }, "op"), {
      method: "POST",
      path: "/api/portal/staff",
      body: { email: "neha@assignx.in", fullName: "Neha", segment: "SUPERVISOR", categories: ["design", "it-software"] },
    });
    await expectRequest("decideSupervisorApplication", () => api.decideSupervisorApplication("u-1", true, "Interview passed", "op"), { method: "POST", path: "/api/portal/staff/u-1/verify", body: { notes: "Interview passed" } });
    // Source: PRT-016 module = POST body fields plus id, state, version, updatedAt.
    const mod = { id: "tm-1", title: "Brand basics", description: "d", audience: "DOER", categories: ["design"], state: "DRAFT", body: "", videoUrl: null, questions: [{ prompt: "Q", options: ["a", "b"], correctIndex: 1 }], updatedAt: "2026-12-17T00:00:00.000Z" };
    const created = (await expectRequest("createModule", () => api.createModule({ title: "Brand basics", description: "d", audience: "doer", categories: ["design"], has_assessment: false }, "op"), { method: "POST", path: "/api/portal/training", body: { title: "Brand basics", description: "d", audience: "doer", categories: ["design"], body: "", questions: [] } }, mod)) as Awaited<ReturnType<typeof api.createModule>>;
    assert(created?.questions[0]?.answer === 1 && created.state === "draft", "Training module maps (correctIndex to answer)");
    await expectRequest("fetchTraining", () => api.fetchTraining(), { method: "GET", path: "/api/portal/training" }, [mod]);
    await expectRequest("setModuleState publish", () => api.setModuleState("tm-1", "published", "op"), { method: "POST", path: "/api/portal/training/tm-1/publish" });
  }

  console.log("\n7. Money (PO-001, PO-002, RF-001, RF-002):");
  {
    // Source: PO-001 list item.
    const item = {
      projectId: "p-9", code: "AX-001309", approvedAt: "2026-12-16T12:00:00.000Z", trigger: "client_approval",
      clientPayment: { amountMinor: 30_000_00, currency: "INR", inrMinor: 30_000_00, creditsInrMinor: 0 },
      payouts: [{ payoutId: "po-1", doerCode: "DX-0001", grossInrMinor: 9_900_00, tdsInrMinor: 990_00, netInrMinor: 8_910_00, fyPaidBeforeInrMinor: 45_000_00, method: "upi", panOnFile: true, status: "QUEUED", liability: null }],
      marginInrMinor: 10_200_00, reserveInrMinor: 1_020_00, slaDueAt: "2026-12-17T12:00:00.000Z",
    };
    seen.length = 0;
    routes = [reply("GET", "/api/portal/payouts?status=queued&page=1", { items: [item], total: 1 }), reply("GET", "/api/portal/payouts?status=failed&page=1", { items: [], total: 0 })];
    const disb = await api.fetchDisbursements("op");
    assert(disb[0]?.lines[0]?.net_inr === 8_910_00 && disb[0].lines[0].payout_id === "po-1", "Payout items map");
    await expectRequest("executePayout", () => api.executePayout("po-1", "op", undefined, 8_910_00), { method: "POST", path: "/api/portal/payouts/po-1/execute", body: { confirmNetInrMinor: 8_910_00 }, idempotent: true });
    await expectRequest("retryPayout", () => api.retryPayout("po-1", "op"), { method: "POST", path: "/api/portal/payouts/po-1/retry", idempotent: true });
    // Source: RF-001 refund rows are the refunds table columns.
    const rf = { id: "rf-1", projectId: "p-9", projectCode: "AX-001309", ticketReference: "SUP-000101", type: "FULL", amountMinor: 30_000_00, currency: "INR", feeDeductedMinor: 600_00, reason: "Cancelled", outcome: "cancel_project", status: "approved", createdAt: "2026-12-16T00:00:00.000Z" };
    const refunds = (await expectRequest("fetchRefunds", () => api.fetchRefunds("op"), { method: "GET", path: "/api/portal/refunds" }, { items: [rf] })) as Awaited<ReturnType<typeof api.fetchRefunds>>;
    assert(refunds?.[0]?.status === "awaiting_execution" && refunds[0].gateway_fee_inr === 600_00, "Refund rows map");
    await expectRequest("executeRefund", () => api.executeRefund("rf-1", "op", undefined, 30_000_00), { method: "POST", path: "/api/portal/refunds/rf-1/execute", body: { confirmAmountMinor: 30_000_00 }, idempotent: true });
    await expectRequest("rejectRefund", () => api.rejectRefund("rf-1", "Not eligible", "op"), { method: "POST", path: "/api/portal/refunds/rf-1/reject", body: { reason: "Not eligible" } });
    await expectRequest("recommendRefund", () => api.recommendRefund("t-1", { kind: "partial", amount: 5_000_00, currency: "INR", note: "Late delivery" }, "op", "p-9"), {
      method: "POST",
      path: "/api/portal/tickets/t-1/refund-recommendation",
      body: { projectId: "p-9", type: "partial", amountMinor: 5_000_00, currency: "INR", reason: "Late delivery", outcome: "continue_project" },
    });
    seen.length = 0;
    routes = [];
    await api.decideLiability("rf-1", "partial", "Half done", 3_000_00, "op", { projectId: "p-9", doers: [{ id: "pd-1", payout_amount_inr: 4_000_00 }, { id: "pd-2", payout_amount_inr: 2_000_00 }] });
    assert(
      eq(seen.map((s) => [s.path, s.body]), [
        ["/api/portal/projects/p-9/doers/pd-1/liability", { decision: "PARTIAL", payoutInrMinor: 2_000_00, reason: "Half done" }],
        ["/api/portal/projects/p-9/doers/pd-2/liability", { decision: "PARTIAL", payoutInrMinor: 1_000_00, reason: "Half done" }],
      ]),
      "decideLiability: one RF-002 call per working doer, partial split in proportion",
    );
    seen.length = 0;
    await api.decideLiability("rf-1", "not_at_fault", "Fine", null, "op", { projectId: "p-9", doers: [{ id: "pd-1", payout_amount_inr: 4_000_00 }] });
    assert(eq(seen[0]?.body, { decision: "NOT_AT_FAULT", reason: "Fine" }), "decideLiability: no payout field unless partial");
  }

  console.log("\n8. Support (SUP-001, SUP-003), stalled (OPS-001), preferences (NT-006):");
  {
    // Source: SUP-001 ticket columns in camelCase.
    const t = { id: "t-1", reference: "SUP-000101", subject: "Late", category: "DELAY_COMPLAINT", priority: "HIGH", status: "IN_PROGRESS", source: "PROJECT_LINK", ownerId: "op-2", projectId: "p-9", projectLabel: "AX-001309", requesterName: "Client", requesterRole: "client", createdAt: "2026-12-16T00:00:00.000Z", messages: [{ id: "tm-1", body: "Where is it?", internal: false, authorRole: "client", createdAt: "2026-12-16T00:00:00.000Z" }] };
    const list = (await expectRequest("fetchTickets", () => api.fetchTickets("op"), { method: "GET", path: "/api/portal/tickets?owner=any&page=1" }, { items: [t] })) as Awaited<ReturnType<typeof api.fetchTickets>>;
    assert(list?.[0]?.category === "delay_complaint" && list[0].priority === "high" && list[0].entries[0]?.kind === "requester", "Ticket rows map");
    await expectRequest("fetchTicket", () => api.fetchTicket("t-1", "op"), { method: "GET", path: "/api/portal/tickets/t-1" }, t);
    await expectRequest("replyTicket", () => api.replyTicket("t-1", "On it", "op", true), { method: "POST", path: "/api/portal/tickets/t-1/messages", body: { body: "On it", internal: true } });
    await expectRequest("updateTicket", () => api.updateTicket("t-1", { status: "awaiting_requester", priority: "critical", owner_id: "op-3" }, "op"), { method: "PATCH", path: "/api/portal/tickets/t-1", body: { ownerId: "op-3", priority: "CRITICAL", status: "AWAITING_REQUESTER" } });
    await expectRequest("resolveTicket", () => api.resolveTicket("t-1", "Delivered with apology", "op"), { method: "POST", path: "/api/portal/tickets/t-1/resolve", body: { resolution: "Delivered with apology" } });
    await expectRequest("escalateToSupport", () => api.escalateToSupport("p-9", { category: "conduct", priority: "high", subject: "Contact ask", body: "Doer asked for a phone number" }, "op"), { method: "POST", path: "/api/portal/tickets", body: { category: "CONDUCT", subject: "Contact ask", body: "Doer asked for a phone number", projectId: "p-9", attachmentIds: [] } }, t);
    await expectRequest("grantFreeRevision", () => api.grantFreeRevision("t-1", "op", "p-9"), { method: "POST", path: "/api/portal/projects/p-9/revisions/grant" });
    // Source: OPS-001 sla_breaches row in camelCase.
    const stalled = (await expectRequest("fetchStalled", () => api.fetchStalled("op"), { method: "GET", path: "/api/portal/sla-breaches?open=true" }, { items: [{ id: "b-1", projectId: "p-9", projectCode: "AX-001309", queue: "qc", dueAt: "2026-12-16T00:00:00.000Z", breachedAt: "2026-12-16T00:00:00.000Z" }] })) as Awaited<ReturnType<typeof api.fetchStalled>>;
    assert(stalled?.[0]?.stall.queue === "Waiting for quality check" && stalled[0].stall.owner === "Supervisor", "SLA breaches map to the stalled feed");
    // Source: NT-006 GET `{ inApp: { enabled, locked }, email, whatsapp, push, whatsappNumberOnFile }`.
    const prefs = (await expectRequest("fetchPreferences", () => api.fetchPreferences("op"), { method: "GET", path: "/api/users/me/notification-preferences" }, { inApp: { enabled: true, locked: true }, email: false, whatsapp: true, push: false, whatsappNumberOnFile: true })) as Awaited<ReturnType<typeof api.fetchPreferences>>;
    assert(prefs?.notify_in_app === true && prefs.notify_email === false && prefs.notify_whatsapp === true, "Preferences map; in-app stays on");
    await expectRequest("savePreferences", () => api.savePreferences("op", { notify_in_app: true, notify_email: true, notify_whatsapp: false, notify_push: true, quiet_from: null, quiet_to: null, urgent_breaks_quiet: true }), { method: "PUT", path: "/api/users/me/notification-preferences", body: { email: true, whatsapp: false, push: true } });
  }

  console.log("\n9. Calls with no backend ticket fail closed:");
  {
    const unplannedCalls: Array<[string, () => Promise<unknown>]> = [
      ["fetchDoerProjects", () => api.fetchDoerProjects("d-1", "op")],
      ["fetchApplications", () => api.fetchApplications()],
      ["fetchLedger", () => api.fetchLedger("op")],
      ["fetchAuditLog", () => api.fetchAuditLog("op")],
      ["fetchActivity", () => api.fetchActivity()],
      ["fetchProjectHistory", () => api.fetchProjectHistory("p-1", "op")],
      ["changeProjectCategory", () => api.changeProjectCategory("p-1", "design", "op")],
      ["reopenQuote", () => api.reopenQuote("p-1", "op")],
      ["sendPaidRevisionQuote", () => api.sendPaidRevisionQuote("p-1", { amount: 1, currency: "INR", delivery_duration_hours: 1, note: "" }, "op")],
      ["recordChargeback", () => api.recordChargeback("p-1", 100, "dp_1", "reason", "op")],
      ["fetchChargebackEvidence", () => api.fetchChargebackEvidence("p-1", "op")],
      ["paySupervisor", () => api.paySupervisor("p-1", "op")],
      ["resolveStuckRefund", () => api.resolveStuckRefund("rf-1", true, "rfnd_1", "op")],
      ["recordDocumentCheck", () => api.recordDocumentCheck("d-1", { documents: [], payout_name_matches: true }, "op")],
      ["updateApplicationChecks", () => api.updateApplicationChecks("a-1", { id_checked: true, interview_done: true }, "op")],
      ["rejectSupervisorApplication", () => api.decideSupervisorApplication("u-1", false, "No", "op")],
      ["revokeOperator", () => api.revokeOperator("u-1", "Left", "op")],
      ["addWorkspaceLogins", () => api.addWorkspaceLogins(5, "op")],
      ["submitOwnWork", () => api.submitOwnWork("p-1", "op")],
      ["expediteTicketProject", () => api.expediteTicketProject("t-1", "op")],
      ["reissueInvoice", () => api.reissueInvoice("t-1", "op")],
      ["conductDoerAction", () => api.conductDoerAction("d-1", { action: "warning", reason: "Late" }, "op")],
      ["setOnDuty", () => api.setOnDuty("op", true)],
      ["addCustomQcItem", () => api.saveQc("p-1", { checks: {}, custom_checks: [{ label: "Extra", done: true }], notes: "" }, "op")],
      ["removeQualityReport", () => api.removeAttachment("p-1", "f-1", "op", "quality_report")],
      ["setModuleDraft", () => api.setModuleState("tm-1", "draft", "op")],
      ["fetchQuality", () => api.fetchQuality("op")],
      ["conductSupervisorAction", () => api.conductSupervisorAction("op-1", { action: "rule_break", reason: "Shared a number" }, "op")],
      ["recordDoerRuleBreak", () => api.recordDoerRuleBreak("d-1", "Shared a number", "op")],
      ["fetchRecheck", () => api.fetchRecheck("op")],
      ["clearRecheck", () => api.clearRecheck("p-1", "Checked", "op")],
      ["raiseEscalation", () => api.raiseEscalation("p-1", { project_doer_id: "pd-1", reason: "Rude to client", call_requested: true }, "op")],
      ["fetchEscalations", () => api.fetchEscalations("op")],
      ["resolveEscalation", () => api.resolveEscalation("es-1", "Called", "op")],
      ["fetchLanguageFlags", () => api.fetchLanguageFlags("op")],
      ["reviewLanguageFlag", () => api.reviewLanguageFlag("lf-1", "op")],
      ["fetchMyTraining", () => api.fetchMyTraining("op")],
      ["completeSupervisorTraining", () => api.completeSupervisorTraining("tm-3", "op")],
      ["assignSupervisorTraining", () => api.assignSupervisorTraining("tm-3", ["op-1"], "op")],
      ["fetchResumeReviews", () => api.fetchResumeReviews("op")],
      ["decideResumeReview", () => api.decideResumeReview("rr-1", "changes", "Upload the full resume", "op")],
      ["fetchResumeFileUrl", () => api.fetchResumeFileUrl("rr-1")],
    ];
    for (const [name, run] of unplannedCalls) {
      seen.length = 0;
      let err: unknown = null;
      try {
        await run();
      } catch (e) {
        err = e;
      }
      assert(isNotConnected(err) && seen.length === 0, `${name}: "not connected yet", no request sent`);
    }
    const named = new Set(unplannedCalls.map(([n]) => n));
    const missing = Object.keys(UNPLANNED).filter((k) => !named.has(k) && k !== "fetchProject" && k !== "stepUp");
    assert(missing.length === 0, `Every unplanned call is covered here${missing.length ? ` (missing ${missing.join(", ")})` : ""}`);
    assert(!api.isLiveCallAvailable("reopenQuote") && api.isLiveCallAvailable("sendQuote"), "Screens can tell which live calls exist");
  }

  console.log("\n10. Config categories (SP-01, SUB-001 shape):");
  {
    configureCategories([
      { slug: "writing-content", name: "Writing & Content", expertLabel: "Writing Expert", qcChecklist: [{ key: "tone", label: "Tone matches the brief" }] },
      { slug: "voice-over", name: "Voice Over", expertLabel: "Voice Expert" },
      { slug: "design", name: "Design" },
    ]);
    assert(CATEGORIES.writing.label === "Writing & Content" && CATEGORIES.writing.expert === "Writing Expert", "SUB-001 slug, name and expertLabel update a known category");
    assert(categoryMeta("other", "voice-over").label === "Voice Over" && categoryMeta("other", "voice-over").expert === "Voice Expert", "A category added in config shows its own name");
    assert(qcChecklistFor("writing").length === 1 && qcChecklistFor("writing")[0]?.id === "tone", "QC checklist comes from config when given");
    assert(qcChecklistFor("design").length > 0, "Categories without a config checklist keep the default");
  }

  console.log("\n11. Chat history in pages of 50 (SP-22, PRD 13.6):");
  {
    // Source: chat.service.ts getHistory `{ channel, messages (oldest first), hasMore, nextCursor, readOnly, canSend }`.
    const nest = (id: string, minute: number, body = `msg ${id}`) => ({
      id,
      projectId: "p-1",
      channel: "client",
      kind: "message",
      sender: { role: "client", label: "Client" },
      body,
      status: "sent",
      createdAt: `2026-12-17T10:${String(minute).padStart(2, "0")}:00.000Z`,
    });
    const base = "/api/projects/p-1/messages";
    // The cursor deliberately differs from the first message id: the client must echo the backend's value.
    const newest = { channel: "client", messages: [nest("m-51", 51), nest("m-52", 52)], hasMore: true, nextCursor: "cursor-from-server", readOnly: false, canSend: true };
    const older = { channel: "client", messages: [nest("m-49", 49), nest("m-50", 50)], hasMore: false, nextCursor: null, readOnly: false, canSend: true };
    seen.length = 0;
    routes = [reply("GET", `${base}?limit=50`, newest), reply("GET", `${base}?limit=50&before=cursor-from-server`, older)];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const opts = messagePagesOptions("p-1", "client");
    const first = await qc.fetchInfiniteQuery(opts);
    assert(seen.length === 1 && seen[0]?.method === "GET" && seen[0].path === `${base}?limit=50`, `First load asks for the newest 50 with no before (sent ${seen.map((s) => s.path).join(", ")})`);
    assert(first.pages[0]?.hasMore === true && first.pages[0].nextCursor === "cursor-from-server", "First page keeps hasMore and the backend cursor");

    const observer = new InfiniteQueryObserver(qc, opts);
    assert(observer.getCurrentResult().hasNextPage === true, "Load earlier is offered while hasMore is true");
    seen.length = 0;
    const next = await observer.fetchNextPage();
    assert(seen.length === 1 && seen[0]?.path === `${base}?limit=50&before=cursor-from-server`, `Load earlier sends before = nextCursor (sent ${seen.map((s) => s.path).join(", ")})`);
    assert(eq(flattenMessagePages(next.data).map((m) => m.id), ["m-49", "m-50", "m-51", "m-52"]), "Older page is prepended, oldest first");
    assert(next.hasNextPage === false, "Load earlier hides once hasMore is false");
    seen.length = 0;
    await observer.fetchNextPage();
    assert(seen.length === 0, "No request is sent after the last page");

    seen.length = 0;
    routes = [reply("GET", "/api/projects/p-1/internal-messages?limit=50", { channel: "internal", messages: [], hasMore: true, nextCursor: null })];
    const odd = await api.fetchMessagePage("p-1", "internal");
    assert(seen[0]?.path === "/api/projects/p-1/internal-messages?limit=50" && odd.hasMore === false, "Doer chat uses internal-messages; hasMore without a cursor stops paging");

    console.log("   Realtime events merge into the loaded pages:");
    const key = ["portal", "messages", "p-1", "client"];
    const ids = () => flattenMessagePages(qc.getQueryData<MessagePages>(key)).map((m) => m.id);
    assert(applyChatEvent(qc, "message:new", nest("m-53", 53, "hello")), "message:new with a full payload is merged without a refetch");
    assert(eq(ids(), ["m-49", "m-50", "m-51", "m-52", "m-53"]), "A new message joins the newest page at the bottom");
    applyChatEvent(qc, "message:new", nest("m-53", 53, "hello"));
    applyChatEvent(qc, "message:updated", { ...nest("m-53", 53, "hello"), status: "held", heldReason: "contact_details" });
    assert(eq(ids(), ["m-49", "m-50", "m-51", "m-52", "m-53"]), "The same id twice shows once (de-duplicated by id)");
    assert(flattenMessagePages(qc.getQueryData<MessagePages>(key)).at(-1)?.state === "held", "message:updated replaces the copy in place");
    applyChatEvent(qc, "message:updated", nest("m-50", 50, "edited older"));
    assert(flattenMessagePages(qc.getQueryData<MessagePages>(key)).find((m) => m.id === "m-50")?.body === "edited older" && ids().length === 5, "An update to an older page stays on that page");
    assert(applyChatEvent(qc, "message:removed", { id: "m-53", projectId: "p-1", channel: "client" }), "message:removed is applied");
    assert(flattenMessagePages(qc.getQueryData<MessagePages>(key)).at(-1)?.state === "removed" && ids().length === 5, "Removed stays visible to staff, marked removed (FR-CH-012)");
    assert(!applyChatEvent(qc, "message:new", { id: "m-60", projectId: "p-1", channel: "client" }), "A payload without the message falls back to a refetch");
    assert(!applyChatEvent(qc, "message:new", { ...nest("m-61", 59), projectId: "p-other" }), "A thread that is not loaded falls back to a refetch");

    console.log("   Demo store pages the same way:");
    const counts = new Map<string, number>();
    for (const m of seedMessages) counts.set(`${m.project_id}|${m.channel}`, (counts.get(`${m.project_id}|${m.channel}`) ?? 0) + 1);
    const [busiest, total] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
    const [pid, ch] = busiest.split("|") as [string, "client" | "internal"];
    const all = demoDb.read.messagePage(pid, ch);
    assert(all.messages.length === Math.min(total, 50) && all.hasMore === total > 50, "Demo first page holds at most 50");
    const p1 = demoDb.read.messagePage(pid, ch, null, 2);
    const p2 = demoDb.read.messagePage(pid, ch, p1.nextCursor, 2);
    assert(p1.hasMore === total > 2 && p1.nextCursor === (total > 2 ? p1.messages[0]!.id : null), "Demo page carries hasMore and a cursor");
    assert(total <= 2 || (p2.messages.length > 0 && p2.messages.at(-1)!.created_at <= p1.messages[0]!.created_at && !p2.messages.some((m) => p1.messages.some((x) => x.id === m.id))), "Demo older page comes before the newer one, no overlap");
  }

  console.log("\n12. assignX-backend main (78eb657): chat inbox, read markers, bulk moderation, notifications:");
  {
    const P1 = "3f1c2b4a-0000-4000-8000-000000000001";
    const P2 = "3f1c2b4a-0000-4000-8000-000000000002";
    const P3 = "3f1c2b4a-0000-4000-8000-000000000003";
    const missing = (method: string, path: string) => ({
      match: (s: Seen) => s.method === method && s.path.startsWith(path),
      status: 404,
      // Source: GlobalExceptionFilter body for an unknown route.
      json: { success: false, statusCode: 404, message: `Cannot ${method} /api/v1${path.replace(/^\/api/, "")}`, error: "Not Found", path: `/api/v1${path.replace(/^\/api/, "")}`, timestamp: "2026-12-24T00:00:00.000Z" },
    });
    // Source: chat-inbox.service.ts getInbox `{ items: InboxItem[], totalUnread }` (staff audience, lowercase status).
    const inboxRow = (projectId: string, channel: "client" | "internal", unreadCount: number, status = "in_progress", category = "GRAPHIC_DESIGN") => ({
      projectId,
      projectCode: `AX-${projectId.slice(-4)}`,
      title: "Logo refresh",
      category,
      status,
      channel,
      last: { id: "9a9a9a9a-0000-4000-8000-000000000001", kind: "message", senderLabel: "Client", isOwn: false, preview: "Any update?", createdAt: "2026-12-24T09:00:00.000Z" },
      unreadCount,
      updatedAt: "2026-12-24T09:00:00.000Z",
    });
    const inbox = {
      items: [inboxRow(P1, "client", 2), inboxRow(P1, "internal", 3), inboxRow(P2, "client", 0, "under_review", "CONTENT_WRITING"), inboxRow(P3, "client", 1, "draft")],
      totalUnread: 6,
    };

    seen.length = 0;
    routes = [missing("GET", "/api/portal/queues/"), reply("GET", "/api/chat/inbox", inbox)];
    const sup = await api.fetchProjects("sup-1", "supervisor");
    assert(sup.length === 2, "Queues not on main: the inbox stands in, one project per thread pair, drafts skipped");
    const p1 = sup.find((p) => p.id === P1);
    assert(p1?.chat_only === true && p1.unread_client === 2 && p1.unread_internal === 3, "Inbox unread counts land on unread_client and unread_internal");
    assert(p1?.supervisor_id === "sup-1" && p1.category === "design" && p1.status === "in_progress", "Supervisor inbox rows are the supervisor's own projects, with category and status mapped");
    assert(sup.find((p) => p.id === P2)?.status === "awaiting_quote" && sup.find((p) => p.id === P2)?.category === "writing", "under_review shows as awaiting quote; CONTENT_WRITING maps to writing");
    const qqd = await api.fetchProjects("qqd-1", "qqd");
    assert(qqd.every((p) => p.supervisor_id === null), "QQD inbox rows do not claim a supervisor");

    seen.length = 0;
    routes = [
      reply("GET", "/api/portal/queues/active?page=1&pageSize=50", { items: [{ projectId: P1, code: "AX-0001", title: "Logo refresh", category: "GRAPHIC_DESIGN", urgency: "STANDARD", status: "IN_PROGRESS" }], total: 1 }),
      reply("GET", "/api/chat/inbox", inbox),
    ];
    const merged = await api.fetchProjects("sup-1", "supervisor");
    assert(merged.length === 1 && merged[0]?.unread_client === 2 && merged[0]?.unread_internal === 3, "With queues connected, inbox unread counts overlay the queue rows");

    seen.length = 0;
    routes = [{ match: (s) => s.path.startsWith("/api/portal/queues/"), status: 500, json: { message: "boom" } }, reply("GET", "/api/chat/inbox", inbox)];
    let queueErr: unknown = null;
    try {
      await api.fetchProjects("sup-1", "supervisor");
    } catch (err) {
      queueErr = err;
    }
    assert(queueErr !== null && !isNotConnected(queueErr), "A real queue failure (500) is still an error, not hidden by the inbox");

    console.log("   Read markers (POST /projects/:id/chat/read, MarkReadDto):");
    const M1 = "7b7b7b7b-0000-4000-8000-000000000001";
    const M2 = "7b7b7b7b-0000-4000-8000-000000000002";
    const nestMsg = (id: string, minute: number) => ({
      id,
      projectId: P1,
      channel: "internal",
      kind: "message",
      sender: { role: "expert", label: "Design Expert", isOwn: false, doerCode: "R-1042", userId: "u-d", name: "Riya" },
      body: "draft ready",
      status: "sent",
      attachments: [],
      createdAt: `2026-12-24T09:${String(minute).padStart(2, "0")}:00.000Z`,
      moderation: { heldReason: null, screeningNote: null, screenedAt: null, moderatedAt: null, moderatedBy: null, note: null },
    });
    const historyPath = `/api/projects/${P1}/internal-messages?limit=50`;
    seen.length = 0;
    routes = [reply("GET", historyPath, { channel: "internal", messages: [nestMsg(M1, 1), nestMsg(M2, 2)], hasMore: false, nextCursor: null, readOnly: false, canSend: true })];
    const page = await api.fetchMessagePage(P1, "internal");
    await new Promise((r) => setTimeout(r, 0));
    const readCall = seen.find((x) => x.method === "POST" && x.path === `/api/projects/${P1}/chat/read`);
    assert(page.messages.length === 2 && page.messages[0]?.sender_label === "Riya" && page.messages[0]?.discipline === "design", "Staff history maps name, doer discipline and order");
    assert(Boolean(readCall) && eq(readCall?.body, { channel: "internal", lastReadMessageId: M2 }), "Opening the newest page sends { channel, lastReadMessageId: newest }");
    seen.length = 0;
    await api.fetchMessagePage(P1, "internal");
    await new Promise((r) => setTimeout(r, 0));
    assert(!seen.some((x) => x.method === "POST"), "A refetch with nothing new sends no read marker");
    seen.length = 0;
    routes = [{ match: (x) => x.method === "GET" && x.path.includes("/internal-messages?limit=50&before="), json: { channel: "internal", messages: [nestMsg("7b7b7b7b-0000-4000-8000-000000000000", 0)], hasMore: false, nextCursor: null } }];
    await api.fetchMessagePage(P1, "internal", M1);
    await new Promise((r) => setTimeout(r, 0));
    assert(!seen.some((x) => x.method === "POST"), "Loading an older page never moves the read marker");
    seen.length = 0;
    routes = [{ match: (x) => x.method === "GET" && x.path.startsWith("/api/projects/p-x/messages"), json: { channel: "client", messages: [nestMsg("m-x", 3)], hasMore: false, nextCursor: null } }];
    await api.fetchMessagePage("p-x", "client", null, 500);
    assert(seen.some((x) => x.path === "/api/projects/p-x/messages?limit=100"), "Page size is capped at HISTORY_MAX_PAGE_SIZE (100)");
    assert(!seen.some((x) => x.method === "POST"), "A non-UUID message id is never sent as a read marker (IsUUID)");

    console.log("   Bulk moderation (POST /portal/messages/moderate, BulkModerateDto):");
    const ids = Array.from({ length: 60 }, (_, i) => `5c5c5c5c-0000-4000-8000-${String(i).padStart(12, "0")}`);
    seen.length = 0;
    routes = [
      {
        match: (x) => x.method === "POST" && x.path === "/api/portal/messages/moderate",
        // Source: chat.service.ts moderateMany `{ results: [{ id, ok, error? }] }` (here every id after the first fails).
        json: { results: [{ id: ids[0], ok: true }, { id: ids[1], ok: false, error: { status: 404, message: "Message not found" } }] },
      },
    ];
    const bulk = await api.moderateMessagesBulk([...ids, "not-a-uuid"], "remove", "op");
    const bulkCalls = seen.filter((x) => x.method === "POST" && x.path === "/api/portal/messages/moderate");
    assert(bulkCalls.length === 2, "60 ids go out as two calls (BULK_MODERATE_MAX = 50)");
    assert(eq(bulkCalls[0]?.body, { action: "remove", ids: ids.slice(0, 50) }) && eq(bulkCalls[1]?.body, { action: "remove", ids: ids.slice(50) }), "Body is exactly { action, ids }; non-UUID ids are dropped");
    assert(bulk.count === 2 && !seen.some((x) => x.path.includes(`/messages/${ids[0]}/moderate`)), "Count is the ok results; no per-message calls when the bulk route exists");
    seen.length = 0;
    routes = [missing("POST", "/api/portal/messages/moderate"), { match: (x) => x.method === "POST" && /\/api\/portal\/messages\/[^/]+\/moderate$/.test(x.path), json: {} }];
    const fallback = await api.moderateMessagesBulk(ids.slice(0, 3), "approve", "op");
    assert(fallback.count === 3 && seen.filter((x) => /\/messages\/[^/]+\/moderate$/.test(x.path) && !x.path.endsWith("/messages/moderate")).length === 3, "Without the bulk route, falls back to one { action } call per message");
    seen.length = 0;
    routes = [{ match: (x) => x.path === "/api/portal/messages/moderate", json: { results: ids.slice(0, 2).map((id) => ({ id, ok: false, error: { status: 404, message: "Message not found" } })) } }];
    let bulkErr: unknown = null;
    try {
      await api.moderateMessagesBulk(ids.slice(0, 2), "approve", "op");
    } catch (err) {
      bulkErr = err;
    }
    assert(bulkErr !== null, "When no id was accepted the action reports a failure");

    console.log("   Notifications and preferences:");
    seen.length = 0;
    routes = [
      reply("GET", "/api/notifications", {
        // Source: notifications.service.ts getNotifications `{ notifications, unreadCount, total, page, limit }`;
        // chat-notifier.service.ts (supervisor deep link), chat-sla.service.ts ('/moderation'), seeded client rows ('/work').
        notifications: [
          { id: "n-1", category: "messages", title: "New message", message: "1 new message", projectId: P1, projectTitle: "Logo refresh", actionRoute: `/projects/${P1}`, isRead: false, createdAt: "2026-12-24T09:00:00.000Z" },
          { id: "n-2", category: "approvals", title: "Held messages need review", message: "2 held messages waited over 15 minutes", actionRoute: "/moderation", isRead: true, createdAt: "2026-12-24T08:00:00.000Z" },
          { id: "n-3", category: "approvals", title: "Milestone 2", message: "Deliverables ready", projectTitle: "Hotel PMS", actionRoute: "/work", isRead: false, createdAt: "2026-12-24T07:00:00.000Z" },
        ],
        unreadCount: 2,
        total: 3,
        page: 1,
        limit: 20,
      }),
    ];
    const notes = await api.fetchNotifications("supervisor");
    assert(notes[0]?.href === `/projects/${P1}` && notes[0]?.read_at === null && notes[0]?.body === "1 new message", "Chat notification links to the portal project");
    assert(notes[1]?.href === "/moderation" && notes[1]?.tone === "warning" && notes[1]?.read_at !== null, "SLA alert links to moderation and reads as a warning");
    assert(notes[2]?.href === null, "A link into another app (/work) opens nothing in the portal");
    await expectRequest("markNotificationRead one", () => api.markNotificationRead("supervisor", "n-1"), { method: "PATCH", path: "/api/notifications/n-1/read" }, { success: true, unreadCount: 1 });
    await expectRequest("markNotificationRead all", () => api.markNotificationRead("supervisor", "all"), { method: "PATCH", path: "/api/notifications/read-all" }, { success: true, unreadCount: 0 });

    seen.length = 0;
    routes = [{ match: (x) => x.path === "/api/users/me/notification-preferences", status: 403, json: { success: false, statusCode: 403, message: "Access denied: requires one of [CLIENT]", error: "Forbidden" } }];
    let prefErr: unknown = null;
    try {
      await api.fetchPreferences("op");
    } catch (err) {
      prefErr = err;
    }
    assert(isNotConnected(prefErr), "Preferences are CLIENT-only on main: staff see not connected yet, not an error");
    let prefSaveErr: unknown = null;
    try {
      await api.savePreferences("op", { notify_in_app: true, notify_email: true, notify_whatsapp: false, notify_push: false, quiet_from: null, quiet_to: null, urgent_breaks_quiet: true });
    } catch (err) {
      prefSaveErr = err;
    }
    assert(isNotConnected(prefSaveErr), "Saving preferences degrades the same way");

    console.log("   Chat metadata for a staff viewer (GET /projects/:id/chat):");
    seen.length = 0;
    routes = [
      reply("GET", `/api/projects/${P1}/chat`, {
        // Source: chat.service.ts getChatMeta (staff audience).
        projectId: P1,
        projectCode: "AX-000001",
        title: "Logo refresh",
        status: "IN_PROGRESS",
        readOnly: false,
        canModerate: true,
        you: { role: "coordinator" },
        channels: { client: { canRead: true, canSend: true, blockedReason: null }, internal: { canRead: true, canSend: false, blockedReason: "not_started" } },
        participants: [
          { role: "client", label: "Client", isYou: false },
          { role: "coordinator", label: "Coordinator", isYou: true },
          { role: "expert", label: "Design Expert", isYou: false, doerCode: "R-1042", userId: "u-d", name: "Riya" },
        ],
      }),
    ];
    const chatProject = await api.fetchProject(P1, "op");
    assert(chatProject.chat_only === true && chatProject.code === "AX-000001" && chatProject.status === "in_progress", "Chat meta opens a chat-only project");
    assert(eq(chatProject.chat_can_send, { client: true, internal: false }) && chatProject.doers[0]?.doer_code === "R-1042", "Send rights and the expert come from chat meta");
  }

  console.log("\n13. Socket.IO /chat events from chat.gateway.ts and chat-realtime.service.ts:");
  {
    const handlers = new Map<string, (payload?: unknown) => void>();
    const emitted: Array<[string, unknown]> = [];
    const fakeSocket = {
      on: (event: string, fn: (payload?: unknown) => void) => {
        handlers.set(event, fn);
        return fakeSocket;
      },
      emit: (event: string, payload?: unknown) => {
        emitted.push([event, payload]);
        return fakeSocket;
      },
      connect: () => fakeSocket,
    };
    const invalidated: string[] = [];
    const qc = new QueryClient();
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = ((filters?: { queryKey?: readonly unknown[] }) => {
      invalidated.push(JSON.stringify(filters?.queryKey ?? []));
      return origInvalidate(filters);
    }) as typeof qc.invalidateQueries;
    attachSocketListeners(fakeSocket as unknown as Parameters<typeof attachSocketListeners>[0], () => qc);
    for (const e of ["message:new", "message:updated", "message:removed", "moderation:held", "moderation:resolved", "moderation:overdue", "project:updated", "notification:new", "chat:read", "chat:error", "connect"]) {
      assert(handlers.has(e), `Listens to ${e}`);
    }
    const fire = (event: string, payload?: unknown) => {
      invalidated.length = 0;
      handlers.get(event)?.(payload);
      return invalidated;
    };
    // Source: chat-lifecycle.service.ts ProjectUpdatedEvent `{ projectId, projectCode, status, readOnly }`.
    assert(fire("project:updated", { projectId: "p-9", projectCode: "AX-9", status: "completed", readOnly: true }).includes(JSON.stringify(["portal", "project", "p-9"])), "project:updated refreshes the project named by projectId");
    // Source: chat-notifier.service.ts `{ id, category, projectId }`.
    assert(fire("notification:new", { id: "n-1", category: "messages", projectId: "p-9" }).includes(JSON.stringify(["portal", "notifications"])), "notification:new refreshes the bell");
    // Source: chat-sla.service.ts ModerationOverdueEvent `{ level, count, messageIds }`.
    const overdue = fire("moderation:overdue", { level: "supervisor", count: 2, messageIds: ["a", "b"] });
    assert(overdue.includes(JSON.stringify(["portal", "held"])) && overdue.includes(JSON.stringify(["portal", "notifications"])), "moderation:overdue refreshes the held queue and the bell");
    // Source: chat-inbox.service.ts `{ projectId, channel, unreadCount }`.
    assert(fire("chat:read", { projectId: "p-9", channel: "client", unreadCount: 0 }).includes(JSON.stringify(["portal", "projects"])), "chat:read refreshes unread counts");
    // Source: chat.service.ts publishModeration moderation:resolved `{ id, projectId, ... }`.
    assert(fire("moderation:resolved", { id: "m-1", projectId: "p-9", channel: "client" }).includes(JSON.stringify(["portal", "held"])), "moderation:resolved refreshes the held queue");
  }

  console.log(`\n=================================================`);
  console.log(`QA Phase 7 Summary: ${passed} passed, ${failed} failed`);
  console.log(`=================================================\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Unhandled error during QA Phase 7:", err);
  process.exit(1);
});
