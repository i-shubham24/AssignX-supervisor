/**
 * The portal's domain model.
 *
 * Field names follow the PRD data model (section 17) in snake_case on purpose: these
 * types are the contract the backend team implements behind each api function in
 * src/api. When the backend lands, a response that matches these shapes drops in
 * without touching a screen.
 *
 * Money: *_inr fields are INR paise. quote_amount is minor units in quote_currency.
 * Time: every *_at / *_utc field is an ISO 8601 UTC string.
 */
import type { Currency, Minor } from "@/lib/money";

/* ------------------------------------------------------------------ */
/* Roles                                                               */
/* ------------------------------------------------------------------ */

/** A portal user holds exactly one segment (PRD 11). */
export type Segment = "qqd" | "supervisor" | "support";

export interface Operator {
  id: string;
  full_name: string;
  email: string;
  segment: Segment;
  /** Category slugs this operator is hired for. */
  categories: CategorySlug[];
  on_duty: boolean;
  /** Supervisors only. Above four is near capacity (PRD 11.1). */
  active_project_count: number;
  average_rating: number | null;
  /** QQD lead flag: receives SLA escalations. */
  is_lead: boolean;
  joined_at: string;
  /** Supervisors only. Removed or suspended supervisors cannot be allotted. */
  status?: "active" | "suspended" | "removed";
  /** Rule breaks recorded by QQD. */
  strike_count?: number;
  conduct_log?: DoerConductEntry[];
  /** Work phone, for urgent calls from QQD. */
  phone?: string | null;
}

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

/** PRD 3.3 service categories (8 slugs; cyber security and academic work are out of scope per PRD 3.2). */
export type CategorySlug =
  | "writing"
  | "design"
  | "creative"
  | "it"
  | "ai"
  | "marketing"
  | "research"
  | "other";

export type Urgency = "standard" | "express" | "urgent";

/* ------------------------------------------------------------------ */
/* Projects                                                            */
/* ------------------------------------------------------------------ */

/** Seven PRD 17.4 lifecycle statuses. */
export type ProjectStatus =
  | "awaiting_quote"
  | "awaiting_payment"
  | "in_progress"
  | "in_review"
  | "delivered"
  | "completed"
  | "cancelled";

export type CancellationReason = "client_cancelled" | "quote_expired" | "support_cancelled" | "refunded" | "out_of_scope";

export type ClientSegment = "individual" | "business" | "agency" | "other";

/** What portal staff see about the client. Never sent to a doer. */
export interface ClientSummary {
  id: string;
  display_name: string;
  segment: ClientSegment;
  country: string;
  currency: Currency;
  projects_count: number;
}

export interface CategoryAnswer {
  question: string;
  answer: string;
}

export interface ProjectDoer {
  id: string;
  project_id: string;
  doer_id: string;
  doer_code: string;
  discipline: CategorySlug;
  payout_amount_inr: Minor;
  scope_note: string | null;
  working_link: string | null;
  offered_at: string;
  offer_expires_at: string;
  accepted_at: string | null;
  status: "offered" | "accepted" | "declined" | "expired" | "removed" | "completed";
  decline_reason: string | null;
  liability_decision: "not_at_fault" | "partial" | "at_fault" | null;
  /** Set by the supervisor when liability is partial: what this doer is paid instead. */
  partial_payout_inr: Minor | null;
  payout_status: PayoutStatus;
  /** Training module the supervisor requires for this project only. */
  required_module_id: string | null;
  /** Anonymous company workspace login for this doer on this project (PRD 11.2). */
  workspace_identity: string | null;
  /** Live mode: the PRT-006 workspace identity id behind that login (`wi_...`). */
  workspace_identity_id?: string | null;
}

export type PayoutStatus = "queued" | "executing" | "paid" | "failed" | "withheld";

