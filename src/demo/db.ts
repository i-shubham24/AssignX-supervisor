/**
 * The demo backend.
 *
 * An in-memory store seeded from ./seed, with every mutation written the way the
 * real endpoint must behave: same gates, same transitions, same side effects
 * (system messages, activity, notifications). Treat each function here as the
 * reference behaviour for the backend team; the PRD rule it enforces is cited.
 *
 * State lives for the page session only. A reload restores the seed.
 */
import * as seed from "./seed";
import type {
  ResumeReview,
  ChangeRequest,
  ActivityEvent,
  Attachment,
  AuditLogEntry,
  Channel,
  ChargebackEvidencePack,
  DisbursementItem,
  DoerConductEntry,
  DisbursementLine,
  DoerLevel,
  Flag,
  HeldItem,
  Message,
  MessagePage,
  Operator,
  PayoutAttention,
  Project,
  ProjectDoer,
  QcRecord,
  RefundRequest,
  Segment,
  SupervisorDisbursementLine,
  Ticket,
  TicketEntry,
  TrainingModule,
  VerificationCase,
  SupervisorApplication,
  WorkspaceLogin,
  OperatorPreferences,
  TrainingQuestion,
  Escalation,
  LanguageFlag,
  QualityPerson,
} from "@/types/domain";
import { findBadWords, maskBadWords, maskWord } from "@/lib/bad-words";
import type { Currency, Minor } from "@/lib/money";
import { formatInr, percentOf } from "@/lib/money";
import {
  CATEGORIES,
  DOER_CONCURRENCY_CAP,
  FREE_REVISIONS,
  MAX_FLAGS,
  QUOTE_CURRENCY,
  MESSAGE_MAX,
  OPEN_POOL_AFTER_FAILED_OFFERS,
  qcChecklistFor,
  QUOTE_NOTE_MAX,
  SLA,
  TDS_RATE_PERCENT,
  TDS_THRESHOLD_INR,
  chatPostBlockReason,
  defaultTicketPriority,
  isSourcingFallbackUnlocked,
  requiresQualityReport,
} from "@/lib/config";
import { HOUR } from "@/lib/datetime";
import { portalError } from "@/lib/user-error";
import { cleanText } from "@/lib/input-safety";
import { checkWorkspaceUrl } from "@/lib/safe-url";
import { computeRefundBreakdown, doerPoolLeft, effectivePayout, isWorkingDoer, projectMargin, projectSplit, reserveFor, revenueSplit } from "@/lib/margin";
import { allotBlockReason, stalledReason } from "@/features/projects/queues";

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const clone = <T>(value: T): T => structuredClone(value);

interface PayoutState {
  status: DisbursementLine["status"];
  failure_reason: string | null;
  executed_by: string | null;
  executed_at: string | null;
  provider_ref: string | null;
}

const state = {
  operators: clone(seed.operators),
  projects: clone(seed.projects),
  messages: clone(seed.messages),
  doers: clone(seed.doers),
  tickets: clone(seed.tickets),
  verification: clone(seed.verificationCases),
  refunds: clone(seed.refunds),
  training: clone(seed.trainingModules),
  applications: clone(seed.supervisorApplications),
  /** Size of the anonymous workspace login pool. QQD can grow it. */
  poolSize: 50,
  rateBands: clone(seed.rateBands),
  ledger: clone(seed.ledger),
  audit: [] as AuditLogEntry[],
  escalatedAlerts: new Set<string>(),
  activity: clone(seed.activity),
  notifications: clone(seed.notifications),
  payouts: new Map<string, PayoutState>(),
  supervisorPayouts: new Map<string, PayoutState>(),
  /** Cumulative FY payouts per doer, for TDS (BR-025). */
  fyPaid: new Map<string, Minor>(seed.doers.map((d, i) => [d.id, ((i * 7_919) % 9) * 4_000_00])),
  escalations: [] as Escalation[],
  languageFlags: [] as LanguageFlag[],
  resumeReviews: clone(seed.resumeReviews),
};

/* Demo quality data: supervisor phones and status, one project the client sent back twice,
   doer reviews of supervisors, an open misconduct report and a chat with abusive words. */
{
  const phones: Record<string, string> = { "op-kabir": "+919800000101", "op-ananya": "+919800000102", "op-rohan": "+919800000103", "op-sana": "+919800000104", "op-farhan": "+919800000105" };
  for (const o of state.operators) {
    if (o.segment !== "supervisor") continue;
    o.status = o.status ?? "active";
    o.strike_count = o.strike_count ?? 0;
    o.conduct_log = o.conduct_log ?? [];
    o.phone = phones[o.id] ?? null;
  }
  const rohan = state.operators.find((o) => o.id === "op-rohan");
  if (rohan) {
    rohan.strike_count = 1;
    rohan.conduct_log = [{ id: "sc-1", action: "rule_break", reason: "Shared a personal number with a doer in chat.", actor_label: "Meera Krishnan", created_at: new Date(Date.now() - 9 * 24 * HOUR).toISOString() }];
  }
  const twice = state.projects.find((p) => p.id === "p-1249");
  if (twice) {
    twice.revision_count = 2;
    twice.client_rejection_count = 2;
    twice.quality_recheck_at = new Date(Date.now() - 5 * HOUR).toISOString();
    twice.quality_recheck_cleared_at = null;
  }
  const reviews: Record<string, { stars: number; note: string }> = {
    "p-1228": { stars: 5, note: "Clear brief and quick answers." },
    "p-1213": { stars: 4, note: "Helpful, but feedback came late once." },
    "p-1224": { stars: 3, note: "Changed the scope twice without notice." },
  };
  for (const p of state.projects) {
    const r = reviews[p.id];
    const pd = p.doers.find((d) => d.status === "completed");
    if (r && pd) p.supervisor_reviews = [{ doer_id: pd.doer_id, doer_code: pd.doer_code, stars: r.stars, note: r.note, created_at: p.approved_at ?? p.updated_at }];
  }
  const kabir = state.operators.find((o) => o.id === "op-kabir");
  const p1255 = state.projects.find((p) => p.id === "p-1255");
  const pd1255 = p1255?.doers[0];
  if (kabir && p1255 && pd1255) {
    state.escalations.push({
      id: "es-1", project_id: p1255.id, project_code: p1255.code, doer_id: pd1255.doer_id, doer_code: pd1255.doer_code,
      supervisor_id: kabir.id, supervisor_name: kabir.full_name, supervisor_phone: kabir.phone ?? null,
      reason: "Doer stopped replying for two days and asked the client for a direct number.", call_requested: true,
      status: "open", created_at: new Date(Date.now() - 50 * 60_000).toISOString(), resolved_at: null, resolved_by: null,
    });
  }
  const qcModule = state.training.find((m) => m.id === "tm-3");
  if (qcModule) {
    qcModule.assigned_supervisor_ids = ["op-kabir", "op-rohan", "op-farhan"];
    qcModule.completed_by_supervisor_ids = ["op-rohan"];
  }
  const p1262 = state.projects.find((p) => p.id === "p-1262");
  const pd1262 = p1262?.doers[0];
  if (p1262 && pd1262) {
    state.messages.push({
      id: "m-lang-1", project_id: p1262.id, channel: "internal", sender_role: "expert", sender_label: pd1262.doer_code, sender_id: pd1262.doer_id,
      discipline: p1262.category, body: "This feedback is bakwas, what bullshit is this, fix the brief first.", state: "delivered", held_reason: null, screen_note: null,
      moderated_by: null, moderated_at: null, created_at: new Date(Date.now() - 2 * HOUR).toISOString(), attachments: [],
    });
  }
}

// The failed transfer on AX-001219, so the retry queue has something in it.
for (const p of state.projects) {
  for (const pd of p.doers) {
    if (pd.payout_status === "failed") {
      state.payouts.set(pd.id, { status: "failed", failure_reason: "Beneficiary name does not match the name on the PAN", executed_by: "Meera Krishnan", executed_at: seed.ago(5 * HOUR), provider_ref: "pout_demo_FAIL1" });
    }
    if (pd.payout_status === "paid") {
      state.payouts.set(pd.id, { status: "paid", failure_reason: null, executed_by: "Arjun Rao", executed_at: seed.ago(7 * 24 * HOUR), provider_ref: "pout_demo_4H2" });
    }
  }
}

let seq = 1000;
const nextId = (prefix: string) => `${prefix}-${++seq}`;
const nowIso = () => new Date().toISOString();

// Seeded doers who already work on live projects get a workspace login.
queueMicrotask(() => {
  for (const p of state.projects) {
    if (p.status === "completed" || p.status === "cancelled") continue;
    for (const pd of p.doers) if (isWorkingDoer(pd) && !pd.workspace_identity) pd.workspace_identity = allocateIdentity();
  }
});

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function operator(id: string | null | undefined): Operator | undefined {
  return id ? state.operators.find((o) => o.id === id) : undefined;
}

function opName(id: string): string {
  return operator(id)?.full_name ?? "Operator";
}

function mustProject(id: string): Project {
  const p = state.projects.find((x) => x.id === id);
  if (!p) throw portalError("That project no longer exists.");
  return p;
}

function touch(p: Project) {
  p.updated_at = nowIso();
}

/**
 * Object-level authorization (the BOLA fix). Every write checks that the actor owns
 * the object, not just that they hold a role. The real backend must do the same in
 * RLS or the endpoint, and answer 404 rather than 403 for objects outside scope.
 */
/** Supervisors see their own projects; QQD and Support see all (PRD 4.1). */
function visibleTo(p: Project, actorId: string): boolean {
  const op = operator(actorId);
  if (!op) return false;
  return op.segment !== "supervisor" || p.supervisor_id === actorId;
}

/** Role check mirroring the PRD 4.2 permission matrix. */
function assertSegment(actorId: string, ...allowed: Segment[]) {
  const op = operator(actorId);
  if (!op || !allowed.includes(op.segment)) throw portalError("Your role can't do that.");
  return op;
}

/** Anonymous workspace logins, expert-01 to expert-50, one per doer per project. */
function allocateIdentity(): string {
  const used = new Set(
    state.projects
      .filter((p) => p.status !== "completed" && p.status !== "cancelled")
      .flatMap((p) => p.doers.filter(isWorkingDoer).map((d) => d.workspace_identity))
      .filter(Boolean),
  );
  for (let i = 1; i <= state.poolSize; i++) {
    const id = `expert-${String(i).padStart(2, "0")}@workspace.assignx.in`;
    if (!used.has(id)) return id;
  }
  throw portalError("Every workspace login is in use. Ask QQD to add more.");
}

function assertSupervisorOwns(p: Project, actorId: string) {
  const op = operator(actorId);
  if (op?.segment !== "supervisor" || p.supervisor_id !== actorId) throw portalError("Only the assigned supervisor can do this.");
}

/** SP-14 / PRD 4.2: QQD shares operational doer-sourcing and delivery authority with the assigned supervisor. */
function assertSupervisorOrQqd(p: Project, actorId: string) {
  const op = operator(actorId);
  if (op?.segment === "qqd") return;
  if (op?.segment !== "supervisor" || p.supervisor_id !== actorId) {
    throw portalError("Only the assigned supervisor or QQD can do this.");
  }
}

function assertCanModerate(p: Project, actorId: string) {
  const op = operator(actorId);
  if (!op) throw portalError("Sign in again.");
  // FR-SV-009: supervisors on their own projects; Support and QQD on any.
  if (op.segment === "supervisor" && p.supervisor_id !== actorId) throw portalError("Only the assigned supervisor, Support or QQD can moderate this.");
}

function assertCanPost(p: Project, channel: Channel, actorId: string) {
  const op = operator(actorId);
  if (!op) throw portalError("Sign in again.");
  const reason = chatPostBlockReason(p, channel, op, state.tickets);
  if (reason) throw portalError(reason);
}

function log(kind: ActivityEvent["kind"], p: Project | null, text: string, actor: string) {
  state.activity.unshift({ id: nextId("ev"), project_id: p?.id ?? null, project_code: p?.code ?? null, kind, text, actor_label: actor, created_at: nowIso() });
}

function recordAudit(
  actorId: string,
  action: string,
  target_type: AuditLogEntry["target_type"],
  target_id: string,
  before: string | null,
  after: string | null,
  reversalOf?: string | null,
) {
  const op = operator(actorId);
  state.audit.unshift({
    id: nextId("aud"),
    actor_id: actorId,
    actor_label: op?.full_name ?? "System",
    role: op?.segment ?? "system",
    action,
    target_type,
    target_id,
    before,
    after,
    reversal_of: reversalOf ?? null,
    created_at: nowIso(),
  });
}

function systemMessage(p: Project, body: string) {
  state.messages.push({
    id: nextId("m"), project_id: p.id, channel: "client", sender_role: "system", sender_label: "System", sender_id: null, discipline: null,
    body, state: "delivered", held_reason: null, screen_note: null, moderated_by: null, moderated_at: null, created_at: nowIso(), attachments: [],
  });
}

function notify(segment: Segment, title: string, body: string, href: string | null, tone: "info" | "warning" | "danger" | "success") {
  state.notifications[segment].unshift({ id: nextId("n"), title, body, href, tone, created_at: nowIso(), read_at: null });
}

function refreshHeldCounts() {
  for (const p of state.projects) p.held_count = state.messages.filter((m) => m.project_id === p.id && m.state === "held").length;
}
refreshHeldCounts();

function recountSupervisorLoad() {
  for (const op of state.operators) {
    if (op.segment !== "supervisor") continue;
    const own = state.projects.filter((p) => p.supervisor_id === op.id && (p.status === "in_progress" || p.status === "in_review")).length;
    const base = seed.operators.find((o) => o.id === op.id)?.active_project_count ?? 0;
    op.active_project_count = op.id === "op-kabir" ? own : base + own;
  }
}
recountSupervisorLoad();

/** PRD 6.8: an expired quote cancels itself 24 hours after expiry if nobody acts. */
function sweepQuotes() {
  const now = Date.now();
  for (const p of state.projects) {
    if (p.status !== "awaiting_payment" || !p.quote_expires_at) continue;
    if (now - new Date(p.quote_expires_at).getTime() < 24 * HOUR) continue;
    p.status = "cancelled";
    p.cancellation_reason = "quote_expired";
    p.cancelled_at = new Date().toISOString();
    systemMessage(p, "This task was cancelled");
    log("quoted", p, "Quote expired and the task was cancelled", "System");
  }
}

/** Pending offers that have passed their expiry are treated as expired (PRD 10.5). */
function sweepOffers() {
  const now = Date.now();
  for (const p of state.projects) {
    for (const pd of p.doers) {
      if (pd.status === "offered" && new Date(pd.offer_expires_at).getTime() < now) {
        pd.status = "expired";
        p.failed_offer_count += 1;
        log("offer_declined", p, `Offer to ${pd.doer_code} expired`, "System");
      }
    }
  }
}

/**
 * Escalates SLA breaches to the QQD lead (quote 45m, assignment 30m, disbursement 24h)
 * and to QQD (QC 8h, project in no queue) without duplicating existing notifications.
 */
function sweepSlaEscalations() {
  const now = Date.now();
  const qqdLead = state.operators.find((o) => o.segment === "qqd" && o.is_lead);
  const leadLabel = qqdLead ? qqdLead.full_name : "QQD lead";
  const fire = (key: string, segment: Segment, title: string, body: string, href: string, tone: "warning" | "danger") => {
    if (state.escalatedAlerts.has(key)) return;
    state.escalatedAlerts.add(key);
    notify(segment, title, body, href, tone);
  };

  for (const p of state.projects) {
    if (p.status === "awaiting_quote" && now - new Date(p.requeued_at ?? p.created_at).getTime() > SLA.quote.escalate) {
      fire(`sla-quote-${p.id}`, "qqd", "Quote SLA escalation", `${p.code} passed 45 min waiting for quote (${leadLabel}).`, `/quotes/${p.id}`, "danger");
    }
    if (p.status === "in_progress" && p.paid_at && !p.supervisor_id && now - new Date(p.paid_at).getTime() > SLA.assignment.escalate) {
      fire(`sla-assign-${p.id}`, "qqd", "Assignment SLA escalation", `${p.code} passed 30 min waiting for supervisor (${leadLabel}).`, "/assignment", "danger");
    }
    if (p.status === "in_review" && p.progress_updated_at && now - new Date(p.progress_updated_at).getTime() > SLA.qc.escalate) {
      fire(`sla-qc-${p.id}`, "qqd", "Quality check overdue", `${p.code} passed 8 hours in quality check.`, `/projects/${p.id}`, "warning");
    }
    if (p.status === "completed") {
      const unpaid = p.doers.filter(isActiveDoer).some((d) => {
        const s = state.payouts.get(d.id)?.status;
        return s !== "paid" && effectivePayout(d) > 0;
      });
      const base = p.approved_at ?? p.payout_released_at;
      if (unpaid && base && now - new Date(base).getTime() > SLA.disbursement.target) {
        fire(`sla-disb-${p.id}`, "qqd", "Disbursement overdue", `${p.code} passed 24 hours awaiting payout (${leadLabel}).`, "/disbursement", "danger");
      }
    }
    const stall = stalledReason(p, now);
    if (stall?.queue === "In no operational queue") {
      fire(`sla-orphan-${p.id}`, "qqd", "Project in no queue", `${p.code} sits in no operational queue.`, "/stalled", "danger");
    }
  }
}

