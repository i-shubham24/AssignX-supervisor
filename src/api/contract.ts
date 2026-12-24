/**
 * Live-mode contract layer for the `/api/portal/*` calls that the backend has planned but not
 * built yet.
 *
 * Every request builder here sends exactly the shape in
 * `assignX-backend/documentation/backend-audit/backend-tickets.md` (camelCase, the ticket's
 * path and method). The backend's ValidationPipe rejects any field its DTO does not declare,
 * so nothing extra is sent. Response mappers read the ticket's field names and turn them into
 * the portal types in `src/types/domain.ts`.
 *
 * Calls with no ticket at all are listed in `UNPLANNED`. In live mode they fail at once with
 * the "not connected yet" state instead of calling a route that does not exist. Each one has
 * a matching ask in `docs/BACKEND-ASKS.md`.
 *
 * This module is pure (no fetch) so `scripts/qa-phase7-contract.ts` can check every call.
 */
import { CATEGORIES } from "@/lib/config";
import { isOutOfScopeCategory, normalizeCategorySlug } from "@/lib/rest-auth";
import { toMinor, type Currency, type Minor } from "@/lib/money";
import { portalError } from "@/lib/user-error";
import type {
  CategorySlug,
  DisbursementItem,
  DisbursementLine,
  Doer,
  DoerLevel,
  Operator,
  OperatorPreferences,
  Project,
  ProjectDoer,
  ProjectStatus,
  QcRecord,
  RateBand,
  RefundRequest,
  Ticket,
  TicketCategory,
  TicketPriority,
  TicketStatus,
  TrainingModule,
  VerificationCase,
  WorkspaceLogin,
} from "@/types/domain";

/* ------------------------------------------------------------------ */
/* Request shape                                                       */
/* ------------------------------------------------------------------ */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface TicketRequest {
  /** The backend ticket that defines this call. */
  ticket: string;
  method: HttpMethod;
  /** `/api/...`; `resolvePortalUrl` maps it onto `/api/v1`. */
  path: string;
  /** JSON body exactly as the ticket shows it. Undefined means no body. */
  body?: Record<string, unknown>;
  /** Multipart fields; the file goes under `file` (FND-004 upload convention). */
  form?: { file?: File; fields?: Record<string, string> };
  /** Money calls send an `Idempotency-Key` header (PO-001, RF-001). */
  idempotent?: boolean;
}

const enc = encodeURIComponent;
const portal = (path: string) => `/api/portal${path}`;

/* ------------------------------------------------------------------ */
/* Calls with no ticket                                                */
/* ------------------------------------------------------------------ */

/**
 * Portal functions that no backend ticket covers. Live mode never calls a route for these;
 * the value is the ask id in docs/BACKEND-ASKS.md.
 */
export const UNPLANNED = {
  fetchProject: "ASK-PRT-001-detail",
  fetchDoerProjects: "ASK-PRT-003-doer-projects",
  fetchApplications: "ASK-PRT-015-applications",
  recordDocumentCheck: "ASK-PRT-014-partial",
  updateApplicationChecks: "ASK-PRT-015-applications",
  rejectSupervisorApplication: "ASK-PRT-015-status",
  revokeOperator: "ASK-PRT-015-status",
  fetchAuditLog: "ASK-FND-005-portal-audit",
  fetchActivity: "ASK-FND-005-portal-audit",
  fetchProjectHistory: "ASK-FND-005-portal-audit",
  fetchLedger: "ASK-AX-003-ledger-rows",
  changeProjectCategory: "ASK-QT-001-category",
  reopenQuote: "ASK-QT-003-requeue",
  sendPaidRevisionQuote: "ASK-PRJ-006-change-quote",
  recordChargeback: "ASK-RF-003-manual",
  fetchChargebackEvidence: "ASK-RF-003-manual",
  paySupervisor: "ASK-PO-001-supervisor",
  resolveStuckRefund: "ASK-RF-001-stuck",
  addWorkspaceLogins: "ASK-PRT-006-pool",
  submitOwnWork: "ASK-PRT-004-own-work",
  expediteTicketProject: "ASK-SUP-003-expedite",
  reissueInvoice: "ASK-PAY-003-reissue",
  conductDoerAction: "ASK-AX-005-conduct",
  setOnDuty: "ASK-PRT-001-duty",
  addCustomQcItem: "ASK-PRT-008-items",
  removeQualityReport: "ASK-PRT-009-report-delete",
  setModuleDraft: "ASK-PRT-016-unpublish",
  stepUp: "ASK-PO-001-step-up",
  fetchQuality: "ASK-QA-001-quality",
  conductSupervisorAction: "ASK-QA-001-quality",
  recordDoerRuleBreak: "ASK-QA-001-quality",
  fetchRecheck: "ASK-QA-002-recheck",
  clearRecheck: "ASK-QA-002-recheck",
  raiseEscalation: "ASK-QA-003-escalation",
  fetchEscalations: "ASK-QA-003-escalation",
  resolveEscalation: "ASK-QA-003-escalation",
  fetchLanguageFlags: "ASK-QA-004-language",
  reviewLanguageFlag: "ASK-QA-004-language",
  fetchMyTraining: "ASK-QA-005-supervisor-training",
  completeSupervisorTraining: "ASK-QA-005-supervisor-training",
  assignSupervisorTraining: "ASK-QA-005-supervisor-training",
  fetchResumeReviews: "ASK-QA-007-resume-review",
  decideResumeReview: "ASK-QA-007-resume-review",
  fetchResumeFileUrl: "ASK-QA-007-resume-review",
} as const;

export type UnplannedCall = keyof typeof UNPLANNED;

export function isUnplanned(name: string): name is UnplannedCall {
  return name in UNPLANNED;
}

/* ------------------------------------------------------------------ */
/* Vocabulary                                                          */
/* ------------------------------------------------------------------ */

/** Portal category to the config slug planned in SUB-001 / DM-001. */
export const TICKET_CATEGORY_SLUG: Record<CategorySlug, string> = {
  writing: "writing-content",
  design: "design",
  creative: "creative-media",
  it: "it-software",
  ai: "ai-automation",
  marketing: "marketing",
  research: "research-business",
  other: "something-else",
};