export interface QcRecord {
  checks: Record<string, boolean>;
  /** Free-form checks, used by "Something else" where the supervisor defines them. */
  custom_checks: { label: string; done: boolean }[];
  notes: string;
  originality_pct?: number | null;
  ai_score_pct?: number | null;
  completed_at: string | null;
}

export interface DoerRating {
  project_doer_id: string;
  doer_id: string;
  quality: number;
  timeliness: number;
  communication: number;
  notes: string;
  rated_by: string;
  rated_at: string;
}

export interface DoerConductEntry {
  id: string;
  action: "review_cleared" | "warning" | "rule_break" | "suspended" | "demoted" | "promoted" | "removed" | "restored";
  reason: string;
  actor_label: string;
  created_at: string;
}

export interface ChargebackEvidencePack {
  generated_at: string;
  project_code: string;
  title: string;
  category: CategorySlug;
  status: ProjectStatus;
  invoice_number: string | null;
  razorpay_payment_id: string | null;
  quote_amount: Minor | null;
  quote_currency: Currency;
  paid_at: string | null;
  delivered_at: string | null;
  approved_at: string | null;
  brief: string;
  delivery_note: string | null;
  deliverables: string[];
  client_messages: { sender_role: SenderRole; body: string; created_at: string }[];
}

export interface Project {
  id: string;
  /** Display format AX-000123. */
  code: string;
  client: ClientSummary;
  category: CategorySlug;
  /**
   * The category slug exactly as the backend sent it (for example `writing-content` or a
   * slug added in config after this release). `category` is the nearest known slug.
   */
  category_raw?: string | null;
  /** True when the raw category is out of scope (academic or cyber security, PRD 3.2, BR-038). */
  out_of_scope?: boolean;
  title: string;
  description: string;
  category_answers: CategoryAnswer[];
  urgency: Urgency;
  deadline_utc: string | null;
  status: ProjectStatus;

  quote_amount: Minor | null;
  quote_currency: Currency;
  quote_amount_inr: Minor | null;
  quote_note: string | null;
  delivery_duration_hours: number | null;
  quote_expires_at: string | null;
  quote_sent_at: string | null;
  /** QT-001 `quoteVersion`: sent back as `expectedVersion` so two quoters cannot collide. */
  quote_version?: number;
  credits_applied_inr: Minor;

  /** INTERNAL. Expected doer payout recorded at quote time. */
  expected_doer_cost_inr: Minor | null;
  /** INTERNAL. */
  margin_inr: Minor | null;
  qqd_id: string | null;
  supervisor_id: string | null;
  supervisor_assigned_at: string | null;

  progress_percent: number | null;
  progress_label: string | null;
  progress_updated_at: string | null;

  flag_count: number;
  revision_count: number;
  /** Times the supervisor sent work back in this round (Dolancer reads both). */
  qc_bounce_count: number;
  last_bounce_reason: string | null;
  /** What the client asked to change on the latest revision. */
  client_revision_reason: string | null;

  paid_at: string | null;
  delivered_at: string | null;
  approved_at: string | null;
  payout_released_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: CancellationReason | null;
  out_of_scope_reason?: string | null;
  /** Set when an unpaid quote is sent back to the quote queue. `created_at` never changes (BR-031). */
  requeued_at?: string | null;
  created_at: string;
  updated_at: string;

