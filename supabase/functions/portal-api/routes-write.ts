import { assertProjectScope, assertSegment, checkIdempotency, projectIdForMessage, saveIdempotency, type StaffContext } from "../_shared/admin.ts";
import { toDbCategory } from "../_shared/categories.ts";
import { checkUpload } from "../_shared/files.ts";
import { createPayout, razorpayxConfigured, refundPayment } from "../_shared/razorpayx.ts";
import { cleanQc, qcComplete } from "../_shared/qc.ts";
import { jsonResponse } from "../_shared/cors.ts";

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("multipart/form-data")) {
    const form = await req.formData();
    const out: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) out[k] = v;
    return out;
  }
  return ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
}

/**
 * Map a portal RPC error to an HTTP answer. The RPCs raise plain messages meant for staff
 * with an SQLSTATE that says what kind of problem it is; anything else stays generic so
 * database internals never reach the browser.
 */
function rpcError(error: { code?: string; message: string }, fallback = "That didn't save. Try again."): Response {
  switch (error.code) {
    case "P0002":
    case "22P02": // not a valid uuid
      return jsonResponse({ message: "Not found." }, 404);
    case "22023":
      return jsonResponse({ message: error.message }, 422);
    case "55000":
      return jsonResponse({ message: error.message }, 409);
    case "42501":
      return jsonResponse({ message: "Not allowed." }, 403);
  }
  if (error.message.includes("quote cap reached")) {
    return jsonResponse({ message: "This project already has 3 quotes, which is the limit." }, 409);
  }
  return jsonResponse({ message: fallback }, 500);
}