/** Ticket config slug back to the portal category (unknown slugs keep `category_raw`). */
export function categoryFromTicket(raw: unknown): { category: CategorySlug; category_raw: string | null; out_of_scope: boolean } {
  const rawSlug = typeof raw === "string" && raw.trim() ? raw.trim() : null;
  return {
    category: normalizeCategorySlug(rawSlug),
    category_raw: rawSlug,
    out_of_scope: isOutOfScopeCategory(rawSlug),
  };
}

/**
 * PRT-004 `discipline` is the expert discipline word (the example sends "Design"); the chat
 * module turns it into "[Discipline] Expert". Words match chat.constants CATEGORY_DISCIPLINE.
 */
export const OFFER_DISCIPLINE: Record<CategorySlug, string> = {
  writing: "Writing",
  design: "Design",
  creative: "Media",
  it: "Development",
  ai: "Automation",
  marketing: "Marketing",
  research: "Research",
  other: "Other",
};

const upper = (v: string) => v.toUpperCase();
const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : "");

/* ------------------------------------------------------------------ */
/* Shared builders                                                     */
/* ------------------------------------------------------------------ */

/** The smallest honest project: everything the source did not say stays empty. */
export function blankProject(id: string, overrides: Partial<Project> = {}): Project {
  const now = new Date().toISOString();
  return {
    id,
    code: id,
    client: { id: "", display_name: "Client", segment: "individual", country: "", currency: "INR", projects_count: 0 },
    category: "other",
    title: "Project",
    description: "",
    category_answers: [],
    urgency: "standard",
    deadline_utc: null,
    status: "in_progress",
    quote_amount: null,
    quote_currency: "INR",
    quote_amount_inr: null,
    quote_note: null,
    delivery_duration_hours: null,
    quote_expires_at: null,
    quote_sent_at: null,
    credits_applied_inr: 0,
    expected_doer_cost_inr: null,
    margin_inr: null,
    qqd_id: null,
    supervisor_id: null,
    supervisor_assigned_at: null,
    progress_percent: null,
    progress_label: null,
    progress_updated_at: null,
    flag_count: 0,
    revision_count: 0,
    qc_bounce_count: 0,
    last_bounce_reason: null,
    client_revision_reason: null,
    paid_at: null,
    delivered_at: null,
    approved_at: null,
    payout_released_at: null,
    cancelled_at: null,
    cancellation_reason: null,
    created_at: now,
    updated_at: now,
    doers: [],
    failed_offer_count: 0,
    in_open_pool: false,
    self_assigned: false,
    qc: null,
    delivery_note: null,
    attachments: [],
    flags: [],
    unread_client: 0,
    unread_internal: 0,
    held_count: 0,
    chat_only: true,
    ...overrides,
  };
}

const STATUSES: readonly ProjectStatus[] = ["awaiting_quote", "awaiting_payment", "in_progress", "in_review", "delivered", "completed", "cancelled"];
function ticketStatus(raw: unknown): ProjectStatus | null {
  const v = lower(raw);
  if (v === "under_review") return "awaiting_quote";
  if (v === "revision_requested") return "in_progress";
  return (STATUSES as readonly string[]).includes(v) ? (v as ProjectStatus) : null;
}

/** Runs a row mapper on each item, dropping rows that cannot be read (rule 4: one bad row never breaks a list). */
export function mapRows<T, R>(rows: unknown, map: (row: T) => R | null): R[] {
  if (!Array.isArray(rows)) return [];
  const out: R[] = [];
  for (const row of rows) {
    try {
      const mapped = map(row as T);
      if (mapped !== null) out.push(mapped);
    } catch {
      // Skip the row; the rest of the list still shows.
    }
  }
  return out;
}

const itemsOf = (res: unknown): unknown[] => {
  if (Array.isArray(res)) return res;
  if (res && typeof res === "object" && Array.isArray((res as { items?: unknown }).items)) return (res as { items: unknown[] }).items;
  return [];
};

/* ------------------------------------------------------------------ */
/* PRT-001 queues                                                      */
/* ------------------------------------------------------------------ */

/** PRT-001 queue ids that hold projects, per segment. Ticket, refund and payout queues have their own reads. */
export const PROJECT_QUEUES = {
  qqd: ["quote", "assignment"],
  supervisor: ["active", "sourcing", "qc"],
  support: [],
} as const;

export const queueRequest = (queue: string, page = 1, pageSize = 50): TicketRequest => ({
  ticket: "PRT-001",
  method: "GET",
  path: portal(`/queues/${enc(queue)}?page=${page}&pageSize=${pageSize}`),
});

/** PRT-001 row: `{ projectId, code, title, category, urgency, status, enteredQueueAt, slaDueAt, slaState, flagCount, deadlineUtc, assignee }`. */
export interface QueueRow {
  projectId: string;
  code: string;
  title: string;
  category: string;
  urgency: string;
  status: string;
  enteredQueueAt?: string | null;
  slaDueAt?: string | null;
  slaState?: "ok" | "warning" | "breached";
  flagCount?: number;
  deadlineUtc?: string | null;
  assignee?: { id: string; name: string } | null;
}

export function mapQueueRow(row: QueueRow): Project | null {
  const status = ticketStatus(row.status);
  if (!row?.projectId || !status) return null;
  const cat = categoryFromTicket(row.category);
  const urgency = lower(row.urgency);
  return blankProject(row.projectId, {
    code: row.code || row.projectId,
    title: row.title || "Project",
    ...cat,
    urgency: urgency === "urgent" || urgency === "express" ? urgency : "standard",
    status,
    deadline_utc: row.deadlineUtc ?? null,
    flag_count: typeof row.flagCount === "number" ? row.flagCount : 0,
    created_at: row.enteredQueueAt ?? new Date().toISOString(),
    updated_at: row.enteredQueueAt ?? new Date().toISOString(),
  });
}

/* ------------------------------------------------------------------ */
/* PRT-002 supervisors                                                 */
/* ------------------------------------------------------------------ */

export const supervisorsRequest = (category?: CategorySlug): TicketRequest => ({
  ticket: "PRT-002",
  method: "GET",
  path: portal(`/supervisors${category ? `?category=${enc(TICKET_CATEGORY_SLUG[category])}` : ""}`),
});

