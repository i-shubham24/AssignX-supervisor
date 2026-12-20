/**
 * QA Phase 2: End-to-End Workflow Tests.
 *
 * Runs full lifecycle simulations through the backend API and domain logic:
 * 1. Quote Lifecycle: draft -> price guide -> quote sent -> payment -> assignment
 * 2. Supervisor Assignment: load balancing, category checks, assignment
 * 3. Doer Sourcing: direct offers -> expiry / decline -> open pool unlocking -> accept
 * 4. Workspace Link & Progress: URL safety check, link setting, progress milestones
 * 5. Quality Check Gate: category checklists, file uploads, delivery gate enforcement
 * 6. Payout & Disbursement: Section 194J TDS calculation (30k threshold), margin reserve, payout execution
 * 7. Support & Refunds: ticket lifecycle, refund recommendation, QQD execution, ledger audit
 * 8. Doer Onboarding: document inspection, supervisor identity call, Level 1 verification
 * 9. Moderation: held message screening, approve / remove decisions
 * 10. Brief Redaction & PII Guard
 * 11. QC Originality & AI Score Persistence
 * 12. Post-Completion Doer Rating & QQD Conduct Actions
 * 13. Paid 4th+ Client Revision Flow
 * 14. Pre-Doer Refund Fee Math & Chargeback Evidence Bundle
 */

import * as db from "../src/demo/db";
import { QC_CHECKLISTS, qcChecklistFor, RESERVE_PERCENT_OF_MARGIN, OPEN_POOL_AFTER_FAILED_OFFERS, FREE_REVISIONS, requiresQualityReport, isSourcingFallbackUnlocked } from "../src/lib/config";
import { detectBriefPii } from "../src/lib/input-safety";
import { checkWorkspaceUrl } from "../src/lib/safe-url";
import { percentOf } from "../src/lib/money";

console.log("=================================================");
console.log("QA PHASE 2: END-TO-END WORKFLOW TESTS");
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

/** The call must fail with this message. A different error is a failure, not a pass (SPN-06). */
function expectRejected(fn: () => unknown, expected: string, message: string) {
  try {
    fn();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    assert(msg.includes(expected), `${message}${msg.includes(expected) ? "" : ` (threw "${msg}")`}`);
    return;
  }
  assert(false, `${message} (no error thrown)`);
}

