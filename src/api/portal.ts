/**
 * Portal api: one function per backend endpoint.
 *
 * Signatures here are the contract. Inputs and outputs use the shapes in
 * src/types/domain.ts. The `actor` argument exists only for the demo store; the real
 * endpoints derive the actor from the session and must never trust a client value.
 */
import type * as dbTypes from "@/demo/db";
import type { OfferInput, QuoteInput } from "@/demo/db";
import { loadDemoDb } from "@/demo/load";
import type {
  Channel,
  DoerConductEntry,
  DoerLevel,
  QcRecord,
  RefundRequest,
  Segment,
  Ticket,
  TrainingModule,
  VerificationCase,
} from "@/types/domain";
import { call, GET, newIdempotencyKey, PATCH, POST } from "./client";
import { env } from "@/lib/env";
import { isNotConnected } from "@/lib/user-error";
import * as restAdapter from "./rest-adapter";

/* Reads ------------------------------------------------------------- */

export const fetchOperators = () =>
  call(GET("/api/portal/people?kind=operators"), async () => (await loadDemoDb()).read.operators());
// The backend scopes by the session; the demo passes the actor explicitly.
export const fetchProjects = (actor: string, queue = "all") =>
  call(GET(`/api/portal/queues/${encodeURIComponent(queue)}`), async () => (await loadDemoDb()).read.projects(actor), 220);