/** PRT-002 row: `{ id, name, categories, activeProjects, nearCapacity, averageRating, verified }`. */
export function mapSupervisor(row: { id: string; name: string; categories?: string[]; activeProjects?: number; averageRating?: number | null; verified?: boolean }): Operator | null {
  if (!row?.id) return null;
  return {
    id: row.id,
    full_name: row.name || "Supervisor",
    email: "",
    segment: "supervisor",
    categories: [...new Set((row.categories ?? []).map((c) => normalizeCategorySlug(c)))],
    on_duty: true,
    active_project_count: typeof row.activeProjects === "number" ? row.activeProjects : 0,
    average_rating: typeof row.averageRating === "number" ? row.averageRating : null,
    is_lead: false,
    joined_at: "",
  };
}

export const assignSupervisorRequest = (projectId: string, supervisorId: string, note = ""): TicketRequest => ({
  ticket: "PRT-002",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/assign-supervisor`),
  body: { supervisorId, note },
});

/** PRT-002: "reassign through `PUT …/assign-supervisor` with `{ reason }`, which keeps history". */
export const reassignSupervisorRequest = (projectId: string, supervisorId: string, reason: string): TicketRequest => ({
  ticket: "PRT-002",
  method: "PUT",
  path: portal(`/projects/${enc(projectId)}/assign-supervisor`),
  body: { supervisorId, reason },
});

/* ------------------------------------------------------------------ */
/* QT-001 / QT-002 quoting                                             */
/* ------------------------------------------------------------------ */

export const quoteRequest = (
  projectId: string,
  input: { amount: Minor; delivery_duration_hours: number; note: string; expected_doer_cost_inr: Minor; expected_version: number },
): TicketRequest => ({
  ticket: "QT-001",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/quote`),
  // The currency is not accepted in the body: QT-001 fixes it to the project's quote currency.
  body: {
    amountMinor: input.amount,
    deliveryDurationHours: input.delivery_duration_hours,
    note: input.note,
    expectedDoerCostInrMinor: input.expected_doer_cost_inr,
    expectedVersion: input.expected_version,
  },
  idempotent: true,
});

/** QT-001 extra endpoint: QQD declines before payment (BR-038). */
export const cancelProjectRequest = (projectId: string, reason: string, clientMessage: string): TicketRequest => ({
  ticket: "QT-001",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/cancel`),
  body: { reason, clientMessage },
});

export const rateReferenceRequest = (category: CategorySlug, currency: Currency = "INR"): TicketRequest => ({
  ticket: "QT-002",
  method: "GET",
  path: portal(`/rate-reference?category=${enc(TICKET_CATEGORY_SLUG[category])}&currency=${enc(currency)}`),
});

/** QT-002: `{ category, currency, rows: [ { scopeBand, lowMinor, typicalMinor, highMinor } ], updatedAt }`. */
export function mapRateReference(res: { category?: string; currency?: string; rows?: Array<{ scopeBand: string; lowMinor: number; typicalMinor: number; highMinor: number }> }, fallback: CategorySlug): RateBand[] {
  const category = res?.category ? normalizeCategorySlug(res.category) : fallback;
  const currency = (res?.currency ?? "INR") as Currency;
  return mapRows(res?.rows, (r: { scopeBand: string; lowMinor: number; typicalMinor: number; highMinor: number }) =>
    r?.scopeBand
      ? { id: `${category}:${r.scopeBand}`, category, scope_band: r.scopeBand, currency, low: toMinor(r.lowMinor), typical: toMinor(r.typicalMinor), high: toMinor(r.highMinor) }
      : null,
  );
}

/* ------------------------------------------------------------------ */
/* PRT-003 doers                                                       */
/* ------------------------------------------------------------------ */

export const doersRequest = (page = 1, pageSize = 50): TicketRequest => ({
  ticket: "PRT-003",
  method: "GET",
  // Busy doers are hidden by default; the portal shows everyone it may offer to.
  path: portal(`/doers?availability=any&page=${page}&pageSize=${pageSize}`),
});

export const doerRequest = (doerId: string): TicketRequest => ({
  ticket: "PRT-003",
  method: "GET",
  path: portal(`/doers/${enc(doerId)}`),
});

/** PRT-003 row. */
export interface DoerRow {
  doerId: string;
  doerCode: string;
  disciplines?: string[];
  subCategories?: string[];
  level?: number;
  averageRating?: number | null;
  projectsCompleted?: number;
  currentLoad?: number;
  availability?: string;
  verificationStatus?: string;
  previouslyWorkedWith?: boolean;
  fullName?: string;
}

export function mapDoerRow(row: DoerRow): Doer | null {
  if (!row?.doerId || !row.doerCode) return null;
  const level = row.level === 2 || row.level === 3 ? row.level : 1;
  const availability = lower(row.availability);
  const verification = lower(row.verificationStatus);
  return {
    id: row.doerId,
    doer_code: row.doerCode,
    // PRT-003 keeps doer PII out of the list; the code stands in for the name.
    full_name: row.fullName ?? row.doerCode,
    fields: [...new Set((row.disciplines ?? []).map((d) => normalizeCategorySlug(d)))],
    sub_categories: row.subCategories ?? [],
    experience_tier: "new",
    level: level as DoerLevel,
    average_rating: typeof row.averageRating === "number" ? row.averageRating : null,
    projects_completed: row.projectsCompleted ?? 0,
    active_project_count: row.currentLoad ?? 0,
    availability: availability === "busy" || availability === "away" ? availability : "available",
    verification_status: verification === "verified" || verification === "submitted" || verification === "rejected" ? verification : "unverified",
    worked_with_me: Boolean(row.previouslyWorkedWith),
    on_time_rate: null,
    last_active_at: "",
    joined_at: "",
    status: "active",
  };
}

/** DO-011: QQD changes a doer's level. */
export const doerLevelRequest = (doerId: string, level: DoerLevel, reason: string): TicketRequest => ({
  ticket: "DO-011",
  method: "POST",
  path: portal(`/doers/${enc(doerId)}/level`),
  body: { level, reason },
});

/* ------------------------------------------------------------------ */
/* PRT-004 offers, open pool, self-assign                              */
/* ------------------------------------------------------------------ */

export const offerRequest = (
  projectId: string,
  input: { doer_id: string; discipline: CategorySlug; payout_amount_inr: Minor; scope_note: string; required_module_id: string | null },
): TicketRequest => ({
  ticket: "PRT-004",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/offer-doer`),
  body: {
    doerId: input.doer_id,
    discipline: OFFER_DISCIPLINE[input.discipline],
    payoutAmountInrMinor: input.payout_amount_inr,
    scopeNote: input.scope_note,
    // Parts are told apart by name (multi-doer, PRD 6.7): one part per discipline.
    partName: CATEGORIES[input.discipline].label,
    requiredTrainingModuleIds: input.required_module_id ? [input.required_module_id] : [],
  },
});

