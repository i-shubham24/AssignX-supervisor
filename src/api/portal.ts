/**
 * Portal api: one function per backend endpoint.
 *
 * Signatures here are the contract the screens use. Inputs and outputs use the shapes in
 * src/types/domain.ts. The `actor` argument exists only for the demo store; the real
 * endpoints derive the actor from the session and must never trust a client value.
 *
 * Live mode (`env.backendMode === "rest"`):
 * - endpoints the backend has today go through `./rest-adapter`;
 * - planned endpoints go through `./contract`, which sends exactly the shape in
 *   backend-tickets.md (camelCase) and maps the response back;
 * - calls no ticket covers fail at once with "not connected yet" (`unplanned`).
 * Demo mode answers from the in-memory store in src/demo/db.ts.
 */
import type * as dbTypes from "@/demo/db";
import type { OfferInput, QuoteInput } from "@/demo/db";
import { loadDemoDb } from "@/demo/load";
import type {
  CategorySlug,
  Channel,
  DoerConductEntry,
  DoerLevel,
  HeldItem,
  HeldStats,
  Inbox,
  PayoutAttention,
  Project,
  ProjectDoer,
  QcRecord,
  RefundRequest,
  Segment,
  Ticket,
  TrainingModule,
  VerificationCase,
} from "@/types/domain";
import { call, POST } from "./client";
import { env } from "@/lib/env";
import { getErrorStatus, isNotConnected, notConnectedError, portalError } from "@/lib/user-error";
import { CATEGORY_SLUGS } from "@/lib/config";
import { revenueSplit } from "@/lib/margin";
import type { Minor } from "@/lib/money";
import * as restAdapter from "./rest-adapter";
import { CHAT_PAGE_SIZE } from "./message-pages";
import * as c from "./contract";
import { sendTicket, unplanned } from "./live";

const live = () => env.backendMode === "rest";
type DemoDb = Awaited<ReturnType<typeof loadDemoDb>>;
/** Demo store calls never touch the network; the endpoint is a label only. */
const DEMO = POST("demo");
const demoCall = <T>(fn: (db: DemoDb) => T | Promise<T>, latency = 180): Promise<T> => call(DEMO, async () => fn(await loadDemoDb()), latency);

/* Reads ------------------------------------------------------------- */

/** PRT-002 supervisor list (the pick list for assignment and onboarding). */
export const fetchOperators = async () =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.supervisorsRequest())), c.mapSupervisor) : demoCall((db) => db.read.operators());

/**
 * PRT-001 queues. The portal partitions one project list on screen, so live mode reads
 * every project queue the segment may see and merges them. One failing queue does not hide
 * the others; if none is connected the screen shows "not connected yet".
 */