async function runTests() {
  // -------------------------------------------------------------
  // Test 1: Quote Lifecycle
  // -------------------------------------------------------------
  console.log("\n1. Testing Quote Lifecycle Workflow:");
  const initialProjects = db.read.projects("op-meera");
  const quoteTarget = initialProjects.find((p) => p.status === "awaiting_quote");
  assert(quoteTarget !== undefined, `Found project awaiting quote: ${quoteTarget?.code}`);

  assert(Boolean(quoteTarget), "Seed fixture present: quoteTarget");
  if (quoteTarget) {
    const qqdActor = "op-meera";
    // INR only, split 33 / 33 / 34 (PM decision). Doer pool here: Rs 14,850.
    const quoteAmount = 45_000_00;
    const durationHours = 48;
    const note = "Includes research and 2 revision rounds.";

    db.sendQuote(
      quoteTarget.id,
      {
        amount: quoteAmount,
        currency: "INR",
        delivery_duration_hours: durationHours,
        note,
      },
      qqdActor,
    );

    const quoted = db.read.project(quoteTarget.id, qqdActor);
    assert(quoted.status === "awaiting_payment", "Project status transitioned to awaiting_payment");
    assert(quoted.quote_amount === quoteAmount, "Quote amount correctly recorded");
    assert(quoted.delivery_duration_hours === durationHours, "Delivery duration recorded");
    assert(quoted.quote_expires_at !== null, "Quote expiry timestamp calculated and set");
    assert(quoted.qqd_id === qqdActor, "QQD quoting operator recorded");

    db.simulatePayment(quoted.id);
    const paid = db.read.project(quoted.id, qqdActor);
    assert(paid.status === "in_progress", "Project status transitioned to in_progress upon payment");
    assert(paid.paid_at !== null, "Payment capture timestamp recorded");
    assert(Boolean(paid.invoice_number), "Invoice number recorded on capture");
  }

  // -------------------------------------------------------------
  // Test 2: Supervisor Assignment
  // -------------------------------------------------------------
  console.log("\n2. Testing Supervisor Assignment Workflow:");
  const unassigned = db.read.projects("op-meera").find((p) => p.status === "in_progress" && !p.supervisor_id);
  assert(unassigned !== undefined, `Found unassigned paid project: ${unassigned?.code}`);

  assert(Boolean(unassigned), "Seed fixture present: unassigned");
  if (unassigned) {
    const supervisorId = "op-kabir";
    db.assignSupervisor(unassigned.id, supervisorId, "op-meera");
    const assigned = db.read.project(unassigned.id, supervisorId);
    assert(assigned.supervisor_id === supervisorId, `Supervisor ${supervisorId} assigned to project`);
    assert(assigned.supervisor_assigned_at !== null, "Supervisor assignment timestamp recorded");

    const kabir = db.read.operators().find((o) => o.id === supervisorId);
    assert((kabir?.active_project_count ?? 0) > 0, "Supervisor active project count updated");
  }

  // -------------------------------------------------------------
  // Test 3: Doer Sourcing & Offer Lifecycle
  // -------------------------------------------------------------
  console.log("\n3. Testing Doer Sourcing & Offer Progression:");
  const sourcingProject = db.read.projects("op-kabir").find((p) => p.supervisor_id === "op-kabir" && p.doers.length === 0);
  assert(sourcingProject !== undefined, `Found project ready for doer sourcing: ${sourcingProject?.code}`);

  assert(Boolean(sourcingProject), "Seed fixture present: sourcingProject");
  if (sourcingProject) {
    const qualifiedDoers = db.read.doers().filter(
      (d) => d.verification_status === "verified" && d.status === "active" && d.fields.includes(sourcingProject.category) && d.active_project_count < 3,
    );
    assert(qualifiedDoers.length >= 3, `Found ${qualifiedDoers.length} qualified doers for ${sourcingProject.category}`);

    const doer1 = qualifiedDoers[0]!;
    const doer2 = qualifiedDoers[1]!;
    const doer3 = qualifiedDoers[2]!;

    db.sendOffer(
      sourcingProject.id,
      { doer_id: doer1.id, discipline: sourcingProject.category, payout_amount_inr: 800000, scope_note: "Initial scope", required_module_id: null, working_link: "https://docs.google.com/document/d/demo-work-1", as_additional_part: false },
      "op-kabir",
    );
    let pState = db.read.project(sourcingProject.id, "op-kabir");
    const pd1 = pState.doers.find((d) => d.doer_id === doer1.id);
    assert(pd1 !== undefined && pd1.status === "offered", `Offer 1 sent to ${doer1.doer_code}`);

    if (pd1) {
      db.simulateOfferResponse(pd1.id, false);
      pState = db.read.project(sourcingProject.id, "op-kabir");
      assert(pState.failed_offer_count === 1, "Failed offer count incremented to 1 after decline");
      assert(!pState.in_open_pool, "Open pool remains locked after 1 failed offer");
    }

    db.sendOffer(
      sourcingProject.id,
      { doer_id: doer2.id, discipline: sourcingProject.category, payout_amount_inr: 800000, scope_note: "Initial scope", required_module_id: null, working_link: "https://docs.google.com/document/d/demo-work-2", as_additional_part: false },
      "op-kabir",
    );
    pState = db.read.project(sourcingProject.id, "op-kabir");
    const pd2 = pState.doers.find((d) => d.doer_id === doer2.id);
    if (pd2) {
      db.simulateOfferResponse(pd2.id, false);
      pState = db.read.project(sourcingProject.id, "op-kabir");
      assert(pState.failed_offer_count === 2, "Failed offer count incremented to 2");
      assert(pState.failed_offer_count >= OPEN_POOL_AFTER_FAILED_OFFERS, "Open pool threshold reached (>= 2)");
    }

    db.sendOffer(
      sourcingProject.id,
      { doer_id: doer3.id, discipline: sourcingProject.category, payout_amount_inr: 850000, scope_note: "Full scope", required_module_id: null, working_link: "https://docs.google.com/document/d/demo-work-3", as_additional_part: false },
      "op-kabir",
    );
    pState = db.read.project(sourcingProject.id, "op-kabir");
    const pd3 = pState.doers.find((d) => d.doer_id === doer3.id);
    assert(pd3 !== undefined, "Offer 3 created");
    if (pd3) {
      db.simulateOfferResponse(pd3.id, true);
      pState = db.read.project(sourcingProject.id, "op-kabir");
      const activeDoer = pState.doers.find((d) => d.doer_id === doer3.id);
      assert(activeDoer?.status === "accepted", "Doer offer accepted; doer is now active on project");
      assert(activeDoer?.accepted_at !== null, "Doer acceptance timestamp recorded");
    }
  }

  // -------------------------------------------------------------
  // Test 4: Workspace Link Safety & Progress Tracking
  // -------------------------------------------------------------
  console.log("\n4. Testing Workspace Link Safety & Progress Tracking:");
  assert(!checkWorkspaceUrl("http://insecure-site.com").ok, "Insecure HTTP URL correctly rejected");
  assert(!checkWorkspaceUrl("https://admin:pass@figma.com/file/123").ok, "URL with embedded credentials rejected");
  assert(!checkWorkspaceUrl("https://figma.com:8443/file/123").ok, "URL with custom port rejected");
  assert(!checkWorkspaceUrl("https://unapproved-random-domain.xyz/file").ok, "Unapproved domain rejected");
  assert(checkWorkspaceUrl("https://www.figma.com/file/abcdef12345/Design-File").ok, "Approved Figma URL validated successfully");
  assert(checkWorkspaceUrl("https://docs.google.com/document/d/12345/edit").ok, "Approved Google Docs URL validated successfully");

  const linkedProject = db.read.projects("op-meera").find((p) => p.doers.some((d) => d.status === "accepted") && p.supervisor_id === "op-kabir");
  assert(linkedProject !== undefined, `Found project with active doer: ${linkedProject?.code}`);
  assert(Boolean(linkedProject), "Seed fixture present: linkedProject");
  if (linkedProject) {
    const doer = linkedProject.doers.find((d) => d.status === "accepted")!;
    db.setWorkingLink(doer.id, "https://www.figma.com/file/project-test-123", "op-kabir");
    const updated = db.read.project(linkedProject.id, "op-kabir");
    const updatedDoer = updated.doers.find((d) => d.id === doer.id);
    assert(updatedDoer?.working_link === "https://www.figma.com/file/project-test-123", "Workspace link safely attached to doer");

    db.updateProgress(linkedProject.id, 65, "First draft complete and reviewed", "op-kabir");
    const withProgress = db.read.project(linkedProject.id, "op-kabir");
    assert(withProgress.progress_percent === 65, "Progress percent updated to 65%");
    assert(withProgress.progress_label === "First draft complete and reviewed", "Progress label updated");
    assert(withProgress.progress_updated_at !== null, "Progress timestamp recorded");
  }

  // -------------------------------------------------------------
  // Test 5 & 11: Quality Check Gate, Delivery & QC Scores
  // -------------------------------------------------------------
  console.log("\n5. Testing Quality Check Gate & Score Persistence:");
  const qcTarget = db.read.projects("op-kabir").find((p) => p.status === "in_review");
  assert(qcTarget !== undefined, `Found project in review (QC): ${qcTarget?.code}`);

  assert(Boolean(qcTarget), "Seed fixture present: qcTarget");
  if (qcTarget) {
    const supervisor = qcTarget.supervisor_id ?? "op-kabir";
    let blockedAsExpected = false;
    try {
      db.deliver(qcTarget.id, "Here is your work", supervisor);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "";
      blockedAsExpected = msg.includes("check") || msg.includes("deliverable") || msg.includes("complete");
    }
    assert(blockedAsExpected, "Delivery gate blocked delivery when QC was incomplete");

    const items = QC_CHECKLISTS[qcTarget.category];
    const checks: Record<string, boolean> = {};
    for (const item of items) checks[item.id] = true;
    const custom_checks = (qcTarget.qc?.custom_checks ?? []).map((c) => ({ ...c, done: true }));

    db.saveQc(qcTarget.id, { checks, custom_checks, notes: "Reviewed and approved", originality_pct: 98, ai_score_pct: 2 }, supervisor);
    const savedQc = db.read.project(qcTarget.id, supervisor).qc;
    assert(savedQc?.originality_pct === 98 && savedQc?.ai_score_pct === 2, "Originality and AI percentages persisted on QcRecord");

    db.addDeliverable(qcTarget.id, "final_deliverable.pdf", "deliverable", supervisor);
    if (requiresQualityReport(qcTarget)) {
      db.addDeliverable(qcTarget.id, "originality_report.pdf", "quality_report", supervisor);
    }

    db.deliver(qcTarget.id, "Final delivery complete with documentation.", supervisor);
    const delivered = db.read.project(qcTarget.id, supervisor);
    assert(delivered.status === "delivered", "Project delivered to client successfully");
    assert(delivered.delivered_at !== null, "Delivery timestamp recorded");
    assert(delivered.delivery_note !== null, "Delivery note attached for client");
  }

  // -------------------------------------------------------------
  // Test 6: Approval, Disbursement & Section 194J TDS
  // -------------------------------------------------------------
  console.log("\n6. Testing Approval, Disbursement & TDS Calculation:");
  assert(db.computeTds(1_000_000, 500_000) === 0, "TDS is 0 when cumulative FY is below 50,000 INR threshold");
  assert(db.computeTds(4_800_000, 1_000_000) === 580_000, "TDS is 10% on full cumulative amount when crossing 50,000 INR threshold");
  assert(db.computeTds(4_800_000, 500_000) === 500_000, "Catch-up TDS on crossing never exceeds the payment itself");
  assert(db.computeTds(5_500_000, 500_000) === 50_000, "TDS is 10% on gross when FY before already exceeded threshold");

  const disbursements = db.read.disbursements("op-meera");
  assert(disbursements.length > 0, `Disbursement queue has ${disbursements.length} items`);

  const pendingItem = disbursements.find((d) => d.lines.some((l) => l.status === "queued"));
  assert(pendingItem !== undefined, "Found disbursement item with queued payout line");

  assert(Boolean(pendingItem), "Seed fixture present: pendingItem");
  if (pendingItem) {
    const queuedLine = pendingItem.lines.find((l) => l.status === "queued")!;
    assert(queuedLine.net_inr === queuedLine.gross_inr - queuedLine.tds_inr, "Net payable equals gross minus TDS");

    const expectedReserve = Math.max(0, percentOf(pendingItem.margin_inr, RESERVE_PERCENT_OF_MARGIN));
    assert(pendingItem.reserve_inr === expectedReserve, `Reserve calculated as ${RESERVE_PERCENT_OF_MARGIN}% of margin`);

    db.executePayout(queuedLine.project_doer_id, "op-meera");
    const updatedLine = db.read.disbursements("op-meera").flatMap((d) => d.lines).find((l) => l.project_doer_id === queuedLine.project_doer_id);
    assert(updatedLine?.status === "paid", "Disbursement line status updated to paid");
    assert(updatedLine?.provider_ref !== null, "Provider reference ID assigned to payment transaction");
    assert(updatedLine?.executed_by === "Meera Krishnan", "Executing operator recorded");
  }

  // -------------------------------------------------------------
  // Test 7: Support Ticket & Refund Workflow
  // -------------------------------------------------------------
  console.log("\n7. Testing Support Ticket & Refund Recommendation Workflow:");
  const openTicket = db.read.tickets("op-meera").find((t) => t.status === "new" && t.project_code);
  assert(openTicket !== undefined, `Found open support ticket: ${openTicket?.reference}`);

  assert(Boolean(openTicket), "Seed fixture present: openTicket");
  if (openTicket) {
    db.replyTicket(openTicket.id, "Thank you for contacting us. We are looking into your request.", "op-devika", false);
    const answered = db.read.ticket(openTicket.id, "op-meera");
    assert(answered.first_response_at !== null, "First response timestamp recorded on ticket");
    assert(answered.status === "in_progress", "Ticket transitioned to in_progress");

    db.recommendRefund(
      openTicket.id,
      { kind: "partial", amount: 5000, currency: "USD", note: "Delay caused minor inconvenience and missed schedule." },
      "op-devika",
    );
    const recommended = db.read.ticket(openTicket.id, "op-meera");
    assert(recommended.refund_recommendation !== null, "Refund recommendation recorded on ticket");

    const refunds = db.read.refunds("op-meera");
    const refundCase = refunds.find((r) => r.ticket_reference === openTicket.reference);
    assert(refundCase !== undefined, `Refund case queued for QQD execution: ${refundCase?.ticket_reference}`);

    if (refundCase && refundCase.project.id !== "unknown") {
      const targetProj = db.read.project(refundCase.project.id, "op-meera");
      db.decideLiability(refundCase.id, "not_at_fault", "Work was satisfactory and within agreed scope.", null, targetProj.supervisor_id ?? "op-kabir");
      db.executeRefund(refundCase.id, "op-meera");
      const executed = db.read.refunds("op-meera").find((r) => r.id === refundCase.id);
      assert(executed?.status === "executed", "Refund status updated to executed");
      assert(executed?.executed_at !== null, "Refund execution timestamp recorded");
    } else if (refundCase) {
      let needsFaultFirst = false;
      try {
        db.executeRefund(refundCase.id, "op-meera");
      } catch {
        needsFaultFirst = true;
      }
      assert(needsFaultFirst, "Refund blocked until supervisor fault decision exists");
    }
  }

  // -------------------------------------------------------------
  // Test 8: Doer Onboarding & Verification Call
  // -------------------------------------------------------------
  console.log("\n8. Testing Doer Onboarding & Level 1 Verification:");
  const vCase = db.read.verification("op-meera").find((v) => v.stage === "document_check");
  assert(vCase !== undefined, `Found verification case in document check: ${vCase?.doer_code}`);

  assert(Boolean(vCase), "Seed fixture present: vCase");
  if (vCase) {
    db.recordDocumentCheck(
      vCase.id,
      {
        documents: vCase.documents.map((d) => ({ ...d, legible: true, name_matches: true })),
        payout_name_matches: true,
      },
      "op-meera",
    );
    db.assignOnboarding(vCase.id, "op-kabir", "op-meera");
    let cState = db.read.verification("op-meera").find((v) => v.id === vCase.id)!;
    assert(cState.stage === "supervisor_call", "Case moved to supervisor_call stage");
    assert(cState.assigned_supervisor_id === "op-kabir", "Supervisor assigned for identity call");

    db.decideVerification(vCase.id, true, "", "op-kabir");
    cState = db.read.verification("op-meera").find((v) => v.id === vCase.id)!;
    assert(cState.stage === "verified", "Doer verification case completed as verified");

    const doer = db.read.doer(vCase.doer_id);
    assert(doer.verification_status === "verified", "Doer pool record marked as verified");
    assert(doer.level === 1, "Doer initialized at Level 1");
  }

  // -------------------------------------------------------------
  // Test 9: Safety Moderation Queue (held items)
  // -------------------------------------------------------------
  console.log("\n9. Testing Message Moderation Boundary:");
  const heldItems = db.read.held();
  assert(heldItems.length > 0, `Held moderation queue populated with ${heldItems.length} items`);

  if (heldItems.length > 0) {
    const itemToApprove = heldItems[0]!;
    db.moderate(itemToApprove.message.id, "approve", "op-meera");
    const msgs = db.read.messages(itemToApprove.message.project_id, itemToApprove.message.channel);
    const approvedMsg = msgs.find((m) => m.id === itemToApprove.message.id);
    assert(approvedMsg?.state === "approved", "Approved message state updated to approved");
    assert(approvedMsg?.moderated_by === "op-meera", "Moderating operator recorded");

    if (heldItems.length > 1) {
      const itemToRemove = heldItems[1]!;
      db.moderate(itemToRemove.message.id, "remove", "op-meera");
      const msgsAfter = db.read.messages(itemToRemove.message.project_id, itemToRemove.message.channel);
      const removedMsg = msgsAfter.find((m) => m.id === itemToRemove.message.id);
      assert(removedMsg?.state === "removed", "Removed message state updated to removed");
    }
  }

  // -------------------------------------------------------------
  // Test 10: Brief Redaction & PII Detection
  // -------------------------------------------------------------
  console.log("\n10. Testing Brief Redaction & PII Guard:");
  const piiFlags = detectBriefPii("Contact Priya Nambiar on +91 98200 11223 or priya@example.com", "Priya Nambiar");
  assert(piiFlags.includes("email address") && piiFlags.includes("phone number") && piiFlags.includes("client name"), "PII detector catches email, phone, and client name");
  const packProj = db.read.project("p-1270", "op-kabir");
  const briefFileId = packProj.attachments.find((a) => a.kind === "brief")?.id;
  db.updateDoerBrief(
    "p-1270",
    { doer_brief: "Wrapper design for 3 SKUs using attached dieline specifications.", attachment_visibility: briefFileId ? { [briefFileId]: false } : {} },
    "op-kabir",
  );
  const redactedProj = db.read.project("p-1270", "op-kabir");
  assert(Boolean(redactedProj.doer_brief), "Redacted doer brief saved on project");
  assert(briefFileId ? redactedProj.attachments.find((a) => a.id === briefFileId)?.doer_visible === false : true, "Brief file visibility toggle persisted");

  // -------------------------------------------------------------
  // Test 12: Post-Completion Doer Rating & Conduct Enforcement
  // -------------------------------------------------------------
  console.log("\n11. Testing Doer Rating & Conduct Enforcement:");
  const comp = db.read.project("p-1228", "op-kabir");
  const compDoer = comp.doers[0];
  assert(compDoer !== undefined, "Completed project assignment found for rating");
  assert(Boolean(compDoer), "Seed fixture present: compDoer");
  if (compDoer) {
    db.rateDoer("p-1228", { project_doer_id: compDoer.id, quality: 5, timeliness: 5, communication: 5, notes: "Delivered crisp vector files." }, "op-kabir");
    const rated = db.read.project("p-1228", "op-kabir");
    assert((rated.doer_ratings?.length ?? 0) === 1, "Supervisor post-completion doer rating recorded");
  }
  db.conductDoerAction("d-1011", { action: "warning", reason: "Missed 48 hour snapshot update twice on active project." }, "op-meera");
  const warnedDoer = db.read.doer("d-1011");
  assert((warnedDoer.warning_count ?? 0) >= 1, "QQD conduct warning recorded on doer profile");
  db.conductDoerAction("d-1011", { action: "review_cleared", reason: "Reviewed recent work with supervisor." }, "op-meera");
  assert(db.read.doer("d-1011").review_flagged === false, "QQD cleared review flag");

  // -------------------------------------------------------------
  // Test 13: Paid 4th+ Client Revision Flow
  // -------------------------------------------------------------
  console.log("\n12. Testing Paid 4th+ Client Revision Quoting Flow:");
  const revTarget = db.read.project("p-1231", "op-kabir");
  for (let i = 1; i <= FREE_REVISIONS; i++) {
    db.simulateClientRevision(revTarget.id, `Free revision round ${i}`);
    const sup = revTarget.supervisor_id ?? "op-kabir";
    db.simulateDoerSubmit(revTarget.id);
    const items = QC_CHECKLISTS[revTarget.category];
    const checks = Object.fromEntries(items.map((item) => [item.id, true]));
    db.saveQc(revTarget.id, { checks, custom_checks: [], notes: "QC passed" }, sup);
    db.addDeliverable(revTarget.id, `rev-${i}.pdf`, "deliverable", sup);
    db.deliver(revTarget.id, `Delivered revision ${i}`, sup);
  }
  db.requestPaidRevision(revTarget.id, "4th round technical restructure requested.");
  assert(db.read.project(revTarget.id, "op-meera").paid_revision_pending === true, "Paid 4th+ revision marked pending");
  // SPN-01: the paid change is its own record; the original quote, split and status stay put.
  const beforeChange = db.read.project(revTarget.id, "op-meera");
  const auditBefore = db.read.audit("op-meera").length;
  db.sendPaidRevisionQuote(
    revTarget.id,
    { amount: 15_000_00, currency: "INR", delivery_duration_hours: 24, note: "Add-on 4th revision round." },
    "op-meera",
  );
  const quotedChange = db.read.project(revTarget.id, "op-meera");
  const changeRec = quotedChange.change_requests?.find((c) => c.status === "quoted");
  assert(quotedChange.status === "delivered", "Paid change quote leaves the project delivered (no status rewrite)");
  assert(
    quotedChange.quote_amount_inr === beforeChange.quote_amount_inr &&
      quotedChange.margin_inr === beforeChange.margin_inr &&
      quotedChange.expected_doer_cost_inr === beforeChange.expected_doer_cost_inr &&
      quotedChange.quote_expires_at === beforeChange.quote_expires_at,
    "Paid change quote never touches the original quote or split",
  );
  assert(changeRec?.quote_amount_inr === 15_000_00, "Paid change quote is stored on its own change record");
  assert(db.read.audit("op-meera").length === auditBefore + 1 && db.read.audit("op-meera")[0]?.action === "change_quote_sent", "Paid change quote is audited");
  db.read.stalled("op-meera"); // runs the quote-expiry sweep
  assert(db.read.project(revTarget.id, "op-meera").status === "delivered", "Quote expiry sweep ignores paid change requests");
  db.simulatePayment(revTarget.id);
  const afterPaidRev = db.read.project(revTarget.id, "op-meera");
  assert(afterPaidRev.status === "in_progress" && afterPaidRev.revision_count === 4 && !afterPaidRev.paid_revision_pending, "Paid revision funded and reopened as revision #4");
  assert(afterPaidRev.quote_amount_inr === beforeChange.quote_amount_inr, "Paying the change keeps the original quote");
  assert(afterPaidRev.change_requests?.some((c) => c.id === changeRec?.id && c.status === "paid") ?? false, "Change record is marked paid");

  // -------------------------------------------------------------
  // Test 14: Pre-Doer Refund Fee Math & Chargeback Evidence Pack
  // -------------------------------------------------------------
  console.log("\n13. Testing Pre-Doer Refund Fee Deduction & Chargeback Evidence Pack:");
  const evidence = db.buildChargebackEvidence("p-1228", "op-meera");
  assert(evidence.project_code === "AX-001228" && Boolean(evidence.invoice_number) && evidence.brief.length > 0, "Chargeback evidence pack includes invoice, brief, and project metadata");

  const esc = db.escalateToSupport(
    "p-1270",
    { category: "refund_request", priority: "high", subject: "Client cancelled before doer assignment", body: "Client requested cancellation before any doer accepted." },
    "op-kabir",
  );
  db.recommendRefund(esc.id, { kind: "full", amount: 16_500_00, currency: "INR", note: "Pre-doer cancellation refund minus payment gateway fee." }, "op-devika");
  const preDoerRefund = db.read.refunds("op-meera").find((r) => r.ticket_reference === esc.reference);
  assert(Boolean(preDoerRefund && (preDoerRefund.gateway_fee_inr ?? 0) > 0), "Pre-doer refund recommendation computes gateway fee deduction");

  // -------------------------------------------------------------
  // Test 15: Supervisor 33% Payout & Payout Attention Queue
  // -------------------------------------------------------------
  console.log("\n14. Testing Supervisor 33% Payout & Attention Queue:");
  const disb = db.read.disbursements("op-meera");
  const withSup =
    disb.find((d) => d.supervisor_line?.status === "queued" && d.lines.some((l) => l.status === "queued")) ??
    disb.find((d) => d.supervisor_line?.status === "queued");
  assert(Boolean(withSup && withSup.supervisor_line && withSup.supervisor_line.gross_inr > 0), "Disbursement queue includes queued 33% supervisor line");
  assert(Boolean(withSup?.supervisor_line), "Seed fixture present: withSup?.supervisor_line");
  if (withSup?.supervisor_line) {
    const ledgerBefore = db.read.ledger("op-meera").length;
    db.paySupervisor(withSup.project.id, "op-meera");
    const updatedItem = db.read.disbursements("op-meera").find((d) => d.project.id === withSup.project.id);
    assert(updatedItem?.supervisor_line?.status === "paid", "Supervisor 33% payout marks supervisor line paid");
    assert(db.read.ledger("op-meera").length > ledgerBefore, "Supervisor payout writes immutable ledger entry");
  }
  const attention = db.read.payoutAttention("op-meera");
  assert(attention.payouts.some((po) => po.kind === "failed"), "Payout attention queue surfaces failed transfers for retry");
  assert(attention.reserves!.held_inr >= 0 && attention.reserves!.released_inr >= 0, "Payout attention reports reserve balances");

  // -------------------------------------------------------------
  // Test 16: Batch 3 PRD P1 Rules (SP-09..SP-15)
  // -------------------------------------------------------------
  console.log("\n15. Testing PRD P1 Rules (SP-09 to SP-15):");
  // SP-09: pre-doer refund executes without fault decision
  assert(Boolean(preDoerRefund), "Seed fixture present: preDoerRefund");
  if (preDoerRefund) {
    db.executeRefund(preDoerRefund.id, "op-meera");
    const execPreDoer = db.read.refunds("op-meera").find((r) => r.id === preDoerRefund.id);
    assert(execPreDoer?.status === "executed" && execPreDoer.liability_decision === "company_process", "Pre-doer refund executes without fault decision and records company responsibility");
    assert(Boolean(execPreDoer?.credit_note_number), "Refund execution assigns a credit note number");
  }

  // SP-11: category change and out-of-scope decline
  const quoteProj = db.read.projects("op-meera").find((pr) => pr.status === "awaiting_quote");
  assert(Boolean(quoteProj), "Seed fixture present: quoteProj");
  if (quoteProj) {
    const altCat = quoteProj.category === "research" ? "writing" : "research";
    db.changeProjectCategory(quoteProj.id, altCat, "op-meera");
    assert(db.read.project(quoteProj.id, "op-meera").category === altCat, "QQD can re-categorize an awaiting_quote project");
  }

  // SP-13: chargeback draws down held reserve and writes immutable ledger + audit entry
  const heldBeforeCb = db.read.payoutAttention("op-meera").reserves?.held_inr ?? 0;
  assert(heldBeforeCb > 10_000, "Seed holds a reserve large enough for the chargeback check");
  {
    const reserveProject = db.read.projects("op-meera").find((pr) => pr.status === "completed");
    assert(Boolean(reserveProject), "Seed has a completed project for the chargeback check");
    if (reserveProject) {
      db.recordChargeback(reserveProject.id, 10_000, "dp_QA001", "Simulated cardholder dispute for QA check", "op-meera");
      const heldAfterCb = db.read.payoutAttention("op-meera").reserves?.held_inr ?? -1;
      assert(heldAfterCb === Math.max(0, heldBeforeCb - 10_000), "Chargeback draws down held reserve");
      assert(db.read.ledger("op-meera").some((lg) => lg.type === "chargeback" && lg.provider_ref === "dp_QA001"), "Chargeback writes immutable ledger row");
    }
  }

  // SP-12: deliverable stays hidden from client until client approves
  const inRev = db.read.projects("op-meera").find((pr) => pr.status === "in_review");
  assert(Boolean(inRev), "Seed fixture present: inRev");
  if (inRev) {
    db.addDeliverable(inRev.id, "final-deliverable-qa.pdf", "deliverable", "op-meera"); // Also verifies SP-14 QQD action
    if (requiresQualityReport(inRev)) {
      db.addDeliverable(inRev.id, "originality-qa.pdf", "quality_report", "op-meera");
    }
    const items = qcChecklistFor(inRev.category, inRev.category_raw);
    const checks = Object.fromEntries(items.map((item) => [item.id, true]));
    db.saveQc(inRev.id, { checks, custom_checks: [{ label: "QA verification", done: true }], notes: "QA clean", originality_pct: 98, ai_score_pct: 4 }, "op-meera");
    db.deliver(inRev.id, "Delivering via QQD authority check for client review.", "op-meera");
    const deliveredProj = db.read.project(inRev.id, "op-meera");
    const hiddenDeliv = deliveredProj.attachments.filter((a) => a.kind === "deliverable");
    assert(hiddenDeliv.length > 0 && hiddenDeliv.every((a) => !a.client_visible), "Delivered deliverables stay client_visible=false until approval");
    db.simulateClientApprove(inRev.id);
    const approvedProj = db.read.project(inRev.id, "op-meera");
    assert(approvedProj.attachments.some((a) => a.kind === "deliverable" && a.client_visible), "Client approval unlocks deliverable visibility");
  }

  // SP-15: cannot disable in-app notifications
  expectRejected(
    () => db.savePreferences("op-kabir", { notify_in_app: false, notify_email: true, notify_whatsapp: false, notify_push: false, quiet_from: null, quiet_to: null, urgent_breaks_quiet: true }),
    "In-app notifications cannot be disabled.",
    "In-app notifications cannot be disabled via preferences",
  );

  // -------------------------------------------------------------
  // Test 17: Batch 4 PRD P2 Rules (SP-18, SP-19, SP-20, SP-21, SP-25)
  // -------------------------------------------------------------
  console.log("\n16. Testing PRD P2 Rules (SP-18 to SP-25):");
  // SP-18: conduct escalation defaults priority to high when omitted
  const liveKabirProj = db.read.projects("op-kabir").find((pr) => pr.status === "in_progress" && pr.supervisor_id === "op-kabir")!;
  assert(Boolean(liveKabirProj), "Found active Kabir-supervised project for P2 ticket tests");
  const conductTkt = db.escalateToSupport(
    liveKabirProj.id,
    { category: "conduct", subject: "Direct contact request observed", body: "Doer hinted at sharing an external messaging handle." },
    "op-kabir",
  );
  assert(conductTkt.priority === "high", "Conduct ticket escalation defaults priority to high");

  // SP-25: grantFreeRevision, expediteTicketProject, reissueInvoice
  db.grantFreeRevision(conductTkt.id, "op-devika");
  db.expediteTicketProject(conductTkt.id, "op-devika");
  const prevInv = db.read.project(liveKabirProj.id, "op-meera").invoice_number;
  db.reissueInvoice(conductTkt.id, "op-devika");
  const afterSupport = db.read.project(liveKabirProj.id, "op-meera");
  assert((afterSupport.extra_free_revisions ?? 0) >= 1 && afterSupport.urgency === "urgent", "Support complaint actions grant free revision and expedite project");
  assert(afterSupport.invoice_number !== prevInv && Boolean(afterSupport.invoice_number?.includes("-R")), "Reissuing invoice bumps invoice revision suffix");

  // SP-19: captured gateway_fee_inr is recorded at payment and overrides fallback on refund
  const qProj = db.read.projects("op-meera").find((pr) => pr.status === "awaiting_quote");
  assert(Boolean(qProj), "Seed fixture present: qProj");
  if (qProj) {
    db.sendQuote(qProj.id, { amount: 2_000_00, currency: "INR", delivery_duration_hours: 1, note: "Captured fee refund check" }, "op-meera");
    db.simulatePayment(qProj.id);
    db.assignSupervisor(qProj.id, "op-kabir", "op-meera");
    const paidQProj = db.read.project(qProj.id, "op-meera");
    assert(paidQProj.gateway_fee_inr === 4_000, "Payment settlement records captured gateway fee (2% demo default)");
    const feeTicket = db.escalateToSupport(qProj.id, { category: "refund_request", subject: "Refund fee check", body: "Client cancelled immediately after checkout; verify captured gateway fee." }, "op-kabir");
    assert(feeTicket.priority === "high", "Refund request escalation defaults priority to high");
    db.recommendRefund(feeTicket.id, { kind: "full", amount: 2_000_00, currency: "INR", note: "Full pre-doer refund minus actual captured payment fee." }, "op-devika");
    const rf = db.read.refunds("op-meera").find((r) => r.ticket_reference === feeTicket.reference);
    assert(rf?.gateway_fee_inr === 4_000, "Refund uses captured gateway_fee_inr instead of hardcoded 2.5%");
  }

  // SP-20: per-doer completion report seeded on training modules
  const withPerDoer = db.read.training().filter((m) => (m.completion_by_doer?.length ?? 0) > 0);
  assert(withPerDoer.length > 0, "Training modules expose per-doer completion reports");

  // SP-21: 2h sourcing SLA unlocks open pool and self-assign fallback even with 0 failed offers
  const staleSourcingUnlocked = isSourcingFallbackUnlocked({ failed_offer_count: 0, supervisor_assigned_at: new Date(Date.now() - 2.5 * 3_600_000).toISOString() });
  const freshSourcingLocked = isSourcingFallbackUnlocked({ failed_offer_count: 0, supervisor_assigned_at: new Date(Date.now() - 30 * 60_000).toISOString() });
  assert(staleSourcingUnlocked && !freshSourcingLocked, "Sourcing fallback unlocks after 2h SLA while remaining locked earlier");

  // Blocker: Working link gate before sending an offer (SP-28)
  expectRejected(
    () =>
      db.sendOffer(
        sourcingProject!.id,
        { doer_id: db.read.doers()[0]!.id, discipline: "other", payout_amount_inr: 100_000, scope_note: "No link", required_module_id: null, working_link: "", as_additional_part: true },
        "op-kabir",
      ),
    "Enter a full workspace URL starting with https://",
    "sendOffer blocks sending an offer without a valid working_link",
  );

  // Blocker: Refund maths (pre-doer full refund = cash paid minus gateway fee; credits restored separately)
  const { computeRefundBreakdown } = await import("../src/lib/margin");
  const breakdown = computeRefundBreakdown({
    quoteInr: 10_000_00,
    creditsAppliedInr: 2_000_00,
    gatewayFeeInr: 200_00,
    requestedAmountInr: 10_000_00,
    kind: "full",
    preDoer: true,
  });
  assert(
    breakdown.cashPaidInr === 8_000_00 && breakdown.cashRefundInr === 7_800_00 && breakdown.creditsRestoredInr === 2_000_00,
    "Pre-doer full refund equals cash paid minus gateway fee, with credits restored separately",
  );

  // Major: QQD appoint & revoke staff + 409 cross-surface email conflict
  const appointed = db.appointOperator(
    { full_name: "Neha Test", email: "neha.test@assignx.in", segment: "support", reason: "Adding weekend support coverage" },
    "op-meera",
  );
  assert(appointed.segment === "support", "QQD can appoint Support operator");
  expectRejected(
    () => db.appointOperator({ full_name: "Dup", email: "neha.test@assignx.in", segment: "supervisor", reason: "Duplicate check" }, "op-meera"),
    "This email already belongs to another account.",
    "Appointing an existing email is rejected",
  );
  db.revokeOperator(appointed.id, "Coverage rotation ended", "op-meera");
  assert(!db.read.operators().some((o) => o.id === appointed.id), "QQD can revoke Support operator");

  console.log("\n15. Quality oversight (order, split, rejections, conduct, reports, words, training):");
  {
    // Order: no supervisor before payment.
    const unpaid = db.read.projects("op-meera").find((p) => p.status === "awaiting_payment");
    if (unpaid) expectRejected(() => db.assignSupervisor(unpaid.id, "op-farhan", "op-meera"), "has not paid", "Supervisor cannot be allotted before the client pays");
    const quotePending = db.read.projects("op-meera").find((p) => p.status === "awaiting_quote");
    if (quotePending) expectRejected(() => db.assignSupervisor(quotePending.id, "op-farhan", "op-meera"), "Send the quote first", "Supervisor cannot be allotted before the quote");
    expectRejected(() => db.assignSupervisor("p-1276", "op-farhan", "op-kabir"), "", "Only QQD allots supervisors");

    // Split is 33 / 33 / 34.
    const { revenueSplit } = await import("../src/lib/margin");
    const sp = revenueSplit(100_000_00);
    assert(sp.supervisor === 33_000_00 && sp.doer === 33_000_00 && sp.platform === 34_000_00, "Quote splits 33% supervisor, 33% doer pool, 34% AssignX");

    // Bad words: whole words only, masked.
    const { findBadWords, maskBadWords } = await import("../src/lib/bad-words");
    assert(findBadWords("This is bullshit, chutiya").join(",") === "bullshit,chutiya", "Abusive English and Hinglish words are found");
    assert(findBadWords("Classic assessment of Scunthorpe shitake").length === 0, "Words inside other words are not flagged");
    assert(maskBadWords("what the fuck") === "what the f***", "Flagged words are masked");
    const before = db.readLanguageFlags("op-meera").length;
    db.sendMessage("p-1259", "internal", "Stop this bakwas, you idiot bastard", "op-kabir");
    const flags = db.readLanguageFlags("op-meera");
    assert(flags.length === before + 1 && Boolean(flags[0]?.masked_words.includes("b******")) && !!flags[0]?.masked_words.includes("b******"), "A chat message with abusive words is logged for QQD, not blocked");

    // Two client rejections flag the project for QQD.
    const delivered = db.read.projects("op-meera").find((p) => p.status === "delivered" && (p.client_rejection_count ?? 0) === 0 && p.revision_count === 0);
    if (delivered) {
      db.simulateClientRevision(delivered.id, "Wrong colours");
      assert(!db.readRecheck("op-meera").some((p) => p.id === delivered.id), "One rejection does not flag the project");
    }
    assert(db.readRecheck("op-meera").some((p) => (p.client_rejection_count ?? 0) >= 2), "Projects sent back twice are in the QQD re-check list");
    const flagged = db.readRecheck("op-meera")[0];
    if (flagged) {
      db.clearRecheck(flagged.id, "Checked files and the doer brief", "op-meera");
      assert(!db.readRecheck("op-meera").some((p) => p.id === flagged.id), "QQD can clear a re-check");
    }

    // Conduct: rule break, suspend, remove; removed supervisors cannot be allotted.
    db.conductSupervisorAction("op-farhan", { action: "rule_break", reason: "Shared a personal number with a doer." }, "op-meera");
    const farhan = db.readQuality("op-meera").supervisors.find((s) => s.id === "op-farhan");
    assert(farhan?.strikes === 1, "QQD can record a rule break on a supervisor");
    db.conductSupervisorAction("op-farhan", { action: "removed", reason: "Repeated rule breaks after a warning." }, "op-meera");
    const paid = db.read.projects("op-meera").find((p) => p.status === "in_progress" && p.paid_at && !p.supervisor_id);
    if (paid) expectRejected(() => db.assignSupervisor(paid.id, "op-farhan", "op-meera"), "was removed", "A removed supervisor cannot be allotted");
    expectRejected(() => db.conductSupervisorAction("op-kabir", { action: "suspended", reason: "Testing access control." }, "op-kabir"), "", "Supervisors cannot run conduct actions");
    db.recordDoerRuleBreak("d-1011", "Asked the client for a direct number.", "op-meera");
    assert((db.readQuality("op-meera").doers.find((d) => d.id === "d-1011")?.strikes ?? 0) >= 1, "QQD can record a rule break on a doer");

    // Misconduct report from the supervisor lands with QQD.
    const p1259 = db.read.project("p-1259", "op-kabir");
    const pd = p1259?.doers[0];
    if (pd) {
      const e = db.raiseEscalation("p-1259", { project_doer_id: pd.id, reason: "Doer was rude to the client in chat.", call_requested: true }, "op-kabir");
      assert(db.readEscalations("op-meera").some((x) => x.id === e.id && x.call_requested && x.supervisor_phone), "Supervisor report reaches QQD with a call request and phone");
      db.resolveEscalation(e.id, "Called Kabir and warned the doer", "op-meera");
      assert(db.readEscalations("op-meera").find((x) => x.id === e.id)?.status === "resolved", "QQD can close a doer report");
    }

    // Reviews both ways are visible to QQD.
    const q = db.readQuality("op-meera");
    assert(q.supervisors.some((s) => s.reviews.length > 0), "QQD sees doer reviews of supervisors");

    // Supervisor training.
    db.assignSupervisorTraining("tm-3", ["op-kabir"], "op-meera");
    const mine = db.readMyTraining("op-kabir");
    assert(mine.some((m) => m.id === "tm-3" && m.assigned_to_me) && !mine.some((m) => m.audience === "doer"), "Supervisors see their assigned trainings and no doer-only ones");
    db.completeSupervisorTraining("tm-3", "op-kabir");
    assert(db.readMyTraining("op-kabir").find((m) => m.id === "tm-3")?.done_by_me === true, "Supervisors can complete a training");
  }

  console.log("\n11. Doer resumes and portfolios (ASK-QA-007):");
  {
    const pending = db.readResumeReviews("op-meera");
    assert(pending.length >= 3 && pending.every((r) => r.status === "pending"), "QQD sees pending resume and portfolio submissions");
    assert(pending.some((r) => r.file?.mime_type === "application/pdf") && pending.some((r) => r.file?.mime_type.startsWith("image/") && r.links.length === 2) && pending.some((r) => !r.file && r.links.length > 0), "Seed has a PDF, an image with links, and links only");
    expectRejected(() => db.readResumeReviews("op-kabir"), "", "Supervisors cannot read resume reviews");
    expectRejected(() => db.decideResumeReview("rr-1", "approved", "", "op-kabir"), "", "Supervisors cannot approve resumes");
    expectRejected(() => db.decideResumeReview("rr-2", "changes", "short", "op-meera"), "what to change", "Asking for changes needs a note");
    const auditBefore = db.read.audit("op-meera").length;
    db.decideResumeReview("rr-1", "approved", "", "op-meera");
    db.decideResumeReview("rr-2", "changes", "The image is cut off. Upload the full resume.", "op-meera");
    const all = db.readResumeReviews("op-meera", "all");
    assert(all.find((r) => r.id === "rr-1")?.status === "approved", "QQD can approve a resume");
    const changed = all.find((r) => r.id === "rr-2");
    assert(changed?.status === "changes" && Boolean(changed.note?.includes("cut off")), "Ask for changes keeps the note for the doer");
    assert(!db.readResumeReviews("op-meera").some((r) => r.id === "rr-1" || r.id === "rr-2"), "Reviewed items leave the pending list");
    expectRejected(() => db.decideResumeReview("rr-1", "changes", "Changed my mind about this", "op-meera"), "already reviewed", "A reviewed item cannot be decided twice");
    assert(db.read.audit("op-meera").length >= auditBefore + 2, "Both decisions are in the audit log");
    const { safeHttpsLink } = await import("../src/lib/safe-url");
    assert(safeHttpsLink("https://github.com/x") !== null && safeHttpsLink("http://x.com") === null && safeHttpsLink("javascript:alert(1)") === null, "Only https portfolio links are clickable");
  }

  console.log(`\n=================================================`);
  console.log(`QA Phase 2 Summary: ${passed} passed, ${failed} failed`);
  console.log(`=================================================\n`);

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Unhandled error during QA Phase 2:", err);
  process.exit(1);
});