/**
 * Releases reserves whose 90-day window from client approval has passed without a chargeback (FR-PO-004, SP-13).
 */
function sweepReserves() {
  const now = Date.now();
  const heldEntries = state.ledger.filter((e) => e.type === "reserve_held");
  for (const h of heldEntries) {
    const settled = state.ledger.some(
      (e) => (e.type === "reserve_released" || e.type === "chargeback") && e.project_code === h.project_code,
    );
    if (settled || h.inr_equivalent <= 0) continue;
    const proj = state.projects.find((x) => x.code === h.project_code);
    const anchorIso = proj?.approved_at ?? h.created_at;
    if (now - new Date(anchorIso).getTime() >= 90 * 24 * HOUR) {
      state.ledger.unshift({
        id: nextId("lg"),
        type: "reserve_released",
        project_code: h.project_code,
        amount: h.amount,
        currency: "INR",
        inr_equivalent: h.inr_equivalent,
        fx_rate: null,
        actor: "System",
        recipient: "Operating account",
        provider_ref: `rel_${h.id}`,
        created_at: nowIso(),
      });
      recordAudit("system", "reserve_released", "payout", h.project_code, `${h.inr_equivalent}`, "released_after_90d");
    }
  }
}

export const isActiveDoer = (pd: ProjectDoer) => pd.status === "accepted" || pd.status === "completed";

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

function disbursementItems(): DisbursementItem[] {
  sweepReserves();
  const items: DisbursementItem[] = [];
  for (const p of state.projects) {
    if (p.status !== "completed" && !(p.status === "delivered" && p.payout_released_at)) continue;
    const lines = p.doers.filter(isActiveDoer).map((pd) => line(pd));
    const supLine = supervisorLine(p);
    const allDoersDone = lines.every((l) => l.status === "paid" || l.status === "withheld");
    const supDone = !supLine || supLine.status === "paid";
    if (allDoersDone && supDone && p.payout_released_at && p.status === "completed" && p.approved_at && Date.now() - new Date(p.approved_at).getTime() > 2 * 24 * HOUR) continue;
    const margin = projectMargin(p) ?? 0;
    items.push({
      project: { id: p.id, code: p.code, title: p.title, category: p.category, quote_amount: p.quote_amount, quote_currency: p.quote_currency, quote_amount_inr: p.quote_amount_inr, credits_applied_inr: p.credits_applied_inr },
      trigger: p.status === "completed" ? "client_approved" : "silent_release",
      triggered_at: (p.status === "completed" ? p.approved_at : p.payout_released_at) ?? p.updated_at,
      lines,
      supervisor_line: supLine,
      margin_inr: margin,
      reserve_inr: reserveFor(margin),
    });
  }
  return clone(items.sort((a, b) => a.triggered_at.localeCompare(b.triggered_at)));
}

export const read = {
  operators: () => {
    recountSupervisorLoad();
    return clone(state.operators);
  },
  /** Supervisors only ever receive their own projects (PRD 4.1). */
  projects: (actorId: string) => {
    sweepOffers();
    sweepQuotes();
    refreshHeldCounts();
    sweepSlaEscalations();
    return clone(state.projects.filter((p) => visibleTo(p, actorId)));
  },
  project: (id: string, actorId: string) => {
    sweepOffers();
    sweepQuotes();
    refreshHeldCounts();
    sweepSlaEscalations();
    const p = mustProject(id);
    // Outside scope looks exactly like not found (NFR-013).
    if (!visibleTo(p, actorId)) throw portalError("That project no longer exists.");
    return clone(p);
  },
  stalled: (actorId: string) => {
    sweepOffers();
    sweepQuotes();
    refreshHeldCounts();
    sweepSlaEscalations();
    const now = Date.now();
    const disbursements = disbursementItems();
    const unpaidIds = new Set(
      disbursements
        .filter((d) => d.lines.some((l) => l.status !== "paid" && l.status !== "withheld") || (d.supervisor_line && d.supervisor_line.status !== "paid"))
        .map((d) => d.project.id),
    );
    return state.projects
      .filter((p) => visibleTo(p, actorId))
      .map((p) => ({ p: clone(p), stall: stalledReason(p, now, { hasUnpaidDisbursement: unpaidIds.has(p.id) }) }))
      .filter((x): x is { p: Project; stall: NonNullable<ReturnType<typeof stalledReason>> } => x.stall !== null)
      .sort((a, b) => b.stall.lateBy - a.stall.lateBy);
  },
  messages: (projectId: string, channel: Channel) =>
    clone(
      state.messages
        .filter((m) => m.project_id === projectId && m.channel === channel)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    ),
  /**
   * Chat history in pages, paged the same way as the backend (chat.service getHistory):
   * newest `limit` first, then older pages with `before` set to the previous `nextCursor`.
   */
  messagePage: (projectId: string, channel: Channel, before: string | null = null, limit = 50): MessagePage => {
    const all = state.messages
      .filter((m) => m.project_id === projectId && m.channel === channel)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    let end = all.length;
    if (before) {
      end = all.findIndex((m) => m.id === before);
      if (end < 0) throw portalError("That page of messages is no longer there. Reload the chat.");
    }
    const start = Math.max(0, end - limit);
    const messages = clone(all.slice(start, end));
    const hasMore = start > 0;
    return { messages, hasMore, nextCursor: hasMore && messages.length ? messages[0]!.id : null };
  },
  held: (): HeldItem[] => {
    const held = state.messages.filter((m) => m.state === "held").sort((a, b) => a.created_at.localeCompare(b.created_at));
    return clone(
      held.map((message) => {
        const p = mustProject(message.project_id);
        const thread = state.messages
          .filter((m) => m.project_id === p.id && m.channel === message.channel && m.created_at < message.created_at && m.state !== "removed")
          .sort((a, b) => a.created_at.localeCompare(b.created_at));
        return { message, project: { id: p.id, code: p.code, title: p.title, category: p.category, status: p.status }, context: thread.slice(-5) };
      }),
    );
  },
  doers: () => clone(state.doers),
  doer: (id: string) => {
    const d = state.doers.find((x) => x.id === id);
    if (!d) throw portalError("That doer was not found.");
    return clone(d);
  },
  doerProjects: (doerId: string, actorId: string) =>
    clone(state.projects.filter((p) => visibleTo(p, actorId) && p.doers.some((pd) => pd.doer_id === doerId && pd.status !== "declined" && pd.status !== "expired"))),
  /** Support and QQD see every ticket; a supervisor only tickets on their own projects. */
  tickets: (actorId: string) => {
    const op = assertSegment(actorId, "support", "qqd", "supervisor");
    return clone(op.segment === "supervisor" ? state.tickets.filter((t) => t.project_id && state.projects.some((p) => p.id === t.project_id && p.supervisor_id === actorId)) : state.tickets);
  },
  ticket: (id: string, actorId: string) => {
    const t = read.tickets(actorId).find((x) => x.id === id);
    if (!t) throw portalError("That ticket was not found.");
    return t;
  },
  /** QQD sees every case; a supervisor only the identity calls assigned to them. */
  verification: (actorId: string) => {
    const op = assertSegment(actorId, "qqd", "supervisor");
    return clone(op.segment === "supervisor" ? state.verification.filter((v) => v.assigned_supervisor_id === actorId) : state.verification);
  },
  /** QQD sees every refund; a supervisor only refunds on their own projects (to decide fault). */
  refunds: (actorId: string) => {
    const op = assertSegment(actorId, "qqd", "supervisor");
    return clone(op.segment === "supervisor" ? state.refunds.filter((r) => state.projects.some((p) => p.id === r.project.id && p.supervisor_id === actorId)) : state.refunds);
  },
  training: () => clone(state.training),
  trainingModule: (id: string) => {
    const m = state.training.find((x) => x.id === id);
    if (!m) throw portalError("That module was not found.");
    return clone(m);
  },
  applications: () => clone(state.applications),
  workspaceLogins: (): WorkspaceLogin[] => {
    const used = new Map<string, WorkspaceLogin["in_use"]>();
    for (const p of state.projects) {
      if (p.status === "completed" || p.status === "cancelled") continue;
      for (const d of p.doers) if (isWorkingDoer(d) && d.workspace_identity) used.set(d.workspace_identity, { project_id: p.id, project_code: p.code, doer_code: d.doer_code, since: d.accepted_at });
    }
    return Array.from({ length: state.poolSize }, (_, i) => {
      const login = `expert-${String(i + 1).padStart(2, "0")}@workspace.assignx.in`;
      return { login, in_use: used.get(login) ?? null };
    });
  },
  rateBands: () => clone(state.rateBands),
  /** PRD 4.2 "View P&L": QQD partial, Admin full. Nobody else reads the ledger or audit log. */
  ledger: (actorId: string) => {
    assertSegment(actorId, "qqd");
    sweepReserves();
    return clone(state.ledger);
  },
  audit: (actorId: string) => {
    assertSegment(actorId, "qqd");
    return clone(state.audit);
  },
  activity: () => clone(state.activity.slice(0, 60)),
  notifications: (segment: Segment) => clone(state.notifications[segment]),
  /** PRD 4.2: only QQD (and Admin) execute payouts. */
  disbursements: (actorId: string): DisbursementItem[] => {
    assertSegment(actorId, "qqd");
    return disbursementItems();
  },
  payoutAttention: (actorId: string): PayoutAttention => {
    assertSegment(actorId, "qqd");
    sweepReserves();
    const items = read.disbursements(actorId);
    const payouts: PayoutAttention["payouts"] = [];
    for (const item of items) {
      for (const l of item.lines) {
        if (l.status === "failed" || l.status === "executing") {
          payouts.push({
            id: l.project_doer_id,
            kind: l.status === "failed" ? "failed" : "stuck",
            project_id: item.project.id,
            project_code: item.project.code,
            role: "doer",
            payee: l.doer_code,
            project_doer_id: l.project_doer_id,
            gross_inr: l.gross_inr,
            tds_inr: l.tds_inr,
            net_inr: l.net_inr,
            status: l.status,
            reason: l.failure_reason ?? "Prepared transfer did not complete. Check RazorpayX before retrying.",
            attempts: 1,
            updated_at: l.executed_at ?? item.triggered_at,
          });
        }
      }
      const sup = item.supervisor_line;
      if (sup && (sup.status === "failed" || sup.status === "executing")) {
        payouts.push({
          id: `sup-${item.project.id}`,
          kind: sup.status === "failed" ? "failed" : "stuck",
          project_id: item.project.id,
          project_code: item.project.code,
          role: "supervisor",
          payee: sup.name,
          project_doer_id: null,
          gross_inr: sup.gross_inr,
          tds_inr: sup.tds_inr,
          net_inr: sup.net_inr,
          status: sup.status,
          reason: sup.failure_reason ?? "Supervisor payout is still in flight. Check RazorpayX.",
          attempts: 1,
          updated_at: sup.executed_at ?? item.triggered_at,
        });
      }
    }
    const refunds: PayoutAttention["refunds"] = state.refunds
      .filter((r) => r.status === "executing" || r.status === "failed" || (r.status === "awaiting_execution" && Boolean(r.failure_reason)))
      .map((r) => ({
        id: r.id,
        kind: r.status === "executing" ? "stuck" : "failed",
        project_id: r.project.id,
        project_code: r.project.code,
        amount_inr: r.amount,
        reason: r.failure_reason ?? "Sent to Razorpay with no answer recorded. Check Razorpay before trying again.",
        status: r.status,
      }));
    const heldRows = state.ledger.filter((e) => e.type === "reserve_held");
    const relRows = state.ledger.filter((e) => e.type === "reserve_released");
    const cbRows = state.ledger.filter((e) => e.type === "chargeback");
    const heldInr = heldRows.reduce((s, r) => s + r.inr_equivalent, 0);
    const releasedInr = relRows.reduce((s, r) => s + r.inr_equivalent, 0);
    const chargebackInr = cbRows.reduce((s, r) => s + r.inr_equivalent, 0);
    const unreleasedHeld = heldRows.filter(
      (h) => !relRows.some((r) => r.project_code === h.project_code) && !cbRows.some((c) => c.project_code === h.project_code),
    );
    const releaseDates = unreleasedHeld
      .map((h) => {
        const proj = state.projects.find((x) => x.code === h.project_code);
        const anchor = proj?.approved_at ?? h.created_at;
        return new Date(anchor).getTime() + 90 * 24 * HOUR;
      })
      .sort((a, b) => a - b);
    return clone({
      payouts,
      refunds,
      reserves: {
        held_inr: Math.max(0, heldInr - releasedInr - chargebackInr),
        released_inr: releasedInr,
        next_release_at: releaseDates[0] ? new Date(releaseDates[0]).toISOString() : null,
      },
    });
  },
};

function supervisorLine(p: Project): SupervisorDisbursementLine | null {
  if (!p.supervisor_id) return null;
  const gross = projectSplit(p).supervisor;
  if (gross <= 0) return null;
  const ps = state.supervisorPayouts.get(p.id);
  const fyBefore = state.fyPaid.get(p.supervisor_id) ?? 0;
  const tds = computeTds(fyBefore, gross);
  const status: SupervisorDisbursementLine["status"] =
    ps?.status === "paid" || ps?.status === "failed" || ps?.status === "executing" ? ps.status : "queued";
  return {
    supervisor_id: p.supervisor_id,
    name: operator(p.supervisor_id)?.full_name ?? "Supervisor",
    gross_inr: gross,
    fy_paid_before_inr: fyBefore,
    tds_inr: tds,
    net_inr: gross - tds,
    status,
    failure_reason: ps?.failure_reason ?? null,
    provider_ref: ps?.provider_ref ?? null,
    executed_at: ps?.executed_at ?? null,
  };
}

/** TDS on cumulative FY payments, not per transaction (BR-025, PRD 10.7). */
export function computeTds(fyBefore: Minor, gross: Minor): Minor {
  const after = fyBefore + gross;
  if (after <= TDS_THRESHOLD_INR) return 0;
  if (fyBefore > TDS_THRESHOLD_INR) return percentOf(gross, TDS_RATE_PERCENT);
  // Threshold crossed by this payment: deduct on the full cumulative amount, but
  // never more than this payment itself (any shortfall is carried by the backend).
  return Math.min(gross, percentOf(after, TDS_RATE_PERCENT));
}