export const fetchProjects = async (actor: string, segment?: Segment | null): Promise<Project[]> => {
  if (!live()) return demoCall((db) => db.read.projects(actor), 220);
  const queues: readonly string[] = segment ? c.PROJECT_QUEUES[segment] : [];
  if (!queues.length) throw notConnectedError();
  // `GET /chat/inbox` (CH-004) is on the backend today: it carries unread counts, and it stands
  // in for the queues (as chat-only projects) until PRT-001 is connected.
  const [settled, inbox] = await Promise.all([
    Promise.allSettled(queues.map((q) => sendTicket(c.queueRequest(q)))),
    restAdapter.fetchRestInboxItems().then(
      (items) => ({ ok: true as const, items }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
  ]);
  const ok = settled.filter((r): r is PromiseFulfilledResult<unknown> => r.status === "fulfilled");
  if (!ok.length) {
    const allMissing = settled.every((r) => r.status === "rejected" && isNotConnected(r.reason));
    if (allMissing && inbox.ok) return restAdapter.mapInboxProjects(inbox.items, { supervisorId: segment === "supervisor" ? actor : null });
    const first = settled[0];
    throw first && first.status === "rejected" ? first.reason : notConnectedError();
  }
  const unread = inbox.ok ? restAdapter.inboxUnread(inbox.items) : new Map<string, { client: number; internal: number }>();
  const byId = new Map<string, Project>();
  for (const r of ok)
    for (const p of c.mapRows(c.itemsOf(r.value), c.mapQueueRow)) {
      const counts = unread.get(p.id);
      byId.set(p.id, counts ? { ...p, unread_client: counts.client, unread_internal: counts.internal } : p);
    }
  return [...byId.values()];
};

/** No ticket defines a staff project detail, so live mode opens the chats only (ASK-PRT-001-detail). */
export const fetchProject = (id: string, actor: string) =>
  live() ? restAdapter.fetchRestChatProject(id) : demoCall((db) => db.read.project(id, actor));

/** SP-22: one page of chat history, newest first; pass the previous `nextCursor` as `before`. */
export const fetchMessagePage = (projectId: string, channel: Channel, before: string | null = null, limit = CHAT_PAGE_SIZE) =>
  live() ? restAdapter.fetchRestMessagePage(projectId, channel, before, limit, { markRead: true }) : demoCall((db) => db.read.messagePage(projectId, channel, before, limit), 140);
export const fetchHeld = () => (live() ? restAdapter.fetchRestHeld() : demoCall((db) => db.read.held()));

/** Threads with unread counts. Demo: the seeded per-project counts. */
export const fetchInbox = (actor: string): Promise<Inbox> =>
  live()
    ? restAdapter.fetchRestInbox()
    : demoCall((db) => {
        const items = db.read.projects(actor).flatMap((p) =>
          (["client", "internal"] as const).map((channel) => ({
            projectId: p.id,
            projectCode: p.code,
            title: p.title,
            channel,
            unreadCount: channel === "client" ? p.unread_client : p.unread_internal,
            lastPreview: null,
            lastAt: null,
            lastSender: null,
          })),
        );
        return { items, totalUnread: items.reduce((n, i) => n + i.unreadCount, 0) };
      });

/** Marks a thread read on the server. The demo keeps no read markers. */
export const markThreadRead = (projectId: string, channel: Channel, lastReadMessageId: string) =>
  live() ? restAdapter.markRestThreadRead(projectId, channel, lastReadMessageId) : Promise.resolve();

/** Held-queue counts: the server's in live mode, worked out from the demo queue otherwise. */
export const fetchHeldStats = (): Promise<HeldStats> =>
  live() ? restAdapter.fetchRestHeldStats() : demoCall((db) => heldStatsFrom(db.read.held()));

/** Stats for a held list, by the 15 minute moderation SLA. */
export function heldStatsFrom(items: ReadonlyArray<Pick<HeldItem, "message">>, now = Date.now()): HeldStats {
  const ages = items.map((h) => Math.max(0, Math.floor((now - Date.parse(h.message.created_at)) / 1000)));
  const byReason = { contact_details: 0, identity_reveal: 0, screening_unavailable: 0 };
  for (const h of items) {
    const r = h.message.held_reason;
    if (r && r in byReason) byReason[r as keyof typeof byReason] += 1;
  }
  return {
    count: items.length,
    oldestAgeSeconds: ages.length ? Math.max(...ages) : null,
    overdueCount: ages.filter((a) => a >= 15 * 60).length,
    byReason,
  };
}
export const fetchDoers = async () =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.doersRequest())), c.mapDoerRow) : demoCall((db) => db.read.doers());
export const fetchDoer = async (id: string) => {
  if (!live()) return demoCall((db) => db.read.doer(id));
  const doer = c.mapDoerRow(await sendTicket<c.DoerRow>(c.doerRequest(id)));
  if (!doer) throw portalError("That doer was not found.");
  return doer;
};
export const fetchDoerProjects = (id: string, actor: string) =>
  live() ? unplanned("fetchDoerProjects") : demoCall((db) => db.read.doerProjects(id, actor));
export const fetchTickets = async (actor: string) =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.ticketsRequest())), c.mapTicketRow) : demoCall((db) => db.read.tickets(actor));
export const fetchTicket = async (id: string, actor: string) => {
  if (!live()) return demoCall((db) => db.read.ticket(id, actor));
  const t = c.mapTicketRow(await sendTicket<c.TicketRow>(c.ticketRequest(id)));
  if (!t) throw portalError("That ticket was not found.");
  return t;
};
export const fetchVerification = async (actor: string) =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.verificationsRequest())), c.mapVerificationRow) : demoCall((db) => db.read.verification(actor));
export const fetchRefunds = async (actor: string) =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.refundsRequest())), c.mapRefundRow) : demoCall((db) => db.read.refunds(actor));
export const fetchTraining = async () =>
  live() ? c.mapRows(c.itemsOf(await sendTicket(c.trainingListRequest())), c.mapTrainingRow) : demoCall((db) => db.read.training());
/** PRT-016 has a list but no single-module read, so live mode picks the module from the list. */
export const fetchTrainingModule = async (id: string) => {
  if (!live()) return demoCall((db) => db.read.trainingModule(id));
  const found = (await fetchTraining()).find((m) => m.id === id);
  if (!found) throw portalError("That module was not found.");
  return found;
};
export const fetchApplications = () => (live() ? unplanned("fetchApplications") : demoCall((db) => db.read.applications()));
export const fetchWorkspaceLogins = async () =>
  live()
    ? c.mapRows(c.itemsOf(await sendTicket(c.workspaceIdentitiesRequest())), c.mapWorkspaceIdentity)
    : demoCall((db) => db.read.workspaceLogins());
/** QT-002 is read one category at a time. */
export const fetchRateBands = async () => {
  if (!live()) return demoCall((db) => db.read.rateBands());
  const settled = await Promise.allSettled(CATEGORY_SLUGS.map(async (cat) => c.mapRateReference(await sendTicket(c.rateReferenceRequest(cat)), cat)));
  const ok = settled.filter((r): r is PromiseFulfilledResult<ReturnType<typeof c.mapRateReference>> => r.status === "fulfilled");
  const first = settled[0];
  if (!ok.length && first?.status === "rejected") throw first.reason;
  return ok.flatMap((r) => r.value);
};
export const fetchLedger = (actor: string, projectId?: string) =>
  live()
    ? unplanned("fetchLedger")
    : demoCall((db) => {
        const entries = db.read.ledger(actor);
        return projectId ? entries.filter((e) => e.project_code === projectId) : entries;
      });