export async function handleWriteRoute(ctx: StaffContext, method: string, path: string, req: Request): Promise<Response | null> {
  const idemKey = req.headers.get("idempotency-key");
  const body = await readBody(req);

  const quoteMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/(quote|paid-revision-quote)$/);
  if (method === "POST" && quoteMatch) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const projectId = decodeURIComponent(quoteMatch[1]!);
    const isPaidRevision = quoteMatch[2] === "paid-revision-quote";

    const cached = await checkIdempotency(ctx.admin, idemKey, path);
    if (cached) return cached;

    const amount = Number(body.amount);
    const duration = Number(body.delivery_duration_hours);
    const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase().slice(0, 3) : "INR";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(duration) || duration <= 0) {
      return jsonResponse({ message: "Enter a valid quote amount and delivery duration." }, 400);
    }
    // INR only for now (PM decision, 2026-12-01). The database checks this too.
    if (currency !== "INR") return jsonResponse({ message: "Quotes are in INR for now." }, 422);

    // One transaction in the database: status check, the 33/33/34 split, quotes row, project
    // fields, the client's system message and the audit entry (migration 0173).
    const { data, error } = await ctx.admin.rpc("portal_send_quote", {
      p_project: projectId,
      p_actor: ctx.user.id,
      p_currency: currency,
      p_charge_minor: amount,
      p_duration_hours: duration,
      p_note: note,
      p_paid_revision: isPaidRevision,
    });
    if (error) return rpcError(error, "The quote could not be saved. Try again.");
    await saveIdempotency(ctx.admin, idemKey, path, ctx.user.id, 200, data);
    return jsonResponse(data);
  }

  const reopenMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/reopen-quote$/);
  if (method === "POST" && reopenMatch) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const projectId = decodeURIComponent(reopenMatch[1]!);
    const { data, error } = await ctx.admin.rpc("portal_reopen_quote", { p_project: projectId, p_actor: ctx.user.id });
    if (error) return rpcError(error, "The quote could not be reopened. Try again.");
    return jsonResponse(data);
  }

  const assignSupMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/(assign-supervisor|reassign-supervisor)$/);
  if (method === "POST" && assignSupMatch) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const projectId = decodeURIComponent(assignSupMatch[1]!);
    const supervisorId = typeof body.supervisor_id === "string" ? body.supervisor_id : "";
    if (!supervisorId) return jsonResponse({ message: "Select a supervisor." }, 400);
    const reassign = assignSupMatch[2] === "reassign-supervisor";
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : null;

    // Status, supervisor and capacity checks, alerts and audit happen in one transaction
    // (migration 0175).
    const { data, error } = await ctx.admin.rpc("portal_assign_supervisor", {
      p_project: projectId,
      p_actor: ctx.user.id,
      p_supervisor: supervisorId,
      p_reassign: reassign,
      p_reason: reason,
    });
    if (error) return rpcError(error, "The supervisor could not be assigned. Try again.");
    return jsonResponse(data);
  }

  const offerMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/offer-doer$/);
  if (method === "POST" && offerMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(offerMatch[1]!);
    const doerId = typeof body.doer_id === "string" ? body.doer_id : "";
    // The portal sends its short slug; the database stores the backend code.
    const discipline = toDbCategory(body.discipline);
    const payout = Number(body.payout_amount_inr);
    if (!doerId || !discipline || !Number.isSafeInteger(payout) || payout <= 0) {
      return jsonResponse({ message: "Pick a doer, the part of the work and a payout." }, 400);
    }
    // Ownership, project status, verified doer, the live project cap, one open offer per part,
    // the 33% doer share and the expiry from portal_config are all checked in one transaction
    // (migration 0177). The doer gets a "new work" alert in Dolancer.
    const { data, error } = await ctx.admin.rpc("portal_offer_doer", {
      p_project: projectId,
      p_actor: ctx.user.id,
      p_doer: doerId,
      p_discipline: discipline,
      p_payout_paise: payout,
      p_scope_note: typeof body.scope_note === "string" ? body.scope_note : null,
      p_module: typeof body.required_module_id === "string" ? body.required_module_id : null,
    });
    if (error) return rpcError(error, "The offer could not be sent. Try again.");
    return jsonResponse(data);
  }

  const workingLinkMatch = path.match(/^\/api\/portal\/assignments\/([^/]+)\/working-link$/);
  if (method === "POST" && workingLinkMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const pdId = decodeURIComponent(workingLinkMatch[1]!);
    const url = typeof body.working_link === "string" ? body.working_link.trim() : "";
    if (!url) return jsonResponse({ message: "Enter the workspace link." }, 400);
    // Approved workspace hosts only (portal_config.workspace_hosts), ownership, the doer has
    // accepted, then the client is told an expert is on the project and the doer gets the
    // link and their workspace login in the doer chat (migration 0178). The link is never
    // fetched server side.
    const { data, error } = await ctx.admin.rpc("portal_set_working_link", { p_part: pdId, p_actor: ctx.user.id, p_url: url });
    if (error) return rpcError(error, "The link could not be saved. Try again.");
    return jsonResponse(data);
  }

  const offerWithdrawMatch = path.match(/^\/api\/portal\/offers\/([^/]+)\/withdraw$/);
  if (method === "POST" && offerWithdrawMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const pdId = decodeURIComponent(offerWithdrawMatch[1]!);
    const { data: pd } = await ctx.admin.from("project_doers").select("id, project_id, status").eq("id", pdId).maybeSingle();
    if (!pd) return jsonResponse({ message: "Offer not found." }, 404);
    const projectId = (pd as { project_id: string }).project_id;
    const { data: owns } = await ctx.admin.from("projects").select("id").eq("id", projectId).eq("supervisor_id", ctx.user.id).maybeSingle();
    if (!owns) return jsonResponse({ message: "Offer not found." }, 404);
    await ctx.admin.from("project_doers").update({ status: "removed" }).eq("id", pdId).eq("status", "offered");
    return jsonResponse({ ok: true });
  }

  const replaceDoerMatch = path.match(/^\/api\/portal\/assignments\/([^/]+)\/replace$/);
  if (method === "POST" && replaceDoerMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const pdId = decodeURIComponent(replaceDoerMatch[1]!);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 10) return jsonResponse({ message: "Provide an internal replacement reason." }, 400);
    const { data: pd } = await ctx.admin.from("project_doers").select("id, project_id").eq("id", pdId).maybeSingle();
    if (!pd) return jsonResponse({ message: "Assignment not found." }, 404);
    const projectId = (pd as { project_id: string }).project_id;
    const { data: owns } = await ctx.admin.from("projects").select("id").eq("id", projectId).eq("supervisor_id", ctx.user.id).maybeSingle();
    if (!owns) return jsonResponse({ message: "Assignment not found." }, 404);
    await ctx.admin.from("project_doers").update({ status: "removed", decline_reason: reason, working_link: null }).eq("id", pdId);
    await ctx.admin.from("projects").update({ doer_id: null, working_doc_url: null, failed_offer_count: 0, in_open_pool: false, updated_at: new Date().toISOString() }).eq("id", projectId);
    return jsonResponse({ ok: true });
  }

  const poolSelfMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/(open-pool|self-assign)$/);
  if (method === "POST" && poolSelfMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(poolSelfMatch[1]!);
    const mode = poolSelfMatch[2]!;
    if (mode === "open-pool") {
      // Threshold from portal_config, doer share left, status and ownership (migration 0177).
      const { data, error } = await ctx.admin.rpc("portal_open_pool", { p_project: projectId, p_actor: ctx.user.id });
      if (error) return rpcError(error, "The pool could not be opened. Try again.");
      return jsonResponse(data);
    }
    const { data: proj } = await ctx.admin.from("projects").select("id, supervisor_id, failed_offer_count").eq("id", projectId).eq("supervisor_id", ctx.user.id).maybeSingle();
    if (!proj) return jsonResponse({ message: "That project no longer exists." }, 404);
    const { data: cfg } = await ctx.admin.from("portal_config").select("open_pool_after_failed_offers").eq("id", 1).maybeSingle();
    const needed = (cfg as { open_pool_after_failed_offers?: number } | null)?.open_pool_after_failed_offers ?? 2;
    if (((proj as { failed_offer_count?: number }).failed_offer_count ?? 0) < needed) {
      return jsonResponse({ message: `You can do it yourself after ${needed} direct offers are declined or expire.` }, 409);
    }
    await ctx.admin.from("projects").update({ self_assigned: true, in_open_pool: false, updated_at: new Date().toISOString() }).eq("id", projectId);
    return jsonResponse({ ok: true });
  }

  const sendMsgMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/messages$/);
  if (method === "POST" && sendMsgMatch) {
    const projectId = decodeURIComponent(sendMsgMatch[1]!);
    const channel = body.channel === "internal" ? "supervisor_doer" : "user_supervisor";
    // Everyone on staff reads any chat in scope; posting follows PRD 13.1 (same rules as the demo):
    //   supervisor  both chats on their own projects
    //   QQD         the client chat as Coordinator until a supervisor takes over; never the doer chat
    //   Support     the client chat only (escalations); never the doer chat
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    if (channel === "supervisor_doer" && ctx.segment !== "supervisor") {
      return jsonResponse({ message: "Only the supervisor posts in the doer chat." }, 403);
    }
    const { data: live } = await ctx.admin.from("projects").select("status, supervisor_id").eq("id", projectId).maybeSingle();
    const liveRow = live as { status: string; supervisor_id: string | null } | null;
    if (["approved", "cancelled"].includes(String(liveRow?.status))) {
      return jsonResponse({ message: "This thread is read-only now." }, 409);
    }
    if (ctx.segment === "qqd" && liveRow?.supervisor_id) {
      return jsonResponse({ message: "The supervisor is the coordinator now. Message them instead." }, 409);
    }
    const text = typeof body.body === "string" ? body.body.trim() : "";
    if (!text) return jsonResponse({ message: "Write a message first." }, 400);
    if (text.length > 4000) return jsonResponse({ message: "Messages are limited to 4000 characters." }, 400);
    const { data: thread } = await ctx.admin.from("threads").select("id").eq("project_id", projectId).eq("kind", channel).maybeSingle();
    if (!thread) return jsonResponse({ message: "Thread not found." }, 404);
    const { data: msg, error } = await ctx.admin.rpc("submit_screened_message", {
      p_thread: (thread as { id: string }).id,
      p_author: ctx.user.id,
      p_body: text,
      p_state: "delivered",
      p_held_reason: null,
      p_screen_note: null,
    });
    if (error) return jsonResponse({ message: "Could not send the message. Try again." }, 500);
    return jsonResponse(msg, 201);
  }

  const doerBriefMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/doer-brief$/);
  if (method === "PATCH" && doerBriefMatch) {
    const denied = assertSegment(ctx, "supervisor", "qqd");
    if (denied) return denied;
    const projectId = decodeURIComponent(doerBriefMatch[1]!);
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    const brief = typeof body.doer_brief === "string" ? body.doer_brief.trim().slice(0, 8000) : null;
    const { error } = await ctx.admin.from("projects").update({ doer_brief: brief, updated_at: new Date().toISOString() }).eq("id", projectId);
    if (error) return jsonResponse({ message: error.message }, 500);
    return jsonResponse({ ok: true });
  }

  // Files the supervisor uploads (migration 0180). Bytes are verified before anything is stored.
  const fileUploadMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/(attachments|snapshot)$/);
  if (method === "POST" && fileUploadMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(fileUploadMatch[1]!);
    const isSnapshot = fileUploadMatch[2] === "snapshot";
    const { data: proj } = await ctx.admin.from("projects").select("id, status, supervisor_id").eq("id", projectId).maybeSingle();
    const p = proj as { id: string; status: string; supervisor_id: string | null } | null;
    if (!p || p.supervisor_id !== ctx.user.id) return jsonResponse({ message: "Not found." }, 404);

    const kind = isSnapshot ? "snapshot" : body.kind === "quality_report" ? "quality_report" : body.kind === "deliverable" ? "deliverable" : null;
    if (!kind) return jsonResponse({ message: "Choose deliverable or quality report." }, 400);
    if (isSnapshot && !["in_progress", "in_review"].includes(p.status)) {
      return jsonResponse({ message: "Snapshots are posted while work is under way." }, 409);
    }
    if (!isSnapshot && p.status !== "in_review") {
      return jsonResponse({ message: "Deliverables are uploaded during final checks." }, 409);
    }
    const note = isSnapshot && typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;

    const file = await checkUpload(body.file, { imagesOnly: isSnapshot });
    if (!file.ok) return jsonResponse({ message: file.message }, file.status);

    const objectPath = `${projectId}/${crypto.randomUUID()}${file.extension}`;
    const { error: upErr } = await ctx.admin.storage.from("portal-files").upload(objectPath, file.bytes, {
      contentType: file.mimeType,
      upsert: false,
    });
    if (upErr) return jsonResponse({ message: "The file could not be stored. Try again." }, 500);

    let messageId: string | null = null;
    if (isSnapshot) {
      // The client sees snapshots in their chat (PRD: supervisor posts image snapshots).
      const { data: thread } = await ctx.admin.from("threads").select("id").eq("project_id", projectId).eq("kind", "user_supervisor").maybeSingle();
      if (thread) {
        const { data: msg } = await ctx.admin.rpc("submit_screened_message", {
          p_thread: (thread as { id: string }).id,
          p_author: ctx.user.id,
          p_body: note ? `Progress snapshot: ${note}` : "Progress snapshot",
          p_state: "delivered",
          p_held_reason: null,
          p_screen_note: null,
        });
        messageId = (msg as { id?: string } | null)?.id ?? null;
      }
    }

    const { data: row, error: insErr } = await ctx.admin
      .from("project_files")
      .insert({
        project_id: projectId,
        kind,
        object_path: objectPath,
        filename: file.filename,
        mime_type: file.mimeType,
        size_bytes: file.bytes.byteLength,
        uploaded_by: ctx.user.id,
        scan_status: "clean",
        client_visible: isSnapshot,
        note,
        message_id: messageId,
      })
      .select("id, kind, filename, mime_type, size_bytes, scan_status, client_visible, note, created_at")
      .single();
    if (insErr || !row) {
      await ctx.admin.storage.from("portal-files").remove([objectPath]);
      return jsonResponse({ message: "The file could not be saved. Try again." }, 500);
    }
    return jsonResponse({ ...(row as Record<string, unknown>), uploaded_by_role: "coordinator", download_url: null }, 201);
  }

  const fileRemoveMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/attachments\/([^/]+)\/remove$/);
  if (method === "POST" && fileRemoveMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(fileRemoveMatch[1]!);
    const fileId = decodeURIComponent(fileRemoveMatch[2]!);
    const { data: proj } = await ctx.admin.from("projects").select("status, supervisor_id").eq("id", projectId).maybeSingle();
    const p = proj as { status: string; supervisor_id: string | null } | null;
    if (!p || p.supervisor_id !== ctx.user.id) return jsonResponse({ message: "Not found." }, 404);
    if (p.status !== "in_review") return jsonResponse({ message: "Delivered files are locked." }, 409);
    const { data: changed } = await ctx.admin
      .from("project_files")
      .update({ removed_at: new Date().toISOString() })
      .eq("id", fileId)
      .eq("project_id", projectId)
      .in("kind", ["deliverable", "quality_report"])
      .is("removed_at", null)
      .select("id");
    if (!changed?.length) return jsonResponse({ message: "Only deliverables you uploaded can be removed." }, 409);
    return jsonResponse({ ok: true });
  }

  const qcMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/qc$/);
  if (method === "PATCH" && qcMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(qcMatch[1]!);
    const { data: proj } = await ctx.admin.from("projects").select("status, category, supervisor_id").eq("id", projectId).maybeSingle();
    const p = proj as { status: string; category: string; supervisor_id: string | null } | null;
    if (!p || p.supervisor_id !== ctx.user.id) return jsonResponse({ message: "Not found." }, 404);
    if (p.status !== "in_review") return jsonResponse({ message: "Quality checks are recorded during final checks." }, 409);
    // The server decides completeness from its own checklist (functions/_shared/qc.ts).
    const qc = cleanQc(p.category, body);
    const record = { ...qc, completed_at: qcComplete(p.category, qc) ? new Date().toISOString() : null };
    const { error } = await ctx.admin.from("projects").update({ qc_data: record, updated_at: new Date().toISOString() }).eq("id", projectId);
    if (error) return jsonResponse({ message: "The checklist could not be saved. Try again." }, 500);
    return jsonResponse(record);
  }

  const deliverMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/(deliver|send-back|progress|release-payout|submit-own-work)$/);
  if (method === "POST" && deliverMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const projectId = decodeURIComponent(deliverMatch[1]!);
    const op = deliverMatch[2]!;

    if (op === "deliver") {
      const { data, error } = await ctx.admin.rpc("portal_deliver", {
        p_project: projectId,
        p_actor: ctx.user.id,
        p_note: typeof body.note === "string" ? body.note : null,
      });
      if (error) return rpcError(error, "The work could not be delivered. Try again.");
      return jsonResponse(data);
    }
    if (op === "send-back") {
      const { data, error } = await ctx.admin.rpc("portal_send_back", {
        p_project: projectId,
        p_actor: ctx.user.id,
        p_reason: typeof body.reason === "string" ? body.reason : "",
      });
      if (error) return rpcError(error, "The work could not be sent back. Try again.");
      return jsonResponse(data);
    }
    if (op === "submit-own-work") {
      const { data, error } = await ctx.admin.rpc("portal_submit_own_work", { p_project: projectId, p_actor: ctx.user.id });
      if (error) return rpcError(error, "That could not be sent to final checks. Try again.");
      return jsonResponse(data);
    }

    const now = new Date().toISOString();
    if (op === "progress") {
      const percent = Number(body.progress_percent);
      const label = typeof body.progress_label === "string" ? body.progress_label.trim() : "";
      if (!Number.isInteger(percent) || percent < 0 || percent > 100) return jsonResponse({ message: "Progress is a whole number from 0 to 100." }, 400);
      if (!label || label.length > 80) return jsonResponse({ message: "Add a short stage label (up to 80 characters)." }, 400);
      const { data: changed } = await ctx.admin
        .from("projects")
        .update({ progress_pct: percent, progress_label: label, progress_updated_at: now, updated_at: now })
        .eq("id", projectId)
        .eq("supervisor_id", ctx.user.id)
        .in("status", ["paid", "in_progress", "in_review"])
        .select("id");
      if (!changed?.length) return jsonResponse({ message: "Progress can only change while work is under way." }, 409);
      return jsonResponse({ ok: true });
    }

    // release-payout: BR-007 silent release, only 14 days after delivery with no client answer.
    const cutoff = new Date(Date.now() - 14 * 86_400_000).toISOString();
    const { data: released } = await ctx.admin
      .from("projects")
      .update({ payout_released_at: now, updated_at: now })
      .eq("id", projectId)
      .eq("supervisor_id", ctx.user.id)
      .eq("status", "delivered")
      .lte("delivered_at", cutoff)
      .is("payout_released_at", null)
      .select("id");
    if (!released?.length) return jsonResponse({ message: "Silent release opens 14 days after delivery, once." }, 409);
    return jsonResponse({ ok: true });
  }

  const moderateMatch = path.match(/^\/api\/portal\/messages\/([^/]+)\/moderate$/);
  if (method === "POST" && moderateMatch) {
    const msgId = decodeURIComponent(moderateMatch[1]!);
    const decision = body.decision === "approve" ? "approved" : body.decision === "remove" ? "removed" : null;
    if (!decision) return jsonResponse({ message: "Invalid moderation decision." }, 400);
    // FR-SV-009: supervisors moderate their own projects; QQD and Support any.
    const projectId = await projectIdForMessage(ctx, msgId);
    if (!projectId) return jsonResponse({ message: "Not found." }, 404);
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    const { data: changed, error } = await ctx.admin
      .from("messages")
      .update({ state: decision, moderated_by: ctx.user.id, moderated_at: new Date().toISOString() })
      .eq("id", msgId)
      .eq("state", "held")
      .select("id");
    if (error) return jsonResponse({ message: error.message }, 500);
    if (!changed?.length) return jsonResponse({ message: "This message was already decided." }, 409);
    return jsonResponse({ ok: true });
  }

  if (method === "POST" && path === "/api/portal/messages/moderate-bulk") {
    const ids = Array.isArray(body.message_ids) ? body.message_ids.filter((x): x is string => typeof x === "string") : [];
    const decision = body.decision === "approve" ? "approved" : body.decision === "remove" ? "removed" : null;
    if (!ids.length || !decision) return jsonResponse({ message: "Select messages and a valid decision." }, 400);
    if (ids.length > 100) return jsonResponse({ message: "Decide at most 100 messages at once." }, 400);
    // Only messages on projects in the caller's scope are touched.
    const allowed: string[] = [];
    for (const id of ids) {
      const projectId = await projectIdForMessage(ctx, id);
      if (projectId && !(await assertProjectScope(ctx, projectId))) allowed.push(id);
    }
    if (!allowed.length) return jsonResponse({ count: 0, decision: body.decision });
    const { data: changed } = await ctx.admin
      .from("messages")
      .update({ state: decision, moderated_by: ctx.user.id, moderated_at: new Date().toISOString() })
      .in("id", allowed)
      .eq("state", "held")
      .select("id");
    // Report what actually changed, not what was asked for.
    return jsonResponse({ count: changed?.length ?? 0, decision: body.decision });
  }

  // Payouts (migration 0181). QQD only. The database prepares the payout (release legs, PAN,
  // payout method, cumulative-year TDS, the payout record); this route then asks RazorpayX to
  // send it and records the answer. A failed transfer stays in the queue to retry with the same
  // amounts.
  const payoutExecMatch = path.match(/^\/api\/portal\/payouts\/([^/]+)\/execute$/);
  const paySupervisorMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/pay-supervisor$/);
  if (method === "POST" && (payoutExecMatch || paySupervisorMatch)) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    if (!razorpayxConfigured()) return jsonResponse({ message: "Payouts are not set up yet." }, 503);
    const cached = await checkIdempotency(ctx.admin, idemKey, path);
    if (cached) return cached;

    let projectId: string;
    let beneficiaryId: string;
    let role: "doer" | "supervisor";
    if (payoutExecMatch) {
      const partId = decodeURIComponent(payoutExecMatch[1]!);
      const { data: part } = await ctx.admin.from("project_doers").select("project_id, doer_id").eq("id", partId).maybeSingle();
      const row = part as { project_id: string; doer_id: string } | null;
      if (!row) return jsonResponse({ message: "Payout line not found." }, 404);
      projectId = row.project_id;
      beneficiaryId = row.doer_id;
      role = "doer";
    } else {
      projectId = decodeURIComponent(paySupervisorMatch![1]!);
      const { data: proj } = await ctx.admin.from("projects").select("supervisor_id").eq("id", projectId).maybeSingle();
      const sup = (proj as { supervisor_id: string | null } | null)?.supervisor_id;
      if (!sup) return jsonResponse({ message: "This project has no supervisor to pay." }, 404);
      beneficiaryId = sup;
      role = "supervisor";
    }

    const { data: prepared, error: prepErr } = await ctx.admin.rpc("portal_prepare_payout", {
      p_project: projectId,
      p_beneficiary: beneficiaryId,
      p_role: role,
      p_actor: ctx.user.id,
    });
    if (prepErr) return rpcError(prepErr, "The payout could not be prepared. Try again.");
    const p = prepared as {
      payout_row_id: string; fund_account_id: string; mode: "UPI" | "IMPS"; gross_paise: number;
      fy_paid_before_paise: number; tds_paise: number; net_paise: number; idempotency_key: string; reference_id: string;
    };

    const sent = await createPayout({
      fundAccountId: p.fund_account_id,
      amountPaise: p.net_paise,
      mode: p.mode,
      referenceId: p.reference_id,
      idempotencyKey: p.idempotency_key,
    });
    const { data: recorded, error: recErr } = await ctx.admin.rpc("portal_record_payout", {
      p_row: p.payout_row_id,
      p_actor: ctx.user.id,
      p_razorpay_id: sent.ok ? sent.id : null,
      p_status: sent.ok ? sent.status : "failed",
      p_error: sent.ok ? null : sent.error,
    });
    if (recErr) {
      // Money may have moved without a record: stop and reconcile rather than retry blind.
      console.error("[portal-api] payout sent but not recorded for project", projectId);
      return jsonResponse({ message: "The transfer may have gone out but wasn't recorded. Check RazorpayX before retrying." }, 500);
    }
    const r = recorded as { status: string; failure_reason: string | null };
    const result = {
      ok: sent.ok,
      role,
      gross_inr: p.gross_paise,
      fy_paid_before_inr: p.fy_paid_before_paise,
      tds_inr: p.tds_paise,
      net_inr: p.net_paise,
      status: r.status,
      failure_reason: r.failure_reason,
      provider_ref: sent.ok ? sent.id : null,
    };
    if (!sent.ok) return jsonResponse({ ...result, message: `The transfer failed: ${r.failure_reason ?? "unknown reason"}. It is in the retry queue.` }, 502);
    await saveIdempotency(ctx.admin, idemKey, path, ctx.user.id, 200, result);
    return jsonResponse(result);
  }

  // Refunds (migration 0183): the supervisor decides doer fault, QQD executes through Razorpay.
  const refundLiabilityMatch = path.match(/^\/api\/portal\/refunds\/([^/]+)\/(liability|execute)$/);
  if (method === "POST" && refundLiabilityMatch) {
    const refundId = decodeURIComponent(refundLiabilityMatch[1]!);
    const action = refundLiabilityMatch[2]!;
    if (action === "liability") {
      const denied = assertSegment(ctx, "supervisor");
      if (denied) return denied;
      const partial = body.partial_payout_inr === null || body.partial_payout_inr === undefined ? null : Number(body.partial_payout_inr);
      if (partial !== null && !Number.isSafeInteger(partial)) return jsonResponse({ message: "Enter the partial payout in paise." }, 400);
      const { data, error } = await ctx.admin.rpc("portal_decide_liability", {
        p_refund: refundId,
        p_actor: ctx.user.id,
        p_decision: typeof body.liability_decision === "string" ? body.liability_decision : "",
        p_reason: typeof body.reason === "string" ? body.reason : "",
        p_partial_inr: partial,
      });
      if (error) return rpcError(error, "The decision could not be saved. Try again.");
      return jsonResponse(data);
    }
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const cached = await checkIdempotency(ctx.admin, idemKey, path);
    if (cached) return cached;
    const { data: prepared, error: prepErr } = await ctx.admin.rpc("portal_prepare_refund", { p_refund: refundId, p_actor: ctx.user.id });
    if (prepErr) return rpcError(prepErr, "The refund could not be prepared. Try again.");
    const p = prepared as { refund_id: string; payment_id: string; amount_paise: number };
    const sent = await refundPayment(p.payment_id, p.amount_paise, p.refund_id.replace(/-/g, "").slice(0, 32));
    if (!sent.ok && sent.uncertain) {
      // No answer: the refund may have gone through. It stays locked as "being sent" so nobody
      // refunds twice; QQD checks Razorpay before anything else happens.
      return jsonResponse({ message: "Razorpay didn't answer, so the refund may have gone through. Check the payment in Razorpay before trying again." }, 504);
    }
    const { data: recorded, error: recErr } = await ctx.admin.rpc("portal_record_refund", {
      p_refund: refundId,
      p_actor: ctx.user.id,
      p_razorpay_id: sent.ok ? sent.id : null,
      p_ok: sent.ok,
      p_error: sent.ok ? null : sent.error,
    });
    if (recErr) {
      console.error("[portal-api] refund sent but not recorded", refundId);
      return jsonResponse({ message: "The refund may have gone out but wasn't recorded. Check Razorpay before trying again." }, 500);
    }
    if (!sent.ok) return jsonResponse({ ...(recorded as Record<string, unknown>), message: `Razorpay refused the refund: ${sent.error}` }, 502);
    await saveIdempotency(ctx.admin, idemKey, path, ctx.user.id, 200, recorded);
    return jsonResponse(recorded);
  }

  const stuckRefundMatch = path.match(/^\/api\/portal\/refunds\/([^/]+)\/resolve-stuck$/);
  if (method === "POST" && stuckRefundMatch) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const { data, error } = await ctx.admin.rpc("portal_resolve_stuck_refund", {
      p_refund: decodeURIComponent(stuckRefundMatch[1]!),
      p_actor: ctx.user.id,
      p_went_through: body.went_through === true,
      p_razorpay_id: typeof body.razorpay_refund_id === "string" ? body.razorpay_refund_id.trim() : null,
    });
    if (error) return rpcError(error, "The refund could not be updated. Try again.");
    return jsonResponse(data);
  }

  // Tickets (migration 0183). Support and QQD work them; supervisors escalate.
  const ticketMatch = path.match(/^\/api\/portal\/tickets\/([^/]+)(?:\/(entries|resolve|recommend-refund))?$/);
  if (ticketMatch && (method === "POST" || method === "PATCH")) {
    const ticketId = decodeURIComponent(ticketMatch[1]!);
    const sub = ticketMatch[2] ?? null;
    if (method === "PATCH" && !sub) {
      const denied = assertSegment(ctx, "support", "qqd");
      if (denied) return denied;
      const owner = body.owner_id;
      const { data, error } = await ctx.admin.rpc("portal_ticket_update", {
        p_ticket: ticketId,
        p_actor: ctx.user.id,
        p_status: typeof body.status === "string" ? body.status : null,
        p_priority: typeof body.priority === "string" ? body.priority : null,
        p_owner: typeof owner === "string" ? owner : null,
        p_clear_owner: owner === null,
        p_category: typeof body.category === "string" ? body.category : null,
      });
      if (error) return rpcError(error, "The ticket could not be updated. Try again.");
      return jsonResponse(data);
    }
    if (method === "POST" && sub === "entries") {
      const denied = assertSegment(ctx, "support", "qqd");
      if (denied) return denied;
      const { data, error } = await ctx.admin.rpc("portal_ticket_reply", {
        p_ticket: ticketId,
        p_actor: ctx.user.id,
        p_body: typeof body.body === "string" ? body.body : "",
        p_internal: body.internal === true,
      });
      if (error) return rpcError(error, "The reply could not be saved. Try again.");
      return jsonResponse(data);
    }
    if (method === "POST" && sub === "resolve") {
      const denied = assertSegment(ctx, "support", "qqd");
      if (denied) return denied;
      const { data, error } = await ctx.admin.rpc("portal_ticket_resolve", {
        p_ticket: ticketId,
        p_actor: ctx.user.id,
        p_resolution: typeof body.resolution === "string" ? body.resolution : "",
      });
      if (error) return rpcError(error, "The ticket could not be resolved. Try again.");
      return jsonResponse(data);
    }
    if (method === "POST" && sub === "recommend-refund") {
      // PRD 11.3: Support recommends; only QQD executes.
      const denied = assertSegment(ctx, "support");
      if (denied) return denied;
      const amount = Number(body.amount);
      const { data, error } = await ctx.admin.rpc("portal_recommend_refund", {
        p_ticket: ticketId,
        p_actor: ctx.user.id,
        p_kind: body.kind === "full" ? "full" : body.kind === "partial" ? "partial" : "",
        p_amount: Number.isSafeInteger(amount) ? amount : null,
        p_note: typeof body.note === "string" ? body.note : "",
      });
      if (error) return rpcError(error, "The recommendation could not be saved. Try again.");
      return jsonResponse(data);
    }
  }

  const flagRespondMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/flags\/([^/]+)\/respond$/);
  if (method === "POST" && flagRespondMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const { data, error } = await ctx.admin.rpc("portal_respond_flag", {
      p_project: decodeURIComponent(flagRespondMatch[1]!),
      p_flag: decodeURIComponent(flagRespondMatch[2]!),
      p_actor: ctx.user.id,
      p_message: typeof body.message === "string" ? body.message : "",
    });
    if (error) return rpcError(error, "The reply could not be sent. Try again.");
    return jsonResponse(data);
  }

  const escalateMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/escalate$/);
  if (method === "POST" && escalateMatch) {
    const denied = assertSegment(ctx, "supervisor");
    if (denied) return denied;
    const { data, error } = await ctx.admin.rpc("portal_escalate", {
      p_project: decodeURIComponent(escalateMatch[1]!),
      p_actor: ctx.user.id,
      p_category: typeof body.category === "string" ? body.category : "general",
      p_priority: typeof body.priority === "string" ? body.priority : "normal",
      p_subject: typeof body.subject === "string" ? body.subject : "",
      p_body: typeof body.body === "string" ? body.body : "",
    });
    if (error) return rpcError(error, "The escalation could not be sent. Try again.");
    return jsonResponse(data);
  }

  const rateDoerMatch = path.match(/^\/api\/portal\/projects\/([^/]+)\/rate-doer$/);
  if (method === "POST" && rateDoerMatch) {
    const denied = assertSegment(ctx, "supervisor", "qqd");
    if (denied) return denied;
    const projectId = decodeURIComponent(rateDoerMatch[1]!);
    const outOfScope = await assertProjectScope(ctx, projectId);
    if (outOfScope) return outOfScope;
    const pdId = typeof body.project_doer_id === "string" ? body.project_doer_id : "";
    const { data: pd } = await ctx.admin.from("project_doers").select("doer_id").eq("id", pdId).eq("project_id", projectId).maybeSingle();
    if (!pd) return jsonResponse({ message: "Doer assignment not found." }, 404);
    const { error } = await ctx.admin.from("doer_ratings").upsert({
      project_id: projectId,
      project_doer_id: pdId,
      doer_id: (pd as { doer_id: string }).doer_id,
      quality: Number(body.quality),
      timeliness: Number(body.timeliness),
      communication: Number(body.communication),
      notes: typeof body.notes === "string" ? body.notes.trim() : "",
      rated_by: ctx.user.id,
    });
    if (error) return jsonResponse({ message: error.message }, 400);
    return jsonResponse({ ok: true });
  }

  const conductMatch = path.match(/^\/api\/portal\/doers\/([^/]+)\/conduct$/);
  if (method === "POST" && conductMatch) {
    const denied = assertSegment(ctx, "qqd");
    if (denied) return denied;
    const doerId = decodeURIComponent(conductMatch[1]!);
    const action = typeof body.action === "string" ? body.action : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    await ctx.admin.from("doer_conduct_log").insert({ doer_id: doerId, action, reason, actor_id: ctx.user.id });
    if (action === "review_cleared") {
      await ctx.admin.from("profiles").update({ review_flagged: false }).eq("id", doerId);
    } else if (action === "suspended") {
      await ctx.admin.from("profiles").update({ suspended_until: new Date(Date.now() + 7 * 86_400_000).toISOString(), available: false }).eq("id", doerId);
    } else if (action === "restored") {
      await ctx.admin.from("profiles").update({ suspended_until: null, review_flagged: false }).eq("id", doerId);
    } else if (action === "warning") {
      const { data: p } = await ctx.admin.from("profiles").select("warning_count").eq("id", doerId).maybeSingle();
      const prev = ((p as { warning_count?: number } | null)?.warning_count) ?? 0;
      await ctx.admin.from("profiles").update({ warning_count: prev + 1 }).eq("id", doerId);
    }
    return jsonResponse({ ok: true });
  }

  if (method === "POST" && path === "/api/portal/me/duty") {
    await ctx.admin.from("profiles").update({ on_duty: Boolean(body.on_duty) }).eq("id", ctx.user.id);
    return jsonResponse({ ok: true });
  }

  if (method === "PATCH" && path === "/api/portal/me/preferences") {
    // Known fields only: the row is always the caller's own (never taken from the body), and
    // in-app alerts can't be turned off (PRD FR-NT-003). Quiet hours are HH:MM, India time.
    const hm = (v: unknown) => (v === null || v === "" ? null : typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined);
    const quietFrom = hm(body.quiet_from);
    const quietTo = hm(body.quiet_to);
    if (quietFrom === undefined || quietTo === undefined) return jsonResponse({ message: "Quiet hours use a time like 22:00." }, 400);
    if ((quietFrom === null) !== (quietTo === null)) return jsonResponse({ message: "Set both quiet hours times, or neither." }, 400);
    const flag = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
    const row = {
      operator_id: ctx.user.id,
      notify_in_app: true,
      notify_email: flag(body.notify_email, true),
      notify_whatsapp: flag(body.notify_whatsapp, false),
      notify_push: flag(body.notify_push, true),
      quiet_from: quietFrom,
      quiet_to: quietTo,
      urgent_breaks_quiet: flag(body.urgent_breaks_quiet, true),
      updated_at: new Date().toISOString(),
    };
    const { error } = await ctx.admin.from("portal_operator_preferences").upsert(row);
    if (error) return jsonResponse({ message: "Your settings could not be saved. Try again." }, 500);
    return jsonResponse(row);
  }

  if (method === "POST" && path === "/api/portal/notifications/read") {
    const id = typeof body.id === "string" ? body.id : "all";
    const now = new Date().toISOString();
    let q = ctx.admin.from("notifications").update({ read_at: now }).eq("recipient_id", ctx.user.id).is("read_at", null);
    if (id !== "all") q = q.eq("id", id);
    await q;
    return jsonResponse({ ok: true });
  }

  return null;
}