  doers: ProjectDoer[];
  /** Redacted, client-PII-free brief shown to doers on Dolancer (PRD 10.1, BR-001). */
  doer_brief?: string | null;
  /** Client star review recorded at approval. */
  client_rating?: number | null;
  client_review_note?: string | null;
  /** Supervisor post-completion ratings for active/completed doers (PRD 10.10). */
  doer_ratings?: DoerRating[];
  /** Doers' reviews of the supervisor after the project. */
  supervisor_reviews?: SupervisorReview[];
  /** Times the client sent a delivery back. Two or more puts the project back with quality. */
  client_rejection_count?: number;
  /** Set when the project is flagged for QQD re-monitoring; cleared by QQD. */
  quality_recheck_at?: string | null;
  quality_recheck_cleared_at?: string | null;
  /** True when the client requested a 4th+ paid change awaiting a QQD quote. */
  paid_revision_pending?: boolean;
  /**
   * Paid change requests beyond the free revisions (PRD 9.4). Each is its own priced
   * sub-order with its own payment and split; the original quote never changes (PRJ-006).
   */
  change_requests?: ChangeRequest[];
  /** Invoice and payment identifiers for billing & chargeback defense (PRD 14.6, 17.4). */
  invoice_number?: string | null;
  razorpay_payment_id?: string | null;
  /** Failed direct offers. Two unlock raise-and-retry and the open pool (FR-SV-008). */
  failed_offer_count: number;
  in_open_pool: boolean;
  self_assigned: boolean;
  /** Extra free revisions granted by Support/QQD on a complaint ticket (SP-25). */
  extra_free_revisions?: number;
  /** Actual Razorpay fee recorded at capture, in INR paise (SP-19). */
  gateway_fee_inr?: Minor | null;
  qc: QcRecord | null;
  delivery_note: string | null;

  attachments: Attachment[];
  flags: Flag[];
  /** Counts the portal shows on queue rows. */
  unread_client: number;
  unread_internal: number;
  held_count: number;
  client_thread_id?: string | null;
  internal_thread_id?: string | null;
  /**
   * Live mode only, while the backend has no portal project endpoint: the project was built
   * from `GET /projects/:id/chat`, so only the chats are real. Screens hide everything else.
   */
  chat_only?: boolean;
  /** What the backend says this person may post, per channel (from the same chat endpoint). */
  chat_can_send?: { client: boolean; internal: boolean };
  /** Why posting is off, per channel, as the backend says (null when it is allowed). */
  chat_blocked_reason?: { client: ServerBlockReason | null; internal: ServerBlockReason | null };
}

/** The backend's reasons a person may not post in a channel (chat.types.ts BlockedReason). */
export type ServerBlockReason =
  | "read_only"
  | "read_only_role"
  | "not_coordinator_yet"
  | "coordinator_handed_over"
  | "not_started"
  | "no_open_ticket";

export interface ChangeRequest {
  id: string;
  details: string;
  status: "awaiting_quote" | "quoted" | "paid" | "cancelled";
  quote_amount: Minor | null;
  quote_currency: Currency;
  quote_amount_inr: Minor | null;
  delivery_duration_hours: number | null;
  quote_note: string | null;
  quote_set_by: string | null;
  quoted_at: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface Flag {
  id: string;
  reason: "delay" | "quality" | "communication" | "scope_mismatch" | "other";
  detail: string;
  raised_at: string;
  resolved_at: string | null;
}

export type AttachmentKind = "brief" | "chat" | "snapshot" | "deliverable" | "quality_report" | "revision";

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  filename: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by_role: "client" | "coordinator" | "expert";
  scan_status: "pending" | "clean" | "infected";
  client_visible: boolean;
  /** Whether a brief file is cleared for doer viewing after redaction checks. */
  doer_visible?: boolean;
  /** Signed or blob URL when available in live mode or current browser session. */
  download_url?: string | null;
  created_at: string;
  /** Snapshots only: the note shown to the client beside the image. */
  note?: string;
}

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

export type Channel = "client" | "internal";
export type SenderRole = "client" | "coordinator" | "expert" | "support" | "system";
export type MessageState = "delivered" | "held" | "approved" | "removed";
/** Backend `HeldReason`, lowercased by the chat serializer (screening fails closed, PRD 13.4). */
export type HeldReason = "contact_details" | "identity_reveal" | "screening_unavailable";