export const fetchAuditLog = (actor: string) => (live() ? unplanned("fetchAuditLog") : demoCall((db) => db.read.audit(actor)));
/** OPS-001 `GET /portal/sla-breaches?open=true`. */
export const fetchStalled = async (actor: string) =>
  live()
    ? c.mapRows(c.itemsOf(await sendTicket(c.slaBreachesRequest())), (row: c.SlaBreachRow) => c.mapSlaBreach(row))
    : demoCall((db) => db.read.stalled(actor), 120);
export const fetchActivity = () => (live() ? unplanned("fetchActivity") : demoCall((db) => db.read.activity(), 120));
export const fetchNotifications = (segment: Segment) =>
  live() ? restAdapter.fetchRestNotifications() : demoCall((db) => db.read.notifications(segment), 120);
/** PO-001 disbursement queue: queued and failed payouts, one item per project. */
export const fetchDisbursements = async (actor: string) => {
  if (!live()) return demoCall((db) => db.read.disbursements(actor));
  const [queued, failed] = await Promise.all([sendTicket(c.payoutsRequest("queued")), sendTicket(c.payoutsRequest("failed"))]);
  const byProject = new Map<string, NonNullable<ReturnType<typeof c.mapPayoutItem>>>();
  for (const item of [...c.mapRows(c.itemsOf(queued), c.mapPayoutItem), ...c.mapRows(c.itemsOf(failed), c.mapPayoutItem)]) {
    const prev = byProject.get(item.project.id);
    if (prev) prev.lines.push(...item.lines.filter((l) => !prev.lines.some((x) => x.payout_id === l.payout_id)));
    else byProject.set(item.project.id, item);
  }
  return [...byProject.values()];
};
/**
 * Live mode: failed payouts (PO-001 `status=failed`) and failed refunds (RF-001). The reserve
 * read is admin-only in PO-003, so reserves stay empty until QQD gets a read (ASK-PO-003-read).
 */
export const fetchPayoutAttention = async (actor: string): Promise<PayoutAttention> => {
  if (!live()) return demoCall((db) => db.read.payoutAttention(actor));
  const [failedPayouts, failedRefunds] = await Promise.all([sendTicket(c.payoutsRequest("failed")), sendTicket(c.refundsRequest("failed"))]);
  const payouts = c.mapRows(c.itemsOf(failedPayouts), c.mapPayoutItem).flatMap((item) =>
    item.lines.map((l) => ({
      id: l.payout_id ?? l.project_doer_id,
      kind: "failed" as const,
      project_id: item.project.id,
      project_code: item.project.code,
      role: "doer" as const,
      payee: l.doer_code,
      project_doer_id: l.payout_id ?? l.project_doer_id,
      gross_inr: l.gross_inr,
      tds_inr: l.tds_inr,
      net_inr: l.net_inr,
      status: l.status,
      reason: l.failure_reason,
      attempts: 1,
      updated_at: item.triggered_at,
    })),
  );
  const refunds = c.mapRows(c.itemsOf(failedRefunds), c.mapRefundRow).map((r) => ({
    id: r.id,
    kind: "failed" as const,
    project_id: r.project.id,
    project_code: r.project.code,
    amount_inr: r.amount,
    reason: r.failure_reason ?? null,
    status: r.status,
  }));
  return { payouts, refunds, reserves: null };
};

/** PRT-008: the checklist template comes from the server per project category. Demo uses config. */
export const fetchQcTemplate = async (projectId: string): Promise<c.QcTemplate | null> =>
  live() ? c.mapQcTemplate(await sendTicket(c.qcReadRequest(projectId))) : null;

/* QQD --------------------------------------------------------------- */

export const sendQuote = (projectId: string, input: QuoteInput, actor: string, idempotencyKey?: string, expectedVersion = 0) =>
  live()
    ? sendTicket(
        c.quoteRequest(projectId, {
          amount: input.amount,
          delivery_duration_hours: input.delivery_duration_hours,
          note: input.note,
          // The 33% doer pool is the expected doer cost (PM split).
          expected_doer_cost_inr: revenueSplit(input.amount).doer,
          expected_version: expectedVersion,
        }),
        idempotencyKey,
      )
    : demoCall((db) => db.sendQuote(projectId, input, actor), 420);
export const changeProjectCategory = (projectId: string, category: Parameters<typeof dbTypes.changeProjectCategory>[1], actor: string) =>
  live() ? unplanned("changeProjectCategory") : demoCall((db) => db.changeProjectCategory(projectId, category, actor));
/** QT-001 cancel: `reason` is a code, `clientMessage` is what the client reads. */
export const declineProject = (projectId: string, reason: string, actor: string) =>
  live() ? sendTicket(c.cancelProjectRequest(projectId, "out_of_scope", reason)) : demoCall((db) => db.declineProject(projectId, reason, actor));