export const withdrawOfferRequest = (offerId: string, reason: string): TicketRequest => ({
  ticket: "PRT-004",
  method: "POST",
  path: portal(`/offers/${enc(offerId)}/withdraw`),
  body: { reason },
});

export const openPoolRequest = (projectId: string, input: { payout_amount_inr: Minor; discipline: CategorySlug; scope_note: string }): TicketRequest => ({
  ticket: "PRT-004",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/open-pool`),
  body: { payoutAmountInrMinor: input.payout_amount_inr, discipline: OFFER_DISCIPLINE[input.discipline], scopeNote: input.scope_note },
});

export const selfAssignRequest = (projectId: string, reason: string): TicketRequest => ({
  ticket: "PRT-004",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/self-assign`),
  body: { reason },
});

/* ------------------------------------------------------------------ */
/* PRT-005 brief, PRT-006 working link                                 */
/* ------------------------------------------------------------------ */

export const doerBriefRequest = (
  projectId: string,
  input: { doer_brief: string; attachment_visibility: Record<string, boolean> },
): TicketRequest => ({
  ticket: "PRT-005",
  method: "PUT",
  path: portal(`/projects/${enc(projectId)}/doer-brief`),
  body: {
    brief: input.doer_brief,
    // The portal does not edit the redacted answers yet (ASK-PRT-005-answers).
    answers: [],
    attachments: Object.entries(input.attachment_visibility).map(([sourceFileId, include]) => ({ sourceFileId, include, redactedFileId: null })),
  },
});

export const workspaceIdentitiesRequest = (): TicketRequest => ({
  ticket: "PRT-006",
  method: "GET",
  path: portal("/workspace-identities"),
});

/** PRT-006: `[ { id, handle, status } ]`. */
export function mapWorkspaceIdentity(row: { id: string; handle: string; status: string }): WorkspaceLogin | null {
  if (!row?.handle) return null;
  const inUse = lower(row.status) === "in_use";
  return { login: row.handle, in_use: inUse ? { project_id: "", project_code: "", doer_code: "", since: null } : null };
}

export const workingLinkRequest = (projectId: string, projectDoerId: string, url: string, workspaceIdentityId: string): TicketRequest => ({
  ticket: "PRT-006",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/working-link`),
  body: { projectDoerId, url, workspaceIdentityId, shared: false },
});

/* ------------------------------------------------------------------ */
/* PRT-007 progress and snapshots                                      */
/* ------------------------------------------------------------------ */

export const progressRequest = (projectId: string, percent: number, label: string): TicketRequest => ({
  ticket: "PRT-007",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/progress`),
  body: { percent, label },
});

export const snapshotRequest = (projectId: string, file: File | null, note: string): TicketRequest => ({
  ticket: "PRT-007",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/snapshots`),
  form: { ...(file ? { file } : {}), fields: { note } },
});

/* ------------------------------------------------------------------ */
/* PRT-008 QC, PRT-009 deliverables and delivery                       */
/* ------------------------------------------------------------------ */

export const qcReadRequest = (projectId: string): TicketRequest => ({
  ticket: "PRT-008",
  method: "GET",
  path: portal(`/projects/${enc(projectId)}/qc`),
});

/** PRT-008 GET: `{ category, items: [ { key, label, checked, requiresAttachment? } ], notes, completedAt }`. */
export interface QcTemplate {
  items: { id: string; label: string; requires_attachment: string | null }[];
  checks: Record<string, boolean>;
  notes: string;
  completed_at: string | null;
}

export function mapQcTemplate(res: { items?: Array<{ key: string; label: string; checked?: boolean; requiresAttachment?: string }>; notes?: string | null; completedAt?: string | null }): QcTemplate {
  const items = mapRows(res?.items, (i: { key: string; label: string; requiresAttachment?: string }) =>
    i?.key ? { id: i.key, label: i.label || i.key, requires_attachment: i.requiresAttachment ?? null } : null,
  );
  const checks: Record<string, boolean> = {};
  for (const i of res?.items ?? []) if (i?.key) checks[i.key] = Boolean(i.checked);
  return { items, checks, notes: res?.notes ?? "", completed_at: res?.completedAt ?? null };
}

/** PRT-008 PUT: `{ items: [ { key, checked } ], notes }`. Originality and AI percentages are not in the ticket. */
export const qcSaveRequest = (projectId: string, qc: Pick<QcRecord, "checks" | "notes">): TicketRequest => ({
  ticket: "PRT-008",
  method: "PUT",
  path: portal(`/projects/${enc(projectId)}/qc`),
  body: { items: Object.entries(qc.checks).map(([key, checked]) => ({ key, checked: Boolean(checked) })), notes: qc.notes },
});

export const bounceRequest = (projectId: string, projectDoerId: string, reason: string): TicketRequest => ({
  ticket: "PRT-008",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/bounce`),
  body: { projectDoerId, reason },
});

export const uploadDeliverableRequest = (projectId: string, file: File, kind: "deliverable" | "quality_report"): TicketRequest =>
  kind === "quality_report"
    ? { ticket: "PRT-008", method: "POST", path: portal(`/projects/${enc(projectId)}/quality-reports`), form: { file } }
    : { ticket: "PRT-009", method: "POST", path: portal(`/projects/${enc(projectId)}/deliverables`), form: { file } };

export const deleteDeliverableRequest = (projectId: string, fileId: string): TicketRequest => ({
  ticket: "PRT-009",
  method: "DELETE",
  path: portal(`/projects/${enc(projectId)}/deliverables/${enc(fileId)}`),
});