export interface Message {
  id: string;
  project_id: string;
  channel: Channel;
  sender_role: SenderRole;
  /** Portal view of who sent it: operator name, doer code, or client name. */
  sender_label: string;
  sender_id: string | null;
  discipline: CategorySlug | null;
  body: string;
  state: MessageState;
  held_reason: HeldReason | null;
  /** Short explanation from the screening model, portal-only. */
  screen_note: string | null;
  moderated_by: string | null;
  moderated_at: string | null;
  created_at: string;
  attachments: Attachment[];
  /** True on the viewer's own messages (live only; the server says so). */
  is_own?: boolean;
}

/** One row of `GET /chat/inbox`: a thread the viewer can read, with its unread count. */
export interface InboxEntry {
  projectId: string;
  projectCode: string;
  title: string | null;
  channel: Channel;
  unreadCount: number;
  lastPreview: string | null;
  lastAt: string | null;
  /** Who sent the last message, as the viewer sees them ("You", "Chat Client", "D-1001"). */
  lastSender: string | null;
}

export interface Inbox {
  items: InboxEntry[];
  totalUnread: number;
}

/**
 * One page of chat history (PRD 13.6, SP-22), the shape of `GET /projects/:id/messages`.
 * Messages run oldest first. `nextCursor` is the id to send as `before` for the next older
 * page; it is null when `hasMore` is false.
 */