export const recordChargeback = (projectId: string, amountInr: number, reference: string, reason: string, actor: string) =>
  live() ? unplanned("recordChargeback") : demoCall((db) => db.recordChargeback(projectId, amountInr, reference, reason, actor));
export const assignSupervisor = (projectId: string, supervisorId: string, actor: string) =>
  live() ? sendTicket(c.assignSupervisorRequest(projectId, supervisorId)) : demoCall((db) => db.assignSupervisor(projectId, supervisorId, actor));
/**
 * PO-001 execute. QQD confirms the exact net amount it saw, so a stale screen cannot pay a
 * different figure. The payout screen keeps this disabled in live mode until a step-up
 * endpoint exists (SPN-03, ASK-PO-001-step-up).
 */
export const executePayout = (payoutId: string, actor: string, idempotencyKey?: string, confirmNetInr?: Minor) =>
  live()
    ? sendTicket(c.executePayoutRequest(payoutId, c.requireValue(confirmNetInr ?? null, "Reload the queue to confirm the amount.")), idempotencyKey)
    : demoCall((db) => db.executePayout(payoutId, actor), 600);
/** PO-002 retry of a failed payout (demo: the same execute path). */
export const retryPayout = (payoutId: string, actor: string, idempotencyKey?: string) =>
  live() ? sendTicket(c.retryPayoutRequest(payoutId), idempotencyKey) : demoCall((db) => db.executePayout(payoutId, actor), 600);
export const paySupervisor = (projectId: string, actor: string) =>
  live() ? unplanned("paySupervisor") : demoCall((db) => db.paySupervisor(projectId, actor), 600);
export const executeRefund = (refundId: string, actor: string, idempotencyKey?: string, confirmAmount?: Minor) =>
  live()
    ? sendTicket(c.executeRefundRequest(refundId, c.requireValue(confirmAmount ?? null, "Reload the refund to confirm the amount.")), idempotencyKey)
    : demoCall((db) => db.executeRefund(refundId, actor), 600);
export const rejectRefund = (refundId: string, reason: string, actor: string) =>
  live() ? sendTicket(c.rejectRefundRequest(refundId, reason)) : demoCall((db) => db.rejectRefund(refundId, reason, actor));
export const resolveStuckRefund = (refundId: string, wentThrough: boolean, razorpayRefundId: string | null, actor: string) =>
  live() ? unplanned("resolveStuckRefund") : demoCall((db) => db.resolveStuckRefund(refundId, wentThrough, razorpayRefundId, actor));
/**
 * Saves the per-document ticks. PRT-014 records the document check as one decision together
 * with the onboarding supervisor, so live mode has nothing to save here (ASK-PRT-014-partial).
 */
export const recordDocumentCheck = (caseId: string, patch: Pick<VerificationCase, "documents" | "payout_name_matches">, actor: string) =>
  live() ? unplanned("recordDocumentCheck") : demoCall((db) => db.recordDocumentCheck(caseId, patch, actor));
/** PRT-014 document-check `ok`, naming the supervisor for the identity call. */
export const assignOnboarding = (caseId: string, supervisorId: string, actor: string, check?: Pick<VerificationCase, "documents" | "payout_name_matches">) =>
  live()
    ? sendTicket(c.documentCheckRequest(caseId, "ok", null, supervisorId))
    : demoCall((db) => {
        if (check) db.recordDocumentCheck(caseId, check, actor);
        return db.assignOnboarding(caseId, supervisorId, actor);
      });
/** PRT-014: QQD rejects at the document check; the supervisor decides after the identity call. */
export const decideVerification = (caseId: string, approve: boolean, reason: string, actor: string, stage?: VerificationCase["stage"]) =>
  live()
    ? sendTicket(
        stage === "document_check" || stage === "awaiting_supervisor"
          ? c.documentCheckRequest(caseId, approve ? "ok" : "reject", approve ? null : reason, null)
          : c.confirmIdentityRequest(caseId, approve, reason),
      )
    : demoCall((db) => db.decideVerification(caseId, approve, reason, actor));
export const createModule = (input: Pick<TrainingModule, "title" | "description" | "audience" | "categories" | "has_assessment">, actor: string) =>
  live() ? sendTicket<c.TrainingRow>(c.createTrainingRequest(input)).then((r) => c.requireValue(c.mapTrainingRow(r), "The module was saved but could not be read back. Reload the page.")) : demoCall((db) => db.createModule(input, actor));
export const updateModule = (id: string, patch: Parameters<typeof dbTypes.updateModule>[1], actor: string) =>
  live() ? sendTicket<c.TrainingRow>(c.updateTrainingRequest(id, patch)).then((r) => c.requireValue(c.mapTrainingRow(r), "The module was saved but could not be read back. Reload the page.")) : demoCall((db) => db.updateModule(id, patch, actor), 400);
