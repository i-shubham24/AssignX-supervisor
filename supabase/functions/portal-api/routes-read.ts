import { assertProjectScope, type StaffContext, mapDbStatusToPortal } from "../_shared/admin.ts";
import { toPortalCategories, toPortalCategory } from "../_shared/categories.ts";
import { jsonResponse } from "../_shared/cors.ts";

interface DbProjectRow {
  id: string;
  code: string | null;
  user_id: string;
  supervisor_id: string | null;
  doer_id: string | null;
  category: string;
  status: string;
  title: string | null;
  description: string | null;
  urgency: string | null;
  deadline_utc: string | null;
  user_price_paise: number | null;
  quote_currency: string | null;
  quote_amount_inr: number | null;
  quote_note: string | null;
  delivery_duration_hours: number | null;
  quote_expires_at: string | null;
  quote_sent_at: string | null;
  credits_applied_inr: number | null;
  expected_doer_cost_inr: number | null;
  qqd_id: string | null;
  supervisor_assigned_at: string | null;
  progress_pct: number | null;
  progress_label: string | null;
  progress_updated_at: string | null;
  flag_count: number | null;
  user_revision_count: number | null;
  qc_bounce_count: number | null;
  last_bounce_reason: string | null;
  user_revision_reason: string | null;
  paid_at: string | null;
  delivered_at: string | null;
  approved_at: string | null;
  payout_released_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  failed_offer_count: number | null;
  in_open_pool: boolean | null;
  self_assigned: boolean | null;
  qc_data: unknown;
  delivery_note: string | null;
  doer_brief: string | null;
  client_rating: number | null;
  client_review_note: string | null;
  paid_revision_pending: boolean | null;
  invoice_number: string | null;
  razorpay_payment_id: string | null;
  created_at: string;
  updated_at: string;
}

const PROJECT_SELECT =
  "id, code, user_id, supervisor_id, doer_id, category, status, title, description, urgency, deadline_utc, user_price_paise, quote_currency, quote_amount_inr, quote_note, delivery_duration_hours, quote_expires_at, quote_sent_at, credits_applied_inr, expected_doer_cost_inr, qqd_id, supervisor_assigned_at, progress_pct, progress_label, progress_updated_at, flag_count, user_revision_count, qc_bounce_count, last_bounce_reason, user_revision_reason, paid_at, delivered_at, approved_at, payout_released_at, cancelled_at, cancellation_reason, failed_offer_count, in_open_pool, self_assigned, qc_data, delivery_note, doer_brief, client_rating, client_review_note, paid_revision_pending, invoice_number, razorpay_payment_id, created_at, updated_at";