export const fetchProject = async (id: string, actor: string) => {
  try {
    return await call(GET(`/api/portal/projects/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).read.project(id, actor));
  } catch (err) {
    // Live mode before the backend's portal project endpoint lands: open the chats only.
    if (env.backendMode === "rest" && isNotConnected(err)) return restAdapter.fetchRestChatProject(id);
    throw err;
  }
};
export const fetchMessages = (projectId: string, channel: Channel, before?: string | null, limit = 100) =>
  env.backendMode === "rest"
    ? restAdapter.fetchRestMessages(projectId, channel, before, limit)
    : call(
        GET(
          `/api/portal/projects/${encodeURIComponent(projectId)}/messages?channel=${encodeURIComponent(channel)}&limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
        ),
        async () => (await loadDemoDb()).read.messages(projectId, channel),
        140,
      );
export const fetchHeld = () =>
  env.backendMode === "rest"
    ? restAdapter.fetchRestHeld()
    : call(GET("/api/portal/queues/moderation"), async () => (await loadDemoDb()).read.held());
export const fetchDoers = () => call(GET("/api/portal/doers"), async () => (await loadDemoDb()).read.doers());
export const fetchDoer = (id: string) =>
  call(GET(`/api/portal/doers/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).read.doer(id));
export const fetchDoerProjects = (id: string, actor: string) =>
  call(GET(`/api/portal/doers/${encodeURIComponent(id)}/projects`), async () => (await loadDemoDb()).read.doerProjects(id, actor));
export const fetchTickets = () => call(GET("/api/portal/tickets"), async () => (await loadDemoDb()).read.tickets());
export const fetchTicket = (id: string) =>
  call(GET(`/api/portal/tickets/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).read.ticket(id));
export const fetchVerification = () =>
  call(GET("/api/portal/doers?view=verification"), async () => (await loadDemoDb()).read.verification());
export const fetchRefunds = () => call(GET("/api/portal/refunds"), async () => (await loadDemoDb()).read.refunds());
export const fetchTraining = () => call(GET("/api/portal/training"), async () => (await loadDemoDb()).read.training());
export const fetchTrainingModule = (id: string) =>
  call(GET(`/api/portal/training/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).read.trainingModule(id));
export const fetchApplications = () =>
  call(GET("/api/portal/supervisor-applications"), async () => (await loadDemoDb()).read.applications());
export const fetchWorkspaceLogins = () =>
  call(GET("/api/portal/workspace-logins"), async () => (await loadDemoDb()).read.workspaceLogins());
export const fetchRateBands = () => call(GET("/api/portal/rate-reference"), async () => (await loadDemoDb()).read.rateBands());
export const fetchLedger = (projectId?: string) =>
  call(
    GET(`/api/portal/ledger${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
    async () => {
      const entries = (await loadDemoDb()).read.ledger();
      return projectId ? entries.filter((e) => e.project_code === projectId) : entries;
    },
  );
export const fetchAuditLog = () => call(GET("/api/portal/audit"), async () => (await loadDemoDb()).read.audit());
export const fetchStalled = (actor: string) =>
  call(GET("/api/portal/queues/stalled"), async () => (await loadDemoDb()).read.stalled(actor), 120);
export const fetchActivity = () => call(GET("/api/portal/activity"), async () => (await loadDemoDb()).read.activity(), 120);
export const fetchNotifications = (segment: Segment) =>
  env.backendMode === "rest"
    ? restAdapter.fetchRestNotifications()
    : call(GET("/api/portal/notifications"), async () => (await loadDemoDb()).read.notifications(segment), 120);
export const fetchDisbursements = () =>
  call(GET("/api/portal/queues/disbursement"), async () => (await loadDemoDb()).read.disbursements());
export const fetchPayoutAttention = () =>
  call(GET("/api/portal/payouts/attention"), async () => (await loadDemoDb()).read.payoutAttention());

/* QQD --------------------------------------------------------------- */

export const sendQuote = (projectId: string, input: QuoteInput, actor: string, idempotencyKey?: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/quote`), async () => (await loadDemoDb()).sendQuote(projectId, input, actor), {
    latency: 420,
    body: input,
    idempotencyKey: idempotencyKey ?? newIdempotencyKey("quote"),
  });
export const changeProjectCategory = (projectId: string, category: Parameters<typeof dbTypes.changeProjectCategory>[1], actor: string) =>
  call(PATCH(`/api/portal/projects/${encodeURIComponent(projectId)}/category`), async () => (await loadDemoDb()).changeProjectCategory(projectId, category, actor), {
    body: { category },
  });
export const declineProject = (projectId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/decline`), async () => (await loadDemoDb()).declineProject(projectId, reason, actor), {
    body: { reason },
  });
export const recordChargeback = (projectId: string, amountInr: number, reference: string, reason: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/chargeback`), async () => (await loadDemoDb()).recordChargeback(projectId, amountInr, reference, reason, actor), {
    body: { amount_inr: amountInr, provider_ref: reference, reason },
  });
export const assignSupervisor = (projectId: string, supervisorId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/assign-supervisor`), async () => (await loadDemoDb()).assignSupervisor(projectId, supervisorId, actor), {
    body: { supervisor_id: supervisorId },
  });
export const executePayout = (payoutId: string, actor: string, idempotencyKey?: string) =>
  call(POST(`/api/portal/payouts/${encodeURIComponent(payoutId)}/execute`), async () => (await loadDemoDb()).executePayout(payoutId, actor), {
    latency: 600,
    body: { payout_id: payoutId },
    idempotencyKey: idempotencyKey ?? newIdempotencyKey("payout"),
  });
export const paySupervisor = (projectId: string, actor: string, idempotencyKey?: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/pay-supervisor`), async () => (await loadDemoDb()).paySupervisor(projectId, actor), {
    latency: 600,
    body: { project_id: projectId },
    idempotencyKey: idempotencyKey ?? newIdempotencyKey("payout-sup"),
  });
export const executeRefund = (refundId: string, actor: string, idempotencyKey?: string) =>
  call(POST(`/api/portal/refunds/${encodeURIComponent(refundId)}/execute`), async () => (await loadDemoDb()).executeRefund(refundId, actor), {
    latency: 600,
    body: { refund_id: refundId },
    idempotencyKey: idempotencyKey ?? newIdempotencyKey("refund"),
  });
export const rejectRefund = (refundId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/refunds/${encodeURIComponent(refundId)}/reject`), async () => (await loadDemoDb()).rejectRefund(refundId, reason, actor), {
    body: { reason },
  });
export const resolveStuckRefund = (refundId: string, wentThrough: boolean, razorpayRefundId: string | null, actor: string) =>
  call(
    POST(`/api/portal/refunds/${encodeURIComponent(refundId)}/resolve-stuck`),
    async () => (await loadDemoDb()).resolveStuckRefund(refundId, wentThrough, razorpayRefundId, actor),
    {
      body: { went_through: wentThrough, razorpay_refund_id: razorpayRefundId },
    },
  );
export const recordDocumentCheck = (caseId: string, patch: Pick<VerificationCase, "documents" | "payout_name_matches">, actor: string) =>
  call(PATCH(`/api/portal/doers/verification/${encodeURIComponent(caseId)}`), async () => (await loadDemoDb()).recordDocumentCheck(caseId, patch, actor), {
    body: patch,
  });
export const assignOnboarding = (caseId: string, supervisorId: string, actor: string) =>
  call(POST(`/api/portal/doers/verification/${encodeURIComponent(caseId)}/assign`), async () => (await loadDemoDb()).assignOnboarding(caseId, supervisorId, actor), {
    body: { supervisor_id: supervisorId },
  });
export const decideVerification = (caseId: string, approve: boolean, reason: string, actor: string) =>
  call(POST(`/api/portal/doers/verification/${encodeURIComponent(caseId)}/decide`), async () => (await loadDemoDb()).decideVerification(caseId, approve, reason, actor), {
    body: { approve, reason },
  });
export const createModule = (input: Pick<TrainingModule, "title" | "description" | "audience" | "categories" | "has_assessment">, actor: string) =>
  call(POST("/api/portal/training"), async () => (await loadDemoDb()).createModule(input, actor), { body: input });
export const updateModule = (id: string, patch: Parameters<typeof dbTypes.updateModule>[1], actor: string) =>
  call(PATCH(`/api/portal/training/${encodeURIComponent(id)}/content`), async () => (await loadDemoDb()).updateModule(id, patch, actor), {
    latency: 400,
    body: patch,
  });
export const reopenQuote = (projectId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/reopen-quote`), async () => (await loadDemoDb()).reopenQuote(projectId, actor), {
    body: { project_id: projectId },
  });
export const decideSupervisorApplication = (id: string, approve: boolean, reason: string, actor: string) =>
  call(POST(`/api/portal/supervisor-applications/${encodeURIComponent(id)}/decide`), async () => (await loadDemoDb()).decideSupervisorApplication(id, approve, reason, actor), {
    body: { approve, reason },
  });
export const updateApplicationChecks = (id: string, patch: { id_checked: boolean; interview_done: boolean }, actor: string) =>
  call(PATCH(`/api/portal/supervisor-applications/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).updateApplicationChecks(id, patch, actor), {
    latency: 120,
    body: patch,
  });