export const reopenQuote = (projectId: string, actor: string) =>
  live() ? unplanned("reopenQuote") : demoCall((db) => db.reopenQuote(projectId, actor));
/** PRT-015 verify. A rejection has no planned route (ASK-PRT-015-status). */
export const decideSupervisorApplication = (id: string, approve: boolean, reason: string, actor: string) =>
  live()
    ? approve
      ? sendTicket(c.verifyStaffRequest(id, reason))
      : unplanned("rejectSupervisorApplication")
    : demoCall((db) => db.decideSupervisorApplication(id, approve, reason, actor));
export const updateApplicationChecks = (id: string, patch: { id_checked: boolean; interview_done: boolean }, actor: string) =>
  live() ? unplanned("updateApplicationChecks") : demoCall((db) => db.updateApplicationChecks(id, patch, actor), 120);
export const appointOperator = (
  input: { full_name: string; email: string; segment: "supervisor" | "support"; categories?: Parameters<typeof dbTypes.appointOperator>[0]["categories"]; reason: string },
  actor: string,
) => (live() ? sendTicket(c.appointStaffRequest(input)) : demoCall((db) => db.appointOperator(input, actor)));
export const revokeOperator = (operatorId: string, reason: string, actor: string) =>
  live() ? unplanned("revokeOperator") : demoCall((db) => db.revokeOperator(operatorId, reason, actor));
export const addWorkspaceLogins = (count: number, actor: string) =>
  live() ? unplanned("addWorkspaceLogins") : demoCall((db) => db.addWorkspaceLogins(count, actor));
/** PRT-016 publish or archive. Moving back to draft has no planned route. */
export const setModuleState = (id: string, next: TrainingModule["state"], actor: string) =>
  live()
    ? next === "draft"
      ? unplanned("setModuleDraft")
      : sendTicket(c.trainingStateRequest(id, next))
    : demoCall((db) => db.setModuleState(id, next, actor));

/* Supervisor -------------------------------------------------------- */

/** PRT-004 offer. In the ticket the working link is set after acceptance (PRT-006), not on the offer. */
export const sendOffer = (projectId: string, input: OfferInput, actor: string) =>
  live() ? sendTicket(c.offerRequest(projectId, input)) : demoCall((db) => db.sendOffer(projectId, input, actor), 380);
export const withdrawOffer = (projectDoerId: string, actor: string, reason = "Withdrawn by the supervisor") =>
  live() ? sendTicket(c.withdrawOfferRequest(projectDoerId, reason)) : demoCall((db) => db.withdrawOffer(projectDoerId, actor));
export const openToPool = (projectId: string, actor: string, input?: { payout_amount_inr: Minor; discipline: CategorySlug; scope_note: string }) =>
  live()
    ? sendTicket(c.openPoolRequest(projectId, c.requireValue(input ?? null, "Set the payout for the open pool first.")))
    : demoCall((db) => db.openToPool(projectId, actor));
export const selfAssign = (projectId: string, actor: string, reason = "No qualified doer accepted the offers.") =>
  live() ? sendTicket(c.selfAssignRequest(projectId, reason)) : demoCall((db) => db.selfAssign(projectId, actor));
/** PRT-006 is per project and names the workspace identity to use. */
export const setWorkingLink = (projectDoerId: string, url: string, actor: string, ctx?: { projectId: string; workspaceIdentityId?: string | null }) =>
  live()
    ? sendTicket(
        c.workingLinkRequest(
          c.requireValue(ctx?.projectId ?? null, "Open the project to set the link."),
          projectDoerId,
          url,
          c.requireValue(ctx?.workspaceIdentityId ?? null, "Pick a workspace login for this doer first."),
        ),
      )
    : demoCall((db) => db.setWorkingLink(projectDoerId, url, actor));
export const updateProgress = (projectId: string, percent: number, label: string, actor: string) =>
  live() ? sendTicket(c.progressRequest(projectId, percent, label)) : demoCall((db) => db.updateProgress(projectId, percent, label, actor));
export const postSnapshot = (projectId: string, fileOrName: File | string, note: string, actor: string) =>
  live()
    ? sendTicket(c.snapshotRequest(projectId, typeof fileOrName === "string" ? null : fileOrName, note))
    : demoCall((db) => db.postSnapshot(projectId, typeof fileOrName === "string" ? fileOrName : fileOrName.name, note, actor), 500);
export const sendMessage = (
  projectId: string,
  channel: Channel,
  bodyText: string,
  actor: string,
  attachments: Array<string | File> = [],
  clientMessageId?: string,
) =>
  live()
    ? restAdapter.sendRestMessage(projectId, channel, bodyText, attachments, clientMessageId)
    : demoCall((db) => db.sendMessage(projectId, channel, bodyText, actor, attachments.map((a) => (typeof a === "string" ? a : a.name))), 160);
export const moderateMessage = (messageId: string, decision: "approve" | "remove", actor: string) =>
  live() ? restAdapter.moderateRestMessage(messageId, decision) : demoCall((db) => db.moderate(messageId, decision, actor));