export interface MessagePage {
  messages: Message[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface HeldItem {
  message: Message;
  /**
   * Status is optional: the live held queue (`GET /portal/messages/held`) selects only
   * id, projectCode, title and category for each project (chat.service.ts getHeldQueue).
   */
  project: Pick<Project, "id" | "code" | "title" | "category"> & { status?: ProjectStatus | null };
  /** The five messages before it, for context. */
  context: Message[];
  /** Minutes held, by the server's clock (live only). */
  waiting_minutes?: number;
}

/** `GET /portal/messages/held/stats`: the moderation queue at a glance. */
export interface HeldStats {
  count: number;
  oldestAgeSeconds: number | null;
  /** Held past the 15 minute SLA. */
  overdueCount: number;
  byReason: { contact_details: number; identity_reveal: number; screening_unavailable: number };
}

/** One row of a bulk moderation: ok, or why that message failed. */
export interface BulkModerationResult {
  count: number;
  failed: Array<{ id: string; message: string }>;
}

/* ------------------------------------------------------------------ */
/* Doers                                                               */
/* ------------------------------------------------------------------ */

export type DoerLevel = 1 | 2 | 3;
export type Availability = "available" | "busy" | "away";
export type VerificationStatus = "unverified" | "submitted" | "verified" | "rejected";

export interface Doer {
  id: string;
  /** Display identifier, format R-1042. */
  doer_code: string;
  full_name: string;
  fields: CategorySlug[];
  sub_categories: string[];
  experience_tier: "new" | "intermediate" | "experienced" | "expert";
  level: DoerLevel;
  average_rating: number | null;
  projects_completed: number;
  active_project_count: number;
  availability: Availability;
  verification_status: VerificationStatus;
  /** Encrypted PAN hash verified and retained for payout compliance (FR-PO-003). */
  pan_on_file?: boolean;
  /** Supervisors see whether they have worked with this doer before. */
  worked_with_me: boolean;
  on_time_rate: number | null;
  last_active_at: string;
  joined_at: string;
  status: "active" | "suspended" | "removed";
  warning_count?: number;
  /** Rule breaks recorded by QQD. */
  strike_count?: number;
  suspension_until?: string | null;
  review_flagged?: boolean;
  conduct_log?: DoerConductEntry[];
}

/* ------------------------------------------------------------------ */
/* Verification and onboarding                                         */
/* ------------------------------------------------------------------ */

export interface VerificationCase {
  id: string;
  doer_id: string;
  doer_code: string;
  full_name: string;
  declared_name: string;
  fields: CategorySlug[];
  submitted_at: string;
  stage: "document_check" | "awaiting_supervisor" | "supervisor_call" | "verified" | "rejected";
  documents: { kind: "pan" | "photo_id"; label: string; legible: boolean | null; name_matches: boolean | null; download_url?: string | null }[];
  payout_method: "bank" | "upi" | null;
  payout_name_matches: boolean | null;
  assigned_supervisor_id: string | null;
  rejection_reason: string | null;
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

export interface DisbursementLine {
  payout_id?: string | null;
  project_doer_id: string;
  doer_code: string;
  discipline: CategorySlug;
  gross_inr: Minor;
  fy_paid_before_inr: Minor;
  tds_inr: Minor;
  net_inr: Minor;
  liability_decision: ProjectDoer["liability_decision"];
  status: PayoutStatus;
  failure_reason: string | null;
  executed_by: string | null;
  executed_at: string | null;
  provider_ref: string | null;
}

export interface SupervisorDisbursementLine {
  supervisor_id: string;
  name: string | null;
  gross_inr: Minor;
  fy_paid_before_inr: Minor;
  tds_inr: Minor;
  net_inr: Minor;
  status: PayoutStatus;
  failure_reason: string | null;
  provider_ref: string | null;
  executed_at: string | null;
}

export interface DisbursementItem {
  project: Pick<Project, "id" | "code" | "title" | "category" | "quote_amount" | "quote_currency" | "quote_amount_inr" | "credits_applied_inr">;
  trigger: "client_approved" | "silent_release";
  triggered_at: string;
  lines: DisbursementLine[];
  supervisor_line?: SupervisorDisbursementLine | null;
  margin_inr: Minor;
  reserve_inr: Minor;
}

export interface AttentionPayout {
  id: string;
  kind: "failed" | "stuck";
  project_id: string;
  project_code: string | null;
  role: "doer" | "supervisor";
  payee: string | null;
  project_doer_id: string | null;
  gross_inr: Minor;
  tds_inr: Minor;
  net_inr: Minor;
  status: string;
  reason: string | null;
  attempts: number;
  updated_at: string;
}

export interface AttentionRefund {
  id: string;
  kind: "failed" | "stuck";
  project_id: string;
  project_code: string | null;
  amount_inr: Minor;
  reason: string | null;
  status: string;
}

export interface PayoutAttention {
  payouts: AttentionPayout[];
  refunds: AttentionRefund[];
  /** Null in live mode until a reserve read is planned for QQD (PO-003 is an admin route). */
  reserves: {
    held_inr: Minor;
    released_inr: Minor;
    next_release_at: string | null;
  } | null;
}

export interface RefundRequest {
  id: string;
  ticket_reference: string;
  project: Pick<Project, "id" | "code" | "title" | "category" | "quote_amount" | "quote_currency" | "quote_amount_inr" | "status">;
  kind: "full" | "partial";
  amount: Minor;
  currency: Currency;
  recommended_by: string;
  recommendation: string;
  /** Decided by the project's supervisor, never by Support (PRD 6.6 step 4, 11.3). */
  liability_decision: ProjectDoer["liability_decision"] | "company_process";
  liability_reason: string | null;
  liability_decided_by: string | null;
  /** Actual gateway processing fee deducted on refund (PRD 14.6). */
  gateway_fee_inr?: Minor;
  /** Credits restored back to client balance alongside refund (FR-CR-005). */
  credits_restored_inr?: Minor;
  /** Cash portion refunded via gateway after deducting gateway fee (pre-doer full refund). */
  cash_refund_inr?: Minor;
  credit_note_number?: string | null;
  credit_note_url?: string | null;
  approved_at: string;
  status: "awaiting_execution" | "executing" | "executed" | "failed" | "rejected";
  failure_reason?: string | null;
  executed_by: string | null;
  executed_at: string | null;
}

export interface LedgerEntry {
  id: string;
  type: "payment_captured" | "refund_executed" | "payout_executed" | "reserve_held" | "reserve_released" | "chargeback" | "credits_applied";
  project_code: string;
  amount: Minor;
  currency: Currency;
  inr_equivalent: Minor;
  fx_rate: number | null;
  actor: string;
  recipient?: string | null;
  gross_inr?: Minor | null;
  tds_inr?: Minor | null;
  reversal_of?: string | null;
  provider_ref: string | null;
  created_at: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string;
  actor_label: string;
  role: Segment | "system";
  action: string;
  target_type: "project" | "payout" | "refund" | "message" | "doer" | "operator" | "preferences" | "ticket" | "training";
  target_id: string;
  before: string | null;
  after: string | null;
  reversal_of?: string | null;
  created_at: string;
}

export interface RateBand {
  id: string;
  category: CategorySlug;
  scope_band: string;
  currency: Currency;
  low: Minor;
  typical: Minor;
  high: Minor;
}

/* ------------------------------------------------------------------ */
/* Support                                                             */
/* ------------------------------------------------------------------ */

export type TicketCategory =
  | "general"
  | "billing"
  | "refund_request"
  | "quality_complaint"
  | "delay_complaint"
  | "conduct"
  | "technical"
  | "doer_issue"
  | "other";
export type TicketPriority = "low" | "normal" | "high" | "critical";
export type TicketStatus = "new" | "in_progress" | "awaiting_requester" | "awaiting_internal" | "resolved" | "closed";
export type TicketSource = "contact_form" | "in_app" | "project_link" | "third_flag" | "doer_report" | "supervisor_escalation";

export interface TicketEntry {
  id: string;
  kind: "requester" | "reply" | "internal_note" | "event";
  author_label: string;
  body: string;
  created_at: string;
}

export interface Ticket {
  id: string;
  /** Format SUP-000123. */
  reference: string;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  source: TicketSource;
  owner_id: string | null;
  project_id: string | null;
  project_code: string | null;
  requester: { role: "client" | "doer" | "internal"; label: string };
  created_at: string;
  first_response_at: string | null;
  resolved_at: string | null;
  resolution: string | null;
  refund_recommendation: { kind: "full" | "partial"; amount: Minor; currency: Currency; note: string } | null;
  entries: TicketEntry[];
}

/* ------------------------------------------------------------------ */
/* Training                                                            */
/* ------------------------------------------------------------------ */

export interface DoerCompletionRecord {
  doer_id: string;
  doer_code: string;
  doer_name: string;
  category: CategorySlug;
  completed_at: string;
  score_pct: number | null;
}

export interface TrainingModule {
  id: string;
  title: string;
  description: string;
  audience: "doer" | "supervisor" | "both";
  categories: CategorySlug[];
  state: "draft" | "published" | "archived";
  has_assessment: boolean;
  completion_rate: number;
  completions: number;
  updated_at: string;
  /** Safe structured markdown-lite text rendered as React nodes, never HTML. */
  body: string;
  video_url: string | null;
  files: string[];
  questions: TrainingQuestion[];
  /** Completion by category, for reporting (PRD 11.1). */
  completion_by_category: Partial<Record<CategorySlug, number>>;
  /** Per-doer completions for QQD reporting (PRD 11.1, SP-20). */
  completion_by_doer?: DoerCompletionRecord[];
  /** Supervisor-audience modules: who it is assigned to and who finished it. */
  assigned_supervisor_ids?: string[];
  completed_by_supervisor_ids?: string[];
}

export interface TrainingQuestion {
  id: string;
  prompt: string;
  options: string[];
  /** Index into options. */
  answer: number;
}

/** A supervisor account waiting for QQD to verify it (FR-SV-014). */
export interface SupervisorApplication {
  id: string;
  full_name: string;
  email: string;
  categories: CategorySlug[];
  years_experience: number;
  background: string;
  id_checked: boolean;
  interview_done: boolean;
  submitted_at: string;
  status: "pending" | "approved" | "rejected";
  decided_by: string | null;
  reason: string | null;
}

export interface OperatorPreferences {
  notify_in_app: boolean;
  notify_email: boolean;
  notify_whatsapp: boolean;
  notify_push: boolean;
  /** 24h clock, local time. Null means no quiet hours. */
  quiet_from: string | null;
  quiet_to: string | null;
  /** Only urgent items (late, flags, critical tickets) break quiet hours. */
  urgent_breaks_quiet: boolean;
}

export interface WorkspaceLogin {
  login: string;
  in_use: { project_id: string; project_code: string; doer_code: string; since: string | null } | null;
}

/* ------------------------------------------------------------------ */
/* Activity and notifications                                          */
/* ------------------------------------------------------------------ */

export interface ActivityEvent {
  id: string;
  project_id: string | null;
  project_code: string | null;
  kind:
    | "submitted"
    | "quoted"
    | "paid"
    | "supervisor_assigned"
    | "offer_sent"
    | "offer_accepted"
    | "offer_declined"
    | "working_link_set"
    | "progress"
    | "submitted_for_review"
    | "delivered"
    | "approved"
    | "flag"
    | "message_held"
    | "moderated"
    | "payout"
    | "refund"
    | "ticket";
  text: string;
  actor_label: string;
  created_at: string;
}

export interface PortalNotification {
  id: string;
  title: string;
  body: string;
  href: string | null;
  tone: "info" | "warning" | "danger" | "success";
  created_at: string;
  read_at: string | null;
}

/* ------------------------------------------------------------------ */
/* Quality oversight                                                   */
/* ------------------------------------------------------------------ */

/** A doer's review of the supervisor after a project. */
export interface SupervisorReview {
  doer_id: string;
  doer_code: string;
  stars: number;
  note: string;
  created_at: string;
}

/** A supervisor reports doer misconduct; it lands with QQD at once. */
export interface Escalation {
  id: string;
  project_id: string;
  project_code: string;
  doer_id: string;
  doer_code: string;
  supervisor_id: string;
  supervisor_name: string;
  supervisor_phone: string | null;
  reason: string;
  call_requested: boolean;
  status: "open" | "resolved";
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

/** A doer's resume file and portfolio links, waiting for QQD to approve. */
export interface ResumeReview {
  id: string;
  doer_id: string;
  doer_code: string;
  full_name: string;
  submitted_at: string;
  /** PDF, JPG or PNG, 5 MB at most. Null when the doer sent links only. */
  file: { id: string; name: string; mime_type: "application/pdf" | "image/jpeg" | "image/png"; size_bytes: number } | null;
  /** Up to 3 portfolio links, as the doer typed them. Only https ones are clickable. */
  links: string[];
  status: "pending" | "approved" | "changes";
  /** What the doer has to change. The doer sees it. */
  note: string | null;
  decided_at: string | null;
  decided_by: string | null;
}

/** A chat message with abusive words. Sending is never blocked; QQD sees the log. */
export interface LanguageFlag {
  id: string;
  message_id: string;
  project_id: string;
  project_code: string;
  channel: Channel;
  sender_label: string;
  /** Words with all but the first letter masked, for example f***. */
  masked_words: string[];
  /** The message with the flagged words masked. */
  masked_body: string;
  created_at: string;
  reviewed_at?: string | null;
  reviewed_by?: string | null;
}

/** One row on the QQD quality page. */
export interface QualityPerson {
  kind: "supervisor" | "doer";
  id: string;
  name: string;
  code: string | null;
  rating: number | null;
  projects: number;
  rejections: number;
  /** Share of projects the client sent back, 0 to 100. Null with no projects yet. */
  rejection_rate: number | null;
  strikes: number;
  status: "active" | "suspended" | "removed";
  conduct_log: DoerConductEntry[];
  /** Reviews received from the other side (doers about a supervisor, supervisors about a doer). */
  reviews: { project_code: string; stars: number; note: string; by: string; created_at: string }[];
}