export const appointOperator = (
  input: { full_name: string; email: string; segment: "supervisor" | "support"; categories?: Parameters<typeof dbTypes.appointOperator>[0]["categories"]; reason: string },
  actor: string,
) =>
  call(POST("/api/portal/people/appoint"), async () => (await loadDemoDb()).appointOperator(input, actor), {
    body: input,
  });
export const revokeOperator = (operatorId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/people/${encodeURIComponent(operatorId)}/revoke`), async () => (await loadDemoDb()).revokeOperator(operatorId, reason, actor), {
    body: { reason },
  });
export const addWorkspaceLogins = (count: number, actor: string) =>
  call(POST("/api/portal/workspace-logins"), async () => (await loadDemoDb()).addWorkspaceLogins(count, actor), { body: { count } });
export const setModuleState = (id: string, next: TrainingModule["state"], actor: string) =>
  call(PATCH(`/api/portal/training/${encodeURIComponent(id)}`), async () => (await loadDemoDb()).setModuleState(id, next, actor), { body: { state: next } });

/* Supervisor -------------------------------------------------------- */

export const sendOffer = (projectId: string, input: OfferInput, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/offer-doer`), async () => (await loadDemoDb()).sendOffer(projectId, input, actor), {
    latency: 380,
    body: input,
  });
export const withdrawOffer = (projectDoerId: string, actor: string) =>
  call(POST(`/api/portal/offers/${encodeURIComponent(projectDoerId)}/withdraw`), async () => (await loadDemoDb()).withdrawOffer(projectDoerId, actor), {
    body: { project_doer_id: projectDoerId },
  });
export const openToPool = (projectId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/open-pool`), async () => (await loadDemoDb()).openToPool(projectId, actor), {
    body: { project_id: projectId },
  });
export const selfAssign = (projectId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/self-assign`), async () => (await loadDemoDb()).selfAssign(projectId, actor), {
    body: { project_id: projectId },
  });