export const moderateMessagesBulk = (messageIds: string[], decision: "approve" | "remove", actor: string) =>
  live()
    ? restAdapter.moderateRestMessagesBulk(messageIds, decision)
    : demoCall((db) => ({ count: db.moderateBulk(messageIds, decision, actor).count, failed: [] as Array<{ id: string; message: string }> }));
/** PRT-008 PUT. Custom checks for "Something else" need POST …/qc/items, which has no body yet. */
export const saveQc = (projectId: string, qc: Omit<QcRecord, "completed_at">, actor: string) => {
  if (!live()) return demoCall((db) => db.saveQc(projectId, qc, actor), 120);
  if (qc.custom_checks.length) return unplanned("addCustomQcItem");
  return sendTicket(c.qcSaveRequest(projectId, qc));
};
export const addDeliverable = (projectId: string, fileOrName: File | string, kind: "deliverable" | "quality_report", actor: string) => {
  if (!live()) return demoCall((db) => db.addDeliverable(projectId, typeof fileOrName === "string" ? fileOrName : fileOrName.name, kind, actor), 700);
  if (typeof fileOrName === "string") return Promise.reject(portalError("Choose the file to upload."));
  return sendTicket(c.uploadDeliverableRequest(projectId, fileOrName, kind));
};
export const removeAttachment = (projectId: string, attachmentId: string, actor: string, kind: "deliverable" | "quality_report" = "deliverable") =>
  live()
    ? kind === "quality_report"
      ? unplanned("removeQualityReport")
      : sendTicket(c.deleteDeliverableRequest(projectId, attachmentId))
    : demoCall((db) => db.removeAttachment(projectId, attachmentId, actor));
export const deliver = (projectId: string, note: string, actor: string) =>
  live() ? sendTicket(c.deliverRequest(projectId, note)) : demoCall((db) => db.deliver(projectId, note, actor), 500);
/** PRT-008 bounce names the assignment whose work has to change. */
export const sendBack = (projectId: string, reason: string, actor: string, projectDoerId?: string | null) =>
  live()
    ? sendTicket(c.bounceRequest(projectId, c.requireValue(projectDoerId ?? null, "Pick the doer to send this back to."), reason))
    : demoCall((db) => db.sendBack(projectId, reason, actor));
/** PRT-012 addresses a flag by its number on the project (1 to 3). */
export const respondToFlag = (projectId: string, flagId: string, message: string, actor: string, flagNumber?: number) =>
  live()
    ? sendTicket(c.flagRespondRequest(projectId, c.requireValue(flagNumber ?? null, "Reload the project and try again."), message))
    : demoCall((db) => db.respondToFlag(projectId, flagId, message, actor));
export const replaceDoer = (projectDoerId: string, reason: string, actor: string, projectId?: string) =>
  live()
    ? sendTicket(c.removeDoerRequest(c.requireValue(projectId ?? null, "Open the project to replace a doer."), projectDoerId, reason))
    : demoCall((db) => db.replaceDoer(projectDoerId, reason, actor));
export const fetchProjectHistory = (projectId: string, actor: string) =>
  live() ? unplanned("fetchProjectHistory") : demoCall((db) => db.projectHistory(projectId, actor), 120);
export const submitOwnWork = (projectId: string, actor: string) =>
  live() ? unplanned("submitOwnWork") : demoCall((db) => db.submitOwnWork(projectId, actor));
export const releasePayout = (projectId: string, actor: string, reason = "The client did not respond for 14 days after delivery.") =>
  live() ? sendTicket(c.releasePayoutRequest(projectId, reason)) : demoCall((db) => db.releasePayout(projectId, actor));
export const updateDoerBrief = (projectId: string, input: { doer_brief: string; attachment_visibility: Record<string, boolean> }, actor: string) =>
  live() ? sendTicket(c.doerBriefRequest(projectId, input)) : demoCall((db) => db.updateDoerBrief(projectId, input, actor));
export const rateDoer = (
  projectId: string,
  input: { project_doer_id: string; quality: number; timeliness: number; communication: number; notes: string },
  actor: string,
) => (live() ? sendTicket(c.rateDoerRequest(projectId, input)) : demoCall((db) => db.rateDoer(projectId, input, actor)));
/** DO-011 covers level changes only; warnings, suspension and removal are AdminX (AX-005). */
export const conductDoerAction = (doerId: string, input: { action: DoerConductEntry["action"]; level?: DoerLevel; reason: string }, actor: string) =>
  live()
    ? (input.action === "promoted" || input.action === "demoted") && input.level
      ? sendTicket(c.doerLevelRequest(doerId, input.level, input.reason))
      : unplanned("conductDoerAction")
    : demoCall((db) => db.conductDoerAction(doerId, input, actor));
/** A paid change request (PRD 9.4) is priced on its own and never touches the original quote. */
export const sendPaidRevisionQuote = (projectId: string, input: QuoteInput, actor: string) =>
  live() ? unplanned("sendPaidRevisionQuote") : demoCall((db) => db.sendPaidRevisionQuote(projectId, input, actor), 420);
