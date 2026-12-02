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

async function hydrateProjects(ctx: StaffContext, rows: DbProjectRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const clientIds = Array.from(new Set(rows.map((r) => r.user_id)));

  const [{ data: clients }, { data: doerRows }, { data: ratingRows }, { data: flagRows }] = await Promise.all([
    ctx.admin.from("profiles").select("id, full_name, country").in("id", clientIds),
    ctx.admin.from("project_doers").select("*").in("project_id", ids),
    ctx.admin.from("doer_ratings").select("*").in("project_id", ids),
    // Client flags (migration 0174).
    ctx.admin.from("project_flags").select("id, project_id, reason, detail, created_at, resolved_at").in("project_id", ids).order("created_at"),
  ]);
  // Files: the client's brief uploads (assign-x 0057) and what staff uploaded (migration 0180).
  const [{ data: briefRows }, { data: fileRows }] = await Promise.all([
    ctx.admin.from("submission_attachments").select("id, project_id, filename, mime_type, size_bytes, created_at").in("project_id", ids),
    ctx.admin
      .from("project_files")
      .select("id, project_id, kind, filename, mime_type, size_bytes, scan_status, client_visible, note, created_at")
      .in("project_id", ids)
      .is("removed_at", null)
      .order("created_at"),
  ]);

  const clientMap = new Map(
    ((clients ?? []) as { id: string; full_name: string | null; country: string | null }[]).map((c) => [c.id, c]),
  );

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
        projects_count: 1,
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
      margin_inr: quoteInr !== null && expectedCost !== null ? quoteInr - expectedCost : null,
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
      held_count: 0,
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

    let q = ctx.admin.from("projects").select(PROJECT_SELECT).order("created_at", { ascending: false }).limit(200);
    if (ctx.segment === "supervisor") q = q.eq("supervisor_id", ctx.user.id);
    const { data, error } = await q;
    if (error) return jsonResponse({ message: error.message }, 500);
    return jsonResponse(await hydrateProjects(ctx, (data ?? []) as DbProjectRow[]));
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

    return jsonResponse(
      rows.map((m) => {
        const who = sender(m);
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
          attachments: [],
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
    const { data: msgs } = clientThread
      ? await ctx.admin.from("messages").select("author_id, body, created_at").eq("thread_id", (clientThread as { id: string }).id).order("created_at", { ascending: true })
      : { data: [] };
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
      deliverables: [],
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
    return jsonResponse(
      ((data ?? []) as { login: string; active_project_doer_id: string | null; allocated_at: string | null }[]).map((w) => ({
        login: w.login,
        in_use: w.active_project_doer_id ? { project_id: "", project_code: "", doer_code: w.active_project_doer_id, since: w.allocated_at } : null,
      })),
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
    const { data } = await ctx.admin.from("ledger_entries").select("*").order("created_at", { ascending: false }).limit(200);
    return jsonResponse(data ?? []);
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
      const { data: kycs } = await ctx.admin.from("kyc").select("id, doer_id, status, created_at").order("created_at", { ascending: false });
      return jsonResponse(kycs ?? []);
    }
    const { data } = await ctx.admin
      .from("profiles")
      .select("id, full_name, available, warning_count, suspended_until, review_flagged, created_at")
      .eq("role", "doer")
      .limit(200);
    return jsonResponse(
      ((data ?? []) as Record<string, unknown>[]).map((d) => ({
        id: d.id,
        // Same formula as the doer_code() SQL helper (migration 0177).
        doer_code: `R-${String(d.id).replace(/-/g, "").slice(0, 6).toUpperCase()}`,
        full_name: d.full_name || "Doer",
        fields: [],
        sub_categories: [],
        experience_tier: "intermediate",
        level: 1,
        average_rating: null,
        projects_completed: 0,
        active_project_count: 0,
        availability: d.available ? "available" : "away",
        verification_status: "verified",
        worked_with_me: false,
        on_time_rate: null,
        last_active_at: d.created_at,
        joined_at: d.created_at,
        status: d.suspended_until ? "suspended" : "active",
        warning_count: d.warning_count ?? 0,
        review_flagged: Boolean(d.review_flagged),
      })),
    );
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

  if (path === "/api/portal/training" || path === "/api/portal/rate-reference" || path === "/api/portal/supervisor-applications") {
    return jsonResponse([]);
  }

  return null;
}