export const deliverRequest = (projectId: string, note: string): TicketRequest => ({
  ticket: "PRT-009",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/deliver`),
  body: { note },
});

/* ------------------------------------------------------------------ */
/* PRT-010 .. PRT-012                                                  */
/* ------------------------------------------------------------------ */

export const releasePayoutRequest = (projectId: string, reason: string): TicketRequest => ({
  ticket: "PRT-010",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/release-payout`),
  body: { reason },
});

export const rateDoerRequest = (
  projectId: string,
  input: { project_doer_id: string; quality: number; timeliness: number; communication: number; notes: string },
): TicketRequest => ({
  ticket: "PRT-011",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/doer-ratings`),
  body: { projectDoerId: input.project_doer_id, quality: input.quality, timeliness: input.timeliness, communication: input.communication, comment: input.notes },
});

/** PRT-012 addresses a flag by its number on the project (1 to 3). A written plan is required for flag 2 and later. */
export const flagRespondRequest = (projectId: string, flagNumber: number, message: string): TicketRequest => ({
  ticket: "PRT-012",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/flags/${flagNumber}/respond`),
  body: { message, isPlan: flagNumber >= 2 },
});

export const removeDoerRequest = (projectId: string, projectDoerId: string, reason: string): TicketRequest => ({
  ticket: "PRT-012",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/doers/${enc(projectDoerId)}/remove`),
  // The portal records one internal reason; it is also the liability note until RF-002 runs.
  body: { reason, liabilityNote: reason },
});

/* ------------------------------------------------------------------ */
/* PRT-014 verification                                                */
/* ------------------------------------------------------------------ */

export const verificationsRequest = (): TicketRequest => ({
  ticket: "PRT-014",
  method: "GET",
  path: portal("/verifications?status=submitted"),
});

/** PRT-014 row: `{ doerId, doerCode, fullName, submittedAt, documents: [ { id, type, status } ], payoutMethod: { type, nameMatch } }`. */
export interface VerificationRow {
  doerId: string;
  doerCode: string;
  fullName: string;
  submittedAt: string;
  documents?: Array<{ id: string; type: string; status: string }>;
  payoutMethod?: { type: string; nameMatch: boolean } | null;
}

export function mapVerificationRow(row: VerificationRow): VerificationCase | null {
  if (!row?.doerId) return null;
  const method = lower(row.payoutMethod?.type);
  return {
    // Live cases are keyed by the doer id: PRT-014 actions take `:doerId`.
    id: row.doerId,
    doer_id: row.doerId,
    doer_code: row.doerCode,
    full_name: row.fullName,
    declared_name: row.fullName,
    fields: [],
    submitted_at: row.submittedAt,
    stage: "document_check",
    documents: mapRows(row.documents, (d: { id: string; type: string }) => ({
      kind: lower(d.type) === "pan" ? "pan" : "photo_id",
      label: lower(d.type) === "pan" ? "PAN card" : "Photo ID",
      legible: null,
      name_matches: null,
      download_url: `/api/portal/verifications/${enc(row.doerId)}/documents/${enc(d.id)}`,
    })),
    payout_method: method === "bank" || method === "upi" ? method : null,
    payout_name_matches: typeof row.payoutMethod?.nameMatch === "boolean" ? row.payoutMethod.nameMatch : null,
    assigned_supervisor_id: null,
    rejection_reason: null,
  };
}

export const documentCheckRequest = (doerId: string, decision: "ok" | "reject", reason: string | null, assignSupervisorId: string | null): TicketRequest => ({
  ticket: "PRT-014",
  method: "POST",
  path: portal(`/verifications/${enc(doerId)}/document-check`),
  body: { decision, reason, assignSupervisorId },
});

export const confirmIdentityRequest = (doerId: string, approve: boolean, notes: string): TicketRequest => ({
  ticket: "PRT-014",
  method: "POST",
  path: portal(`/verifications/${enc(doerId)}/confirm-identity`),
  body: { decision: approve ? "verified" : "reject", notes, reason: approve ? null : notes },
});

/* ------------------------------------------------------------------ */
/* PRT-015 staff                                                       */
/* ------------------------------------------------------------------ */

export const appointStaffRequest = (input: { full_name: string; email: string; segment: "supervisor" | "support"; categories?: CategorySlug[] }): TicketRequest => ({
  ticket: "PRT-015",
  method: "POST",
  path: portal("/staff"),
  // phoneE164 is in the ticket, but the portal form does not collect it (ASK-PRT-015-phone).
  body: {
    email: input.email,
    fullName: input.full_name,
    segment: upper(input.segment),
    categories: (input.categories ?? []).map((c) => TICKET_CATEGORY_SLUG[c]),
  },
});

export const verifyStaffRequest = (userId: string, notes: string): TicketRequest => ({
  ticket: "PRT-015",
  method: "POST",
  path: portal(`/staff/${enc(userId)}/verify`),
  body: { notes },
});

/* ------------------------------------------------------------------ */
/* PRT-016 training                                                    */
/* ------------------------------------------------------------------ */

export const trainingListRequest = (): TicketRequest => ({ ticket: "PRT-016", method: "GET", path: portal("/training") });

type TrainingBodyInput = Pick<TrainingModule, "title" | "description" | "audience" | "categories"> &
  Partial<Pick<TrainingModule, "body" | "video_url" | "questions">>;

function trainingBody(input: TrainingBodyInput): Record<string, unknown> {
  return {
    title: input.title,
    description: input.description,
    audience: input.audience,
    categories: input.categories.map((c) => TICKET_CATEGORY_SLUG[c]),
    body: input.body ?? "",
    ...(input.video_url ? { videoUrl: input.video_url } : {}),
    questions: (input.questions ?? []).map((q) => ({ prompt: q.prompt, options: q.options, correctIndex: q.answer })),
  };
}

export const createTrainingRequest = (input: TrainingBodyInput): TicketRequest => ({
  ticket: "PRT-016",
  method: "POST",
  path: portal("/training"),
  body: trainingBody(input),
});

export const updateTrainingRequest = (id: string, input: TrainingBodyInput): TicketRequest => ({
  ticket: "PRT-016",
  method: "PUT",
  path: portal(`/training/${enc(id)}`),
  body: trainingBody(input),
});

export const trainingStateRequest = (id: string, next: "published" | "archived"): TicketRequest => ({
  ticket: "PRT-016",
  method: "POST",
  path: portal(`/training/${enc(id)}/${next === "published" ? "publish" : "archive"}`),
});

/** PRT-016 module: the POST body fields plus `id`, `state`, `version`, `updatedAt`. */
export interface TrainingRow {
  id: string;
  title: string;
  description?: string;
  audience?: string;
  categories?: string[];
  state?: string;
  body?: string;
  videoUrl?: string | null;
  questions?: Array<{ id?: string; prompt: string; options: string[]; correctIndex?: number }>;
  updatedAt?: string;
}

export function mapTrainingRow(row: TrainingRow): TrainingModule | null {
  if (!row?.id) return null;
  const audience = lower(row.audience);
  const state = lower(row.state);
  const questions = mapRows(row.questions, (q: { id?: string; prompt: string; options: string[]; correctIndex?: number }) => ({
    id: q.id ?? q.prompt,
    prompt: q.prompt,
    options: q.options ?? [],
    answer: typeof q.correctIndex === "number" ? q.correctIndex : 0,
  }));
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? "",
    audience: audience === "supervisor" || audience === "both" ? audience : "doer",
    categories: [...new Set((row.categories ?? []).map((c) => normalizeCategorySlug(c)))],
    state: state === "published" || state === "archived" ? state : "draft",
    has_assessment: questions.length > 0,
    // Completion rates come from GET /portal/training/reports, which the portal does not read yet.
    completion_rate: 0,
    completions: 0,
    updated_at: row.updatedAt ?? "",
    body: row.body ?? "",
    video_url: row.videoUrl ?? null,
    files: [],
    questions,
    completion_by_category: {},
  };
}

/* ------------------------------------------------------------------ */
/* PO-001 / PO-002 payouts                                             */
/* ------------------------------------------------------------------ */

export const payoutsRequest = (status: "queued" | "failed" | "sending" | "paid", page = 1): TicketRequest => ({
  ticket: "PO-001",
  method: "GET",
  path: portal(`/payouts?status=${status}&page=${page}`),
});

/** PO-001 list item. */
export interface PayoutItemRow {
  projectId: string;
  code: string;
  approvedAt: string | null;
  trigger: "client_approval" | "silent_release";
  clientPayment: { amountMinor: number; currency: string; inrMinor: number; creditsInrMinor: number };
  payouts: Array<{
    payoutId: string;
    doerCode: string;
    grossInrMinor: number;
    tdsInrMinor: number;
    netInrMinor: number;
    fyPaidBeforeInrMinor: number;
    status: string;
    liability: string | null;
    failureReason?: string | null;
  }>;
  marginInrMinor: number;
  reserveInrMinor: number;
  slaDueAt?: string;
}

const PAYOUT_STATUS: Record<string, DisbursementLine["status"]> = {
  queued: "queued",
  pending_approval: "queued",
  sending: "executing",
  paid: "paid",
  failed: "failed",
  rerouted: "paid",
  withheld: "withheld",
};

export function mapPayoutItem(row: PayoutItemRow): DisbursementItem | null {
  if (!row?.projectId) return null;
  const lines = mapRows(row.payouts, (po: PayoutItemRow["payouts"][number]): DisbursementLine | null => {
    if (!po?.payoutId) return null;
    const liability = lower(po.liability);
    return {
      payout_id: po.payoutId,
      // PO-001 names payouts, not assignments; the payout id is the only handle live mode has.
      project_doer_id: po.payoutId,
      doer_code: po.doerCode,
      discipline: "other",
      gross_inr: toMinor(po.grossInrMinor),
      fy_paid_before_inr: toMinor(po.fyPaidBeforeInrMinor),
      tds_inr: toMinor(po.tdsInrMinor),
      net_inr: toMinor(po.netInrMinor),
      liability_decision: liability === "partial" ? "partial" : liability === "at_fault" ? "at_fault" : liability === "not_at_fault" ? "not_at_fault" : null,
      status: PAYOUT_STATUS[lower(po.status)] ?? "queued",
      failure_reason: po.failureReason ?? null,
      executed_by: null,
      executed_at: null,
      provider_ref: null,
    };
  });
  const currency = (row.clientPayment?.currency ?? "INR") as Currency;
  return {
    project: {
      id: row.projectId,
      code: row.code,
      title: row.code,
      category: "other",
      quote_amount: toMinor(row.clientPayment?.amountMinor),
      quote_currency: currency,
      quote_amount_inr: toMinor(row.clientPayment?.inrMinor),
      credits_applied_inr: toMinor(row.clientPayment?.creditsInrMinor),
    },
    trigger: row.trigger === "silent_release" ? "silent_release" : "client_approved",
    triggered_at: row.approvedAt ?? row.slaDueAt ?? "",
    lines,
    // Per-project supervisor pay has no ticket (ASK-PO-001-supervisor).
    supervisor_line: null,
    margin_inr: toMinor(row.marginInrMinor),
    reserve_inr: toMinor(row.reserveInrMinor),
  };
}

export const executePayoutRequest = (payoutId: string, confirmNetInrMinor: Minor): TicketRequest => ({
  ticket: "PO-001",
  method: "POST",
  path: portal(`/payouts/${enc(payoutId)}/execute`),
  body: { confirmNetInrMinor },
  idempotent: true,
});

export const retryPayoutRequest = (payoutId: string): TicketRequest => ({
  ticket: "PO-002",
  method: "POST",
  path: portal(`/payouts/${enc(payoutId)}/retry`),
  idempotent: true,
});

/* ------------------------------------------------------------------ */
/* RF-001 / RF-002 refunds and liability                               */
/* ------------------------------------------------------------------ */

export const refundsRequest = (status?: "recommended" | "approved" | "executed" | "failed"): TicketRequest => ({
  ticket: "RF-001",
  method: "GET",
  path: portal(`/refunds${status ? `?status=${status}` : ""}`),
});

/** RF-001 refund row: the `refunds` table columns in camelCase. */
export interface RefundRow {
  id: string;
  projectId: string;
  projectCode?: string;
  ticketId?: string | null;
  ticketReference?: string | null;
  type: string;
  amountMinor: number;
  currency: string;
  feeDeductedMinor?: number | null;
  reason?: string | null;
  outcome?: string | null;
  status: string;
  createdAt?: string;
  executedAt?: string | null;
}

const REFUND_STATUS: Record<string, RefundRequest["status"]> = {
  recommended: "awaiting_execution",
  approved: "awaiting_execution",
  processing: "executing",
  executed: "executed",
  failed: "failed",
  rejected: "rejected",
};

export function mapRefundRow(row: RefundRow): RefundRequest | null {
  if (!row?.id || !row.projectId) return null;
  const currency = (row.currency || "INR").toUpperCase() as Currency;
  return {
    id: row.id,
    ticket_reference: row.ticketReference ?? row.ticketId ?? "",
    project: { id: row.projectId, code: row.projectCode ?? row.projectId, title: row.projectCode ?? "Project", category: "other", quote_amount: null, quote_currency: currency, quote_amount_inr: null, status: "in_progress" },
    kind: lower(row.type) === "partial" ? "partial" : "full",
    amount: toMinor(row.amountMinor),
    currency,
    recommended_by: "Support",
    recommendation: row.reason ?? "",
    liability_decision: null,
    liability_reason: null,
    liability_decided_by: null,
    gateway_fee_inr: row.feeDeductedMinor == null ? undefined : toMinor(row.feeDeductedMinor),
    approved_at: row.createdAt ?? "",
    status: REFUND_STATUS[lower(row.status)] ?? "awaiting_execution",
    executed_by: null,
    executed_at: row.executedAt ?? null,
  };
}

export const refundRecommendationRequest = (
  ticketId: string,
  projectId: string,
  rec: { kind: "full" | "partial"; amount: Minor; currency: Currency; note: string },
): TicketRequest => ({
  ticket: "RF-001",
  method: "POST",
  path: portal(`/tickets/${enc(ticketId)}/refund-recommendation`),
  body: {
    projectId,
    type: rec.kind,
    amountMinor: rec.amount,
    currency: rec.currency,
    reason: rec.note,
    // A full refund ends the project; a partial one lets the work continue (PRD 6.6).
    outcome: rec.kind === "full" ? "cancel_project" : "continue_project",
  },
});

export const executeRefundRequest = (refundId: string, confirmAmountMinor: Minor): TicketRequest => ({
  ticket: "RF-001",
  method: "POST",
  path: portal(`/refunds/${enc(refundId)}/execute`),
  body: { confirmAmountMinor },
  idempotent: true,
});

export const rejectRefundRequest = (refundId: string, reason: string): TicketRequest => ({
  ticket: "RF-001",
  method: "POST",
  path: portal(`/refunds/${enc(refundId)}/reject`),
  body: { reason },
});

const LIABILITY: Record<"not_at_fault" | "partial" | "at_fault" | "company_process", string> = {
  not_at_fault: "NOT_AT_FAULT",
  partial: "PARTIAL",
  at_fault: "AT_FAULT",
  company_process: "COMPANY_PROCESS_FAILURE",
};

/** RF-002 is per assignment. `payoutInrMinor` is sent only for a partial decision. */
export const liabilityRequest = (
  projectId: string,
  projectDoerId: string,
  decision: keyof typeof LIABILITY,
  reason: string,
  payoutInrMinor: Minor | null,
): TicketRequest => ({
  ticket: "RF-002",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/doers/${enc(projectDoerId)}/liability`),
  body: { decision: LIABILITY[decision], ...(decision === "partial" ? { payoutInrMinor } : {}), reason },
});