export const fetchChargebackEvidence = (projectId: string, actor: string) =>
  live() ? unplanned("fetchChargebackEvidence") : demoCall((db) => db.buildChargebackEvidence(projectId, actor), 120);

/* Support ----------------------------------------------------------- */

export const replyTicket = (ticketId: string, bodyText: string, actor: string, internal: boolean) =>
  live() ? sendTicket(c.ticketMessageRequest(ticketId, bodyText, internal)) : demoCall((db) => db.replyTicket(ticketId, bodyText, actor, internal));
export const updateTicket = (ticketId: string, patch: Partial<Pick<Ticket, "status" | "priority" | "owner_id" | "category">>, actor: string) =>
  live() ? sendTicket(c.ticketPatchRequest(ticketId, patch)) : demoCall((db) => db.updateTicket(ticketId, patch, actor));
export const resolveTicket = (ticketId: string, resolution: string, actor: string) =>
  live() ? sendTicket(c.ticketResolveRequest(ticketId, resolution)) : demoCall((db) => db.resolveTicket(ticketId, resolution, actor));
export const recommendRefund = (ticketId: string, rec: NonNullable<Ticket["refund_recommendation"]>, actor: string, projectId?: string | null) =>
  live()
    ? sendTicket(c.refundRecommendationRequest(ticketId, c.requireValue(projectId ?? null, "Link the ticket to a project before recommending a refund."), rec))
    : demoCall((db) => db.recommendRefund(ticketId, rec, actor));
/** SUP-003: the extra free revision is granted on the project, not the ticket. */
export const grantFreeRevision = (ticketId: string, actor: string, projectId?: string | null) =>
  live()
    ? sendTicket(c.grantRevisionRequest(c.requireValue(projectId ?? null, "Link the ticket to a project first.")))
    : demoCall((db) => db.grantFreeRevision(ticketId, actor));
export const expediteTicketProject = (ticketId: string, actor: string) =>
  live() ? unplanned("expediteTicketProject") : demoCall((db) => db.expediteTicketProject(ticketId, actor));
export const reissueInvoice = (ticketId: string, actor: string) =>
  live() ? unplanned("reissueInvoice") : demoCall((db) => db.reissueInvoice(ticketId, actor));
/**
 * PRD 11.3: the project's supervisor decides doer fault before QQD executes. RF-002 records it
 * per assignment, so live mode sends one call per working doer.
 */
export const decideLiability = async (
  refundId: string,
  decision: NonNullable<RefundRequest["liability_decision"]>,
  reason: string,
  partialInr: number | null,
  actor: string,
  ctx?: { projectId: string; doers: Pick<ProjectDoer, "id" | "payout_amount_inr">[] },
) => {
  if (!live()) return demoCall((db) => db.decideLiability(refundId, decision, reason, partialInr, actor));
  const project = c.requireValue(ctx ?? null, "Open the project to record the fault decision.");
  if (!project.doers.length) throw portalError("No doer worked on this project, so there is no fault to decide.");
  const shares = decision === "partial" ? c.splitPartialPayout(project.doers, c.requireValue(partialInr, "Set the partial payout.")) : null;
  for (const d of project.doers) {
    await sendTicket(c.liabilityRequest(project.projectId, d.id, decision, reason, shares?.get(d.id) ?? null));
  }
};

/* Operator ---------------------------------------------------------- */

/** SUP-003 item 6: a supervisor opens an internal escalation ticket. */
export const escalateToSupport = (projectId: string, input: Parameters<typeof dbTypes.escalateToSupport>[1], actor: string) =>
  live()
    ? sendTicket<c.TicketRow>(c.escalationTicketRequest(projectId, input)).then((r) => c.requireValue(c.mapTicketRow(r), "Support has your request. Reload to see the ticket."))
    : demoCall((db) => db.escalateToSupport(projectId, input, actor));
export const reassignSupervisor = (projectId: string, supervisorId: string, reason: string, actor: string) =>
  live() ? sendTicket(c.reassignSupervisorRequest(projectId, supervisorId, reason)) : demoCall((db) => db.reassignSupervisor(projectId, supervisorId, reason, actor));
/**
 * NT-006 lives under `/users/me`, which the backend opens to the CLIENT role only, so staff get
 * 403 there today. That is "not connected yet" for the portal (ASK-NT-006-staff), not an error.
 */
const staffRoleMissing = <T>(p: Promise<T>): Promise<T> =>
  p.catch((err: unknown) => {
    throw getErrorStatus(err) === 403 ? notConnectedError() : err;
  });
export const fetchPreferences = async (actor: string) =>
  live() ? c.mapPreferences(await staffRoleMissing(sendTicket(c.preferencesReadRequest()))) : demoCall((db) => db.readPreferences(actor), 120);