function line(pd: ProjectDoer): DisbursementLine {
  const ps = state.payouts.get(pd.id);
  const fyBefore = state.fyPaid.get(pd.doer_id) ?? 0;
  // The supervisor's fault decision sets what is paid: full, partial or nothing.
  const gross = effectivePayout(pd);
  const tds = computeTds(fyBefore, gross);
  return {
    project_doer_id: pd.id,
    doer_code: pd.doer_code,
    discipline: pd.discipline,
    gross_inr: gross,
    fy_paid_before_inr: fyBefore,
    tds_inr: tds,
    net_inr: gross - tds,
    liability_decision: pd.liability_decision,
    status: ps?.status ?? (gross === 0 ? "withheld" : "queued"),
    failure_reason: ps?.failure_reason ?? null,
    executed_by: ps?.executed_by ?? null,
    executed_at: ps?.executed_at ?? null,
    provider_ref: ps?.provider_ref ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* QQD: quoting and assignment                                         */
/* ------------------------------------------------------------------ */

export interface QuoteInput {
  amount: Minor;
  currency: Currency;
  delivery_duration_hours: number;
  note: string;
}

/** Expiry is deadline minus duration; no deadline means no expiry (PRD 6.8). */
export function computeQuoteExpiry(deadlineUtc: string | null, durationHours: number): string | null {
  if (!deadlineUtc) return null;
  return new Date(new Date(deadlineUtc).getTime() - durationHours * HOUR).toISOString();
}

/** PRD 3.3 / SP-11: Coordinator sets a real discipline category for "Something Else" before quoting. */
export function changeProjectCategory(projectId: string, category: Project["category"], actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (p.status !== "awaiting_quote") throw portalError("Category can only be changed before quoting.");
  const before = p.category;
  p.category = category;
  touch(p);
  log("quoted", p, `Category updated to ${CATEGORIES[category].label}`, opName(actorId));
  recordAudit(actorId, "project_recategorized", "project", p.id, before, category);
}

/** PRD 3.2 / BR-038 / SP-11: Decline out-of-scope academic, coursework, or cyber-security tasks. */
export function declineProject(projectId: string, reason: string, actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (p.status !== "awaiting_quote") throw portalError("Only unquoted tasks can be declined here.");
  const clean = cleanText(reason, 500).trim();
  if (clean.length < 10) throw portalError("Explain why this task is out of scope.");
  const before = p.status;
  p.status = "cancelled";
  p.cancellation_reason = "out_of_scope";
  p.out_of_scope_reason = clean;
  p.cancelled_at = nowIso();
  touch(p);
  systemMessage(p, "This task was cancelled");
  log("quoted", p, `Declined out of scope: ${clean}`, opName(actorId));
  recordAudit(actorId, "project_declined_out_of_scope", "project", p.id, before, clean);
}

export function sendQuote(projectId: string, input: QuoteInput, actorId: string) {
  assertSegment(actorId, "qqd"); // FR-SV-002
  const p = mustProject(projectId);
  const updating = p.status === "awaiting_payment";
  if (p.status !== "awaiting_quote" && !updating) throw portalError("This project can't be quoted now.");
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw portalError("Enter a quote amount above zero.");
  if (input.currency !== QUOTE_CURRENCY) throw portalError("Quotes are in INR for now.");
  if (!Number.isFinite(input.delivery_duration_hours) || input.delivery_duration_hours <= 0 || input.delivery_duration_hours > 8760) {
    throw portalError("Enter a valid delivery duration.");
  }
  if (input.note.length > QUOTE_NOTE_MAX) throw portalError(`Keep the coordinator note under ${QUOTE_NOTE_MAX} characters.`);
  const expiry = computeQuoteExpiry(p.deadline_utc, input.delivery_duration_hours);
  // FR-SV-005: block a quote whose expiry is already in the past.
  if (expiry && new Date(expiry).getTime() <= Date.now()) {
    throw portalError("The client's deadline cannot be met with this delivery duration. Shorten the duration or message the client first.");
  }
  const amountInr = Math.round(input.amount * seed.DEMO_FX_TO_INR[input.currency]);
  p.quote_amount = input.amount;
  p.quote_currency = input.currency;
  p.quote_amount_inr = amountInr;
  p.quote_note = input.note.trim() || null;
  p.delivery_duration_hours = input.delivery_duration_hours;
  p.quote_expires_at = expiry;
  p.quote_sent_at = nowIso();
  // 33 / 33 / 34 split (PM decision). The doer share is the pool every doer offer comes from.
  const split = revenueSplit(amountInr);
  p.expected_doer_cost_inr = split.doer;
  p.margin_inr = split.platform;
  p.qqd_id = actorId;
  p.status = "awaiting_payment";
  // QT-001 expectedVersion: a stale screen cannot overwrite a newer quote.
  p.quote_version = (p.quote_version ?? 0) + 1;
  touch(p);
  systemMessage(p, updating ? "Your quote has been updated" : "A quote has been sent");
  log("quoted", p, `Quote sent: ${input.currency} ${(input.amount / 100).toLocaleString()}`, opName(actorId));
  recordAudit(actorId, updating ? "quote_updated" : "quote_sent", "project", p.id, updating ? "awaiting_payment" : "awaiting_quote", `${input.currency} ${input.amount}`);
}

/** Demo only: stands in for the signature-verified payment.captured webhook (BR-006). */
/** The open paid change request on a project, if any (PRD 9.4). */
export function openChangeRequest(p: Pick<Project, "change_requests">): ChangeRequest | null {
  return (p.change_requests ?? []).find((c) => c.status === "awaiting_quote" || c.status === "quoted") ?? null;
}

/**
 * Demo only: the client pays a paid change request. It is a separate sub-order (PRD 9.4):
 * the original quote, split and payment stay as they were; the work goes back in progress.
 */
function payChangeRequest(p: Project, cr: ChangeRequest) {
  if (p.status !== "delivered") throw portalError("Only delivered work can start a paid change.");
  cr.status = "paid";
  cr.paid_at = nowIso();
  p.paid_revision_pending = false;
  p.revision_count += 1;
  p.status = "in_progress";
  p.qc = null;
  p.qc_bounce_count = 0;
  p.progress_percent = 80;
  p.progress_label = `Paid change ${p.revision_count}`;
  p.progress_updated_at = nowIso();
  for (const a of p.attachments) if (a.kind === "deliverable") a.client_visible = false;
  for (const pd of p.doers) {
    if (pd.status !== "completed") continue;
    pd.status = "accepted";
    const d = state.doers.find((x) => x.id === pd.doer_id);
    if (d) d.active_project_count += 1;
  }
  recountSupervisorLoad();
  touch(p);
  systemMessage(p, "Payment for the change confirmed");
  log("paid", p, `Paid change funded: ${formatInr(cr.quote_amount_inr ?? 0)}`, "Razorpay");
  recordAudit("system", "change_request_paid", "project", p.id, "quoted", `${cr.id} ${cr.quote_amount_inr ?? 0}`);
  state.ledger.unshift({
    id: nextId("lg"), type: "payment_captured", project_code: p.code, amount: cr.quote_amount ?? 0, currency: cr.quote_currency, inr_equivalent: cr.quote_amount_inr ?? 0,
    fx_rate: seed.DEMO_FX_TO_INR[cr.quote_currency], actor: "Razorpay webhook", provider_ref: `pay_demo_${cr.id}`, created_at: nowIso(),
  });
  if (p.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "Paid change funded", `${p.code} is back in progress for the paid change.`, `/projects/${p.id}`, "info");
  }
}

export function simulatePayment(projectId: string) {
  const p = mustProject(projectId);
  const change = openChangeRequest(p);
  if (change && change.status === "quoted") return payChangeRequest(p, change);
  if (p.status !== "awaiting_payment") throw portalError("Only a quoted project can be paid.");
  p.status = "in_progress";
  p.paid_at = p.paid_at ?? nowIso();
  p.invoice_number = p.invoice_number ?? `INV-${p.code.replace("AX-", "")}`;
  p.razorpay_payment_id = p.razorpay_payment_id ?? `pay_demo_${p.code.slice(-4)}`;
  // SP-19 / PRD 14.6: record the actual gateway fee captured at settlement (~2% UPI/card demo default).
  p.gateway_fee_inr = p.gateway_fee_inr ?? percentOf(p.quote_amount_inr ?? 0, 2);
  systemMessage(p, "Payment confirmed");
  log("paid", p, "Payment captured, entered assignment queue", "Razorpay");
  notify("qqd", "Payment captured", `${p.code} is paid and needs a supervisor within 15 minutes.`, "/assignment", "info");
  touch(p);
  state.ledger.unshift({
    id: nextId("lg"), type: "payment_captured", project_code: p.code, amount: p.quote_amount ?? 0, currency: p.quote_currency, inr_equivalent: p.quote_amount_inr ?? 0,
    fx_rate: seed.DEMO_FX_TO_INR[p.quote_currency], actor: "Razorpay webhook", provider_ref: p.razorpay_payment_id, created_at: nowIso(),
  });
}

function assertAllottable(sup: Operator) {
  if (sup.status === "removed") throw portalError(`${sup.full_name} was removed and cannot take projects.`);
  if (sup.status === "suspended") throw portalError(`${sup.full_name} is suspended and cannot take projects.`);
}

export function assignSupervisor(projectId: string, supervisorId: string, actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  const blocked = allotBlockReason(p);
  if (blocked) throw portalError(blocked);
  if (p.supervisor_id) throw portalError("This project already has a supervisor.");
  const sup = operator(supervisorId);
  if (!sup || sup.segment !== "supervisor") throw portalError("Choose a supervisor.");
  assertAllottable(sup);
  p.supervisor_id = supervisorId;
  p.supervisor_assigned_at = nowIso();
  touch(p);
  recountSupervisorLoad();
  log("supervisor_assigned", p, `Assigned to ${sup.full_name}`, opName(actorId));
  recordAudit(actorId, "supervisor_assigned", "project", p.id, null, sup.id);
  if (supervisorId === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "New project assigned", `${p.code} ${p.title} was assigned to you.`, `/projects/${p.id}`, "info");
  }
}

/* ------------------------------------------------------------------ */
/* Supervisor: sourcing                                                */
/* ------------------------------------------------------------------ */

export interface OfferInput {
  doer_id: string;
  discipline: Project["category"];
  payout_amount_inr: Minor;
  scope_note: string;
  required_module_id: string | null;
  working_link?: string | null;
  /** Second and later offers on a multi-doer project are independent parts. */
  as_additional_part: boolean;
}

export function sendOffer(projectId: string, input: OfferInput, actorId: string) {
  sweepOffers();
  const p = mustProject(projectId);
  if (p.status !== "in_progress" || !p.paid_at) throw portalError("Offers can only be sent on paid, in-progress projects.");
  assertSupervisorOrQqd(p, actorId);
  const linkCheck = checkWorkspaceUrl(input.working_link ?? "");
  if (!linkCheck.ok) {
    throw portalError(linkCheck.reason ?? "Set a valid company workspace link before sending an offer.");
  }
  const d = state.doers.find((x) => x.id === input.doer_id);
  if (!d) throw portalError("That doer was not found.");
  // BR-023: no offers until verified.
  if (d.verification_status !== "verified") throw portalError(`${d.doer_code} is not verified yet and cannot receive offers.`);
  if (d.status !== "active") throw portalError(`${d.doer_code} is suspended.`);
  // BR-021: concurrency cap. A multi-doer project holds one slot per doer.
  if (d.active_project_count >= DOER_CONCURRENCY_CAP) throw portalError(`${d.doer_code} already holds ${DOER_CONCURRENCY_CAP} active projects.`);
  if (p.doers.some((pd) => pd.doer_id === d.id && (pd.status === "offered" || isActiveDoer(pd)))) throw portalError(`${d.doer_code} is already on this project.`);
  // One open offer or one doer per part. A second doer is only for a different discipline.
  const samePart = p.doers.find((pd) => pd.discipline === input.discipline && (pd.status === "offered" || isActiveDoer(pd)));
  if (samePart) {
    throw portalError(samePart.status === "offered" ? "This part already has an open offer. Withdraw it or wait for it to expire." : "This part already has a doer.");
  }
  if (!Number.isSafeInteger(input.payout_amount_inr) || input.payout_amount_inr <= 0) throw portalError("Set a payout amount.");
  // All doers share the 33% doer pool; open offers count against it.
  const poolLeft = doerPoolLeft(p);
  if (input.payout_amount_inr > poolLeft) throw portalError(`That's more than the doer share. ${formatInr(poolLeft)} is left to offer on this project.`);
  const now = Date.now();
  const createdId = nextId("pd");
  p.doers.push({
    id: createdId, project_id: p.id, doer_id: d.id, doer_code: d.doer_code, discipline: input.discipline, payout_amount_inr: input.payout_amount_inr,
    scope_note: input.scope_note.trim() || null, working_link: linkCheck.url, offered_at: new Date(now).toISOString(), offer_expires_at: new Date(now + SLA.offerExpiry).toISOString(),
    accepted_at: null, status: "offered", decline_reason: null, liability_decision: null, partial_payout_inr: null, payout_status: "queued",
    required_module_id: input.required_module_id, workspace_identity: null,
  });
  touch(p);
  recordAudit(actorId, "offer_sent", "project", p.id, null, `${d.doer_code} ${input.payout_amount_inr}`);
  log("offer_sent", p, `Offer sent to ${d.doer_code}: ${formatInr(input.payout_amount_inr)}`, opName(actorId));
}

export function withdrawOffer(projectDoerId: string, actorId: string) {
  const p = state.projects.find((x) => x.doers.some((pd) => pd.id === projectDoerId));
  const pd = p?.doers.find((x) => x.id === projectDoerId);
  if (!p || !pd) throw portalError("That offer was not found.");
  assertSupervisorOrQqd(p, actorId);
  if (pd.status !== "offered") throw portalError("Only an open offer can be withdrawn.");
  pd.status = "removed";
  touch(p);
  recordAudit(actorId, "offer_withdrawn", "project", p.id, "offered", pd.doer_code, pd.id);
  log("offer_declined", p, `Offer to ${pd.doer_code} withdrawn`, opName(actorId));
}

/** Demo only: plays the doer accepting or declining on Dolancer. */
export function simulateOfferResponse(projectDoerId: string, accept: boolean) {
  sweepOffers();
  const p = state.projects.find((x) => x.doers.some((pd) => pd.id === projectDoerId));
  const pd = p?.doers.find((x) => x.id === projectDoerId);
  if (!p || !pd) throw portalError("That offer was not found.");
  if (pd.status !== "offered" || new Date(pd.offer_expires_at).getTime() <= Date.now()) throw portalError("This offer is no longer open.");
  const d = state.doers.find((x) => x.id === pd.doer_id);
  if (accept) {
    if (!pd.working_link) throw portalError("Set the working link before accepting this offer.");
    if (d && d.active_project_count >= DOER_CONCURRENCY_CAP) throw portalError("The doer is at the three-project cap.");
    pd.status = "accepted";
    pd.accepted_at = nowIso();
    pd.workspace_identity = allocateIdentity();
    if (d) d.active_project_count += 1;
    // The client hears about the expert once the workspace exists (PRD 6.1 step 18).
    log("offer_accepted", p, `${pd.doer_code} accepted`, pd.doer_code);
    notify("supervisor", "Offer accepted", `${pd.doer_code} accepted ${p.code}. Set the working link so they can start.`, `/projects/${p.id}`, "success");
  } else {
    pd.status = "declined";
    pd.decline_reason = "Not available for this deadline";
    p.failed_offer_count += 1;
    log("offer_declined", p, `${pd.doer_code} declined`, pd.doer_code);
    notify("supervisor", "Offer declined", `${pd.doer_code} declined ${p.code}.`, `/projects/${p.id}`, "warning");
  }
  touch(p);
}

export function openToPool(projectId: string, actorId: string) {
  sweepOffers();
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  // FR-SV-008 & SP-21: fallback after two failed offers or when sourcing reaches the 2h SLA.
  if (!isSourcingFallbackUnlocked(p)) throw portalError(`The open pool unlocks after ${OPEN_POOL_AFTER_FAILED_OFFERS} failed direct offers or 2 hours.`);
  if (p.doers.some(isActiveDoer)) throw portalError("A doer is already working on this project.");
  p.in_open_pool = true;
  touch(p);
  log("offer_sent", p, "Opened to the Dolancer open pool", opName(actorId));
}

export function selfAssign(projectId: string, actorId: string) {
  const p = mustProject(projectId);
  // SPN-02: doing the work and client progress stay with the assigned supervisor.
  assertSupervisorOwns(p, actorId);
  if (p.status !== "in_progress") throw portalError("Only work in progress can be taken on.");
  if (p.doers.some(isActiveDoer)) throw portalError("A doer is already working on this project.");
  if (p.doers.some((pd) => pd.status === "offered")) throw portalError("Withdraw the open offer first.");
  if (!isSourcingFallbackUnlocked(p)) throw portalError("Self-assignment is a last resort after direct offers fail or the sourcing SLA expires.");
  p.self_assigned = true;
  p.in_open_pool = false;
  touch(p);
  log("offer_accepted", p, "Supervisor took the work personally", opName(actorId));
}

