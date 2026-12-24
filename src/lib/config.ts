/**
 * Business configuration the portal renders against.
 *
 * In production most of this lives in AdminX configuration (PRD 12.1) and arrives
 * from the backend. It is mirrored here so the portal works in demo mode and so the
 * values the UI depends on are reviewable in one place. Every value cites its PRD
 * section.
 */
import type {
  CategoryAnswer,
  CategorySlug,
  Channel,
  Flag,
  HeldReason,
  Operator,
  Project,
  ProjectStatus,
  Segment,
  ServerBlockReason,
  Ticket,
  TicketCategory,
  TicketPriority,
  TicketStatus,
  Urgency,
} from "@/types/domain";
import { HOUR, MINUTE } from "./datetime";

/* Categories (PRD 3.3, 4.4) ------------------------------------------ */

export interface CategoryMeta {
  label: string;
  short: string;
  expert: string;
}

const DEFAULT_CATEGORIES: Record<CategorySlug, CategoryMeta> = {
  writing: { label: "Writing & Content", short: "Writing", expert: "Writing Expert" },
  design: { label: "Design", short: "Design", expert: "Design Expert" },
  creative: { label: "Creative & Media", short: "Media", expert: "Media Expert" },
  it: { label: "IT & Software", short: "Software", expert: "Development Expert" },
  ai: { label: "AI Agents & Automations", short: "Automation", expert: "Automation Expert" },
  marketing: { label: "Marketing", short: "Marketing", expert: "Marketing Expert" },
  research: { label: "Research & Business", short: "Research", expert: "Research Expert" },
  other: { label: "Something Else", short: "Other", expert: "Expert" },
};

/** Mutable catalogue hydrated from config at startup when supplied (PRD 3.3). */
export const CATEGORIES: Record<CategorySlug, CategoryMeta> = { ...DEFAULT_CATEGORIES };

export const CATEGORY_SLUGS = Object.keys(CATEGORIES) as CategorySlug[];

/**
 * Config slugs planned in SUB-001 / DM-001 for the PRD categories. Any other slug in the
 * config is a category added after this release (PRD 3.3: no frontend release needed).
 */
const CONFIG_SLUG_TO_CATEGORY: Record<string, CategorySlug> = {
  "writing-content": "writing",
  design: "design",
  "creative-media": "creative",
  "it-software": "it",
  "ai-automation": "ai",
  "ai-agents-automations": "ai",
  marketing: "marketing",
  "research-business": "research",
  "something-else": "other",
};

/** Categories the config added after this release, keyed by their config slug. */
export const EXTRA_CATEGORIES: Record<string, CategoryMeta> = {};

/** QC checklists supplied by config or by the server, keyed by portal or config slug. */
const QC_OVERRIDES: Record<string, { id: string; label: string }[]> = {};

/**
 * One category entry from configuration. Accepts the SUB-001 shape
 * (`{ slug: "writing-content", name, expertLabel, qcChecklist? }`) and the older
 * portal shape (`{ slug: "writing", label, short, expert }`).
 */
export interface ConfigCategoryEntry {
  slug: string;
  name?: string;
  label?: string;
  short?: string;
  expert?: string;
  expertLabel?: string;
  archived?: boolean;
  qcChecklist?: Array<{ key: string; label: string }>;
}

export function configureCategories(entries: ReadonlyArray<ConfigCategoryEntry>): void {
  for (const item of entries) {
    if (!item || typeof item.slug !== "string" || !item.slug.trim() || item.archived) continue;
    const raw = item.slug.trim().toLowerCase();
    const known: CategorySlug | undefined = CONFIG_SLUG_TO_CATEGORY[raw] ?? (raw in DEFAULT_CATEGORIES ? (raw as CategorySlug) : undefined);
    const label = item.label ?? item.name;
    const expert = item.expert ?? item.expertLabel;
    if (known) {
      CATEGORIES[known] = {
        label: label ?? CATEGORIES[known].label,
        short: item.short ?? CATEGORIES[known].short,
        expert: expert ?? CATEGORIES[known].expert,
      };
    } else {
      const name = label ?? raw;
      EXTRA_CATEGORIES[raw] = { label: name, short: item.short ?? name, expert: expert ?? "Expert" };
    }
    if (Array.isArray(item.qcChecklist) && item.qcChecklist.length) {
      configureQcChecklist(known ?? raw, item.qcChecklist.map((q) => ({ id: q.key, label: q.label })));
    }
  }
}