/** Splits a project-level partial payout across the working doers, in proportion to each agreed payout. */
export function splitPartialPayout(doers: Pick<ProjectDoer, "id" | "payout_amount_inr">[], partialTotal: Minor): Map<string, Minor> {
  const total = doers.reduce((s, d) => s + d.payout_amount_inr, 0) || 1;
  return new Map(doers.map((d) => [d.id, Math.round((partialTotal * d.payout_amount_inr) / total)]));
}

/* ------------------------------------------------------------------ */
/* SUP-001 / SUP-003 tickets                                           */
/* ------------------------------------------------------------------ */

export const ticketsRequest = (page = 1): TicketRequest => ({
  ticket: "SUP-003",
  method: "GET",
  path: portal(`/tickets?owner=any&page=${page}`),
});

export const ticketRequest = (ticketId: string): TicketRequest => ({ ticket: "SUP-003", method: "GET", path: portal(`/tickets/${enc(ticketId)}`) });

/** SUP-001 ticket columns in camelCase, plus `messages` on the detail (SUP-003). */
export interface TicketRow {
  id: string;
  reference: string;
  subject: string;
  category: string;
  priority?: string;
  status: string;
  source?: string;
  ownerId?: string | null;
  projectId?: string | null;
  projectLabel?: string | null;
  requesterName?: string | null;
  requesterRole?: string | null;
  resolution?: string | null;
  firstRespondedAt?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  messages?: Array<{ id: string; body: string; internal?: boolean; authorRole?: string; authorLabel?: string; authorName?: string | null; createdAt: string }>;
}