/** FR-SV-007 and BR-018: the doer is blocked until a company workspace link exists. */
export function setWorkingLink(projectDoerId: string, url: string, actorId: string) {
  const p = state.projects.find((x) => x.doers.some((pd) => pd.id === projectDoerId));
  const pd = p?.doers.find((x) => x.id === projectDoerId);
  if (!p || !pd) throw portalError("That assignment was not found.");
  assertSupervisorOwns(p, actorId);
  if (!isActiveDoer(pd)) throw portalError("Set the working link after the doer accepts.");
  // https only, approved workspace hosts only: blocks javascript: hrefs and SSRF targets.
  const check = checkWorkspaceUrl(url);
  if (!check.ok) throw portalError(check.reason);
  const first = !pd.working_link;
  pd.working_link = check.url;
  touch(p);
  if (first) {
    const label = CATEGORIES[pd.discipline].expert.toLowerCase();
    const others = p.doers.filter((x) => x.id !== pd.id && isActiveDoer(x) && x.working_link).length;
    systemMessage(p, others ? `A ${label} has joined your project` : `A ${label} has been allotted to your project`);
  }
  log("working_link_set", p, `Working link set for ${pd.doer_code}`, opName(actorId));
  // Lifecycle notice: posted as System so it never bypasses the chat rules for the actor.
  state.messages.push({
    id: nextId("m"), project_id: p.id, channel: "internal", sender_role: "system", sender_label: "System", sender_id: null, discipline: null,
    body: "Your company workspace is ready. Open it from the project page; work only inside this workspace.", state: "delivered", held_reason: null, screen_note: null,
    moderated_by: null, moderated_at: null, created_at: nowIso(), attachments: [],
  });
}

/* ------------------------------------------------------------------ */
/* Supervisor: oversight                                               */
/* ------------------------------------------------------------------ */

export function updateProgress(projectId: string, percent: number, label: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOwns(p, actorId);
  label = cleanText(label, 80);
  if (p.status !== "in_progress") throw portalError("Progress can only be updated while work is in progress.");
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) throw portalError("Progress must be a whole number from 0 to 100.");
  if (!label.trim()) throw portalError("Add a short stage label the client will see.");
  p.progress_percent = percent;
  p.progress_label = label.trim().slice(0, 80);
  p.progress_updated_at = nowIso();
  touch(p);
  log("progress", p, `Progress ${percent}%: ${p.progress_label}`, opName(actorId));
}

export function postSnapshot(projectId: string, filename: string, note: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOwns(p, actorId);
  note = cleanText(note, 500);
  if (p.status !== "in_progress" && p.status !== "in_review") throw portalError("Snapshots are posted while work is underway.");
  // Same chat rules as a typed message to the client (SPN-02).
  assertCanPost(p, "client", actorId);
  const att = seed.attachment("snapshot", filename, { note: note.trim(), created_at: nowIso(), scan_status: "clean" });
  p.attachments.push(att);
  state.messages.push({
    id: nextId("m"), project_id: p.id, channel: "client", sender_role: "coordinator", sender_label: opName(actorId), sender_id: actorId, discipline: null,
    body: note.trim() ? `Progress snapshot: ${note.trim()}` : "Progress snapshot", state: "delivered", held_reason: null, screen_note: null,
    moderated_by: null, moderated_at: null, created_at: nowIso(), attachments: [att],
  });
  touch(p);
  log("progress", p, "Snapshot posted to the client", opName(actorId));
}

/** Coordinator and Support messages are never screened (BR-014, FR-CH-003). */
export function sendMessage(projectId: string, channel: Channel, body: string, actorId: string, attachmentNames: string[] = []) {
  const p = mustProject(projectId);
  const text = cleanText(body, MESSAGE_MAX + 1).trim();
  if (!text && !attachmentNames.length) throw portalError("Write a message first.");
  if (text.length > MESSAGE_MAX) throw portalError(`Messages are limited to ${MESSAGE_MAX} characters.`);
  if (p.status === "completed" || p.status === "cancelled") throw portalError("This thread is read-only now.");
  const op = operator(actorId);
  assertCanPost(p, channel, actorId);
  const message: Message = {
    id: nextId("m"), project_id: p.id, channel, sender_role: op?.segment === "support" ? "support" : "coordinator", sender_label: opName(actorId), sender_id: actorId,
    discipline: null, body: text, state: "delivered", held_reason: null, screen_note: null, moderated_by: null, moderated_at: null, created_at: nowIso(),
    attachments: attachmentNames.map((name) => seed.attachment("chat", name, { uploaded_by_role: "coordinator", created_at: nowIso(), client_visible: channel === "client" })),
  };
  state.messages.push(message);
  flagLanguage(message, p);
  touch(p);
  return clone(message);
}

/* ------------------------------------------------------------------ */
/* Moderation (FR-SV-009, PRD 13.5)                                    */
/* ------------------------------------------------------------------ */

export function moderate(messageId: string, decision: "approve" | "remove", actorId: string) {
  const m = state.messages.find((x) => x.id === messageId);
  if (!m) throw portalError("That message was not found.");
  if (m.state !== "held") throw portalError("This message was already decided.");
  const p = mustProject(m.project_id);
  assertCanModerate(p, actorId);
  m.state = decision === "approve" ? "approved" : "removed";
  m.moderated_by = actorId;
  m.moderated_at = nowIso();
  refreshHeldCounts();
  log("moderated", p, `${decision === "approve" ? "Approved" : "Removed"} held message from ${m.sender_label}`, opName(actorId));
  recordAudit(actorId, `message_${decision}`, "message", m.id, "held", m.state);
}

export function moderateBulk(messageIds: string[], decision: "approve" | "remove", actorId: string) {
  let count = 0;
  for (const id of messageIds) {
    try {
      moderate(id, decision, actorId);
      count++;
    } catch {
      // Continue for remaining messages in bulk action
    }
  }
  return { count, decision };
}

/* ------------------------------------------------------------------ */
/* QC and delivery (FR-SV-010)                                         */
/* ------------------------------------------------------------------ */

export function saveQc(projectId: string, qc: Omit<QcRecord, "completed_at">, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  if (p.status !== "in_review") throw portalError("QC is recorded while the project is in review.");
  const clampPct = (v: number | null | undefined, prev: number | null | undefined) => {
    if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.min(100, Math.round(v)));
    return prev ?? null;
  };
  const clean: Omit<QcRecord, "completed_at"> = {
    ...qc,
    notes: cleanText(qc.notes, 2000),
    custom_checks: qc.custom_checks.map((c) => ({ ...c, label: cleanText(c.label, 120) })),
    originality_pct: clampPct(qc.originality_pct, p.qc?.originality_pct),
    ai_score_pct: clampPct(qc.ai_score_pct, p.qc?.ai_score_pct),
  };
  p.qc = { ...clean, completed_at: qcComplete(p.category, clean, p.category_raw) ? nowIso() : null };
  touch(p);
}

export function qcComplete(category: Project["category"], qc: Pick<QcRecord, "checks" | "custom_checks"> | null, categoryRaw?: string | null): boolean {
  if (!qc) return false;
  const items = qcChecklistFor(category, categoryRaw);
  if (category === "other") return qc.custom_checks.length > 0 && qc.custom_checks.every((c) => c.done);
  return items.every((item) => qc.checks[item.id]) && qc.custom_checks.every((c) => c.done);
}

export function addDeliverable(projectId: string, filename: string, kind: Attachment["kind"], actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  if (p.status !== "in_review") throw portalError("Deliverables are uploaded during final checks.");
  // Uploads are scanned before they become available (NFR-016). The demo resolves instantly.
  p.attachments.push(seed.attachment(kind, filename, { created_at: nowIso(), client_visible: false, scan_status: "clean" }));
  touch(p);
}

export function removeAttachment(projectId: string, attachmentId: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  const att = p.attachments.find((a) => a.id === attachmentId);
  if (!att) return;
  if (att.kind !== "deliverable" && att.kind !== "quality_report") throw portalError("Only deliverables you uploaded can be removed.");
  if (p.status !== "in_review") throw portalError("Delivered files are locked.");
  p.attachments = p.attachments.filter((a) => a.id !== attachmentId);
  touch(p);
}

export function deliver(projectId: string, note: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  if (p.status !== "in_review") throw portalError("Only work in final checks can be delivered.");
  if (!qcComplete(p.category, p.qc, p.category_raw)) throw portalError("Complete every QC check before delivering.");
  if (!p.attachments.some((a) => a.kind === "deliverable")) throw portalError("Upload at least one deliverable file.");
  if (requiresQualityReport(p) && !p.attachments.some((a) => a.kind === "quality_report")) {
    throw portalError("Attach the originality and AI report for written work.");
  }
  p.status = "delivered";
  p.delivered_at = nowIso();
  p.delivery_note = cleanText(note, 2000).trim() || null;
  p.progress_percent = 100;
  p.progress_label = "Delivered";
  // PRD 17.7 / AC-28 / SP-12: deliverable downloads unlock only on client approval; only quality reports view pre-approval.
  for (const a of p.attachments) {
    if (a.kind === "deliverable") a.client_visible = false;
    else if (a.kind === "quality_report") a.client_visible = true;
  }
  freeDoerSlots(p);
  touch(p);
  recountSupervisorLoad();
  systemMessage(p, "Your work has been delivered");
  log("delivered", p, "Delivered to the client", opName(actorId));
}

export function sendBack(projectId: string, reason: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  reason = cleanText(reason, 2000);
  if (p.status !== "in_review") throw portalError("Only work in final checks can be sent back.");
  if (reason.trim().length < 10) throw portalError("Tell the doer what needs to change (at least a sentence).");
  p.status = "in_progress";
  p.qc = null;
  p.qc_bounce_count += 1;
  p.last_bounce_reason = reason.trim();
  p.progress_label = "Changes requested in final checks";
  p.progress_updated_at = nowIso();
  touch(p);
  // Posted as System: QQD can bounce work in QC but does not post in the doer chat as itself.
  state.messages.push({
    id: nextId("m"), project_id: p.id, channel: "internal", sender_role: "system", sender_label: "System", sender_id: null, discipline: null,
    body: `Sent back for changes: ${reason.trim()}`, state: "delivered", held_reason: null, screen_note: null, moderated_by: null, moderated_at: null, created_at: nowIso(), attachments: [],
  });
  log("progress", p, "Sent back to the doer for changes", opName(actorId));
}

/** Demo only: plays the doer marking work complete on Dolancer. */
export function simulateDoerSubmit(projectId: string) {
  const p = mustProject(projectId);
  if (p.status !== "in_progress") throw portalError("Only in-progress work can be submitted.");
  const active = p.doers.filter(isActiveDoer);
  if (!active.length) throw portalError("No doer is working on this project yet.");
  if (active.some((pd) => !pd.working_link)) throw portalError("The doer cannot work until the working link is set.");
  p.status = "in_review";
  p.progress_percent = 100;
  p.progress_label = "Submitted for final checks";
  p.progress_updated_at = nowIso();
  p.attachments.push(seed.attachment("revision", `${p.code.toLowerCase()}-submission.zip`, { uploaded_by_role: "expert", created_at: nowIso() }));
  touch(p);
  log("submitted_for_review", p, `${active.map((a) => a.doer_code).join(", ")} submitted for final checks`, active[0]?.doer_code ?? "Doer");
  notify("supervisor", "Work submitted", `${p.code} is in your QC queue.`, `/qc/${p.id}`, "info");
}

/** Self-assigned work: the supervisor sends their own work to quality check. */
export function submitOwnWork(projectId: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOwns(p, actorId);
  if (p.status !== "in_progress" || !p.self_assigned) throw portalError("Only work you took on yourself can be sent this way.");
  p.status = "in_review";
  p.progress_percent = 100;
  p.progress_label = "Ready for quality check";
  p.progress_updated_at = nowIso();
  touch(p);
  log("submitted_for_review", p, "Supervisor finished the work personally", opName(actorId));
}

/** A doer's slot frees when their part is delivered or the project ends (BR-021). */
function freeDoerSlots(p: Project) {
  for (const pd of p.doers) {
    if (pd.status !== "accepted") continue;
    pd.status = "completed";
    const d = state.doers.find((x) => x.id === pd.doer_id);
    if (d) d.active_project_count = Math.max(0, d.active_project_count - 1);
  }
}

/** BR-007: silent release only after 14 days of client silence post delivery. */
export function releasePayout(projectId: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOrQqd(p, actorId);
  if (p.status !== "delivered" || !p.delivered_at) throw portalError("Only delivered projects can be released.");
  if (p.payout_released_at) throw portalError("The payout was already released.");
  if (Date.now() - new Date(p.delivered_at).getTime() < SLA.silentRelease) throw portalError("Silent release opens 14 days after delivery.");
  p.payout_released_at = nowIso();
  touch(p);
  log("payout", p, "Payout released after 14 days of client silence", opName(actorId));
  notify("qqd", "Silent release", `${p.code} entered the disbursement queue.`, "/disbursement", "info");
}

/* ------------------------------------------------------------------ */
/* QQD: money (FR-SV-003, FR-SV-004)                                   */
/* ------------------------------------------------------------------ */

export function executePayout(projectDoerId: string, actorId: string) {
  const op = operator(actorId);
  if (op?.segment !== "qqd") throw portalError("Only QQD can execute payouts.");
  const p = state.projects.find((x) => x.doers.some((pd) => pd.id === projectDoerId));
  const pd = p?.doers.find((x) => x.id === projectDoerId);
  if (!p || !pd) throw portalError("That payout line was not found.");
  if (p.cancellation_reason === "refunded") throw portalError("This project was refunded. Apply the fault decision instead of paying.");
  if (p.status !== "completed" && !p.payout_released_at) throw portalError("Payout opens after client approval or a silent release.");
  const current = line(pd);
  if (current.status === "paid") throw portalError("This line was already paid.");
  if (current.gross_inr === 0) throw portalError("This payout is withheld by the liability decision.");
  const d = state.doers.find((x) => x.id === pd.doer_id);
  if (d?.verification_status !== "verified" || !d.pan_on_file) throw portalError("PAN must be on file before any payout.");
  state.payouts.set(pd.id, { status: "paid", failure_reason: null, executed_by: op.full_name, executed_at: nowIso(), provider_ref: `pout_demo_${projectDoerId}` });
  state.fyPaid.set(pd.doer_id, (state.fyPaid.get(pd.doer_id) ?? 0) + current.gross_inr);
  pd.payout_status = "paid";
  state.ledger.unshift({
    id: nextId("lg"),
    type: "payout_executed",
    project_code: p.code,
    amount: current.net_inr,
    currency: "INR",
    inr_equivalent: current.net_inr,
    fx_rate: null,
    actor: op.full_name,
    recipient: pd.doer_code,
    gross_inr: current.gross_inr,
    tds_inr: current.tds_inr,
    provider_ref: `pout_demo_${projectDoerId}`,
    created_at: nowIso(),
  });
  recordAudit(actorId, "payout_executed", "payout", pd.id, "pending", `${pd.doer_code} net ${current.net_inr} tds ${current.tds_inr}`);
  log("payout", p, `Paid ${pd.doer_code} ${formatInr(current.net_inr)} net (TDS ${formatInr(current.tds_inr)})`, op.full_name);
  // Withheld lines count as settled, so the reserve is still booked.
  const all = p.doers.filter(isActiveDoer).every((x) => state.payouts.get(x.id)?.status === "paid" || effectivePayout(x) === 0);
  if (all) {
    const reserve = reserveFor(projectMargin(p));
    state.ledger.unshift({ id: nextId("lg"), type: "reserve_held", project_code: p.code, amount: reserve, currency: "INR", inr_equivalent: reserve, fx_rate: null, actor: "System", provider_ref: null, created_at: nowIso() });
  }
}

export function paySupervisor(projectId: string, actorId: string) {
  const op = operator(actorId);
  if (op?.segment !== "qqd") throw portalError("Only QQD can execute payouts.");
  const p = mustProject(projectId);
  if (p.cancellation_reason === "refunded") throw portalError("This project was refunded.");
  if (p.status !== "completed" && !p.payout_released_at) throw portalError("Payout opens after client approval or a silent release.");
  const current = supervisorLine(p);
  if (!current || !p.supervisor_id) throw portalError("This project has no supervisor to pay.");
  if (current.status === "paid") throw portalError("Supervisor fee was already paid.");
  state.supervisorPayouts.set(p.id, { status: "paid", failure_reason: null, executed_by: op.full_name, executed_at: nowIso(), provider_ref: `pout_demo_sup_${p.id}` });
  state.fyPaid.set(p.supervisor_id, (state.fyPaid.get(p.supervisor_id) ?? 0) + current.gross_inr);
  state.ledger.unshift({
    id: nextId("lg"),
    type: "payout_executed",
    project_code: p.code,
    amount: current.net_inr,
    currency: "INR",
    inr_equivalent: current.net_inr,
    fx_rate: null,
    actor: op.full_name,
    recipient: current.name ?? "Supervisor",
    gross_inr: current.gross_inr,
    tds_inr: current.tds_inr,
    provider_ref: `pout_demo_sup_${p.id}`,
    created_at: nowIso(),
  });
  recordAudit(actorId, "supervisor_payout_executed", "payout", `sup-${p.id}`, "pending", `${current.name ?? p.supervisor_id} net ${current.net_inr} tds ${current.tds_inr}`);
  log("payout", p, `Paid supervisor ${current.name ?? "Supervisor"} ${formatInr(current.net_inr)} net (TDS ${formatInr(current.tds_inr)})`, op.full_name);
}