export const setWorkingLink = (projectDoerId: string, url: string, actor: string) =>
  call(POST(`/api/portal/assignments/${encodeURIComponent(projectDoerId)}/working-link`), async () => (await loadDemoDb()).setWorkingLink(projectDoerId, url, actor), {
    body: { working_link: url },
  });
export const updateProgress = (projectId: string, percent: number, label: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/progress`), async () => (await loadDemoDb()).updateProgress(projectId, percent, label, actor), {
    body: { progress_percent: percent, progress_label: label },
  });
export const postSnapshot = (projectId: string, fileOrName: File | string, note: string, actor: string) => {
  const filename = typeof fileOrName === "string" ? fileOrName : fileOrName.name;
  let body: unknown = { filename, note };
  if (typeof fileOrName !== "string" && typeof FormData !== "undefined") {
    const fd = new FormData();
    fd.append("file", fileOrName);
    fd.append("note", note);
    fd.append("kind", "snapshot");
    body = fd;
  }
  return call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/snapshot`), async () => (await loadDemoDb()).postSnapshot(projectId, filename, note, actor), {
    latency: 500,
    body,
  });
};
export const sendMessage = (projectId: string, channel: Channel, bodyText: string, actor: string, attachments: Array<string | File> = []) => {
  if (env.backendMode === "rest") {
    return restAdapter.sendRestMessage(projectId, channel, bodyText, attachments);
  }
  const names = attachments.map((a) => (typeof a === "string" ? a : a.name));
  const files = attachments.filter((a): a is File => typeof a !== "string");
  let payload: unknown = { channel, body: bodyText, attachments: names };
  if (files.length && typeof FormData !== "undefined") {
    const fd = new FormData();
    fd.append("channel", channel);
    fd.append("body", bodyText);
    for (const f of files) fd.append("files", f);
    payload = fd;
  }
  return call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/messages`), async () => (await loadDemoDb()).sendMessage(projectId, channel, bodyText, actor, names), {
    latency: 160,
    body: payload,
  });
};
export const moderateMessage = (messageId: string, decision: "approve" | "remove", actor: string) =>
  env.backendMode === "rest"
    ? restAdapter.moderateRestMessage(messageId, decision)
    : call(POST(`/api/portal/messages/${encodeURIComponent(messageId)}/moderate`), async () => (await loadDemoDb()).moderate(messageId, decision, actor), {
        body: { decision },
      });
export const moderateMessagesBulk = (messageIds: string[], decision: "approve" | "remove", actor: string) =>
  env.backendMode === "rest"
    ? restAdapter.moderateRestMessagesBulk(messageIds, decision)
    : call(POST("/api/portal/messages/moderate-bulk"), async () => (await loadDemoDb()).moderateBulk(messageIds, decision, actor), {
        body: { message_ids: messageIds, decision },
      });
export const saveQc = (projectId: string, qc: Omit<QcRecord, "completed_at">, actor: string) =>
  call(PATCH(`/api/portal/projects/${encodeURIComponent(projectId)}/qc`), async () => (await loadDemoDb()).saveQc(projectId, qc, actor), {
    latency: 120,
    body: qc,
  });
export const addDeliverable = (projectId: string, fileOrName: File | string, kind: "deliverable" | "quality_report", actor: string) => {
  const filename = typeof fileOrName === "string" ? fileOrName : fileOrName.name;
  let body: unknown = { filename, kind };
  if (typeof fileOrName !== "string" && typeof FormData !== "undefined") {
    const fd = new FormData();
    fd.append("file", fileOrName);
    fd.append("kind", kind);
    body = fd;
  }
  return call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/attachments`), async () => (await loadDemoDb()).addDeliverable(projectId, filename, kind, actor), {
    latency: 700,
    body,
  });
};
export const removeAttachment = (projectId: string, attachmentId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}/remove`), async () => (await loadDemoDb()).removeAttachment(projectId, attachmentId, actor), {
    body: { attachment_id: attachmentId },
  });
export const deliver = (projectId: string, note: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/deliver`), async () => (await loadDemoDb()).deliver(projectId, note, actor), {
    latency: 500,
    body: { note },
  });