/** Registers a QC checklist for a category from config or the server (PRT-008 template). */
export function configureQcChecklist(slug: string, items: { id: string; label: string }[]): void {
  const clean = items.filter((i) => i && typeof i.id === "string" && i.id && typeof i.label === "string");
  if (clean.length) QC_OVERRIDES[slug.trim().toLowerCase()] = clean;
}

/**
 * Label, short name and expert label for a project's category. A category added in config
 * after this release (`category_raw` not known to the portal) shows its own config name.
 */
export function categoryMeta(category: CategorySlug, raw?: string | null): CategoryMeta {
  const key = raw?.trim().toLowerCase();
  if (key && EXTRA_CATEGORIES[key]) return EXTRA_CATEGORIES[key];
  return CATEGORIES[category] ?? DEFAULT_CATEGORIES.other;
}

/** The QC checklist for a category: config or server first, then the PRD 11.2 defaults. */
export function qcChecklistFor(category: CategorySlug, raw?: string | null): { id: string; label: string }[] {
  const key = raw?.trim().toLowerCase();
  if (key && QC_OVERRIDES[key]) return QC_OVERRIDES[key];
  return QC_OVERRIDES[category] ?? QC_CHECKLISTS[category] ?? [];
}

/** Live document viewer applies to Writing & Content and Research & Business (PRD 3.1, 9.3). */
export function isWrittenLiveCategory(category: CategorySlug): boolean {
  return category === "writing" || category === "research";
}

/**
 * PRD 11.2 / 2312: Writing & Content always needs an originality and AI report;
 * Research & Business requires one whenever deliverables include prose or reports.
 */
export function requiresQualityReport(
  project: Pick<Project, "category" | "category_answers" | "title" | "description" | "qc">,
): boolean {
  if (project.category === "writing") return true;
  if (project.category !== "research") return false;
  if (project.qc?.checks.originality) return true;
  const text = [
    project.title,
    project.description,
    ...(project.category_answers ?? []).map((a: CategoryAnswer) => `${a.question} ${a.answer}`),
  ]
    .join(" ")
    .toLowerCase();
  if (/\b(report|written summary|business plan|teardown|market research|prose|whitepaper|memo)\b/.test(text)) {
    return true;
  }
  return !/\b(spreadsheet|slide deck|slides only|pitch deck)\b/.test(text);
}

/* Segments (PRD 11) --------------------------------------------------- */

export const SEGMENTS: Record<Segment, { label: string; long: string; blurb: string }> = {
  qqd: {
    label: "QQD",
    long: "Quoting, Quality & Disbursement",
    blurb: "Quotes, assigning supervisors, doer checks and payouts.",
  },
  supervisor: {
    label: "Supervisor",
    long: "Supervisor",
    blurb: "Finding doers, checking work and delivering it.",
  },
  support: {
    label: "Support",
    long: "Support",
    blurb: "Complaints, escalations and refunds.",
  },
};

/* Project status (PRD 9.2, 17.4) -------------------------------------- */

export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "violet" | "primary";

export const PROJECT_STATUSES: ProjectStatus[] = [
  "awaiting_quote",
  "awaiting_payment",
  "in_progress",
  "in_review",
  "delivered",
  "completed",
  "cancelled",
];