export function resolveStuckRefund(refundId: string, wentThrough: boolean, razorpayRefundId: string | null, actorId: string) {
  const op = operator(actorId);
  if (op?.segment !== "qqd") throw portalError("Only QQD can resolve stuck refunds.");
  const r = state.refunds.find((x) => x.id === refundId);
  if (!r) throw portalError("That refund was not found.");
  if (r.status !== "executing") throw portalError("This refund isn't stuck.");
  if (wentThrough) {
    const cleanId = (razorpayRefundId ?? "").trim();
    if (!/^rfnd_[A-Za-z0-9]+$/.test(cleanId)) {
      throw portalError("Enter the Razorpay refund id (it starts with rfnd_).");
    }
    r.status = "executed";
    r.failure_reason = null;
    r.executed_by = op.full_name;
    r.executed_at = nowIso();
    const inrEq = Math.round(r.amount * seed.DEMO_FX_TO_INR[r.currency]);
    state.ledger.unshift({ id: nextId("lg"), type: "refund_executed", project_code: r.project.code, amount: r.amount, currency: r.currency, inr_equivalent: inrEq, fx_rate: seed.DEMO_FX_TO_INR[r.currency], actor: op.full_name, provider_ref: cleanId, created_at: nowIso() });
    const p = state.projects.find((x) => x.id === r.project.id);
    if (p && r.kind === "full") {
      p.status = "cancelled";
      p.cancellation_reason = "refunded";
      p.cancelled_at = nowIso();
      freeDoerSlots(p);
      systemMessage(p, "This task was cancelled");
      touch(p);
      recountSupervisorLoad();
    }
    log("refund", p ?? null, `Confirmed refund ${cleanId} for ${r.project.code}`, op.full_name);
    return;
  }
  r.status = "awaiting_execution";
  r.failure_reason = "Checked in Razorpay: the refund did not go through.";
  log("refund", state.projects.find((x) => x.id === r.project.id) ?? null, `Marked stuck refund on ${r.project.code} as not sent`, op.full_name);
}

/** SP-13 / PRD 14.6: record a received chargeback and draw down held reserve against the project. */
export function recordChargeback(projectId: string, amountInr: Minor, reference: string, reason: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (!Number.isSafeInteger(amountInr) || amountInr <= 0) throw portalError("Enter a valid chargeback amount in paise.");
  const ref = cleanText(reference, 64).trim();
  const cleanReason = cleanText(reason, 400).trim();
  if (ref.length < 4 || cleanReason.length < 8) throw portalError("Enter the dispute reference and summary reason.");
  const reserveHeld = reserveFor(projectMargin(p));
  const drawn = Math.min(reserveHeld, amountInr);
  const evidence = buildChargebackEvidence(projectId, actorId);
  state.ledger.unshift({
    id: nextId("lg"),
    type: "chargeback",
    project_code: p.code,
    amount: amountInr,
    currency: "INR",
    inr_equivalent: amountInr,
    fx_rate: null,
    actor: op.full_name,
    recipient: "Payment gateway",
    provider_ref: ref,
    created_at: nowIso(),
  });
  log("refund", p, `Chargeback recorded (${ref}): ${formatInr(amountInr)}, reserve drawn ${formatInr(drawn)}`, op.full_name);
  recordAudit(actorId, "chargeback_recorded", "payout", p.id, `reserve:${reserveHeld}`, `${ref} ${amountInr} drawn:${drawn} ev:${evidence.project_code} (${cleanReason})`);
}

export function executeRefund(refundId: string, actorId: string) {
  const op = operator(actorId);
  if (op?.segment !== "qqd") throw portalError("Only QQD can execute refunds.");
  const r = state.refunds.find((x) => x.id === refundId);
  if (!r) throw portalError("That refund was not found.");
  if (r.status === "executed") throw portalError("This refund was already executed.");
  const p = state.projects.find((x) => x.id === r.project.id);
  // SP-09 / PRD 14.6: refunds before any doer accepted skip supervisor fault determination.
  const preDoer = Boolean(p) && !p!.doers.some((pd) => isActiveDoer(pd) || pd.status === "completed");
  if (!r.liability_decision) {
    if (!preDoer) throw portalError("Waiting for the supervisor's fault decision.");
    r.liability_decision = "company_process";
    r.liability_reason = "No doer assigned before refund";
    r.liability_decided_by = "System (pre-doer)";
  }
  r.status = "executed";
  r.executed_by = op.full_name;
  r.executed_at = nowIso();
  r.credit_note_number = r.credit_note_number ?? `CN-${r.project.code.replace("AX-", "")}`;
  r.credit_note_url = r.credit_note_url ?? `/api/portal/refunds/${encodeURIComponent(r.id)}/credit-note`;
  if (p && r.kind === "full") {
    p.status = "cancelled";
    p.cancellation_reason = "refunded";
    p.cancelled_at = nowIso();
    freeDoerSlots(p);
    systemMessage(p, "This task was cancelled");
    touch(p);
    recountSupervisorLoad();
  }
  const cashAmount = r.cash_refund_inr ?? r.amount;
  const inrEq = Math.round(cashAmount * seed.DEMO_FX_TO_INR[r.currency]);
  const feeInr = r.gateway_fee_inr ?? 0;
  const restoredCredits = r.credits_restored_inr ?? 0;
  state.ledger.unshift({
    id: nextId("lg"),
    type: "refund_executed",
    project_code: r.project.code,
    amount: cashAmount,
    currency: r.currency,
    inr_equivalent: inrEq,
    fx_rate: seed.DEMO_FX_TO_INR[r.currency],
    actor: op.full_name,
    recipient: r.project.code,
    provider_ref: `rfnd_demo_${r.id}`,
    created_at: nowIso(),
  });
  recordAudit(actorId, "refund_executed", "refund", r.id, "awaiting_execution", `${r.kind} cash:${cashAmount} credits:${restoredCredits}`);
  if (restoredCredits > 0) {
    state.ledger.unshift({ id: nextId("lg"), type: "credits_applied", project_code: r.project.code, amount: -restoredCredits, currency: "INR", inr_equivalent: -restoredCredits, fx_rate: 1, actor: "Credit restoration", provider_ref: `cred_restore_${r.id}`, created_at: nowIso() });
  }
  const suffix = feeInr > 0 ? ` (gateway fee deducted: ${formatInr(feeInr)})` : "";
  log("refund", p ?? null, `Refund executed for ${r.project.code}${suffix}`, op.full_name);
}

export function rejectRefund(refundId: string, reason: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const r = state.refunds.find((x) => x.id === refundId);
  if (!r) throw portalError("That refund was not found.");
  if (r.status === "executed" || r.status === "rejected") throw portalError("This refund has already been finalised.");
  const cleanReason = cleanText(reason, 400).trim();
  if (cleanReason.length < 10) throw portalError("Explain why this refund is rejected.");
  const prev = r.status;
  r.status = "rejected";
  r.failure_reason = cleanReason;
  r.executed_by = op.full_name;
  r.executed_at = nowIso();
  recordAudit(actorId, "refund_rejected", "refund", r.id, prev, cleanReason, r.id);
  log("refund", state.projects.find((x) => x.id === r.project.id) ?? null, `Refund rejected for ${r.project.code}: ${cleanReason}`, op.full_name);
}

/** PRD 11.3 liability determination: the project's supervisor decides, with a reason. */
export function decideLiability(refundId: string, decision: NonNullable<RefundRequest["liability_decision"]>, reason: string, partialInr: Minor | null, actorId: string) {
  const r = state.refunds.find((x) => x.id === refundId);
  if (!r) throw portalError("That refund was not found.");
  if (r.status === "executed") throw portalError("This refund was already executed.");
  const p = mustProject(r.project.id);
  assertSupervisorOwns(p, actorId);
  reason = cleanText(reason, 1000).trim();
  if (reason.length < 10) throw portalError("Write the reason in a sentence. The doer can see it.");
  const working = p.doers.filter(isActiveDoer);
  if (decision === "partial") {
    const total = working.reduce((s, d) => s + d.payout_amount_inr, 0);
    if (partialInr === null || !Number.isSafeInteger(partialInr) || partialInr <= 0 || partialInr >= total) {
      throw portalError("Set a partial payout above zero and below the full payout.");
    }
  }
  r.liability_decision = decision;
  r.liability_reason = reason;
  r.liability_decided_by = opName(actorId);
  // Apply to each doer line. Company process failure pays the doer in full.
  const total = working.reduce((s, d) => s + d.payout_amount_inr, 0) || 1;
  for (const pd of working) {
    pd.liability_decision = decision === "company_process" ? "not_at_fault" : decision;
    pd.partial_payout_inr = decision === "partial" && partialInr ? Math.round((partialInr * pd.payout_amount_inr) / total) : null;
  }
  touch(p);
  log("refund", p, `Fault decision recorded: ${decision.replace(/_/g, " ")}`, opName(actorId));
  notify("qqd", "Fault decision recorded", `${p.code} refund is ready to execute.`, "/refunds", "info");
}

/* ------------------------------------------------------------------ */
/* Revisions, flags, doer replacement, history                         */
/* ------------------------------------------------------------------ */

/** Demo only: the client asks for changes on a delivery (PRD BR-012: 3 free). */
export function simulateClientRevision(projectId: string, reason: string) {
  const p = mustProject(projectId);
  if (p.status !== "delivered") throw portalError("Only delivered work can be sent back by the client.");
  const maxFree = FREE_REVISIONS + (p.extra_free_revisions ?? 0);
  if (p.revision_count >= maxFree) throw portalError(`All ${maxFree} free revisions are used. Further changes need a paid quote.`);
  p.revision_count += 1;
  p.client_rejection_count = (p.client_rejection_count ?? 0) + 1;
  p.client_revision_reason = cleanText(reason, 1000).trim() || "Please adjust as discussed.";
  if (p.client_rejection_count >= QUALITY_RECHECK_AFTER && !p.quality_recheck_at) {
    p.quality_recheck_at = nowIso();
    p.quality_recheck_cleared_at = null;
    notify("qqd", "Client rejected twice", `${p.code} was sent back ${p.client_rejection_count} times. Check it again.`, "/quality", "danger");
  }
  p.status = "in_progress";
  p.qc = null;
  p.qc_bounce_count = 0;
  p.progress_percent = 80;
  p.progress_label = `Revision ${p.revision_count} of ${maxFree}`;
  p.progress_updated_at = nowIso();
  for (const a of p.attachments) if (a.kind === "deliverable") a.client_visible = false;
  // The doers who delivered pick the work back up.
  for (const pd of p.doers) {
    if (pd.status !== "completed") continue;
    pd.status = "accepted";
    const d = state.doers.find((x) => x.id === pd.doer_id);
    if (d) d.active_project_count += 1;
  }
  touch(p);
  recountSupervisorLoad();
  systemMessage(p, "Revision requested");
  log("progress", p, `Client asked for changes (revision ${p.revision_count} of ${FREE_REVISIONS})`, "Client");
  if (p.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "Client asked for changes", `${p.code}: ${p.client_revision_reason}`, `/projects/${p.id}`, "warning");
  }
}

/** Demo only: the client approves. Payouts open for QQD (PRD 6.1 step 23). */
export function simulateClientApprove(projectId: string) {
  const p = mustProject(projectId);
  if (p.status !== "delivered") throw portalError("Only delivered work can be approved.");
  p.status = "completed";
  p.approved_at = nowIso();
  p.client_rating = p.client_rating ?? 5;
  p.client_review_note = p.client_review_note ?? "Delivered as expected and approved on portal.";
  for (const a of p.attachments) if (a.kind === "deliverable" || a.kind === "quality_report") a.client_visible = true;
  freeDoerSlots(p);
  touch(p);
  systemMessage(p, "You approved this delivery. Project complete.");
  log("approved", p, "Client approved the delivery", "Client");
  notify("qqd", "Ready to pay", `${p.code} was approved. Pay the doer within 24 hours.`, "/disbursement", "info");
}

/** Demo only: the client raises a flag. The third opens a critical Support ticket (PRD 6.5). */
export function simulateClientFlag(projectId: string, reason: Flag["reason"], detail: string) {
  const p = mustProject(projectId);
  if (p.status !== "in_progress" && p.status !== "in_review" && p.status !== "delivered") throw portalError("Flags are raised on live work.");
  if (p.flag_count >= MAX_FLAGS) throw portalError("This project already has 3 flags. The client goes through Support now.");
  p.flags.push({ id: nextId("fl"), reason, detail: cleanText(detail, 500).trim() || "The client is not happy with progress.", raised_at: nowIso(), resolved_at: null });
  p.flag_count += 1;
  touch(p);
  systemMessage(p, "This project has been escalated");
  log("flag", p, `Client raised flag ${p.flag_count} of ${MAX_FLAGS}: ${reason.replace("_", " ")}`, "Client");
  if (p.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", `Flag ${p.flag_count} of 3`, `${p.code}: reply within 2 hours.`, `/projects/${p.id}`, "danger");
  }
  if (p.flag_count === MAX_FLAGS) {
    const ref = `SUP-000${420 + state.tickets.length}`;
    state.tickets.unshift({
      id: nextId("t"), reference: ref, subject: `Third flag raised on ${p.code}`, category: reason === "delay" ? "delay_complaint" : "quality_complaint", priority: "critical",
      status: "new", source: "third_flag", owner_id: null, project_id: p.id, project_code: p.code, requester: { role: "client", label: p.client.display_name },
      created_at: nowIso(), first_response_at: null, resolved_at: null, resolution: null, refund_recommendation: null,
      entries: [{ id: nextId("te"), kind: "event", author_label: "System", body: "Third flag raised. Escalated to QQD and Support.", created_at: nowIso() }],
    });
    notify("support", "Critical ticket", `${ref}: third flag on ${p.code}.`, "/tickets", "danger");
    notify("qqd", "Third flag", `${p.code} is escalated to QQD.`, `/projects/${p.id}`, "danger");
  }
}

/** Reply to a flag in the client thread and mark it handled (PRD 6.5). */
export function respondToFlag(projectId: string, flagId: string, message: string, actorId: string) {
  const p = mustProject(projectId);
  assertSupervisorOwns(p, actorId);
  const f = p.flags.find((x) => x.id === flagId);
  if (!f) throw portalError("That flag was not found.");
  if (f.resolved_at) throw portalError("This flag is already handled.");
  const text = cleanText(message, MESSAGE_MAX).trim();
  if (text.length < 20) throw portalError("Write the client a clear reply or plan.");
  sendMessage(p.id, "client", text, actorId);
  f.resolved_at = nowIso();
  touch(p);
  log("flag", p, `Replied to flag: ${f.reason.replace("_", " ")}`, opName(actorId));
}

/**
 * Take a doer off the project quietly (PRD 6.5, third flag). The client is told
 * nothing. Their slot frees, the link is cleared, and the part goes back to sourcing.
 */
export function replaceDoer(projectDoerId: string, reason: string, actorId: string) {
  const p = state.projects.find((x) => x.doers.some((pd) => pd.id === projectDoerId));
  const pd = p?.doers.find((x) => x.id === projectDoerId);
  if (!p || !pd) throw portalError("That doer was not found on this project.");
  assertSupervisorOwns(p, actorId);
  if (pd.status !== "accepted") throw portalError("Only a doer who is working can be replaced.");
  if (p.status !== "in_progress" && p.status !== "in_review") throw portalError("Doers can only be replaced while work is live.");
  reason = cleanText(reason, 1000).trim();
  if (reason.length < 10) throw portalError("Write why, in a sentence. It stays internal.");
  pd.status = "removed";
  pd.decline_reason = reason;
  pd.working_link = null;
  const d = state.doers.find((x) => x.id === pd.doer_id);
  if (d) d.active_project_count = Math.max(0, d.active_project_count - 1);
  if (p.status === "in_review") {
    p.status = "in_progress";
    p.qc = null;
  }
  p.failed_offer_count = 0;
  p.in_open_pool = false;
  touch(p);
  recountSupervisorLoad();
  log("offer_declined", p, `${pd.doer_code} taken off the project`, opName(actorId));
}