export const sendBack = (projectId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/send-back`), async () => (await loadDemoDb()).sendBack(projectId, reason, actor), {
    body: { reason },
  });
export const respondToFlag = (projectId: string, flagId: string, message: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/flags/${encodeURIComponent(flagId)}/respond`), async () => (await loadDemoDb()).respondToFlag(projectId, flagId, message, actor), {
    body: { message },
  });
export const replaceDoer = (projectDoerId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/assignments/${encodeURIComponent(projectDoerId)}/replace`), async () => (await loadDemoDb()).replaceDoer(projectDoerId, reason, actor), {
    body: { reason },
  });
export const fetchProjectHistory = (projectId: string, actor: string) =>
  call(GET(`/api/portal/projects/${encodeURIComponent(projectId)}/history`), async () => (await loadDemoDb()).projectHistory(projectId, actor), 120);
export const submitOwnWork = (projectId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/submit-own-work`), async () => (await loadDemoDb()).submitOwnWork(projectId, actor), {
    body: { project_id: projectId },
  });
export const releasePayout = (projectId: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/release-payout`), async () => (await loadDemoDb()).releasePayout(projectId, actor), {
    body: { project_id: projectId },
  });
export const updateDoerBrief = (projectId: string, input: { doer_brief: string; attachment_visibility: Record<string, boolean> }, actor: string) =>
  call(PATCH(`/api/portal/projects/${encodeURIComponent(projectId)}/doer-brief`), async () => (await loadDemoDb()).updateDoerBrief(projectId, input, actor), {
    body: input,
  });
export const rateDoer = (projectId: string, input: { project_doer_id: string; quality: number; timeliness: number; communication: number; notes: string }, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/rate-doer`), async () => (await loadDemoDb()).rateDoer(projectId, input, actor), {
    body: input,
  });
export const conductDoerAction = (doerId: string, input: { action: DoerConductEntry["action"]; level?: DoerLevel; reason: string }, actor: string) =>
  call(POST(`/api/portal/doers/${encodeURIComponent(doerId)}/conduct`), async () => (await loadDemoDb()).conductDoerAction(doerId, input, actor), {
    body: input,
  });
export const sendPaidRevisionQuote = (projectId: string, input: QuoteInput, actor: string, idempotencyKey?: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/paid-revision-quote`), async () => (await loadDemoDb()).sendPaidRevisionQuote(projectId, input, actor), {
    latency: 420,
    body: input,
    idempotencyKey: idempotencyKey ?? newIdempotencyKey("revquote"),
  });
export const fetchChargebackEvidence = (projectId: string, actor: string) =>
  call(GET(`/api/portal/projects/${encodeURIComponent(projectId)}/chargeback-evidence`), async () => (await loadDemoDb()).buildChargebackEvidence(projectId, actor), 120);

/* Support ----------------------------------------------------------- */

export const replyTicket = (ticketId: string, bodyText: string, actor: string, internal: boolean) =>
  call(POST(`/api/portal/tickets/${encodeURIComponent(ticketId)}/entries`), async () => (await loadDemoDb()).replyTicket(ticketId, bodyText, actor, internal), {
    body: { body: bodyText, internal },
  });
export const updateTicket = (ticketId: string, patch: Partial<Pick<Ticket, "status" | "priority" | "owner_id" | "category">>, actor: string) =>
  call(PATCH(`/api/portal/tickets/${encodeURIComponent(ticketId)}`), async () => (await loadDemoDb()).updateTicket(ticketId, patch, actor), {
    body: patch,
  });
export const resolveTicket = (ticketId: string, resolution: string, actor: string) =>
  call(POST(`/api/portal/tickets/${encodeURIComponent(ticketId)}/resolve`), async () => (await loadDemoDb()).resolveTicket(ticketId, resolution, actor), {
    body: { resolution },
  });
export const recommendRefund = (ticketId: string, rec: NonNullable<Ticket["refund_recommendation"]>, actor: string) =>
  call(POST("/api/portal/refunds"), async () => (await loadDemoDb()).recommendRefund(ticketId, rec, actor), {
    body: { ticket_id: ticketId, ...rec },
  });
export const grantFreeRevision = (ticketId: string, actor: string) =>
  call(POST(`/api/portal/tickets/${encodeURIComponent(ticketId)}/grant-free-revision`), async () => (await loadDemoDb()).grantFreeRevision(ticketId, actor), {
    body: { ticket_id: ticketId },
  });
export const expediteTicketProject = (ticketId: string, actor: string) =>
  call(POST(`/api/portal/tickets/${encodeURIComponent(ticketId)}/expedite`), async () => (await loadDemoDb()).expediteTicketProject(ticketId, actor), {
    body: { ticket_id: ticketId },
  });
export const reissueInvoice = (ticketId: string, actor: string) =>
  call(POST(`/api/portal/tickets/${encodeURIComponent(ticketId)}/reissue-invoice`), async () => (await loadDemoDb()).reissueInvoice(ticketId, actor), {
    body: { ticket_id: ticketId },
  });
/** PRD 11.3: the project's supervisor decides doer fault before QQD executes. */
export const decideLiability = (
  refundId: string,
  decision: NonNullable<RefundRequest["liability_decision"]>,
  reason: string,
  partialInr: number | null,
  actor: string,
  projectId?: string,
) =>
  call(
    POST(projectId ? `/api/portal/projects/${encodeURIComponent(projectId)}/liability` : `/api/portal/refunds/${encodeURIComponent(refundId)}/liability`),
    async () => (await loadDemoDb()).decideLiability(refundId, decision, reason, partialInr, actor),
    {
      body: { refund_id: refundId, liability_decision: decision, reason, partial_payout_inr: partialInr },
    },
  );

/* Operator ---------------------------------------------------------- */

export const escalateToSupport = (projectId: string, input: Parameters<typeof dbTypes.escalateToSupport>[1], actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/escalate`), async () => (await loadDemoDb()).escalateToSupport(projectId, input, actor), {
    body: input,
  });