export const STATUS: Record<ProjectStatus, { label: string; client: string; tone: Tone }> = {
  awaiting_quote: { label: "Awaiting quote", client: "Preparing your quote", tone: "warning" },
  awaiting_payment: { label: "Awaiting payment", client: "Quote ready", tone: "info" },
  in_progress: { label: "In progress", client: "In progress", tone: "primary" },
  in_review: { label: "Quality check", client: "Final checks", tone: "violet" },
  delivered: { label: "Delivered", client: "Ready for your approval", tone: "info" },
  completed: { label: "Completed", client: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", client: "Cancelled", tone: "neutral" },
};

export const URGENCY: Record<Urgency, { label: string; tone: Tone; rank: number }> = {
  urgent: { label: "Urgent", tone: "danger", rank: 0 },
  express: { label: "Express", tone: "warning", rank: 1 },
  standard: { label: "Standard", tone: "neutral", rank: 2 },
};

/* Queue SLAs (PRD 5.2, 6.3, 11) --------------------------------------- */

export const SLA = {
  quote: { target: 30 * MINUTE, escalate: 45 * MINUTE },
  assignment: { target: 15 * MINUTE, escalate: 30 * MINUTE },
  sourcing: { target: 2 * HOUR, escalate: 4 * HOUR },
  qc: { target: 4 * HOUR, escalate: 8 * HOUR },
  moderation: { target: 15 * MINUTE, escalate: 30 * MINUTE },
  disbursement: { target: 24 * HOUR, escalate: 24 * HOUR },
  offerExpiry: 2 * HOUR,
  progressStale: 48 * HOUR,
  silentRelease: 14 * 24 * HOUR,
  firstFlagResponse: 2 * HOUR,
} as const;

/** Supervisors above four active projects are near capacity (PRD 11.1). */
export const SUPERVISOR_CAPACITY_WARN = 4;
/** A doer holds at most three concurrent projects (BR-021). */
export const DOER_CONCURRENCY_CAP = 3;
/** Direct offers that must fail before the open pool unlocks (FR-SV-008). */
export const OPEN_POOL_AFTER_FAILED_OFFERS = 2;

/** SP-21 / PRD 5.2: fallback opens after 2 failed offers or when sourcing hits the 2h SLA. */
export function isSourcingFallbackUnlocked(
  p: { failed_offer_count: number; supervisor_assigned_at: string | null },
  now = Date.now(),
): boolean {
  if (p.failed_offer_count >= OPEN_POOL_AFTER_FAILED_OFFERS) return true;
  if (!p.supervisor_assigned_at) return false;
  return now - new Date(p.supervisor_assigned_at).getTime() >= SLA.sourcing.target;
}

/** SP-18 / PRD 11.3: refund requests and conduct reports default to High priority. */
export function defaultTicketPriority(category: string): "high" | "normal" {
  return category === "refund_request" || category === "conduct" ? "high" : "normal";
}
export const FREE_REVISIONS = 3;
export const MAX_FLAGS = 3;
export const QUOTE_NOTE_MAX = 500;
export const MESSAGE_MAX = 4000;

/* Doer levels (PRD 2.4, 10.6) ----------------------------------------- */

/* Revenue split (project manager decision, 2026-12-01) ----------------- */

/**
 * Share of every quote, in percent. All doers on a project share the doer pool; AssignX
 * keeps the rest (34%). Levels no longer change pay. Mirrors portal_config in migration 0173.
 */
export const REVENUE_SPLIT = { supervisor: 33, doer: 33 } as const;
export const PLATFORM_SHARE_PERCENT = 100 - REVENUE_SPLIT.supervisor - REVENUE_SPLIT.doer;
/** Quotes are in INR only for now. */
export const QUOTE_CURRENCY = "INR" as const;

/* TDS and reserve (PRD 14.5, 14.6) ------------------------------------ */

export const TDS_RATE_PERCENT = 10;
/** Section 194J annual threshold (Rs 50,000 from FY 2025-26), INR paise. Matches the backend tds.thresholdPaise default. */
export const TDS_THRESHOLD_INR = 50_000_00;
export const RESERVE_PERCENT_OF_MARGIN = 10;

/* QC checklists (PRD 11.2) -------------------------------------------- */

export const QC_CHECKLISTS: Record<CategorySlug, { id: string; label: string }[]> = {
  writing: [
    { id: "brief", label: "Brief coverage" },
    { id: "report", label: "Originality and AI report attached" },
    { id: "facts", label: "Factual accuracy" },
    { id: "tone", label: "Tone match" },
    { id: "format", label: "Formatting" },
  ],
  design: [
    { id: "source", label: "Editable source files present" },
    { id: "licensed", label: "Licensed assets only" },
    { id: "formats", label: "Required formats and resolutions" },
    { id: "brand", label: "Brand consistency" },
  ],
  creative: [
    { id: "licensed", label: "Licensed music and footage" },
    { id: "export", label: "Export quality" },
    { id: "aspect", label: "Format and aspect ratio" },
    { id: "audio", label: "Audio levels" },
  ],
  it: [
    { id: "tested", label: "Functionality tested" },
    { id: "review", label: "Code reviewed" },
    { id: "security", label: "Basic security checks" },
    { id: "handover", label: "Documentation and handover" },
  ],
  ai: [
    { id: "e2e", label: "End-to-end run tested" },
    { id: "credentials", label: "Credentials handled safely" },
    { id: "errors", label: "Error handling present" },
    { id: "handover", label: "Handover documentation" },
  ],
  marketing: [
    { id: "goal", label: "Deliverables match the stated goal" },
    { id: "sources", label: "Data sources verified" },
    { id: "access", label: "Account access returned" },
  ],
  research: [
    { id: "sources", label: "Sources verified" },
    { id: "accuracy", label: "Data accuracy" },
    { id: "originality", label: "Originality report where prose" },
    { id: "conclusions", label: "Conclusions supported" },
  ],
  other: [],
};

/* Flags (PRD 6.5) ------------------------------------------------------ */

export const FLAG_REASON: Record<Flag["reason"], string> = {
  delay: "Delay",
  quality: "Quality",
  communication: "Communication",
  scope_mismatch: "Scope mismatch",
  other: "Other",
};

/* Support (PRD 11.3) --------------------------------------------------- */

export const TICKET_CATEGORY: Record<TicketCategory, string> = {
  general: "General",
  billing: "Billing",
  refund_request: "Refund request",
  quality_complaint: "Quality complaint",
  delay_complaint: "Delay complaint",
  conduct: "Conduct",
  technical: "Technical",
  doer_issue: "Doer issue",
  other: "Other",
};

export const TICKET_PRIORITY: Record<TicketPriority, { label: string; tone: Tone; firstResponse: number; resolution: number; rank: number }> = {
  critical: { label: "Critical", tone: "danger", firstResponse: 30 * MINUTE, resolution: 4 * HOUR, rank: 0 },
  high: { label: "High", tone: "warning", firstResponse: 2 * HOUR, resolution: 24 * HOUR, rank: 1 },
  normal: { label: "Normal", tone: "info", firstResponse: 8 * HOUR, resolution: 72 * HOUR, rank: 2 },
  low: { label: "Low", tone: "neutral", firstResponse: 24 * HOUR, resolution: 7 * 24 * HOUR, rank: 3 },
};

export const TICKET_STATUS: Record<TicketStatus, { label: string; tone: Tone; open: boolean }> = {
  new: { label: "New", tone: "info", open: true },
  in_progress: { label: "In progress", tone: "primary", open: true },
  awaiting_requester: { label: "Awaiting requester", tone: "warning", open: true },
  awaiting_internal: { label: "Awaiting internal", tone: "violet", open: true },
  resolved: { label: "Resolved", tone: "success", open: false },
  closed: { label: "Closed", tone: "neutral", open: false },
};

/* Held message reasons (PRD 13.4, backend HeldReason) ------------------ */

export const HELD_REASON_LABEL: Record<HeldReason, string> = {
  contact_details: "Contact details",
  identity_reveal: "Identity reveal",
  screening_unavailable: "Screening unavailable",
};

/* Client-facing labels (PRD 4.3). The portal previews what the client sees. */
export const CLIENT_LABEL = {
  coordinator: "Coordinator",
  support: "Support",
} as const;

/* Chat posting policy (PRD 13.1, 4.3) --------------------------------- */

export function hasOpenProjectTicket(
  project: Pick<Project, "id" | "code">,
  tickets: ReadonlyArray<Pick<Ticket, "project_id" | "project_code" | "status">>,
): boolean {
  return tickets.some(
    (t) => TICKET_STATUS[t.status].open && (t.project_id === project.id || (Boolean(project.code) && t.project_code === project.code)),
  );
}

/** The existing posting copy, chosen by the backend's reason. */
export function serverBlockCopy(reason: ServerBlockReason | null, channel: Channel, segment: Operator["segment"]): string {
  switch (reason) {
    case "read_only":
      return "This thread is read-only now.";
    case "read_only_role":
      if (segment === "qqd") return "QQD can read this chat but not post.";
      if (segment === "support") return "Support can read this chat but not post.";
      return "You can read this chat but not post.";
    case "coordinator_handed_over":
      return "The supervisor is the coordinator now. Message them instead.";
    case "not_coordinator_yet":
      return "QQD coordinates this chat until payment. You can post once the project starts.";
    case "not_started":
      return "This chat opens once the work starts.";
    case "no_open_ticket":
      return "Support can post in the client chat only during an open ticket.";
    default:
      return channel === "client" ? "You cannot post in the client chat." : "You cannot post in the internal chat.";
  }
}

/**
 * Single source of truth for whether a staff operator may post in a project channel.
 * Live: the server's canSend and blockedReason decide. Demo: the local rules below.
 */
export function chatPostBlockReason(
  project: Pick<Project, "id" | "code" | "status" | "supervisor_id" | "chat_can_send" | "chat_blocked_reason">,
  channel: Channel,
  actor: Pick<Operator, "id" | "segment">,
  tickets: ReadonlyArray<Pick<Ticket, "project_id" | "project_code" | "status">>,
): string | null {
  // Live: a server refusal wins, and its reason picks the copy. A server "yes" can still be
  // tightened by the local PRD rules below (defense in depth), but never loosened.
  const live = Boolean(project.chat_can_send);
  if (project.chat_can_send && !project.chat_can_send[channel]) {
    return serverBlockCopy(project.chat_blocked_reason?.[channel] ?? null, channel, actor.segment);
  }
  if (project.status === "completed" || project.status === "cancelled") {
    return "This thread is read-only now.";
  }
  if (actor.segment === "qqd") {
    if (channel === "internal") return "QQD can read this chat but not post.";
    if (project.status !== "awaiting_quote" && project.status !== "awaiting_payment") {
      return "QQD cannot post in the client chat after payment.";
    }
    if (project.supervisor_id) return "The supervisor is the coordinator now. Message them instead.";
  }
  if (actor.segment === "support") {
    if (channel === "internal") return "Support can read this chat but not post.";
    if (!hasOpenProjectTicket(project, tickets)) {
      return "Support can post in the client chat only during an open ticket.";
    }
  }
  // Live chat data does not carry the supervisor's id; the server enforces ownership there.
  if (actor.segment === "supervisor" && !(live && project.supervisor_id === null) && project.supervisor_id !== actor.id) {
    return "Only the assigned supervisor can post.";
  }
  if (project.chat_can_send?.[channel] === false) {
    return "You can read this chat but not post.";
  }
  return null;
}