async function loadDoers(ctx: StaffContext, filterId?: string) {
  let pq = ctx.admin
    .from("profiles")
    .select("id, full_name, categories, available, warning_count, suspended_until, review_flagged, created_at")
    .limit(200);
  pq = filterId ? pq.eq("id", filterId) : pq.eq("role", "doer");
  const { data: profRows } = await pq;
  const profiles = (profRows ?? []) as {
    id: string;
    full_name: string | null;
    categories: string[] | null;
    available: boolean | null;
    warning_count: number | null;
    suspended_until: string | null;
    review_flagged: boolean | null;
    created_at: string;
  }[];
  if (!profiles.length) return [];
  const doerIds = profiles.map((p) => p.id);

  const [{ data: kycRows }, { data: skillLinks }, { data: pdRows }, { data: ratingRows }, { data: conductRows }] = await Promise.all([
    ctx.admin.from("kyc").select("doer_id, status").in("doer_id", doerIds),
    ctx.admin.from("doer_skills").select("doer_id, skill_id").in("doer_id", doerIds),
    ctx.admin.from("project_doers").select("project_id, doer_id, status, updated_at").in("doer_id", doerIds),
    ctx.admin.from("doer_ratings").select("doer_id, quality, timeliness, communication").in("doer_id", doerIds),
    ctx.admin.from("doer_conduct_log").select("doer_id, action, created_at").in("doer_id", doerIds),
  ]);

  const skillIds = Array.from(new Set(((skillLinks ?? []) as { skill_id: string }[]).map((s) => s.skill_id)));
  const projIds = Array.from(new Set(((pdRows ?? []) as { project_id: string }[]).map((pd) => pd.project_id)));
  const [{ data: skillRows }, { data: projRows }] = await Promise.all([
    skillIds.length ? ctx.admin.from("skills").select("id, name").in("id", skillIds) : Promise.resolve({ data: [] }),
    projIds.length ? ctx.admin.from("projects").select("id, supervisor_id, status, deadline_utc, delivered_at").in("id", projIds) : Promise.resolve({ data: [] }),
  ]);

  const skillMap = new Map(((skillRows ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const projMap = new Map(
    ((projRows ?? []) as { id: string; supervisor_id: string | null; status: string; deadline_utc: string | null; delivered_at: string | null }[])
      .map((p) => [p.id, p]),
  );
  const kycMap = new Map(((kycRows ?? []) as { doer_id: string; status: string }[]).map((k) => [k.doer_id, k.status]));
  const skillsByDoer = new Map<string, string[]>();
  for (const link of (skillLinks ?? []) as { doer_id: string; skill_id: string }[]) {
    const name = skillMap.get(link.skill_id);
    if (!name) continue;
    const arr = skillsByDoer.get(link.doer_id) ?? [];
    arr.push(name);
    skillsByDoer.set(link.doer_id, arr);
  }
  const ratingsByDoer = new Map<string, number[]>();
  for (const rt of (ratingRows ?? []) as { doer_id: string; quality: number; timeliness: number; communication: number }[]) {
    const arr = ratingsByDoer.get(rt.doer_id) ?? [];
    arr.push((rt.quality + rt.timeliness + rt.communication) / 3);
    ratingsByDoer.set(rt.doer_id, arr);
  }
  const pdByDoer = new Map<string, { project_id: string; status: string; updated_at: string | null }[]>();
  for (const pd of (pdRows ?? []) as { project_id: string; doer_id: string; status: string; updated_at: string | null }[]) {
    const arr = pdByDoer.get(pd.doer_id) ?? [];
    arr.push(pd);
    pdByDoer.set(pd.doer_id, arr);
  }
  const removedSet = new Set(
    ((conductRows ?? []) as { doer_id: string; action: string }[])
      .filter((c) => c.action === "removed")
      .map((c) => c.doer_id),
  );

  const nowMs = Date.now();
  return profiles.map((d) => {
    const lines = pdByDoer.get(d.id) ?? [];
    let completed = 0;
    let active = 0;
    let workedWithMe = false;
    let onTimeCount = 0;
    let onTimeTotal = 0;
    let lastActive = d.created_at;
    for (const line of lines) {
      if (line.updated_at && line.updated_at > lastActive) lastActive = line.updated_at;
      const proj = projMap.get(line.project_id);
      if (proj?.supervisor_id === ctx.user.id) workedWithMe = true;
      const pStatus = proj ? mapDbStatusToPortal(proj.status) : "in_progress";
      if (line.status === "completed") completed += 1;
      if (line.status === "accepted" && (pStatus === "in_progress" || pStatus === "in_review")) active += 1;
      if ((line.status === "completed" || line.status === "accepted") && proj?.delivered_at && proj.deadline_utc) {
        onTimeTotal += 1;
        if (new Date(proj.delivered_at).getTime() <= new Date(proj.deadline_utc).getTime()) onTimeCount += 1;
      }
    }
    const ratingList = ratingsByDoer.get(d.id) ?? [];
    const avgRating = ratingList.length
      ? Number((ratingList.reduce((a, b) => a + b, 0) / ratingList.length).toFixed(1))
      : null;
    const level: 1 | 2 | 3 = (avgRating ?? 0) >= 4 && completed >= 30 ? 3 : (avgRating ?? 0) >= 4 && completed >= 10 ? 2 : 1;
    const rawKyc = kycMap.get(d.id);
    const verificationStatus =
      rawKyc === "approved"
        ? "verified"
        : rawKyc === "rejected"
          ? "rejected"
          : rawKyc === "submitted"
            ? "submitted"
            : rawKyc === "pending"
              ? "unverified"
              : "verified";
    const status = removedSet.has(d.id)
      ? "removed"
      : d.suspended_until && new Date(d.suspended_until).getTime() > nowMs
        ? "suspended"
        : "active";
    return {
      id: d.id,
      doer_code: `R-${d.id.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      full_name: d.full_name || "Doer",
      fields: toPortalCategories(d.categories),
      sub_categories: skillsByDoer.get(d.id) ?? [],
      experience_tier: level === 3 ? "senior" : level === 2 ? "intermediate" : "entry",
      level,
      average_rating: avgRating,
      projects_completed: completed,
      active_project_count: active,
      availability: d.available ? "available" : "away",
      verification_status: verificationStatus,
      worked_with_me: workedWithMe,
      on_time_rate: onTimeTotal > 0 ? Number((onTimeCount / onTimeTotal).toFixed(2)) : null,
      last_active_at: lastActive,
      joined_at: d.created_at,
      status,
      warning_count: d.warning_count ?? 0,
      review_flagged: Boolean(d.review_flagged),
    };
  });
}

function effectiveLinePayout(pd: Record<string, unknown>): number {
  const gross = Number(pd.payout_amount_inr ?? 0);
  if (pd.liability_decision === "at_fault") return 0;
  if (pd.liability_decision === "partial") {
    const partial = pd.partial_payout_inr != null ? Number(pd.partial_payout_inr) : gross;
    return Math.min(gross, partial);
  }
  return gross;
}

function computeMarginInr(quoteInr: number | null, creditsInr: number, doers: Record<string, unknown>[]): number | null {
  if (quoteInr === null) return null;
  const doerShare = Math.floor((quoteInr * 33) / 100);
  const supervisorShare = Math.floor((quoteInr * 33) / 100);
  const payouts = doers
    .filter((pd) => pd.status === "accepted" || pd.status === "completed")
    .reduce((sum, pd) => sum + effectiveLinePayout(pd), 0);
  return quoteInr - creditsInr - supervisorShare - Math.max(payouts, doerShare);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function isProjectStalled(p: {
  status: string;
  created_at: string;
  paid_at: string | null;
  supervisor_id: string | null;
  supervisor_assigned_at: string | null;
  progress_updated_at: string | null;
  deadline_utc: string | null;
  delivered_at: string | null;
  payout_released_at: string | null;
  quote_expires_at: string | null;
  self_assigned: boolean;
  doers: { status: string }[];
}, now = Date.now()): boolean {
  const over = (since: string | null | undefined, limit: number) => (since ? now - new Date(since).getTime() - limit > 0 : false);
  const activeDoer = p.self_assigned || p.doers.some((d) => d.status === "accepted" || d.status === "completed");
  if (p.status === "awaiting_quote" && over(p.created_at, 30 * MINUTE)) return true;
  if (p.status === "in_progress" && Boolean(p.paid_at) && !p.supervisor_id && over(p.paid_at, 15 * MINUTE)) return true;
  if (p.status === "in_progress" && Boolean(p.supervisor_id) && !activeDoer && over(p.supervisor_assigned_at, 2 * HOUR)) return true;
  if (p.status === "in_review" && over(p.progress_updated_at, 4 * HOUR)) return true;
  if (p.status === "in_progress" && activeDoer) {
    if (over(p.progress_updated_at, 48 * HOUR)) return true;
    if (p.deadline_utc && now - new Date(p.deadline_utc).getTime() > 0) return true;
  }
  if (p.status === "delivered" && !p.payout_released_at && over(p.delivered_at, 14 * DAY)) return true;
  if (p.status === "awaiting_payment" && p.quote_expires_at && now - new Date(p.quote_expires_at).getTime() > 0) return true;
  return false;
}

async function hydrateProjects(ctx: StaffContext, rows: DbProjectRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const clientIds = Array.from(new Set(rows.map((r) => r.user_id)));

  const [{ data: clients }, { data: doerRows }, { data: ratingRows }, { data: flagRows }, { data: threadRows }, { data: clientProjRows }] = await Promise.all([
    ctx.admin.from("profiles").select("id, full_name, country").in("id", clientIds),
    ctx.admin.from("project_doers").select("*").in("project_id", ids),
    ctx.admin.from("doer_ratings").select("*").in("project_id", ids),
    // Client flags (migration 0174).
    ctx.admin.from("project_flags").select("id, project_id, reason, detail, created_at, resolved_at").in("project_id", ids).order("created_at"),
    ctx.admin.from("threads").select("id, project_id, kind").in("project_id", ids).in("kind", ["user_supervisor", "supervisor_doer"]),
    ctx.admin.from("projects").select("id, user_id").in("user_id", clientIds),
  ]);
  const threads = (threadRows ?? []) as { id: string; project_id: string; kind: string }[];
  const threadIds = threads.map((t) => t.id);
  // Files: the client's brief uploads (assign-x 0057) and what staff uploaded (migration 0180).
  const [{ data: briefRows }, { data: fileRows }, { data: heldRows }] = await Promise.all([
    ctx.admin.from("submission_attachments").select("id, project_id, filename, mime_type, size_bytes, created_at").in("project_id", ids),
    ctx.admin
      .from("project_files")
      .select("id, project_id, kind, filename, mime_type, size_bytes, scan_status, client_visible, note, created_at")
      .in("project_id", ids)
      .is("removed_at", null)
      .order("created_at"),
    threadIds.length
      ? ctx.admin.from("messages").select("id, thread_id").in("thread_id", threadIds).eq("state", "held")
      : Promise.resolve({ data: [] }),
  ]);

  const clientMap = new Map(
    ((clients ?? []) as { id: string; full_name: string | null; country: string | null }[]).map((c) => [c.id, c]),
  );
  const clientProjectCounts = new Map<string, number>();
  for (const cp of (clientProjRows ?? []) as { id: string; user_id: string }[]) {
    clientProjectCounts.set(cp.user_id, (clientProjectCounts.get(cp.user_id) ?? 0) + 1);
  }
  const clientThreadMap = new Map<string, string>();
  const internalThreadMap = new Map<string, string>();
  const threadProjectMap = new Map<string, string>();
  for (const t of threads) {
    threadProjectMap.set(t.id, t.project_id);
    if (t.kind === "user_supervisor") clientThreadMap.set(t.project_id, t.id);
    if (t.kind === "supervisor_doer") internalThreadMap.set(t.project_id, t.id);
  }
  const heldCountMap = new Map<string, number>();
  for (const m of (heldRows ?? []) as { id: string; thread_id: string }[]) {
    const pid = threadProjectMap.get(m.thread_id);
    if (pid) heldCountMap.set(pid, (heldCountMap.get(pid) ?? 0) + 1);
  }

  return rows.map((r) => {
    const client = clientMap.get(r.user_id);
    const quoteInr = r.quote_amount_inr ?? r.user_price_paise;
    const expectedCost = r.expected_doer_cost_inr;
    const doers = ((doerRows ?? []) as Record<string, unknown>[])
      .filter((pd) => pd.project_id === r.id)
      .map((pd) => ({ ...pd, discipline: toPortalCategory(pd.discipline) }));
    const ratings = ((ratingRows ?? []) as Record<string, unknown>[]).filter((rt) => rt.project_id === r.id);
    const attachments = [
      ...((briefRows ?? []) as { id: string; project_id: string; filename: string; mime_type: string; size_bytes: number; created_at: string }[])
        .filter((f) => f.project_id === r.id)
        .map((f) => ({ id: f.id, kind: "brief", filename: f.filename, mime_type: f.mime_type, size_bytes: f.size_bytes, uploaded_by_role: "client", scan_status: "clean", client_visible: true, download_url: null, created_at: f.created_at })),
      ...((fileRows ?? []) as { id: string; project_id: string; kind: string; filename: string; mime_type: string; size_bytes: number; scan_status: string; client_visible: boolean; note: string | null; created_at: string }[])
        .filter((f) => f.project_id === r.id)
        .map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, mime_type: f.mime_type, size_bytes: f.size_bytes, uploaded_by_role: "coordinator", scan_status: f.scan_status, client_visible: f.client_visible, download_url: null, created_at: f.created_at, ...(f.note ? { note: f.note } : {}) })),
    ];
    const flags = ((flagRows ?? []) as { id: string; project_id: string; reason: string; detail: string; created_at: string; resolved_at: string | null }[])
      .filter((f) => f.project_id === r.id)
      .map((f) => ({ id: f.id, reason: f.reason, detail: f.detail, raised_at: f.created_at, resolved_at: f.resolved_at }));

    return {
      id: r.id,
      code: r.code ?? `AX-${r.id.slice(0, 6).toUpperCase()}`,
      client: {
        id: r.user_id,
        display_name: client?.full_name || "AssignX Client",
        segment: "individual",
        country: client?.country || "IN",
        currency: r.quote_currency || "INR",
        projects_count: clientProjectCounts.get(r.user_id) ?? 1,
      },
      category: toPortalCategory(r.category),
      title: r.title || `Project ${r.code ?? r.id.slice(0, 6)}`,
      description: r.description || "",
      category_answers: [],
      urgency: (r.urgency as "standard" | "express" | "urgent") || "standard",
      deadline_utc: r.deadline_utc,
      status: mapDbStatusToPortal(r.status),
      quote_amount: r.user_price_paise,
      quote_currency: r.quote_currency || "INR",
      quote_amount_inr: quoteInr,
      quote_note: r.quote_note,
      delivery_duration_hours: r.delivery_duration_hours,
      quote_expires_at: r.quote_expires_at,
      quote_sent_at: r.quote_sent_at,
      credits_applied_inr: r.credits_applied_inr ?? 0,
      expected_doer_cost_inr: expectedCost,
      margin_inr: computeMarginInr(quoteInr, r.credits_applied_inr ?? 0, doers),
      qqd_id: r.qqd_id,
      supervisor_id: r.supervisor_id,
      supervisor_assigned_at: r.supervisor_assigned_at,
      progress_percent: r.progress_pct,
      progress_label: r.progress_label,
      progress_updated_at: r.progress_updated_at,
      flag_count: r.flag_count ?? 0,
      revision_count: r.user_revision_count ?? 0,
      qc_bounce_count: r.qc_bounce_count ?? 0,
      last_bounce_reason: r.last_bounce_reason,
      client_revision_reason: r.user_revision_reason,
      paid_at: r.paid_at,
      delivered_at: r.delivered_at,
      approved_at: r.approved_at,
      payout_released_at: r.payout_released_at,
      cancelled_at: r.cancelled_at,
      cancellation_reason: r.cancellation_reason,
      created_at: r.created_at,
      updated_at: r.updated_at,
      doers,
      doer_brief: r.doer_brief,
      client_rating: r.client_rating,
      client_review_note: r.client_review_note,
      doer_ratings: ratings,
      paid_revision_pending: Boolean(r.paid_revision_pending),
      invoice_number: r.invoice_number,
      razorpay_payment_id: r.razorpay_payment_id,
      failed_offer_count: r.failed_offer_count ?? 0,
      in_open_pool: Boolean(r.in_open_pool),
      self_assigned: Boolean(r.self_assigned),
      qc: r.qc_data,
      delivery_note: r.delivery_note,
      attachments,
      flags,
      unread_client: 0,
      unread_internal: 0,
      held_count: heldCountMap.get(r.id) ?? 0,
      client_thread_id: clientThreadMap.get(r.id) ?? null,
      internal_thread_id: internalThreadMap.get(r.id) ?? null,
    };
  });
}

/** Plain titles for portal alerts (migration 0175). Unknown types fall back to their name. */
const PORTAL_NOTIFICATION_COPY: Record<string, { title: string; body: (code: string) => string; tone: "info" | "warning" | "danger" | "success" }> = {
  portal_payment_received: { title: "Payment received", body: (c) => `${c} is paid and needs a supervisor within 15 minutes.`, tone: "warning" },
  portal_project_assigned: { title: "New project assigned", body: (c) => `${c} was assigned to you. Find a doer within 2 hours.`, tone: "info" },
  portal_project_handed_over: { title: "Project handed to you", body: (c) => `${c} was moved to you.`, tone: "info" },
  portal_project_moved: { title: "Project moved", body: (c) => `${c} now has a different supervisor.`, tone: "info" },
  portal_paid_revision_funded: { title: "Paid revision funded", body: (c) => `${c} is back in progress.`, tone: "info" },
  portal_offer_accepted: { title: "Offer accepted", body: (c) => `A doer accepted on ${c}. Send them the workspace link.`, tone: "success" },
  portal_offer_declined: { title: "Offer declined", body: (c) => `A doer declined on ${c}. Send another offer.`, tone: "warning" },
  portal_offer_expired: { title: "Offer expired", body: (c) => `An offer on ${c} ran out of time. Send another.`, tone: "warning" },
  portal_pool_claimed: { title: "Picked up from the pool", body: (c) => `A doer took ${c} from the open pool.`, tone: "success" },
  portal_message_held: { title: "Message held", body: (c) => `A message on ${c} needs a moderation decision within 15 minutes.`, tone: "warning" },
  portal_part_submitted: { title: "Part submitted", body: (c) => `A doer finished their part of ${c}. Others are still working.`, tone: "info" },
  portal_work_submitted: { title: "Ready for final checks", body: (c) => `${c} is in your quality check queue.`, tone: "info" },
  qc_bounce_limit: { title: "Third send-back", body: (c) => `${c} has been sent back 3 times. Consider replacing the doer.`, tone: "danger" },
  portal_new_task: { title: "New task to quote", body: (c) => `${c} is waiting for a quote. Target: 30 minutes.`, tone: "warning" },
  portal_escalation: { title: "Supervisor escalation", body: (c) => `A supervisor escalated ${c} to Support.`, tone: "warning" },
  portal_third_flag: { title: "Third flag", body: (c) => `${c} has its third flag. A critical ticket is open.`, tone: "danger" },
  portal_flag_raised: { title: "Client raised a flag", body: (c) => `Reply on ${c} within 2 hours.`, tone: "danger" },
  portal_refund_recommended: { title: "Refund recommended", body: (c) => `Support recommended a refund on ${c}.`, tone: "info" },
  portal_decide_fault: { title: "Decide doer fault", body: (c) => `Support approved a refund on ${c}. Decide if the doer was at fault.`, tone: "warning" },
  portal_refund_ready: { title: "Refund ready to execute", body: (c) => `The fault decision on ${c} is in.`, tone: "info" },
  portal_late_quote: { title: "Quote is late", body: (c) => `${c} has waited over 30 minutes for a quote.`, tone: "warning" },
  portal_late_assignment: { title: "Supervisor not assigned", body: (c) => `${c} was paid over 15 minutes ago and has no supervisor.`, tone: "warning" },
  portal_late_sourcing: { title: "No doer yet", body: (c) => `${c} has had no doer for over 2 hours.`, tone: "warning" },
  portal_late_qc: { title: "Quality check is late", body: (c) => `${c} has waited over 4 hours for final checks.`, tone: "warning" },
  portal_late_progress: { title: "Progress not updated", body: (c) => `${c} has had no progress update for 48 hours.`, tone: "warning" },
  portal_late_disbursement: { title: "Payout is late", body: (c) => `${c} was approved over 24 hours ago and isn't fully paid.`, tone: "warning" },
  portal_late_moderation: { title: "Held message waiting", body: (c) => `A held message on ${c} has waited over 15 minutes.`, tone: "warning" },
  portal_late_release_due: { title: "Release the payout", body: (c) => `The client on ${c} has been silent for 14 days. Release the payout.`, tone: "warning" },
  portal_overdue: { title: "Overdue", body: (c) => `${c} is past its escalation limit. Open the stalled list.`, tone: "danger" },
  portal_payout_failed: { title: "Payout failed", body: (c) => `A payout on ${c} failed. It is in the retry queue.`, tone: "danger" },
  portal_ready_to_pay: { title: "Ready to pay", body: (c) => `${c} is approved or released. Pay the doers within 24 hours.`, tone: "warning" },
  portal_workspace_logins_out: { title: "Out of workspace logins", body: (c) => `${c} has a doer without a workspace login. Add logins.`, tone: "danger" },
};

export async function handleReadRoute(ctx: StaffContext, path: string, url: URL): Promise<Response | null> {
  if (path === "/api/portal/me") {
    return jsonResponse({
      id: ctx.profile.id,
      full_name: ctx.profile.full_name || ctx.user.email || "Portal staff",
      email: ctx.user.email ?? "",
      segment: ctx.segment,
      categories: toPortalCategories(ctx.profile.categories),
      on_duty: ctx.profile.on_duty ?? true,
      active_project_count: 0,
      average_rating: null,
      is_lead: Boolean(ctx.profile.is_lead),
      joined_at: ctx.profile.created_at,
    });
  }

  if (path === "/api/portal/people") {
    const { data } = await ctx.admin
      .from("profiles")
      .select("id, full_name, role, portal_segment, categories, on_duty, is_lead, created_at")
      .or("portal_segment.not.is.null,role.eq.supervisor,role.eq.admin");
    return jsonResponse(
      ((data ?? []) as Record<string, unknown>[]).map((p) => ({
        id: p.id,
        full_name: p.full_name || "Staff member",
        email: "",
        segment: p.portal_segment || (p.role === "admin" ? "qqd" : "supervisor"),
        categories: toPortalCategories(p.categories),
        on_duty: Boolean(p.on_duty),
        active_project_count: 0,
        average_rating: null,
        is_lead: Boolean(p.is_lead),
        joined_at: p.created_at,
      })),
    );
  }

  if (path.startsWith("/api/portal/queues/")) {
    const queue = path.replace("/api/portal/queues/", "");
    if (queue === "moderation") {
      const { data: heldMsgs } = await ctx.admin
        .from("messages")
        .select("id, thread_id, author_id, body, state, held_reason, screen_note, moderated_by, moderated_at, created_at")
        .eq("state", "held")
        .order("created_at", { ascending: true })
        .limit(100);
      if (!heldMsgs?.length) return jsonResponse([]);
      const threadIds = Array.from(new Set(heldMsgs.map((m) => String((m as { thread_id: string }).thread_id))));
      const { data: threads } = await ctx.admin.from("threads").select("id, project_id, kind").in("id", threadIds);
      const threadMap = new Map(((threads ?? []) as { id: string; project_id: string; kind: string }[]).map((t) => [t.id, t]));
      const projIds = Array.from(new Set(Array.from(threadMap.values()).map((t) => t.project_id)));
      let pq = ctx.admin.from("projects").select("id, code, title, category, status, supervisor_id").in("id", projIds);
      if (ctx.segment === "supervisor") pq = pq.eq("supervisor_id", ctx.user.id);
      const { data: projs } = await pq;
      const projMap = new Map(((projs ?? []) as Record<string, unknown>[]).map((p) => [String(p.id), p]));

      const items = heldMsgs
        .map((m) => {
          const msg = m as Record<string, unknown>;
          const thread = threadMap.get(String(msg.thread_id));
          const proj = thread ? projMap.get(thread.project_id) : undefined;
          if (!thread || !proj) return null;
          return {
            message: {
              id: msg.id,
              project_id: proj.id,
              channel: thread.kind === "supervisor_doer" ? "internal" : "client",
              sender_role: "expert",
              sender_label: "Participant",
              sender_id: msg.author_id,
              discipline: null,
              body: msg.body,
              state: msg.state,
              held_reason: msg.held_reason,
              screen_note: msg.screen_note,
              moderated_by: msg.moderated_by,
              moderated_at: msg.moderated_at,
              created_at: msg.created_at,
              attachments: [],
            },
            project: {
              id: proj.id,
              code: proj.code ?? `AX-${String(proj.id).slice(0, 6).toUpperCase()}`,
              title: proj.title ?? "Project",
              category: toPortalCategory(proj.category),
              status: mapDbStatusToPortal(String(proj.status)),
            },
            context: [],
          };
        })
        .filter(Boolean);
      return jsonResponse(items);
    }

    if (queue === "disbursement") {
      if (ctx.segment !== "qqd") return jsonResponse({ message: "Only QQD reads disbursements." }, 403);
      // Approved or silently released projects, with cumulative-year TDS per line (migration 0181).
      const { data, error } = await ctx.admin.rpc("portal_disbursement_queue");
      if (error) return jsonResponse({ message: "The payout queue could not load. Try again." }, 500);
      const items = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
      return jsonResponse(
        items.map((item) => {
          const project = item.project as Record<string, unknown>;
          const lines = (item.lines as Record<string, unknown>[]) ?? [];
          return {
            ...item,
            project: { ...project, category: toPortalCategory(project.category) },
            lines: lines.map((l) => ({ ...l, discipline: toPortalCategory(l.discipline) })),
          };
        }),
      );
    }

    let q = ctx.admin.from("projects").select(PROJECT_SELECT).order("created_at", { ascending: false }).limit(500);
    if (ctx.segment === "supervisor") q = q.eq("supervisor_id", ctx.user.id);
    if (queue === "quotes") q = q.in("status", ["submitted", "claimed"]);
    else if (queue === "qc") q = q.eq("status", "in_review");
    const { data, error } = await q;
    if (error) return jsonResponse({ message: error.message }, 500);
    const hydrated = await hydrateProjects(ctx, (data ?? []) as DbProjectRow[]);
    const hasDoer = (p: (typeof hydrated)[number]) =>
      p.self_assigned || p.doers.some((d) => d.status === "accepted" || d.status === "completed");
    if (queue === "all") return jsonResponse(hydrated);
    if (queue === "quotes") return jsonResponse(hydrated.filter((p) => p.status === "awaiting_quote"));
    if (queue === "assignment") return jsonResponse(hydrated.filter((p) => p.status === "in_progress" && Boolean(p.paid_at) && !p.supervisor_id));
    if (queue === "sourcing") return jsonResponse(hydrated.filter((p) => p.status === "in_progress" && Boolean(p.supervisor_id) && !hasDoer(p)));
    if (queue === "active") return jsonResponse(hydrated.filter((p) => p.status === "in_progress" || p.status === "in_review"));
    if (queue === "qc") return jsonResponse(hydrated.filter((p) => p.status === "in_review"));
    if (queue === "stalled") return jsonResponse(hydrated.filter((p) => isProjectStalled(p)));
    return jsonResponse(hydrated);
  }

  const projectMatch = path.match(/^\/api\/portal\/projects\/([^/]+)$/);
  if (projectMatch) {
    const id = decodeURIComponent(projectMatch[1]!);
    let q = ctx.admin.from("projects").select(PROJECT_SELECT).eq("id", id);
    if (ctx.segment === "supervisor") q = q.eq("supervisor_id", ctx.user.id);
    const { data, error } = await q.maybeSingle();
    if (error || !data) return jsonResponse({ message: "That project no longer exists." }, 404);
    const [hydrated] = await hydrateProjects(ctx, [data as DbProjectRow]);
    return jsonResponse(hydrated);
  }

  const msgMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/messages$/);
  if (msgMatch) {
    const projectId = decodeURIComponent(msgMatch[1]!);
    const channel = url.searchParams.get("channel") === "internal" ? "supervisor_doer" : "user_supervisor";
    // QQD and Support read any project's chats; a supervisor only their own (step 4).
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    const { data: thread } = await ctx.admin.from("threads").select("id").eq("project_id", projectId).eq("kind", channel).maybeSingle();
    if (!thread) return jsonResponse([]);
    const [{ data: msgs }, { data: proj }, { data: doerLines }] = await Promise.all([
      ctx.admin
        .from("messages")
        .select("id, author_id, body, kind, state, held_reason, screen_note, moderated_by, moderated_at, created_at")
        .eq("thread_id", (thread as { id: string }).id)
        .order("created_at", { ascending: true }),
      ctx.admin.from("projects").select("user_id").eq("id", projectId).maybeSingle(),
      ctx.admin.from("project_doers").select("doer_id, doer_code, discipline").eq("project_id", projectId),
    ]);
    const rows = (msgs ?? []) as Record<string, unknown>[];
    const msgIds = rows.map((m) => String(m.id));
    const { data: chatFileRows } = msgIds.length
      ? await ctx.admin
          .from("project_files")
          .select("id, message_id, kind, filename, mime_type, size_bytes, scan_status, client_visible, created_at")
          .eq("project_id", projectId)
          .eq("kind", "chat")
          .is("removed_at", null)
          .in("message_id", msgIds)
      : { data: [] };
    const clientId = (proj as { user_id: string } | null)?.user_id ?? null;
    const doers = new Map(((doerLines ?? []) as { doer_id: string; doer_code: string; discipline: string }[]).map((d) => [d.doer_id, d]));
    const authorIds = Array.from(new Set(rows.map((m) => String(m.author_id))));
    const { data: authors } = authorIds.length
      ? await ctx.admin.from("profiles").select("id, full_name, role, portal_segment").in("id", authorIds)
      : { data: [] };
    const people = new Map(((authors ?? []) as { id: string; full_name: string | null; role: string; portal_segment: string | null }[]).map((a) => [a.id, a]));

    // Who sent it, as staff see it. Clients and doers never see these labels.
    const sender = (m: Record<string, unknown>): { role: string; label: string; discipline: string | null } => {
      const id = String(m.author_id);
      if (m.kind === "system") return { role: "system", label: "System", discipline: null };
      if (id === clientId) return { role: "client", label: people.get(id)?.full_name || "Client", discipline: null };
      const doer = doers.get(id);
      if (doer) return { role: "expert", label: doer.doer_code, discipline: toPortalCategory(doer.discipline) };
      const person = people.get(id);
      const segment = person?.portal_segment ?? (["qqd", "supervisor", "support"].includes(String(person?.role)) ? String(person?.role) : null);
      if (segment === "support") return { role: "support", label: person?.full_name || "Support", discipline: null };
      if (segment) return { role: "coordinator", label: person?.full_name || "Coordinator", discipline: null };
      return { role: "client", label: "Participant", discipline: null };
    };

    const fileByMsg = new Map<string, Record<string, unknown>[]>();
    for (const f of (chatFileRows ?? []) as { id: string; message_id: string | null; kind: string; filename: string; mime_type: string; size_bytes: number; scan_status: string; client_visible: boolean; created_at: string }[]) {
      if (!f.message_id) continue;
      const list = fileByMsg.get(f.message_id) ?? [];
      list.push(f);
      fileByMsg.set(f.message_id, list);
    }

    return jsonResponse(
      rows.map((m) => {
        const who = sender(m);
        const rawFiles = fileByMsg.get(String(m.id)) ?? [];
        const attachments = rawFiles.map((f) => ({
          id: f.id,
          kind: "chat",
          filename: f.filename,
          mime_type: f.mime_type,
          size_bytes: f.size_bytes,
          uploaded_by_role: who.role,
          scan_status: f.scan_status,
          client_visible: f.client_visible,
          download_url: null,
          created_at: f.created_at,
        }));
        return {
          id: m.id,
          project_id: projectId,
          channel: channel === "supervisor_doer" ? "internal" : "client",
          sender_role: who.role,
          sender_label: who.label,
          sender_id: m.author_id,
          discipline: who.discipline,
          body: m.body,
          state: m.state ?? "delivered",
          held_reason: m.held_reason ?? null,
          screen_note: m.screen_note ?? null,
          moderated_by: m.moderated_by ?? null,
          moderated_at: m.moderated_at ?? null,
          created_at: m.created_at,
          attachments,
        };
      }),
    );
  }

  const evidenceMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/chargeback-evidence$/);
  if (evidenceMatch) {
    const projectId = decodeURIComponent(evidenceMatch[1]!);
    let q = ctx.admin.from("projects").select(PROJECT_SELECT).eq("id", projectId);
    if (ctx.segment === "supervisor") q = q.eq("supervisor_id", ctx.user.id);
    const { data: proj } = await q.maybeSingle();
    if (!proj) return jsonResponse({ message: "That project no longer exists." }, 404);
    const row = proj as DbProjectRow;
    const { data: clientThread } = await ctx.admin.from("threads").select("id").eq("project_id", projectId).eq("kind", "user_supervisor").maybeSingle();
    const [{ data: msgs }, { data: delivFiles }] = await Promise.all([
      clientThread
        ? ctx.admin.from("messages").select("author_id, body, created_at").eq("thread_id", (clientThread as { id: string }).id).order("created_at", { ascending: true })
        : Promise.resolve({ data: [] }),
      ctx.admin
        .from("project_files")
        .select("filename")
        .eq("project_id", projectId)
        .eq("kind", "deliverable")
        .is("removed_at", null)
        .order("created_at", { ascending: true }),
    ]);
    return jsonResponse({
      generated_at: new Date().toISOString(),
      project_code: row.code ?? row.id,
      title: row.title ?? "",
      category: toPortalCategory(row.category),
      status: mapDbStatusToPortal(row.status),
      invoice_number: row.invoice_number,
      razorpay_payment_id: row.razorpay_payment_id,
      quote_amount: row.user_price_paise,
      quote_currency: row.quote_currency ?? "INR",
      paid_at: row.paid_at,
      delivered_at: row.delivered_at,
      approved_at: row.approved_at,
      brief: row.description ?? "",
      delivery_note: row.delivery_note,
      deliverables: ((delivFiles ?? []) as { filename: string }[]).map((f) => f.filename),
      client_messages: ((msgs ?? []) as { author_id: string; body: string; created_at: string }[]).map((m) => ({
        sender_role: m.author_id === row.user_id ? "client" : "coordinator",
        body: m.body,
        created_at: m.created_at,
      })),
    });
  }

  const historyMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/history$/);
  if (historyMatch) {
    const projectId = decodeURIComponent(historyMatch[1]!);
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    const { data } = await ctx.admin
      .from("audit_log")
      .select("id, action, metadata, created_at")
      .eq("entity_id", projectId)
      .order("created_at", { ascending: false })
      .limit(100);
    return jsonResponse(
      ((data ?? []) as { id: string; action: string; metadata: Record<string, unknown> | null; created_at: string }[]).map((ev) => ({
        id: ev.id,
        project_id: projectId,
        project_code: null,
        kind: "progress",
        text: `${ev.action.replace(/_/g, " ")}${ev.metadata ? "" : ""}`,
        actor_label: "Portal",
        created_at: ev.created_at,
      })),
    );
  }

  if (path === "/api/portal/workspace-logins") {
    const { data } = await ctx.admin.from("workspace_logins").select("login, active_project_doer_id, allocated_at").order("login");
    const rows = (data ?? []) as { login: string; active_project_doer_id: string | null; allocated_at: string | null }[];
    const pdIds = rows.map((w) => w.active_project_doer_id).filter((x): x is string => Boolean(x));
    const { data: pdRows } = pdIds.length
      ? await ctx.admin.from("project_doers").select("id, project_id, doer_code").in("id", pdIds)
      : { data: [] };
    const pdMap = new Map(
      ((pdRows ?? []) as { id: string; project_id: string; doer_code: string }[]).map((pd) => [pd.id, pd]),
    );
    const projIds = Array.from(new Set(Array.from(pdMap.values()).map((pd) => pd.project_id)));
    const { data: projRows } = projIds.length
      ? await ctx.admin.from("projects").select("id, code").in("id", projIds)
      : { data: [] };
    const projMap = new Map(((projRows ?? []) as { id: string; code: string | null }[]).map((p) => [p.id, p.code ?? ""]));
    return jsonResponse(
      rows.map((w) => {
        const pd = w.active_project_doer_id ? pdMap.get(w.active_project_doer_id) : undefined;
        return {
          login: w.login,
          in_use: w.active_project_doer_id
            ? {
                project_id: pd?.project_id ?? "",
                project_code: pd ? (projMap.get(pd.project_id) ?? "") : "",
                doer_code: pd?.doer_code ?? w.active_project_doer_id,
                since: w.allocated_at,
              }
            : null,
        };
      }),
    );
  }

  // Retry queue (migration 0184): failed payouts, payouts and refunds stuck mid-send, reserves.
  if (path === "/api/portal/payouts/attention") {
    if (ctx.segment !== "qqd") return jsonResponse({ message: "Only QQD sees the retry queue." }, 403);
    const { data, error } = await ctx.admin.rpc("portal_money_attention");
    if (error) return jsonResponse({ message: "The retry queue could not load. Try again." }, 500);
    return jsonResponse(data);
  }

  if (path === "/api/portal/refunds") {
    // QQD and Support see every refund; a supervisor only those on their own projects
    // (they record the fault decision there).
    let q = ctx.admin.from("refund_requests").select("*").order("approved_at", { ascending: false });
    if (ctx.segment === "supervisor") {
      const { data: own } = await ctx.admin.from("projects").select("id").eq("supervisor_id", ctx.user.id);
      const ids = ((own ?? []) as { id: string }[]).map((r) => r.id);
      if (!ids.length) return jsonResponse([]);
      q = q.in("project_id", ids);
    }
    const { data } = await q;
    const rows = (data ?? []) as Record<string, unknown>[];
    if (!rows.length) return jsonResponse([]);
    // Shape for the portal: project details and people's names instead of raw ids.
    const projectIds = Array.from(new Set(rows.map((x) => String(x.project_id))));
    const peopleIds = Array.from(new Set(rows.flatMap((x) => [x.recommended_by, x.liability_decided_by, x.executed_by]).filter(Boolean).map(String)));
    const [{ data: projs }, { data: people }] = await Promise.all([
      ctx.admin.from("projects").select("id, code, title, category, status, user_price_paise, quote_currency").in("id", projectIds),
      peopleIds.length ? ctx.admin.from("profiles").select("id, full_name").in("id", peopleIds) : Promise.resolve({ data: [] }),
    ]);
    const projectMap = new Map(((projs ?? []) as Record<string, unknown>[]).map((p) => [String(p.id), p]));
    const names = new Map(((people ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name ?? "Staff"]));
    const name = (id: unknown) => (id ? names.get(String(id)) ?? "Staff" : null);
    return jsonResponse(
      rows.map((x) => {
        const p = projectMap.get(String(x.project_id)) ?? {};
        return {
          id: x.id,
          ticket_reference: x.ticket_reference,
          project: {
            id: x.project_id,
            code: p.code ?? null,
            title: p.title ?? "",
            category: toPortalCategory(p.category),
            quote_amount: p.user_price_paise ?? null,
            quote_currency: "INR",
            quote_amount_inr: p.user_price_paise ?? null,
            status: mapDbStatusToPortal(String(p.status ?? "")),
          },
          kind: x.kind,
          amount: x.amount,
          currency: x.currency ?? "INR",
          recommended_by: name(x.recommended_by),
          recommendation: x.recommendation,
          liability_decision: x.liability_decision ?? null,
          liability_reason: x.liability_reason ?? null,
          liability_decided_by: name(x.liability_decided_by),
          gateway_fee_inr: x.gateway_fee_inr ?? 0,
          credits_restored_inr: x.credits_restored_inr ?? 0,
          approved_at: x.approved_at,
          status: x.status === "executing" ? "awaiting_execution" : x.status,
          executed_by: name(x.executed_by),
          executed_at: x.executed_at ?? null,
          credit_note_number: x.credit_note_number ?? null,
          failure_reason: x.failure_reason ?? null,
        };
      }),
    );
  }

  if (path === "/api/portal/ledger") {
    if (ctx.segment !== "qqd") return jsonResponse({ message: "Only QQD reads the ledger." }, 403);
    const [{ data: entries }, { data: reserves }] = await Promise.all([
      ctx.admin
        .from("ledger_entries")
        .select("id, project_id, entry_type, amount_paise, beneficiary_id, idempotency_key, created_at")
        .order("created_at", { ascending: false })
        .limit(200),
      ctx.admin
        .from("portal_reserves")
        .select("project_id, amount_paise, held_at, released_at")
        .order("held_at", { ascending: false })
        .limit(200),
    ]);
    const entryRows = (entries ?? []) as {
      id: string;
      project_id: string;
      entry_type: string;
      amount_paise: number;
      beneficiary_id: string | null;
      idempotency_key: string;
      created_at: string;
    }[];
    const reserveRows = (reserves ?? []) as {
      project_id: string;
      amount_paise: number;
      held_at: string;
      released_at: string | null;
    }[];
    const projIds = Array.from(new Set([...entryRows.map((e) => e.project_id), ...reserveRows.map((r) => r.project_id)]));
    const beneficiaryIds = Array.from(new Set(entryRows.map((e) => e.beneficiary_id).filter((x): x is string => Boolean(x))));
    const [{ data: projs }, { data: people }, { data: payouts }] = await Promise.all([
      projIds.length
        ? ctx.admin.from("projects").select("id, code, quote_currency, user_price_paise, razorpay_payment_id").in("id", projIds)
        : Promise.resolve({ data: [] }),
      beneficiaryIds.length
        ? ctx.admin.from("profiles").select("id, full_name").in("id", beneficiaryIds)
        : Promise.resolve({ data: [] }),
      projIds.length
        ? ctx.admin.from("razorpay_payouts").select("project_id, beneficiary_id, razorpay_payout_id").in("project_id", projIds)
        : Promise.resolve({ data: [] }),
    ]);
    const projMap = new Map(
      ((projs ?? []) as { id: string; code: string | null; quote_currency: string | null; user_price_paise: number | null; razorpay_payment_id: string | null }[])
        .map((p) => [p.id, p]),
    );
    const nameMap = new Map(((people ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name || "Staff"]));
    const payoutRefMap = new Map(
      ((payouts ?? []) as { project_id: string; beneficiary_id: string; razorpay_payout_id: string | null }[])
        .filter((p) => Boolean(p.razorpay_payout_id))
        .map((p) => [`${p.project_id}:${p.beneficiary_id}`, p.razorpay_payout_id!]),
    );
    const mapped: Record<string, unknown>[] = [];
    for (const e of entryRows) {
      const p = projMap.get(e.project_id);
      const code = p?.code ?? `AX-${e.project_id.slice(0, 6).toUpperCase()}`;
      if (e.entry_type === "hold") {
        const cur = p?.quote_currency || "INR";
        const orig = p?.user_price_paise ?? e.amount_paise;
        mapped.push({
          id: e.id,
          type: "payment_captured",
          project_code: code,
          amount: orig,
          currency: cur,
          inr_equivalent: e.amount_paise,
          fx_rate: cur !== "INR" && orig > 0 ? Number((e.amount_paise / orig).toFixed(4)) : 1,
          actor: "Razorpay webhook",
          provider_ref: p?.razorpay_payment_id ?? e.idempotency_key,
          created_at: e.created_at,
        });
      } else if (e.entry_type === "release_doer" || e.entry_type === "release_supervisor") {
        mapped.push({
          id: e.id,
          type: "payout_executed",
          project_code: code,
          amount: e.amount_paise,
          currency: "INR",
          inr_equivalent: e.amount_paise,
          fx_rate: null,
          actor: e.beneficiary_id ? (nameMap.get(e.beneficiary_id) ?? "QQD") : "QQD",
          provider_ref: e.beneficiary_id ? (payoutRefMap.get(`${e.project_id}:${e.beneficiary_id}`) ?? e.idempotency_key) : e.idempotency_key,
          created_at: e.created_at,
        });
      } else if (e.entry_type === "refund") {
        mapped.push({
          id: e.id,
          type: "refund_executed",
          project_code: code,
          amount: e.amount_paise,
          currency: "INR",
          inr_equivalent: e.amount_paise,
          fx_rate: 1,
          actor: "QQD",
          provider_ref: e.idempotency_key,
          created_at: e.created_at,
        });
      } else if (e.entry_type === "credit") {
        mapped.push({
          id: e.id,
          type: "credits_applied",
          project_code: code,
          amount: e.amount_paise,
          currency: "INR",
          inr_equivalent: e.amount_paise,
          fx_rate: null,
          actor: "Client",
          provider_ref: e.idempotency_key,
          created_at: e.created_at,
        });
      }
    }
    for (const r of reserveRows) {
      const code = projMap.get(r.project_id)?.code ?? `AX-${r.project_id.slice(0, 6).toUpperCase()}`;
      mapped.push({
        id: `res-hold-${r.project_id}`,
        type: "reserve_held",
        project_code: code,
        amount: r.amount_paise,
        currency: "INR",
        inr_equivalent: r.amount_paise,
        fx_rate: null,
        actor: "System",
        provider_ref: null,
        created_at: r.held_at,
      });
      if (r.released_at) {
        mapped.push({
          id: `res-rel-${r.project_id}`,
          type: "reserve_released",
          project_code: code,
          amount: r.amount_paise,
          currency: "INR",
          inr_equivalent: r.amount_paise,
          fx_rate: null,
          actor: "System",
          provider_ref: null,
          created_at: r.released_at,
        });
      }
    }
    mapped.sort((a, b) => new Date(String(b.created_at)).getTime() - new Date(String(a.created_at)).getTime());
    return jsonResponse(mapped.slice(0, 200));
  }

  if (path === "/api/portal/activity") {
    const { data } = await ctx.admin.from("audit_log").select("id, entity_id, action, created_at").order("created_at", { ascending: false }).limit(60);
    return jsonResponse(
      ((data ?? []) as { id: string; entity_id: string | null; action: string; created_at: string }[]).map((a) => ({
        id: a.id,
        project_id: a.entity_id,
        project_code: null,
        kind: "progress",
        text: a.action.replace(/_/g, " "),
        actor_label: "System",
        created_at: a.created_at,
      })),
    );
  }

  if (path === "/api/portal/notifications") {
    const { data } = await ctx.admin
      .from("notifications")
      .select("id, template_type, entity_id, deep_link, read_at, created_at")
      // The column is recipient_id (assign-x 0009); user_id silently matched nothing.
      .eq("recipient_id", ctx.user.id)
      .order("created_at", { ascending: false })
      .limit(50);
    const rows = (data ?? []) as { id: string; template_type: string; entity_id: string | null; deep_link: string | null; read_at: string | null; created_at: string }[];
    const projectIds = Array.from(new Set(rows.map((n) => n.entity_id).filter((v): v is string => Boolean(v))));
    const { data: projs } = projectIds.length
      ? await ctx.admin.from("projects").select("id, code").in("id", projectIds)
      : { data: [] };
    const codes = new Map(((projs ?? []) as { id: string; code: string | null }[]).map((p) => [p.id, p.code ?? "A project"]));
    return jsonResponse(
      rows.map((n) => {
        const code = (n.entity_id && codes.get(n.entity_id)) || "A project";
        const copy = PORTAL_NOTIFICATION_COPY[n.template_type];
        return {
          id: n.id,
          title: copy?.title ?? n.template_type.replace(/^portal_/, "").replace(/_/g, " "),
          body: copy ? copy.body(code) : code,
          href: n.deep_link,
          tone: copy?.tone ?? "info",
          created_at: n.created_at,
          read_at: n.read_at,
        };
      }),
    );
  }

  if (path === "/api/portal/me/preferences") {
    const { data } = await ctx.admin.from("portal_operator_preferences").select("*").eq("operator_id", ctx.user.id).maybeSingle();
    return jsonResponse(
      data ?? {
        notify_in_app: true,
        notify_email: true,
        notify_whatsapp: false,
        notify_push: true,
        quiet_from: null,
        quiet_to: null,
        urgent_breaks_quiet: true,
      },
    );
  }

  const attachmentUrlMatch = path.match(/^\/api\/portal\/attachments\/([^/]+)\/url$/);
  if (attachmentUrlMatch) {
    const attId = decodeURIComponent(attachmentUrlMatch[1]!);
    // Staff files first (migration 0180), then the client's brief uploads (assign-x 0057).
    const { data: staffFile } = await ctx.admin.from("project_files").select("project_id, object_path, filename").eq("id", attId).is("removed_at", null).maybeSingle();
    const { data: briefFile } = staffFile
      ? { data: null }
      : await ctx.admin.from("submission_attachments").select("project_id, object_path, filename").eq("id", attId).maybeSingle();
    const row = (staffFile ?? briefFile) as { project_id: string; object_path: string; filename: string } | null;
    if (!row) return jsonResponse({ message: "Attachment not found." }, 404);
    const outOfScope = await assertProjectScope(ctx, row.project_id);
    if (outOfScope) return jsonResponse({ message: "Attachment not found." }, 404);
    const bucket = staffFile ? "portal-files" : "submission-attachments";
    const { data: signed, error: signErr } = await ctx.admin.storage.from(bucket).createSignedUrl(row.object_path, 120, { download: row.filename });
    if (signErr || !signed?.signedUrl) return jsonResponse({ message: "Could not open the file. Try again." }, 500);
    return jsonResponse({ url: signed.signedUrl });
  }

  if (path === "/api/portal/doers") {
    const view = url.searchParams.get("view");
    if (view === "verification") {
      if (ctx.segment === "support") return jsonResponse({ message: "Verification is handled by QQD and supervisors." }, 403);
      let kq = ctx.admin
        .from("kyc")
        .select("id, doer_id, status, declared_name, pan_legible, pan_name_matches, photo_id_legible, photo_id_name_matches, payout_name_matches, assigned_supervisor_id, rejection_reason, created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (ctx.segment === "supervisor") kq = kq.eq("assigned_supervisor_id", ctx.user.id);
      const { data: kycs } = await kq;
      const kycRows = (kycs ?? []) as {
        id: string;
        doer_id: string;
        status: string;
        declared_name: string | null;
        pan_legible: boolean | null;
        pan_name_matches: boolean | null;
        photo_id_legible: boolean | null;
        photo_id_name_matches: boolean | null;
        payout_name_matches: boolean | null;
        assigned_supervisor_id: string | null;
        rejection_reason: string | null;
        created_at: string;
      }[];
      const doerIds = Array.from(new Set(kycRows.map((k) => k.doer_id)));
      const [{ data: profs }, { data: pms }] = await Promise.all([
        doerIds.length ? ctx.admin.from("profiles").select("id, full_name, categories").in("id", doerIds) : Promise.resolve({ data: [] }),
        doerIds.length ? ctx.admin.from("payout_methods").select("doer_id, method_type").in("doer_id", doerIds) : Promise.resolve({ data: [] }),
      ]);
      const profMap = new Map(((profs ?? []) as { id: string; full_name: string | null; categories: string[] | null }[]).map((p) => [p.id, p]));
      const pmMap = new Map(((pms ?? []) as { doer_id: string; method_type: string }[]).map((pm) => [pm.doer_id, pm.method_type]));
      return jsonResponse(
        kycRows.map((k) => {
          const prof = profMap.get(k.doer_id);
          const allDocsOk = Boolean(k.pan_legible && k.pan_name_matches && k.photo_id_legible && k.photo_id_name_matches && k.payout_name_matches);
          const stage =
            k.status === "approved"
              ? "verified"
              : k.status === "rejected"
                ? "rejected"
                : k.assigned_supervisor_id
                  ? "supervisor_call"
                  : allDocsOk
                    ? "awaiting_supervisor"
                    : "document_check";
          const pm = pmMap.get(k.doer_id);
          return {
            id: k.id,
            doer_id: k.doer_id,
            doer_code: `R-${k.doer_id.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
            full_name: prof?.full_name || "Doer",
            declared_name: k.declared_name || prof?.full_name || "Doer",
            fields: toPortalCategories(prof?.categories),
            submitted_at: k.created_at,
            stage,
            documents: [
              { kind: "pan", label: "PAN card", legible: k.pan_legible ?? null, name_matches: k.pan_name_matches ?? null },
              { kind: "photo_id", label: "Photo ID", legible: k.photo_id_legible ?? null, name_matches: k.photo_id_name_matches ?? null },
            ],
            payout_method: pm === "bank" || pm === "upi" ? pm : null,
            payout_name_matches: k.payout_name_matches ?? null,
            assigned_supervisor_id: k.assigned_supervisor_id ?? null,
            rejection_reason: k.rejection_reason ?? null,
          };
        }),
      );
    }
    return jsonResponse(await loadDoers(ctx));
  }

  const doerProjectsMatch = path.match(/^\/api\/portal\/doers\/([^/]+)\/projects$/);
  if (doerProjectsMatch) {
    const doerId = decodeURIComponent(doerProjectsMatch[1]!);
    const { data: pdRows } = await ctx.admin.from("project_doers").select("project_id").eq("doer_id", doerId);
    const projectIds = Array.from(new Set(((pdRows ?? []) as { project_id: string }[]).map((r) => r.project_id)));
    if (!projectIds.length) return jsonResponse([]);
    let q = ctx.admin.from("projects").select(PROJECT_SELECT).in("id", projectIds).order("created_at", { ascending: false });
    if (ctx.segment === "supervisor") q = q.eq("supervisor_id", ctx.user.id);
    const { data, error } = await q;
    if (error) return jsonResponse({ message: error.message }, 500);
    return jsonResponse(await hydrateProjects(ctx, (data ?? []) as DbProjectRow[]));
  }

  const doerDetailMatch = path.match(/^\/api\/portal\/doers\/([^/]+)$/);
  if (doerDetailMatch) {
    const doerId = decodeURIComponent(doerDetailMatch[1]!);
    const list = await loadDoers(ctx, doerId);
    if (!list.length) return jsonResponse({ message: "Doer not found." }, 404);
    const doer = list[0]!;
    const { data: logs } = await ctx.admin
      .from("doer_conduct_log")
      .select("id, action, reason, actor_id, created_at")
      .eq("doer_id", doerId)
      .order("created_at", { ascending: false });
    const logRows = (logs ?? []) as { id: string; action: string; reason: string; actor_id: string; created_at: string }[];
    const actorIds = Array.from(new Set(logRows.map((l) => l.actor_id)));
    const { data: actors } = actorIds.length
      ? await ctx.admin.from("profiles").select("id, full_name").in("id", actorIds)
      : { data: [] };
    const actorMap = new Map(((actors ?? []) as { id: string; full_name: string | null }[]).map((a) => [a.id, a.full_name || "QQD"]));
    return jsonResponse({
      ...doer,
      conduct_log: logRows.map((l) => ({
        id: l.id,
        action: l.action,
        reason: l.reason,
        actor_label: actorMap.get(l.actor_id) ?? "QQD",
        created_at: l.created_at,
      })),
    });
  }

  // Tickets (migration 0183). Support and QQD see all; a supervisor those on their own projects.
  const ticketDetailMatch = path.match(/^\/api\/portal\/tickets\/([^/]+)$/);
  if (path === "/api/portal/tickets" || ticketDetailMatch) {
    let q = ctx.admin
      .from("tickets")
      .select("id, reference, subject, category, priority, portal_status, source, assignee_id, project_id, opener_id, created_at, first_response_at, resolved_at, resolution")
      .order("created_at", { ascending: false })
      .limit(ticketDetailMatch ? 1 : 200);
    if (ticketDetailMatch) q = q.eq("id", decodeURIComponent(ticketDetailMatch[1]!));
    if (ctx.segment === "supervisor") {
      const { data: own } = await ctx.admin.from("projects").select("id").eq("supervisor_id", ctx.user.id);
      const ids = ((own ?? []) as { id: string }[]).map((x) => x.id);
      if (!ids.length) return ticketDetailMatch ? jsonResponse({ message: "Ticket not found." }, 404) : jsonResponse([]);
      q = q.in("project_id", ids);
    }
    const { data: tRows } = await q;
    const tickets = (tRows ?? []) as Record<string, unknown>[];
    if (ticketDetailMatch && !tickets.length) return jsonResponse({ message: "Ticket not found." }, 404);
    const ticketIds = tickets.map((t) => String(t.id));
    const openerIds = Array.from(new Set(tickets.map((t) => String(t.opener_id))));
    const projectIds = Array.from(new Set(tickets.map((t) => t.project_id).filter(Boolean).map(String)));
    const [{ data: entries }, { data: openers }, { data: projs }, { data: recs }] = await Promise.all([
      ticketIds.length
        ? ctx.admin.from("ticket_messages").select("id, ticket_id, author_id, body, kind, created_at").in("ticket_id", ticketIds).order("created_at")
        : Promise.resolve({ data: [] }),
      ctx.admin.from("profiles").select("id, full_name, role, portal_segment").in("id", openerIds),
      projectIds.length ? ctx.admin.from("projects").select("id, code").in("id", projectIds) : Promise.resolve({ data: [] }),
      ticketIds.length ? ctx.admin.from("refund_requests").select("ticket_id, kind, amount, currency, recommendation, status").in("ticket_id", ticketIds) : Promise.resolve({ data: [] }),
    ]);
    const entryRows = (entries ?? []) as { id: string; ticket_id: string; author_id: string | null; body: string; kind: string; created_at: string }[];
    const authorIds = Array.from(new Set(entryRows.map((e) => e.author_id).filter(Boolean) as string[]));
    const { data: authors } = authorIds.length ? await ctx.admin.from("profiles").select("id, full_name, role, portal_segment").in("id", authorIds) : { data: [] };
    const people = new Map(([...((openers ?? []) as Record<string, unknown>[]), ...((authors ?? []) as Record<string, unknown>[])]).map((p) => [String(p.id), p]));
    const codes = new Map(((projs ?? []) as { id: string; code: string | null }[]).map((p) => [p.id, p.code]));
    const recMap = new Map(((recs ?? []) as Record<string, unknown>[]).filter((x) => x.status !== "failed").map((x) => [String(x.ticket_id), x]));
    const requesterOf = (id: string) => {
      const p = people.get(id) ?? {};
      if (p.portal_segment) return { role: "internal", label: String(p.full_name ?? "Staff") };
      if (p.role === "doer") return { role: "doer", label: `R-${id.replace(/-/g, "").slice(0, 6).toUpperCase()}` };
      return { role: "client", label: String(p.full_name ?? "Client") };
    };
    const shaped = tickets.map((t) => {
      const rec = recMap.get(String(t.id));
      return {
        id: t.id,
        reference: t.reference,
        subject: t.subject,
        category: t.category,
        priority: t.priority,
        status: t.portal_status,
        source: t.source,
        owner_id: t.assignee_id ?? null,
        project_id: t.project_id ?? null,
        project_code: t.project_id ? codes.get(String(t.project_id)) ?? null : null,
        requester: requesterOf(String(t.opener_id)),
        created_at: t.created_at,
        first_response_at: t.first_response_at ?? null,
        resolved_at: t.resolved_at ?? null,
        resolution: t.resolution ?? null,
        refund_recommendation: rec ? { kind: rec.kind, amount: rec.amount, currency: rec.currency ?? "INR", note: rec.recommendation } : null,
        entries: entryRows
          .filter((e) => e.ticket_id === t.id)
          .map((e) => ({
            id: e.id,
            kind: e.kind,
            author_label: e.kind === "reply" ? "Support" : e.author_id ? String(people.get(e.author_id)?.full_name ?? requesterOf(e.author_id).label) : "System",
            body: e.body,
            created_at: e.created_at,
          })),
      };
    });
    return jsonResponse(ticketDetailMatch ? shaped[0] : shaped);
  }

  const trainingDetailMatch = path.match(/^\/api\/portal\/training\/([^/]+)$/);
  if (path === "/api/portal/training" || trainingDetailMatch) {
    const lessonId = trainingDetailMatch ? decodeURIComponent(trainingDetailMatch[1]!) : null;
    let lq = ctx.admin
      .from("lessons")
      .select("id, title, description, body, audience, categories, published, archived, has_assessment, video_url, files, updated_at")
      .order("updated_at", { ascending: false });
    if (lessonId) lq = lq.eq("id", lessonId);
    const { data: lessonRows, error: lErr } = await lq;
    if (lErr) return jsonResponse({ message: lErr.message }, 500);
    const rows = (lessonRows ?? []) as {
      id: string;
      title: string;
      description: string | null;
      body: string;
      audience: string;
      categories: string[] | null;
      published: boolean;
      archived: boolean | null;
      has_assessment: boolean | null;
      video_url: string | null;
      files: string[] | null;
      updated_at: string;
    }[];
    if (lessonId && !rows.length) return jsonResponse({ message: "That module was not found." }, 404);
    const ids = rows.map((r) => r.id);
    const [{ data: qRows }, { data: progRows }, { data: profCounts }] = await Promise.all([
      ids.length
        ? ctx.admin.from("lesson_questions").select("id, lesson_id, prompt, options, correct_index, sort_order").in("lesson_id", ids).order("sort_order").order("id")
        : Promise.resolve({ data: [] }),
      ids.length ? ctx.admin.from("lesson_progress").select("lesson_id, user_id").in("lesson_id", ids) : Promise.resolve({ data: [] }),
      ctx.admin.from("profiles").select("id, role, portal_segment, categories"),
    ]);
    const allProfiles = (profCounts ?? []) as { id: string; role: string; portal_segment: string | null; categories: string[] | null }[];
    const doerTotal = Math.max(1, allProfiles.filter((p) => p.role === "doer").length);
    const supTotal = Math.max(1, allProfiles.filter((p) => p.portal_segment === "supervisor" || p.role === "supervisor").length);
    const profMap = new Map(allProfiles.map((p) => [p.id, p]));
    const qByLesson = new Map<string, { id: string; prompt: string; options: string[]; answer: number }[]>();
    for (const q of (qRows ?? []) as { id: string; lesson_id: string; prompt: string; options: string[]; correct_index: number }[]) {
      const arr = qByLesson.get(q.lesson_id) ?? [];
      arr.push({ id: q.id, prompt: q.prompt, options: q.options, answer: Math.max(0, Number(q.correct_index) - 1) });
      qByLesson.set(q.lesson_id, arr);
    }
    const progByLesson = new Map<string, string[]>();
    for (const p of (progRows ?? []) as { lesson_id: string; user_id: string }[]) {
      const arr = progByLesson.get(p.lesson_id) ?? [];
      arr.push(p.user_id);
      progByLesson.set(p.lesson_id, arr);
    }
    const modules = rows.map((r) => {
      const audience = r.audience === "all" ? "both" : r.audience === "supervisor" ? "supervisor" : "doer";
      const completedUsers = progByLesson.get(r.id) ?? [];
      const denom = audience === "supervisor" ? supTotal : audience === "both" ? doerTotal + supTotal : doerTotal;
      const byCategory: Record<string, number> = {};
      for (const uid of completedUsers) {
        const cats = toPortalCategories(profMap.get(uid)?.categories);
        for (const c of cats) byCategory[c] = (byCategory[c] ?? 0) + 1;
      }
      for (const c of Object.keys(byCategory)) {
        byCategory[c] = Math.min(1, Number((byCategory[c]! / denom).toFixed(2)));
      }
      const questions = qByLesson.get(r.id) ?? [];
      return {
        id: r.id,
        title: r.title,
        description: r.description ?? "",
        body: r.body,
        audience,
        categories: toPortalCategories(r.categories),
        state: r.archived ? "archived" : r.published ? "published" : "draft",
        has_assessment: Boolean(r.has_assessment || questions.length > 0),
        video_url: r.video_url ?? null,
        files: r.files ?? [],
        questions,
        completions: completedUsers.length,
        completion_rate: Math.min(1, Number((completedUsers.length / denom).toFixed(2))),
        completion_by_category: byCategory,
        updated_at: r.updated_at,
      };
    });
    return jsonResponse(lessonId ? modules[0] : modules);
  }

  if (path === "/api/portal/rate-reference") {
    const { data, error } = await ctx.admin
      .from("portal_rate_bands")
      .select("id, category, scope_band, currency, low_paise, typical_paise, high_paise")
      .order("sort_order", { ascending: true });
    if (error) return jsonResponse({ message: error.message }, 500);
    return jsonResponse(
      ((data ?? []) as { id: string; category: string; scope_band: string; currency: string; low_paise: number; typical_paise: number; high_paise: number }[]).map((b) => ({
        id: b.id,
        category: toPortalCategory(b.category),
        scope_band: b.scope_band,
        currency: b.currency || "INR",
        low: b.low_paise,
        typical: b.typical_paise,
        high: b.high_paise,
      })),
    );
  }

  if (path === "/api/portal/supervisor-applications") {
    if (ctx.segment !== "qqd") return jsonResponse({ message: "Only QQD reviews supervisor applications." }, 403);
    const { data: apps, error } = await ctx.admin
      .from("supervisor_applications")
      .select("id, applicant_id, categories, bio, years_experience, id_checked, interview_done, status, reviewed_by, decision_reason, created_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return jsonResponse({ message: error.message }, 500);
    const appRows = (apps ?? []) as {
      id: string;
      applicant_id: string;
      categories: string[] | null;
      bio: string | null;
      years_experience: number | null;
      id_checked: boolean | null;
      interview_done: boolean | null;
      status: string;
      reviewed_by: string | null;
      decision_reason: string | null;
      created_at: string;
    }[];
    const profileIds = Array.from(
      new Set([...appRows.map((a) => a.applicant_id), ...appRows.map((a) => a.reviewed_by).filter((x): x is string => Boolean(x))]),
    );
    const { data: profs } = profileIds.length
      ? await ctx.admin.from("profiles").select("id, full_name").in("id", profileIds)
      : { data: [] };
    const nameMap = new Map(((profs ?? []) as { id: string; full_name: string | null }[]).map((p) => [p.id, p.full_name || "Applicant"]));
    const emails = await Promise.all(
      appRows.map(async (a) => {
        const res = await ctx.admin.auth.admin.getUserById(a.applicant_id).catch(() => null);
        return [a.applicant_id, res?.data?.user?.email ?? ""] as const;
      }),
    );
    const emailMap = new Map(emails);
    return jsonResponse(
      appRows.map((a) => ({
        id: a.id,
        full_name: nameMap.get(a.applicant_id) ?? "Applicant",
        email: emailMap.get(a.applicant_id) ?? "",
        categories: toPortalCategories(a.categories),
        years_experience: a.years_experience ?? 0,
        background: a.bio ?? "",
        id_checked: Boolean(a.id_checked),
        interview_done: Boolean(a.interview_done),
        submitted_at: a.created_at,
        status: a.status,
        decided_by: a.reviewed_by ? (nameMap.get(a.reviewed_by) ?? "QQD") : null,
        reason: a.decision_reason ?? null,
      })),
    );
  }

  return null;
}