export const reassignSupervisor = (projectId: string, supervisorId: string, reason: string, actor: string) =>
  call(POST(`/api/portal/projects/${encodeURIComponent(projectId)}/reassign-supervisor`), async () => (await loadDemoDb()).reassignSupervisor(projectId, supervisorId, reason, actor), {
    body: { supervisor_id: supervisorId, reason },
  });
export const fetchPreferences = (actor: string) =>
  call(GET("/api/portal/me/preferences"), async () => (await loadDemoDb()).readPreferences(actor), 120);
export const savePreferences = (actor: string, prefs: Parameters<typeof dbTypes.savePreferences>[1]) =>
  call(PATCH("/api/portal/me/preferences"), async () => (await loadDemoDb()).savePreferences(actor, prefs), { body: prefs });
export const setOnDuty = (operatorId: string, onDuty: boolean) =>
  call(POST("/api/portal/me/duty"), async () => (await loadDemoDb()).setOnDuty(operatorId, onDuty), { latency: 100, body: { on_duty: onDuty } });
export const markNotificationRead = (segment: Segment, id: string | "all") =>
  env.backendMode === "rest"
    ? restAdapter.markRestNotificationRead(id)
    : call(POST("/api/portal/notifications/read"), async () => (await loadDemoDb()).markNotificationRead(segment, id), { latency: 80, body: { id } });

/* Demo-only simulations of the other surfaces ----------------------- */

export const demo = {
  clientPays: (projectId: string) => call(POST("demo"), async () => (await loadDemoDb()).simulatePayment(projectId), 500),
  doerResponds: (projectDoerId: string, accept: boolean) => call(POST("demo"), async () => (await loadDemoDb()).simulateOfferResponse(projectDoerId, accept), 400),
  doerSubmits: (projectId: string) => call(POST("demo"), async () => (await loadDemoDb()).simulateDoerSubmit(projectId), 400),
  clientRevises: (projectId: string, reason: string) => call(POST("demo"), async () => (await loadDemoDb()).simulateClientRevision(projectId, reason), 400),
  clientApproves: (projectId: string) => call(POST("demo"), async () => (await loadDemoDb()).simulateClientApprove(projectId), 400),
  clientFlags: (projectId: string, reason: "delay" | "quality" | "communication" | "scope_mismatch" | "other", detail: string) =>
    call(POST("demo"), async () => (await loadDemoDb()).simulateClientFlag(projectId, reason, detail), 400),
  requestPaidRevision: (projectId: string, reason: string) =>
    call(POST("demo"), async () => (await loadDemoDb()).requestPaidRevision(projectId, reason), 400),
};