export const savePreferences = (actor: string, prefs: Parameters<typeof dbTypes.savePreferences>[1]) => {
  if (!live()) return demoCall((db) => db.savePreferences(actor, prefs));
  if (!prefs.notify_in_app) return Promise.reject(portalError("In-app notifications cannot be turned off."));
  return staffRoleMissing(sendTicket(c.preferencesSaveRequest(prefs)));
};
export const setOnDuty = (operatorId: string, onDuty: boolean) =>
  live() ? unplanned("setOnDuty") : demoCall((db) => db.setOnDuty(operatorId, onDuty), 100);
export const markNotificationRead = (segment: Segment, id: string | "all") =>
  live() ? restAdapter.markRestNotificationRead(id) : demoCall((db) => db.markNotificationRead(segment, id), 80);

/* Quality oversight ------------------------------------------------- */

export const fetchQuality = (actor: string) => (live() ? unplanned("fetchQuality") : demoCall((db) => db.readQuality(actor), 160));
export const conductSupervisorAction = (operatorId: string, input: Parameters<typeof dbTypes.conductSupervisorAction>[1], actor: string) =>
  live() ? unplanned("conductSupervisorAction") : demoCall((db) => db.conductSupervisorAction(operatorId, input, actor));
export const recordDoerRuleBreak = (doerId: string, reason: string, actor: string) =>
  live() ? unplanned("recordDoerRuleBreak") : demoCall((db) => db.recordDoerRuleBreak(doerId, reason, actor));
export const fetchRecheck = (actor: string) => (live() ? unplanned("fetchRecheck") : demoCall((db) => db.readRecheck(actor), 120));
export const clearRecheck = (projectId: string, note: string, actor: string) =>
  live() ? unplanned("clearRecheck") : demoCall((db) => db.clearRecheck(projectId, note, actor));
export const raiseEscalation = (projectId: string, input: Parameters<typeof dbTypes.raiseEscalation>[1], actor: string) =>
  live() ? unplanned("raiseEscalation") : demoCall((db) => db.raiseEscalation(projectId, input, actor));
export const fetchEscalations = (actor: string) => (live() ? unplanned("fetchEscalations") : demoCall((db) => db.readEscalations(actor), 120));
export const resolveEscalation = (id: string, note: string, actor: string) =>
  live() ? unplanned("resolveEscalation") : demoCall((db) => db.resolveEscalation(id, note, actor));
export const fetchLanguageFlags = (actor: string) => (live() ? unplanned("fetchLanguageFlags") : demoCall((db) => db.readLanguageFlags(actor), 120));
export const reviewLanguageFlag = (id: string, actor: string) => (live() ? unplanned("reviewLanguageFlag") : demoCall((db) => db.reviewLanguageFlag(id, actor)));
export const fetchMyTraining = (actor: string) => (live() ? unplanned("fetchMyTraining") : demoCall((db) => db.readMyTraining(actor), 120));
export const completeSupervisorTraining = (moduleId: string, actor: string) =>
  live() ? unplanned("completeSupervisorTraining") : demoCall((db) => db.completeSupervisorTraining(moduleId, actor));
export const assignSupervisorTraining = (moduleId: string, supervisorIds: string[], actor: string) =>
  live() ? unplanned("assignSupervisorTraining") : demoCall((db) => db.assignSupervisorTraining(moduleId, supervisorIds, actor));

export const fetchResumeReviews = (actor: string) =>
  live() ? unplanned("fetchResumeReviews") : demoCall((db) => db.readResumeReviews(actor, "pending"), 120);
export const decideResumeReview = (id: string, decision: "approved" | "changes", note: string, actor: string) =>
  live() ? unplanned("decideResumeReview") : demoCall((db) => db.decideResumeReview(id, decision, note, actor));
/** Live: a short-lived signed URL for the resume file. Demo has no real file. */
export const fetchResumeFileUrl = (reviewId: string): Promise<string> => {
  if (live()) return unplanned("fetchResumeFileUrl");
  return Promise.reject(portalError(reviewId ? "Demo files have no real download." : "That file was not found."));
};

/** False when live mode has no ticket for this call, so screens can disable the control. */
export const isLiveCallAvailable = (name: string) => !live() || !c.isUnplanned(name);

/* Demo-only simulations of the other surfaces ----------------------- */

export const demo = {
  clientPays: (projectId: string) => demoCall((db) => db.simulatePayment(projectId), 500),
  doerResponds: (projectDoerId: string, accept: boolean) => demoCall((db) => db.simulateOfferResponse(projectDoerId, accept), 400),
  doerSubmits: (projectId: string) => demoCall((db) => db.simulateDoerSubmit(projectId), 400),
  clientRevises: (projectId: string, reason: string) => demoCall((db) => db.simulateClientRevision(projectId, reason), 400),
  clientApproves: (projectId: string) => demoCall((db) => db.simulateClientApprove(projectId), 400),
  clientFlags: (projectId: string, reason: "delay" | "quality" | "communication" | "scope_mismatch" | "other", detail: string) =>
    demoCall((db) => db.simulateClientFlag(projectId, reason, detail), 400),
  requestPaidRevision: (projectId: string, reason: string) => demoCall((db) => db.requestPaidRevision(projectId, reason), 400),
};