export function projectHistory(projectId: string, actorId: string) {
  const p = read.project(projectId, actorId);
  return clone(state.activity.filter((e) => e.project_id === p.id || e.project_code === p.code));
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

function mustCase(id: string): VerificationCase {
  const c = state.verification.find((x) => x.id === id);
  if (!c) throw portalError("That verification case was not found.");
  return c;
}

export function recordDocumentCheck(caseId: string, patch: Pick<VerificationCase, "documents" | "payout_name_matches">, actorId: string) {
  assertSegment(actorId, "qqd");
  const c = mustCase(caseId);
  if (c.stage !== "document_check" && c.stage !== "awaiting_supervisor") throw portalError("This check is already done.");
  c.documents = patch.documents;
  c.payout_name_matches = patch.payout_name_matches;
  if (c.stage === "document_check" && c.documents.every((d) => d.legible && d.name_matches) && c.payout_name_matches) c.stage = "awaiting_supervisor";
}

export function assignOnboarding(caseId: string, supervisorId: string, actorId: string) {
  assertSegment(actorId, "qqd");
  const c = mustCase(caseId);
  if (c.stage !== "document_check" && c.stage !== "awaiting_supervisor") throw portalError("This doer is already past this step.");
  if (operator(supervisorId)?.segment !== "supervisor") throw portalError("Choose a supervisor.");
  if (c.documents.some((d) => !d.legible || !d.name_matches) || !c.payout_name_matches) throw portalError("Confirm every document and the payout name before assigning.");
  c.stage = "supervisor_call";
  c.assigned_supervisor_id = supervisorId;
}

export function decideVerification(caseId: string, approve: boolean, reason: string, actorId: string) {
  const c = mustCase(caseId);
  const op = operator(actorId);
  if (op?.segment === "supervisor" && c.assigned_supervisor_id !== actorId) throw portalError("This doer is assigned to another supervisor for onboarding.");
  if (op?.segment === "support") throw portalError("Support cannot verify doers.");
  if (c.stage === "verified" || c.stage === "rejected") throw portalError("This doer was already decided.");
  if (op?.segment === "supervisor" && c.stage !== "supervisor_call") throw portalError("This doer isn't ready for the identity call yet.");
  if (!approve && reason.trim().length < 10) throw portalError("Give the doer a clear reason and how to resubmit.");
  c.stage = approve ? "verified" : "rejected";
  c.rejection_reason = approve ? null : reason.trim();
  const d = state.doers.find((x) => x.id === c.doer_id);
  if (d) {
    d.verification_status = approve ? "verified" : "rejected";
    d.pan_on_file = approve;
    if (approve) d.level = 1;
  }
  recordAudit(actorId, "doer_verification_decided", "doer", c.doer_id, "pending", approve ? "verified" : `rejected: ${c.rejection_reason}`);
  log("ticket", null, `${c.doer_code} ${approve ? "verified, Level 1" : "verification rejected"}`, opName(actorId));
}

/* ------------------------------------------------------------------ */
/* Support                                                             */
/* ------------------------------------------------------------------ */

function mustTicket(id: string): Ticket {
  const t = state.tickets.find((x) => x.id === id);
  if (!t) throw portalError("That ticket was not found.");
  return t;
}

function addEntry(t: Ticket, kind: TicketEntry["kind"], author: string, body: string) {
  t.entries.push({ id: nextId("te"), kind, author_label: author, body, created_at: nowIso() });
}

export function replyTicket(ticketId: string, body: string, actorId: string, internal: boolean) {
  const t = mustTicket(ticketId);
  body = cleanText(body, 4000);
  if (!body.trim()) throw portalError("Write something first.");
  if (!TICKET_OPEN(t)) throw portalError("Reopen the ticket to reply.");
  if (operator(actorId)?.segment === "supervisor") throw portalError("Tickets are handled by Support and QQD.");
  // Internal notes are never visible to the requester (PRD 11.3).
  addEntry(t, internal ? "internal_note" : "reply", internal ? opName(actorId) : "Support", body.trim());
  if (!internal && !t.first_response_at) t.first_response_at = nowIso();
  if (!internal && t.status === "new") t.status = "in_progress";
  if (!t.owner_id) t.owner_id = actorId;
}

const TICKET_OPEN = (t: Ticket) => t.status !== "resolved" && t.status !== "closed";

export function updateTicket(ticketId: string, patch: Partial<Pick<Ticket, "status" | "priority" | "owner_id" | "category">>, actorId: string) {
  assertSegment(actorId, "support", "qqd");
  const t = mustTicket(ticketId);
  if ((patch.status === "resolved" || patch.status === "closed") && !t.resolution) throw portalError("Record a resolution before closing this ticket.");
  const changes: string[] = [];
  const before = `status=${t.status} priority=${t.priority} owner=${t.owner_id ?? "none"} category=${t.category}`;
  if (patch.status && patch.status !== t.status) changes.push(`status to ${patch.status.replace(/_/g, " ")}`);
  if (patch.priority && patch.priority !== t.priority) changes.push(`priority to ${patch.priority}`);
  if (patch.owner_id !== undefined && patch.owner_id !== t.owner_id) changes.push(`owner to ${patch.owner_id ? opName(patch.owner_id) : "unassigned"}`);
  if (patch.category && patch.category !== t.category) changes.push(`category to ${patch.category.replace(/_/g, " ")}`);
  Object.assign(t, patch);
  if (changes.length) {
    addEntry(t, "event", opName(actorId), `Changed ${changes.join(", ")}`);
    recordAudit(actorId, "ticket_updated", "ticket", t.id, before, `status=${t.status} priority=${t.priority} owner=${t.owner_id ?? "none"} category=${t.category}`);
  }
}

export function resolveTicket(ticketId: string, resolution: string, actorId: string) {
  assertSegment(actorId, "support", "qqd");
  const t = mustTicket(ticketId);
  resolution = cleanText(resolution, 2000);
  if (resolution.trim().length < 10) throw portalError("Describe the resolution in a sentence or two.");
  t.resolution = resolution.trim();
  t.status = "resolved";
  t.resolved_at = nowIso();
  addEntry(t, "event", opName(actorId), "Resolved");
}

/** Support may recommend a refund; only QQD executes one (PRD 11.3 rule). */
export function recommendRefund(ticketId: string, rec: NonNullable<Ticket["refund_recommendation"]>, actorId: string) {
  assertSegment(actorId, "support");
  const t = mustTicket(ticketId);
  if (!t.project_code) throw portalError("Link the ticket to a project before recommending a refund.");
  // One recommendation per ticket, so a refund can never be queued twice.
  if (t.refund_recommendation || state.refunds.some((r) => r.ticket_reference === t.reference && r.status !== "failed")) {
    throw portalError("A refund is already recommended for this ticket.");
  }
  if (!Number.isSafeInteger(rec.amount) || rec.amount <= 0) throw portalError("Enter a refund amount.");
  if (rec.note.trim().length < 20) throw portalError("Explain the recommendation so QQD can act on it.");
  const p = state.projects.find((x) => x.code === t.project_code);
  if (p && (p.status === "completed" || p.approved_at)) throw portalError("The refund window closed at client approval.");
  if (p && rec.amount > (p.quote_amount ?? 0)) throw portalError("A refund cannot exceed the amount paid.");
  t.refund_recommendation = { ...rec, note: rec.note.trim() };
  t.status = "awaiting_internal";
  addEntry(t, "event", opName(actorId), `Recommended a ${rec.kind} refund and sent it to QQD`);
  const preDoer = p ? !p.doers.some((pd) => isActiveDoer(pd) || pd.status === "completed") : false;
  const quoteInr = p?.quote_amount_inr ?? Math.round(rec.amount * seed.DEMO_FX_TO_INR[rec.currency]);
  const capturedFee = p?.gateway_fee_inr != null ? p.gateway_fee_inr : Math.round(quoteInr * 0.025);
  const requestedInr = Math.round(rec.amount * seed.DEMO_FX_TO_INR[rec.currency]);
  const breakdown = computeRefundBreakdown({
    quoteInr,
    creditsAppliedInr: p?.credits_applied_inr ?? 0,
    gatewayFeeInr: capturedFee,
    requestedAmountInr: requestedInr,
    kind: rec.kind,
    preDoer,
  });
  state.refunds.unshift({
    id: nextId("rf"), ticket_reference: t.reference,
    project: p
      ? { id: p.id, code: p.code, title: p.title, category: p.category, quote_amount: p.quote_amount, quote_currency: p.quote_currency, quote_amount_inr: p.quote_amount_inr, status: p.status }
      : { id: "unknown", code: t.project_code, title: t.subject, category: "other", quote_amount: rec.amount, quote_currency: rec.currency, quote_amount_inr: null, status: "in_progress" },
    kind: rec.kind, amount: breakdown.cashRefundInr, cash_refund_inr: breakdown.cashRefundInr, currency: rec.currency, recommended_by: opName(actorId), recommendation: rec.note.trim(),
    liability_decision: null, liability_reason: null, liability_decided_by: null,
    gateway_fee_inr: breakdown.gatewayFeeDeductedInr, credits_restored_inr: breakdown.creditsRestoredInr,
    approved_at: nowIso(), status: "awaiting_execution", executed_by: null, executed_at: null,
  });
  notify("qqd", "Refund approved by Support", `${t.reference} ${rec.kind} refund for ${t.project_code} is waiting for the supervisor's fault decision.`, "/refunds", "info");
  if (p?.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "Decide doer fault", `Support approved a refund on ${p.code}. Decide if the doer was at fault.`, `/projects/${p.id}`, "warning");
  }
}

/** SP-25 / PRD 11.3: Support or QQD grants an extra free revision on a complaint ticket. */
export function grantFreeRevision(ticketId: string, actorId: string) {
  assertSegment(actorId, "support", "qqd");
  const t = mustTicket(ticketId);
  if (!t.project_code) throw portalError("Link the ticket to a project first.");
  const p = state.projects.find((x) => x.code === t.project_code);
  if (!p) throw portalError("That project was not found.");
  if (p.status === "cancelled") throw portalError("Cannot grant a revision on a cancelled project.");
  p.extra_free_revisions = (p.extra_free_revisions ?? 0) + 1;
  touch(p);
  addEntry(t, "event", opName(actorId), `Granted an extra free revision on ${p.code}`);
  recordAudit(actorId, "grant_free_revision", "ticket", t.id, `${p.extra_free_revisions - 1}`, `${p.extra_free_revisions}`);
  if (p.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "Extra free revision granted", `${opName(actorId)} granted an extra free revision on ${p.code}.`, `/projects/${p.id}`, "info");
  }
}

/** SP-25 / PRD 11.3: Support or QQD expedites a delayed project. */
export function expediteTicketProject(ticketId: string, actorId: string) {
  assertSegment(actorId, "support", "qqd");
  const t = mustTicket(ticketId);
  if (!t.project_code) throw portalError("Link the ticket to a project first.");
  const p = state.projects.find((x) => x.code === t.project_code);
  if (!p) throw portalError("That project was not found.");
  const prev = p.urgency;
  p.urgency = "urgent";
  touch(p);
  addEntry(t, "event", opName(actorId), `Marked ${p.code} Urgent to expedite delivery`);
  recordAudit(actorId, "expedite_project", "ticket", t.id, prev, "urgent");
  if (p.supervisor_id === seed.DEMO_IDENTITY.supervisor) {
    notify("supervisor", "Project expedited", `${opName(actorId)} marked ${p.code} Urgent via ${t.reference}.`, `/projects/${p.id}`, "warning");
  }
}

/** SP-25 / PRD 11.3: Support or QQD reissues an invoice from a billing ticket. */
export function reissueInvoice(ticketId: string, actorId: string) {
  assertSegment(actorId, "support", "qqd");
  const t = mustTicket(ticketId);
  if (!t.project_code) throw portalError("Link the ticket to a project first.");
  const p = state.projects.find((x) => x.code === t.project_code);
  if (!p) throw portalError("That project was not found.");
  const prev = p.invoice_number ?? `INV-${p.code.replace("AX-", "")}`;
  const base = prev.replace(/-R\d+$/, "");
  const match = prev.match(/-R(\d+)$/);
  const nextRev = match ? Number(match[1]) + 1 : 1;
  p.invoice_number = `${base}-R${nextRev}`;
  touch(p);
  addEntry(t, "event", opName(actorId), `Reissued invoice ${p.invoice_number}`);
  recordAudit(actorId, "reissue_invoice", "ticket", t.id, prev, p.invoice_number);
}

/* ------------------------------------------------------------------ */
/* Training                                                            */
/* ------------------------------------------------------------------ */

export function createModule(input: Pick<TrainingModule, "title" | "description" | "audience" | "categories" | "has_assessment">, actorId: string) {
  assertSegment(actorId, "qqd"); // FR-SV-013
  if (input.title.trim().length < 4) throw portalError("Give the module a title.");
  const mod: TrainingModule = { id: nextId("tm"), ...input, title: cleanText(input.title, 120).trim(), description: cleanText(input.description, 500).trim(), state: "draft", completion_rate: 0, completions: 0, updated_at: nowIso(), body: "", video_url: null, files: [], questions: [], completion_by_category: {}, completion_by_doer: [] };
  state.training.unshift(mod);
  return clone(mod);
}

export function setModuleState(id: string, next: TrainingModule["state"], actorId: string) {
  assertSegment(actorId, "qqd");
  const m = state.training.find((x) => x.id === id);
  if (!m) throw portalError("That module was not found.");
  m.state = next;
  m.updated_at = nowIso();
}


/* ------------------------------------------------------------------ */
/* QQD: re-quote, supervisor checks, training content, login pool      */
/* ------------------------------------------------------------------ */

/** Send a quoted task back to the quote queue, for example after it expired (PRD 6.8). */
export function reopenQuote(projectId: string, actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  const cancelledByExpiry = p.status === "cancelled" && p.cancellation_reason === "quote_expired";
  if (p.status !== "awaiting_payment" && !cancelledByExpiry) throw portalError("Only an unpaid quote can be reopened.");
  const before = `${p.status} ${p.quote_amount_inr ?? ""}`.trim();
  p.status = "awaiting_quote";
  p.quote_amount = null;
  p.quote_amount_inr = null;
  p.quote_note = null;
  p.quote_expires_at = null;
  p.quote_sent_at = null;
  p.delivery_duration_hours = null;
  p.cancelled_at = null;
  p.cancellation_reason = null;
  // The submission time stays true; the quote SLA restarts from the requeue time (SPN-09).
  p.requeued_at = nowIso();
  touch(p);
  log("quoted", p, "Sent back to the quote queue for a new quote", opName(actorId));
  recordAudit(actorId, "quote_reopened", "project", p.id, before, "awaiting_quote");
}

export function decideSupervisorApplication(id: string, approve: boolean, reason: string, actorId: string) {
  const op = assertSegment(actorId, "qqd"); // FR-SV-014: QQD verifies supervisors directly
  const a = state.applications.find((x) => x.id === id);
  if (!a) throw portalError("That application was not found.");
  if (a.status !== "pending") throw portalError("This application was already decided.");
  if (approve && (!a.id_checked || !a.interview_done)) throw portalError("Check their ID and finish the interview first.");
  reason = cleanText(reason, 1000).trim();
  if (!approve && reason.length < 10) throw portalError("Write the reason in a sentence.");
  if (approve) {
    const emailConflict = state.operators.some((o) => o.email.toLowerCase() === a.email.toLowerCase());
    if (emailConflict) throw portalError("That email is already registered on another staff account.");
    state.operators.push({
      id: nextId("op"),
      full_name: a.full_name,
      email: a.email,
      segment: "supervisor",
      categories: [...a.categories],
      on_duty: true,
      is_lead: false,
      active_project_count: 0,
      average_rating: null,
      joined_at: nowIso(),
    });
  }
  a.status = approve ? "approved" : "rejected";
  a.decided_by = op.full_name;
  a.reason = approve ? null : reason;
  recordAudit(actorId, "supervisor_application_decided", "operator", a.id, "pending", approve ? `approved:${a.email}` : `rejected:${reason}`);
  log("ticket", null, `${a.full_name} ${approve ? "approved as a supervisor" : "not approved"}`, op.full_name);
}