const TICKET_CATEGORIES: readonly TicketCategory[] = ["general", "billing", "refund_request", "quality_complaint", "delay_complaint", "conduct", "technical", "doer_issue", "other"];
const TICKET_PRIORITIES: readonly TicketPriority[] = ["low", "normal", "high", "critical"];
const TICKET_STATUSES: readonly TicketStatus[] = ["new", "in_progress", "awaiting_requester", "awaiting_internal", "resolved", "closed"];
const SOURCES: Record<string, Ticket["source"]> = {
  contact_form: "contact_form",
  in_app: "in_app",
  project_link: "project_link",
  auto_flag: "third_flag",
  doer_report: "doer_report",
  supervisor_escalation: "supervisor_escalation",
};

export function mapTicketRow(row: TicketRow): Ticket | null {
  if (!row?.id || !row.reference) return null;
  const category = lower(row.category);
  const priority = lower(row.priority);
  const status = lower(row.status);
  const role = lower(row.requesterRole);
  return {
    id: row.id,
    reference: row.reference,
    subject: row.subject,
    category: (TICKET_CATEGORIES as readonly string[]).includes(category) ? (category as TicketCategory) : "other",
    priority: (TICKET_PRIORITIES as readonly string[]).includes(priority) ? (priority as TicketPriority) : "normal",
    status: (TICKET_STATUSES as readonly string[]).includes(status) ? (status as TicketStatus) : "new",
    source: SOURCES[lower(row.source)] ?? "in_app",
    owner_id: row.ownerId ?? null,
    project_id: row.projectId ?? null,
    project_code: row.projectLabel ?? null,
    requester: { role: role === "doer" ? "doer" : role === "client" ? "client" : "internal", label: row.requesterName ?? "Requester" },
    created_at: row.createdAt,
    first_response_at: row.firstRespondedAt ?? null,
    resolved_at: row.resolvedAt ?? null,
    resolution: row.resolution ?? null,
    refund_recommendation: null,
    entries: mapRows(row.messages, (m: NonNullable<TicketRow["messages"]>[number]) => ({
      id: m.id,
      kind: m.internal ? "internal_note" : lower(m.authorRole) === "client" || lower(m.authorRole) === "doer" ? "requester" : "reply",
      author_label: m.authorName ?? m.authorLabel ?? (m.internal ? "Internal note" : "Support"),
      body: m.body,
      created_at: m.createdAt,
    })),
  };
}

export const ticketMessageRequest = (ticketId: string, body: string, internal: boolean): TicketRequest => ({
  ticket: "SUP-003",
  method: "POST",
  path: portal(`/tickets/${enc(ticketId)}/messages`),
  body: { body, internal },
});

export const ticketPatchRequest = (ticketId: string, patch: Partial<Pick<Ticket, "status" | "priority" | "owner_id" | "category">>): TicketRequest => {
  const body: Record<string, unknown> = {};
  if (patch.owner_id !== undefined) body.ownerId = patch.owner_id;
  if (patch.priority) body.priority = upper(patch.priority);
  if (patch.status) body.status = upper(patch.status);
  if (patch.category) body.category = upper(patch.category);
  return { ticket: "SUP-003", method: "PATCH", path: portal(`/tickets/${enc(ticketId)}`), body };
};

export const ticketResolveRequest = (ticketId: string, resolution: string): TicketRequest => ({
  ticket: "SUP-003",
  method: "POST",
  path: portal(`/tickets/${enc(ticketId)}/resolve`),
  body: { resolution },
});

/** SUP-003 item 6 creates an escalation ticket; the body follows the SUP-001 create shape. */
export const escalationTicketRequest = (projectId: string, input: { category: TicketCategory; subject: string; body: string }): TicketRequest => ({
  ticket: "SUP-003",
  method: "POST",
  path: portal("/tickets"),
  body: { category: upper(input.category), subject: input.subject, body: input.body, projectId, attachmentIds: [] },
});

export const grantRevisionRequest = (projectId: string): TicketRequest => ({
  ticket: "SUP-003",
  method: "POST",
  path: portal(`/projects/${enc(projectId)}/revisions/grant`),
});

/* ------------------------------------------------------------------ */
/* OPS-001 stalled                                                     */
/* ------------------------------------------------------------------ */

export const slaBreachesRequest = (): TicketRequest => ({ ticket: "OPS-001", method: "GET", path: portal("/sla-breaches?open=true") });

/** OPS-001 `sla_breaches` row in camelCase. */
export interface SlaBreachRow {
  id: string;
  projectId?: string | null;
  projectCode?: string | null;
  ticketId?: string | null;
  queue: string;
  dueAt: string;
  breachedAt: string;
  escalatedTo?: string | null;
  resolvedAt?: string | null;
}

const BREACH_QUEUE: Record<string, { label: string; owner: "QQD" | "Supervisor" | "Client" }> = {
  quote: { label: "Waiting for a quote", owner: "QQD" },
  assignment: { label: "Waiting for a supervisor", owner: "QQD" },
  sourcing: { label: "Waiting for a doer", owner: "Supervisor" },
  active: { label: "Past the client deadline", owner: "Supervisor" },
  qc: { label: "Waiting for quality check", owner: "Supervisor" },
  disbursement: { label: "Waiting for disbursement", owner: "QQD" },
  progress: { label: "Progress not updated", owner: "Supervisor" },
  none: { label: "In no operational queue", owner: "QQD" },
};

export function mapSlaBreach(row: SlaBreachRow, now = Date.now()) {
  if (!row?.id || !row.projectId) return null;
  const q = BREACH_QUEUE[lower(row.queue)] ?? { label: row.queue, owner: "QQD" as const };
  return {
    p: blankProject(row.projectId, { code: row.projectCode ?? row.projectId }),
    stall: { queue: q.label, owner: q.owner, lateBy: Math.max(1, now - new Date(row.dueAt).getTime()) },
  };
}

/* ------------------------------------------------------------------ */
/* NT-006 preferences                                                  */
/* ------------------------------------------------------------------ */

export const preferencesReadRequest = (): TicketRequest => ({ ticket: "NT-006", method: "GET", path: "/api/users/me/notification-preferences" });

/** NT-006 PUT `{ email, whatsapp, push }`. In-app cannot be switched off; quiet hours are not in the ticket. */
export const preferencesSaveRequest = (prefs: OperatorPreferences): TicketRequest => ({
  ticket: "NT-006",
  method: "PUT",
  path: "/api/users/me/notification-preferences",
  body: { email: prefs.notify_email, whatsapp: prefs.notify_whatsapp, push: prefs.notify_push },
});

/** NT-006 GET: `{ inApp: { enabled, locked }, email, whatsapp, push, whatsappNumberOnFile }`. */
export function mapPreferences(res: { email?: boolean; whatsapp?: boolean; push?: boolean }): OperatorPreferences {
  return {
    notify_in_app: true,
    notify_email: res?.email !== false,
    notify_whatsapp: Boolean(res?.whatsapp),
    notify_push: Boolean(res?.push),
    quiet_from: null,
    quiet_to: null,
    urgent_breaks_quiet: true,
  };
}

/* ------------------------------------------------------------------ */
/* Helpers for callers                                                 */
/* ------------------------------------------------------------------ */

export function requireValue<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined || value === "") throw portalError(message);
  return value;
}

export { itemsOf };