export function appointOperator(
  input: { full_name: string; email: string; segment: "supervisor" | "support"; categories?: Operator["categories"]; reason: string },
  actorId: string,
) {
  const actor = assertSegment(actorId, "qqd");
  const fullName = cleanText(input.full_name, 120).trim();
  const email = cleanText(input.email, 160).trim().toLowerCase();
  const reason = cleanText(input.reason, 400).trim();
  if (fullName.length < 2) throw portalError("Enter the operator's full name.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw portalError("Enter a valid email address.");
  if (reason.length < 5) throw portalError("Write a short reason for this appointment.");
  if (state.operators.some((o) => o.email.toLowerCase() === email)) {
    throw portalError("This email already belongs to another account.", 409);
  }
  const created: Operator = {
    id: nextId("op"),
    full_name: fullName,
    email,
    segment: input.segment,
    categories: input.segment === "supervisor" ? [...(input.categories ?? [])] : [],
    on_duty: true,
    is_lead: false,
    active_project_count: 0,
    average_rating: null,
    joined_at: nowIso(),
  };
  state.operators.push(created);
  recordAudit(actorId, "operator_appointed", "operator", created.id, null, `${input.segment}:${email} (${reason})`);
  log("ticket", null, `Appointed ${fullName} as ${input.segment === "supervisor" ? "Supervisor" : "Support"}`, actor.full_name);
  return clone(created);
}

export function revokeOperator(operatorId: string, reason: string, actorId: string) {
  const actor = assertSegment(actorId, "qqd");
  const target = state.operators.find((o) => o.id === operatorId);
  if (!target) throw portalError("That staff member was not found.");
  if (target.segment === "qqd") throw portalError("QQD roles are managed in AdminX.", 403);
  if (target.id === actorId) throw portalError("You cannot revoke your own account.");
  const cleanReason = cleanText(reason, 400).trim();
  if (cleanReason.length < 5) throw portalError("Write a short reason for revoking access.");
  state.operators = state.operators.filter((o) => o.id !== operatorId);
  if (target.segment === "supervisor") {
    for (const p of state.projects) {
      if (p.supervisor_id === operatorId) p.supervisor_id = null;
    }
    recountSupervisorLoad();
  }
  recordAudit(actorId, "operator_revoked", "operator", operatorId, `${target.segment}:${target.email}`, cleanReason, operatorId);
  log("ticket", null, `Revoked ${target.full_name} (${target.segment === "supervisor" ? "Supervisor" : "Support"}): ${cleanReason}`, actor.full_name);
}

export function updateApplicationChecks(id: string, patch: Pick<SupervisorApplication, "id_checked" | "interview_done">, actorId: string) {
  assertSegment(actorId, "qqd");
  const a = state.applications.find((x) => x.id === id);
  if (!a || a.status !== "pending") throw portalError("This application can't be changed.");
  Object.assign(a, patch);
}

const VIDEO_HOSTS = ["youtube.com", "youtu.be", "vimeo.com", "loom.com"];

export function updateModule(
  id: string,
  patch: Pick<TrainingModule, "title" | "description" | "body" | "video_url" | "files" | "questions" | "audience" | "categories">,
  actorId: string,
) {
  assertSegment(actorId, "qqd");
  const m = state.training.find((x) => x.id === id);
  if (!m) throw portalError("That module was not found.");
  const title = cleanText(patch.title, 120).trim();
  if (title.length < 4) throw portalError("Give the module a title.");
  let video: string | null = null;
  if (patch.video_url && patch.video_url.trim()) {
    let u: URL;
    try {
      u = new URL(patch.video_url.trim());
    } catch {
      throw portalError("Enter the full video link, starting with https://");
    }
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || !VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) throw portalError("Use a YouTube, Vimeo or Loom link.");
    video = u.toString();
  }
  const questions: TrainingQuestion[] = patch.questions.map((q, i) => {
    const prompt = cleanText(q.prompt, 300).trim();
    const options = q.options.map((o) => cleanText(o, 200).trim()).filter(Boolean);
    if (!prompt) throw portalError(`Question ${i + 1} needs a question.`);
    if (options.length < 2) throw portalError(`Question ${i + 1} needs at least two answers.`);
    if (q.answer < 0 || q.answer >= options.length) throw portalError(`Pick the right answer for question ${i + 1}.`);
    return { id: q.id || nextId("q"), prompt, options, answer: q.answer };
  });
  Object.assign(m, {
    title,
    description: cleanText(patch.description, 500).trim(),
    body: cleanText(patch.body, 20000),
    video_url: video,
    files: patch.files.map((f) => cleanText(f, 200)).slice(0, 10),
    questions,
    has_assessment: questions.length > 0,
    audience: patch.audience,
    categories: patch.categories,
    updated_at: nowIso(),
  });
  return clone(m);
}

export function addWorkspaceLogins(count: number, actorId: string) {
  assertSegment(actorId, "qqd");
  if (!Number.isInteger(count) || count < 1 || count > 50) throw portalError("Add between 1 and 50 logins.");
  state.poolSize += count;
  log("working_link_set", null, `Added ${count} workspace logins (${state.poolSize} total)`, opName(actorId));
}


/* ------------------------------------------------------------------ */
/* Escalation, reassignment, preferences                                */
/* ------------------------------------------------------------------ */

/** PRD 11.3 ticket source "Supervisor escalation": a supervisor asks Support for help. */
export function escalateToSupport(
  projectId: string,
  input: { category: Ticket["category"]; priority?: Ticket["priority"]; subject: string; body: string },
  actorId: string,
) {
  const p = mustProject(projectId);
  assertSupervisorOwns(p, actorId);
  const subject = cleanText(input.subject, 140).trim();
  const body = cleanText(input.body, 4000).trim();
  if (subject.length < 5) throw portalError("Add a short subject.");
  if (body.length < 20) throw portalError("Tell Support what happened and what you need.");
  const priority = input.priority ?? defaultTicketPriority(input.category);
  const t: Ticket = {
    id: nextId("t"), reference: `SUP-000${430 + state.tickets.length}`, subject, category: input.category, priority, status: "new",
    source: "supervisor_escalation", owner_id: null, project_id: p.id, project_code: p.code, requester: { role: "internal", label: opName(actorId) },
    created_at: nowIso(), first_response_at: null, resolved_at: null, resolution: null, refund_recommendation: null,
    entries: [{ id: nextId("te"), kind: "requester", author_label: opName(actorId), body, created_at: nowIso() }],
  };
  state.tickets.unshift(t);
  log("ticket", p, `Escalated to Support: ${t.reference}`, opName(actorId));
  notify("support", "Supervisor escalation", `${t.reference}: ${subject}`, `/tickets/${t.id}`, priority === "critical" || priority === "high" ? "danger" : "info");
  return clone(t);
}

/** QQD hands a live project to another supervisor. The client sees no change (PRD 13.1). */
export function reassignSupervisor(projectId: string, supervisorId: string, reason: string, actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (!["in_progress", "in_review", "delivered"].includes(p.status)) throw portalError("Only live projects can change supervisor.");
  if (!p.supervisor_id) throw portalError("Assign a supervisor first.");
  if (p.supervisor_id === supervisorId) throw portalError("That supervisor already has this project.");
  const to = operator(supervisorId);
  if (to?.segment !== "supervisor") throw portalError("Choose a supervisor.");
  assertAllottable(to);
  reason = cleanText(reason, 500).trim();
  if (reason.length < 5) throw portalError("Add a short reason.");
  const from = opName(p.supervisor_id);
  p.supervisor_id = supervisorId;
  touch(p);
  recountSupervisorLoad();
  recordAudit(actorId, "supervisor_reassigned", "project", p.id, from, `${to.full_name}: ${reason}`);
  log("supervisor_assigned", p, `Moved from ${from} to ${to.full_name}: ${reason}`, opName(actorId));
  if (supervisorId === seed.DEMO_IDENTITY.supervisor) notify("supervisor", "Project handed to you", `${p.code} ${p.title}`, `/projects/${p.id}`, "info");
}

const DEFAULT_PREFS: OperatorPreferences = {
  notify_in_app: true, notify_email: true, notify_whatsapp: false, notify_push: true, quiet_from: null, quiet_to: null, urgent_breaks_quiet: true,
};
const prefs = new Map<string, OperatorPreferences>();

export function readPreferences(operatorId: string): OperatorPreferences {
  return clone(prefs.get(operatorId) ?? DEFAULT_PREFS);
}

export function savePreferences(operatorId: string, next: OperatorPreferences) {
  if (!operator(operatorId)) throw portalError("Sign in again.");
  if (!next.notify_in_app) throw portalError("In-app notifications cannot be disabled.");
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if ((next.quiet_from && !time.test(next.quiet_from)) || (next.quiet_to && !time.test(next.quiet_to))) throw portalError("Use times like 22:00.");
  if (Boolean(next.quiet_from) !== Boolean(next.quiet_to)) throw portalError("Set both a start and an end for quiet hours.");
  prefs.set(operatorId, clone({ ...next, notify_in_app: true }));
}

/* ------------------------------------------------------------------ */
/* Operators and notifications                                         */
/* ------------------------------------------------------------------ */

export function setOnDuty(operatorId: string, onDuty: boolean) {
  const op = operator(operatorId);
  if (op) op.on_duty = onDuty;
}

export function markNotificationRead(segment: Segment, id: string | "all") {
  for (const n of state.notifications[segment]) {
    if ((id === "all" || n.id === id) && !n.read_at) n.read_at = nowIso();
  }
}

/* ------------------------------------------------------------------ */
/* Brief redaction, doer rating, conduct, paid revisions & evidence   */
/* ------------------------------------------------------------------ */

/** Save redacted doer-safe brief copy and attachment visibility toggles (PRD 10.1, BR-001). */
export function updateDoerBrief(
  projectId: string,
  input: { doer_brief: string; attachment_visibility: Record<string, boolean> },
  actorId: string,
) {
  const p = mustProject(projectId);
  const op = assertSegment(actorId, "supervisor", "qqd");
  if (op.segment === "supervisor") assertSupervisorOwns(p, actorId);
  p.doer_brief = cleanText(input.doer_brief, 8000).trim() || null;
  for (const a of p.attachments) {
    if (a.kind === "brief" && a.id in input.attachment_visibility) {
      a.doer_visible = Boolean(input.attachment_visibility[a.id]);
    }
  }
  touch(p);
  log("progress", p, "Updated redacted doer brief and file visibility", opName(actorId));
}

/** Post-completion supervisor rating of a doer across quality, timeliness and communication (PRD 10.10). */
export function rateDoer(
  projectId: string,
  input: { project_doer_id: string; quality: number; timeliness: number; communication: number; notes: string },
  actorId: string,
) {
  const p = mustProject(projectId);
  const op = assertSegment(actorId, "supervisor", "qqd");
  if (op.segment === "supervisor") assertSupervisorOwns(p, actorId);
  if (p.status !== "completed" && !p.payout_released_at) throw portalError("Rate doers after project approval or silent payout release.");
  const pd = p.doers.find((x) => x.id === input.project_doer_id);
  if (!pd || !isActiveDoer(pd)) throw portalError("That doer assignment was not found.");
  for (const val of [input.quality, input.timeliness, input.communication]) {
    if (!Number.isInteger(val) || val < 1 || val > 5) throw portalError("Ratings must be whole stars between 1 and 5.");
  }
  const cleanNotes = cleanText(input.notes, 1000).trim();
  const list = p.doer_ratings ?? [];
  const nextRating = {
    project_doer_id: pd.id,
    doer_id: pd.doer_id,
    quality: input.quality,
    timeliness: input.timeliness,
    communication: input.communication,
    notes: cleanNotes,
    rated_by: opName(actorId),
    rated_at: nowIso(),
  };
  p.doer_ratings = [...list.filter((r) => r.project_doer_id !== pd.id), nextRating];

  const d = state.doers.find((x) => x.id === pd.doer_id);
  if (d) {
    const score = Number(((input.quality + input.timeliness + input.communication) / 3).toFixed(2));
    const count = Math.max(1, d.projects_completed);
    const updatedAvg = d.average_rating === null ? score : Number((((d.average_rating * count) + score) / (count + 1)).toFixed(2));
    d.average_rating = updatedAvg;
    if (updatedAvg < 4.0) {
      d.review_flagged = true;
      notify("qqd", "Doer flagged for review", `${d.doer_code} dropped to ${updatedAvg.toFixed(1)} rating and requires review.`, `/doers/${d.id}`, "warning");
    }
  }
  touch(p);
  log("approved", p, `Rated ${pd.doer_code} (${input.quality}/${input.timeliness}/${input.communication})`, opName(actorId));
}

/** QQD conduct enforcement & level review actions (PRD 10.6, 10.10, 12.3, BR-037). */
export function conductDoerAction(
  doerId: string,
  input: { action: DoerConductEntry["action"]; level?: DoerLevel; reason: string },
  actorId: string,
) {
  const op = assertSegment(actorId, "qqd");
  const d = state.doers.find((x) => x.id === doerId);
  if (!d) throw portalError("That doer was not found.");
  const reason = cleanText(input.reason, 1000).trim();
  if (input.action !== "review_cleared" && reason.length < 10) {
    throw portalError("Record a clear reason in at least a sentence.");
  }
  if (input.action === "review_cleared") {
    d.review_flagged = false;
  } else if (input.action === "warning") {
    d.warning_count = (d.warning_count ?? 0) + 1;
  } else if (input.action === "suspended") {
    d.status = "suspended";
    d.availability = "away";
    d.suspension_until = new Date(Date.now() + 7 * 24 * HOUR).toISOString();
  } else if (input.action === "restored") {
    d.status = "active";
    d.suspension_until = null;
    d.review_flagged = false;
  } else if (input.action === "demoted" || input.action === "promoted") {
    const nextLevel = input.level ?? (input.action === "demoted" ? (Math.max(1, d.level - 1) as DoerLevel) : (Math.min(3, d.level + 1) as DoerLevel));
    d.level = nextLevel;
  } else if (input.action === "removed") {
    // SP-27 / PRD 4.2: QQD removes portal access and clears payouts; blacklist writes stay Admin-only.
    d.status = "removed";
    d.availability = "away";
    d.suspension_until = null;
    // Withdraw open offers so removed doer holds no pending invites; cleared balance remains payable (BR-037).
    for (const p of state.projects) {
      for (const pd of p.doers) {
        if (pd.doer_id === d.id && pd.status === "offered") pd.status = "removed";
      }
    }
  }
  const entry: DoerConductEntry = {
    id: nextId("dc"),
    action: input.action,
    reason: reason || "Review flag cleared by QQD",
    actor_label: op.full_name,
    created_at: nowIso(),
  };
  d.conduct_log = [entry, ...(d.conduct_log ?? [])];
  log("ticket", null, `${d.doer_code}: ${input.action.replace(/_/g, " ")} (${entry.reason})`, op.full_name);
  recordAudit(actorId, `doer_${input.action}`, "doer", d.id, null, entry.reason);
}

/** Demo-only trigger for a 4th+ revision request requiring a paid quote (PRD 6.1, 9.4). */
export function requestPaidRevision(projectId: string, reason: string) {
  const p = mustProject(projectId);
  if (p.status !== "delivered") throw portalError("Only delivered work can request a paid revision.");
  if (p.revision_count < FREE_REVISIONS + (p.extra_free_revisions ?? 0)) throw portalError("Free revisions remain on this project.");
  if (openChangeRequest(p)) throw portalError("A paid change is already open on this project.");
  const details = cleanText(reason, 1000).trim() || "Additional post-limit revision requested by client.";
  const cr: ChangeRequest = {
    id: nextId("chg"),
    details,
    status: "awaiting_quote",
    quote_amount: null,
    quote_currency: QUOTE_CURRENCY,
    quote_amount_inr: null,
    delivery_duration_hours: null,
    quote_note: null,
    quote_set_by: null,
    quoted_at: null,
    paid_at: null,
    created_at: nowIso(),
  };
  p.change_requests = [...(p.change_requests ?? []), cr];
  p.paid_revision_pending = true;
  p.client_revision_reason = details;
  touch(p);
  systemMessage(p, "Additional revision requested (paid quote pending)");
  log("progress", p, `Client requested paid revision #${p.revision_count + 1}`, "Client");
  notify("qqd", "Paid revision quote requested", `${p.code} used ${FREE_REVISIONS} free revisions and needs a paid add-on quote.`, `/quotes/${p.id}`, "warning");
}

/**
 * QQD prices a paid change request (PRD 9.4, AC-21). The change is its own record: the
 * original quote, split and status are never touched, and quote expiry does not apply to it.
 */
export function sendPaidRevisionQuote(projectId: string, input: QuoteInput, actorId: string) {
  assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (p.status !== "delivered") throw portalError("Paid revision quotes apply only to delivered work with all free revisions used.");
  if (p.revision_count < FREE_REVISIONS + (p.extra_free_revisions ?? 0)) throw portalError("Client still has free revisions remaining.");
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw portalError("Enter a quote amount above zero.");
  if (input.currency !== QUOTE_CURRENCY) throw portalError("Quotes are in INR for now.");
  if (!Number.isFinite(input.delivery_duration_hours) || input.delivery_duration_hours <= 0 || input.delivery_duration_hours > 8760) {
    throw portalError("Enter a valid delivery duration.");
  }
  let cr = openChangeRequest(p);
  if (!cr) {
    // QQD can price a change the client raised in chat before the request record exists.
    requestPaidRevision(projectId, p.client_revision_reason ?? "");
    cr = openChangeRequest(p);
  }
  if (!cr) throw portalError("Could not open a change request.");
  const before = cr.quote_amount_inr;
  const amountInr = Math.round(input.amount * seed.DEMO_FX_TO_INR[input.currency]);
  cr.quote_amount = input.amount;
  cr.quote_currency = input.currency;
  cr.quote_amount_inr = amountInr;
  cr.delivery_duration_hours = input.delivery_duration_hours;
  cr.quote_note = input.note.trim() || "Paid additional revision quote.";
  cr.quote_set_by = actorId;
  cr.quoted_at = nowIso();
  cr.status = "quoted";
  touch(p);
  systemMessage(p, "A paid revision quote has been sent");
  log("quoted", p, `Paid revision quote sent: ${input.currency} ${(input.amount / 100).toLocaleString()}`, opName(actorId));
  recordAudit(actorId, before === null ? "change_quote_sent" : "change_quote_updated", "project", p.id, before === null ? null : String(before), `${cr.id} ${amountInr}`);
}

/** Build chargeback evidence bundle for QQD/Support dispute defense (PRD 14.6). */
export function buildChargebackEvidence(projectId: string, actorId: string): ChargebackEvidencePack {
  const op = assertSegment(actorId, "qqd", "support", "supervisor");
  const p = read.project(projectId, op.id);
  const msgs = read.messages(p.id, "client");
  return {
    generated_at: nowIso(),
    project_code: p.code,
    title: p.title,
    category: p.category,
    status: p.status,
    invoice_number: p.invoice_number ?? null,
    razorpay_payment_id: p.razorpay_payment_id ?? null,
    quote_amount: p.quote_amount,
    quote_currency: p.quote_currency,
    paid_at: p.paid_at,
    delivered_at: p.delivered_at,
    approved_at: p.approved_at,
    brief: p.description,
    delivery_note: p.delivery_note,
    deliverables: p.attachments.filter((a) => a.kind === "deliverable" || a.kind === "quality_report").map((a) => a.filename),
    client_messages: msgs.map((m) => ({ sender_role: m.sender_role, body: m.body, created_at: m.created_at })),
  };
}

/* ------------------------------------------------------------------ */
/* Quality oversight: rejections, conduct, escalations, reviews, words */
/* ------------------------------------------------------------------ */

/** Two client rejections on one project send it back to QQD for a fresh look. */
export const QUALITY_RECHECK_AFTER = 2;

function flagLanguage(m: Message, p: Project) {
  const words = findBadWords(m.body);
  if (!words.length || state.languageFlags.some((f) => f.message_id === m.id)) return;
  state.languageFlags.unshift({
    id: nextId("lf"), message_id: m.id, project_id: p.id, project_code: p.code, channel: m.channel, sender_label: m.sender_label,
    masked_words: words.map(maskWord), masked_body: maskBadWords(m.body), created_at: m.created_at,
  });
  notify("qqd", "Abusive words in chat", `${m.sender_label} on ${p.code}.`, "/quality", "warning");
}
// Seeded chat is scanned once, the same way new messages are.
for (const m of state.messages) {
  const p = state.projects.find((x) => x.id === m.project_id);
  if (p && findBadWords(m.body).length) {
    state.languageFlags.unshift({
      id: nextId("lf"), message_id: m.id, project_id: p.id, project_code: p.code, channel: m.channel, sender_label: m.sender_label,
      masked_words: findBadWords(m.body).map(maskWord), masked_body: maskBadWords(m.body), created_at: m.created_at,
    });
  }
}

const rejections = (p: Project) => p.client_rejection_count ?? p.revision_count ?? 0;
const counted = (p: Project) => p.status === "in_progress" || p.status === "in_review" || p.status === "delivered" || p.status === "completed";

export function readQuality(actorId: string): { supervisors: QualityPerson[]; doers: QualityPerson[] } {
  assertSegment(actorId, "qqd");
  const supervisors: QualityPerson[] = state.operators.filter((o) => o.segment === "supervisor").map((o) => {
    const mine = state.projects.filter((p) => p.supervisor_id === o.id && counted(p));
    const sentBack = mine.filter((p) => rejections(p) > 0).length;
    return {
      kind: "supervisor", id: o.id, name: o.full_name, code: null, rating: o.average_rating, projects: mine.length, rejections: sentBack,
      rejection_rate: mine.length ? Math.round((sentBack / mine.length) * 100) : null, strikes: o.strike_count ?? 0, status: o.status ?? "active",
      conduct_log: clone(o.conduct_log ?? []),
      reviews: mine.flatMap((p) => (p.supervisor_reviews ?? []).map((r) => ({ project_code: p.code, stars: r.stars, note: r.note, by: r.doer_code, created_at: r.created_at }))),
    };
  });
  const doers: QualityPerson[] = state.doers.filter((d) => d.verification_status === "verified").map((d) => {
    const mine = state.projects.filter((p) => counted(p) && p.doers.some((pd) => pd.doer_id === d.id && isWorkingDoer(pd)));
    const sentBack = mine.filter((p) => rejections(p) > 0).length;
    return {
      kind: "doer", id: d.id, name: d.full_name, code: d.doer_code, rating: d.average_rating, projects: mine.length, rejections: sentBack,
      rejection_rate: mine.length ? Math.round((sentBack / mine.length) * 100) : null, strikes: (d.strike_count ?? 0) + (d.warning_count ?? 0), status: d.status,
      conduct_log: clone(d.conduct_log ?? []),
      reviews: state.projects.flatMap((p) => (p.doer_ratings ?? []).filter((r) => r.doer_id === d.id).map((r) => ({
        project_code: p.code, stars: Math.round((r.quality + r.timeliness + r.communication) / 3), note: r.notes, by: r.rated_by, created_at: r.rated_at,
      }))),
    };
  });
  return { supervisors, doers };
}

/** Projects the client sent back twice or more, still waiting for QQD to clear them. */
export function readRecheck(actorId: string): Project[] {
  assertSegment(actorId, "qqd");
  return clone(state.projects.filter((p) => p.quality_recheck_at && !p.quality_recheck_cleared_at));
}

export function clearRecheck(projectId: string, note: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const p = mustProject(projectId);
  if (!p.quality_recheck_at || p.quality_recheck_cleared_at) throw portalError("This project is not waiting for a quality check.");
  const clean = cleanText(note, 500).trim();
  if (clean.length < 5) throw portalError("Write what you checked.");
  p.quality_recheck_cleared_at = nowIso();
  touch(p);
  log("progress", p, `Quality re-check done: ${clean}`, op.full_name);
  recordAudit(actorId, "quality_recheck_cleared", "project", p.id, null, clean);
}

/** QQD conduct on a supervisor: rule break, suspend, remove, or restore. */
export function conductSupervisorAction(operatorId: string, input: { action: "rule_break" | "suspended" | "removed" | "restored"; reason: string }, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const sup = state.operators.find((o) => o.id === operatorId && o.segment === "supervisor");
  if (!sup) throw portalError("That supervisor was not found.");
  const reason = cleanText(input.reason, 1000).trim();
  if (reason.length < 10) throw portalError("Record a clear reason in at least a sentence.");
  if (sup.status === "removed" && input.action !== "restored") throw portalError(`${sup.full_name} was already removed.`);
  if (input.action === "rule_break") sup.strike_count = (sup.strike_count ?? 0) + 1;
  else if (input.action === "suspended") { sup.status = "suspended"; sup.on_duty = false; }
  else if (input.action === "removed") { sup.status = "removed"; sup.on_duty = false; }
  else if (input.action === "restored") sup.status = "active";
  const entry: DoerConductEntry = { id: nextId("sc"), action: input.action, reason, actor_label: op.full_name, created_at: nowIso() };
  sup.conduct_log = [entry, ...(sup.conduct_log ?? [])];
  log("ticket", null, `${sup.full_name}: ${input.action.replace(/_/g, " ")} (${reason})`, op.full_name);
  recordAudit(actorId, `supervisor_${input.action}`, "operator", sup.id, null, reason);
}

/** QQD records a rule break on a doer. Suspend and remove go through conductDoerAction. */
export function recordDoerRuleBreak(doerId: string, reason: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const d = state.doers.find((x) => x.id === doerId);
  if (!d) throw portalError("That doer was not found.");
  const clean = cleanText(reason, 1000).trim();
  if (clean.length < 10) throw portalError("Record a clear reason in at least a sentence.");
  d.strike_count = (d.strike_count ?? 0) + 1;
  d.conduct_log = [{ id: nextId("dc"), action: "rule_break", reason: clean, actor_label: op.full_name, created_at: nowIso() }, ...(d.conduct_log ?? [])];
  recordAudit(actorId, "doer_rule_break", "doer", d.id, null, clean);
}

/** A supervisor reports doer misconduct in one step. QQD is alerted, with a call request if asked. */
export function raiseEscalation(projectId: string, input: { project_doer_id: string; reason: string; call_requested: boolean }, actorId: string) {
  const p = mustProject(projectId);
  const op = assertSegment(actorId, "supervisor", "qqd");
  if (op.segment === "supervisor") assertSupervisorOwns(p, actorId);
  const pd = p.doers.find((x) => x.id === input.project_doer_id);
  if (!pd) throw portalError("Choose the doer.");
  const reason = cleanText(input.reason, 1000).trim();
  if (reason.length < 10) throw portalError("Say what happened in a sentence or two.");
  const sup = operator(p.supervisor_id) ?? op;
  const e: Escalation = {
    id: nextId("es"), project_id: p.id, project_code: p.code, doer_id: pd.doer_id, doer_code: pd.doer_code,
    supervisor_id: sup.id, supervisor_name: sup.full_name, supervisor_phone: sup.phone ?? null, reason, call_requested: input.call_requested,
    status: "open", created_at: nowIso(), resolved_at: null, resolved_by: null,
  };
  state.escalations.unshift(e);
  log("ticket", p, `Reported ${pd.doer_code}: ${reason}`, op.full_name);
  recordAudit(actorId, "doer_misconduct_reported", "project", p.id, null, `${pd.doer_code}: ${reason}`);
  notify("qqd", input.call_requested ? "Call the supervisor: doer issue" : "Doer issue reported", `${sup.full_name} on ${p.code} about ${pd.doer_code}.`, "/quality", "danger");
  return clone(e);
}

export function readEscalations(actorId: string): Escalation[] {
  const op = assertSegment(actorId, "supervisor", "qqd");
  return clone(op.segment === "qqd" ? state.escalations : state.escalations.filter((e) => e.supervisor_id === op.id));
}

export function resolveEscalation(id: string, note: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const e = state.escalations.find((x) => x.id === id);
  if (!e || e.status !== "open") throw portalError("This report is already closed.");
  const clean = cleanText(note, 500).trim();
  if (clean.length < 5) throw portalError("Write what was done.");
  e.status = "resolved";
  e.resolved_at = nowIso();
  e.resolved_by = op.full_name;
  recordAudit(actorId, "doer_misconduct_resolved", "project", e.project_id, null, clean);
}

export function readLanguageFlags(actorId: string): LanguageFlag[] {
  assertSegment(actorId, "qqd");
  return clone(state.languageFlags);
}

/** QQD marks an abusive-word chat flag reviewed so it clears from the unreviewed alert count. */
export function reviewLanguageFlag(id: string, actorId: string) {
  const op = assertSegment(actorId, "qqd");
  const flag = state.languageFlags.find((x) => x.id === id);
  if (!flag) throw portalError("That chat flag was not found.");
  if (flag.reviewed_at) return clone(flag);
  flag.reviewed_at = nowIso();
  flag.reviewed_by = op.full_name;
  recordAudit(actorId, "language_flag_reviewed", "project", flag.project_id, null, `${flag.sender_label}: ${flag.masked_words.join(", ")}`);
  return clone(flag);
}

/** Supervisors see modules for supervisors (or both) that are published, with their own completion. */
export function readMyTraining(actorId: string) {
  const op = assertSegment(actorId, "supervisor");
  return clone(
    state.training
      .filter((m) => m.state === "published" && (m.audience === "supervisor" || m.audience === "both"))
      .map((m) => ({ ...m, assigned_to_me: (m.assigned_supervisor_ids ?? []).includes(op.id), done_by_me: (m.completed_by_supervisor_ids ?? []).includes(op.id) })),
  );
}

export function completeSupervisorTraining(moduleId: string, actorId: string) {
  const op = assertSegment(actorId, "supervisor");
  const m = state.training.find((x) => x.id === moduleId);
  if (!m || m.state !== "published" || (m.audience !== "supervisor" && m.audience !== "both")) throw portalError("That training is not open to supervisors.");
  const done = m.completed_by_supervisor_ids ?? [];
  if (!done.includes(op.id)) m.completed_by_supervisor_ids = [...done, op.id];
  recordAudit(actorId, "supervisor_training_completed", "training", m.id, null, op.id);
}

export function assignSupervisorTraining(moduleId: string, supervisorIds: string[], actorId: string) {
  assertSegment(actorId, "qqd");
  const m = state.training.find((x) => x.id === moduleId);
  if (!m) throw portalError("That module was not found.");
  if (m.audience === "doer") throw portalError("Set the audience to supervisors or both first.");
  const valid = supervisorIds.filter((id) => operator(id)?.segment === "supervisor");
  m.assigned_supervisor_ids = valid;
  for (const id of valid) {
    if (id === seed.DEMO_IDENTITY.supervisor) notify("supervisor", "New training for you", m.title, "/my-training", "info");
  }
  recordAudit(actorId, "supervisor_training_assigned", "training", m.id, null, valid.join(","));
}

/* Doer resumes and portfolios ---------------------------------------- */

/** Resume files and portfolio links doers sent, for QQD. Pending first. */
export function readResumeReviews(actorId: string, status: ResumeReview["status"] | "all" = "pending"): ResumeReview[] {
  assertSegment(actorId, "qqd");
  return clone(state.resumeReviews.filter((r) => status === "all" || r.status === status));
}

export function decideResumeReview(id: string, decision: "approved" | "changes", note: string, actorId: string): ResumeReview {
  const op = assertSegment(actorId, "qqd");
  const r = state.resumeReviews.find((x) => x.id === id);
  if (!r) throw portalError("That submission was not found.");
  if (r.status !== "pending") throw portalError("This submission was already reviewed.");
  const clean = cleanText(note ?? "", 500).trim();
  if (decision === "changes" && clean.length < 10) throw portalError("Tell the doer what to change.");
  r.status = decision;
  r.note = clean || null;
  r.decided_at = nowIso();
  r.decided_by = op.full_name;
  log("progress", null, decision === "approved" ? `Approved resume and portfolio of ${r.doer_code}` : `Asked ${r.doer_code} to change their resume or portfolio: ${clean}`, op.full_name);
  recordAudit(actorId, decision === "approved" ? "resume_approved" : "resume_changes_requested", "doer", r.doer_id, "pending", clean ? `${decision}: ${clean}` : decision);
  return clone(r);
}
