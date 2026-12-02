import { createPrivilegedClient } from "../_shared/admin.ts";
import { jsonResponse } from "../_shared/cors.ts";

/**
 * portal-notify: sends the notifications the portal owns (migration 0182), every minute.
 *
 * Channels (PRD 16.1): in-app is the notifications row itself and always on; this worker adds
 * email (Resend) and WhatsApp (Business API, one pre-approved template with a link button, the
 * same setup as assign-x's notify-deliver). Doers have no WhatsApp in the PRD matrix.
 *
 * Rules:
 *   * Staff follow their own settings (portal_operator_preferences): email and WhatsApp on or
 *     off, quiet hours (India time), and whether urgent alerts break them.
 *   * Clients and doers get the PRD quiet period, 10pm to 8am in their local time (from their
 *     country), for anything not urgent.
 *   * WhatsApp needs the person's consent; if it fails, email is used instead, silently (16.5).
 *   * One event, at most one message per channel. Every send and outcome is logged in
 *     notification_deliveries. Copy never names a doer, a payout or a margin (16.4); doer copy
 *     never shows the client's project title.
 */

type Audience = "staff" | "client" | "doer";
/** "requester": whoever opened a support ticket, client or doer. */
type CopyAudience = Audience | "requester";

interface Copy {
  audience: CopyAudience;
  title: string;
  line: (p: { code: string; title: string }) => string;
  /** Sent even inside quiet hours (staff: only if they allow urgent alerts to break quiet). */
  urgent?: boolean;
}

const COPY: Record<string, Copy> = {
  // Staff
  portal_new_task: { audience: "staff", urgent: true, title: "New task to quote", line: (p) => `${p.code} is waiting for a quote. Target: 30 minutes.` },
  portal_payment_received: { audience: "staff", urgent: true, title: "Payment received", line: (p) => `${p.code} is paid and needs a supervisor within 15 minutes.` },
  portal_project_assigned: { audience: "staff", title: "New project assigned", line: (p) => `${p.code} was assigned to you. Find a doer within 2 hours.` },
  portal_project_handed_over: { audience: "staff", title: "Project handed to you", line: (p) => `${p.code} was moved to you.` },
  portal_project_moved: { audience: "staff", title: "Project moved", line: (p) => `${p.code} now has a different supervisor.` },
  portal_paid_revision_funded: { audience: "staff", title: "Paid revision funded", line: (p) => `${p.code} is back in progress.` },
  portal_offer_accepted: { audience: "staff", title: "Offer accepted", line: (p) => `A doer accepted on ${p.code}. Send them the workspace link.` },
  portal_offer_declined: { audience: "staff", title: "Offer declined", line: (p) => `A doer declined on ${p.code}. Send another offer.` },
  portal_offer_expired: { audience: "staff", title: "Offer expired", line: (p) => `An offer on ${p.code} ran out of time. Send another.` },
  portal_pool_claimed: { audience: "staff", title: "Picked up from the pool", line: (p) => `A doer took ${p.code} from the open pool.` },
  portal_workspace_logins_out: { audience: "staff", urgent: true, title: "Out of workspace logins", line: (p) => `${p.code} has a doer without a workspace login. Add logins.` },
  portal_message_held: { audience: "staff", urgent: true, title: "Message held", line: (p) => `A message on ${p.code} needs a decision within 15 minutes.` },
  portal_part_submitted: { audience: "staff", title: "Part submitted", line: (p) => `A doer finished their part of ${p.code}.` },
  portal_work_submitted: { audience: "staff", title: "Ready for final checks", line: (p) => `${p.code} is in your quality check queue.` },
  portal_late_quote: { audience: "staff", urgent: true, title: "Quote is late", line: (p) => `${p.code} has waited over 30 minutes for a quote.` },
  portal_late_assignment: { audience: "staff", urgent: true, title: "Supervisor not assigned", line: (p) => `${p.code} was paid over 15 minutes ago and has no supervisor.` },
  portal_late_sourcing: { audience: "staff", title: "No doer yet", line: (p) => `${p.code} has had no doer for over 2 hours.` },
  portal_late_qc: { audience: "staff", title: "Quality check is late", line: (p) => `${p.code} has waited over 4 hours for final checks.` },
  portal_late_progress: { audience: "staff", title: "Progress not updated", line: (p) => `${p.code} has had no progress update for 48 hours.` },
  portal_late_disbursement: { audience: "staff", title: "Payout is late", line: (p) => `${p.code} was approved over 24 hours ago and isn't fully paid.` },
  portal_late_moderation: { audience: "staff", urgent: true, title: "Held message waiting", line: (p) => `A held message on ${p.code} has waited over 15 minutes.` },
  portal_late_release_due: { audience: "staff", title: "Release the payout", line: (p) => `The client on ${p.code} has been silent for 14 days. Release the payout.` },
  portal_overdue: { audience: "staff", urgent: true, title: "Overdue", line: (p) => `${p.code} is past its escalation limit. Open the stalled list.` },
  portal_payout_failed: { audience: "staff", urgent: true, title: "Payout failed", line: (p) => `A payout on ${p.code} failed. It is in the retry queue.` },
  portal_ready_to_pay: { audience: "staff", title: "Ready to pay", line: (p) => `${p.code} is approved or released. Pay within 24 hours.` },
  portal_escalation: { audience: "staff", title: "Supervisor escalation", line: (p) => `A supervisor escalated ${p.code} to Support.` },
  portal_third_flag: { audience: "staff", urgent: true, title: "Third flag", line: (p) => `${p.code} has its third flag. A critical ticket is open.` },
  portal_flag_raised: { audience: "staff", urgent: true, title: "Client raised a flag", line: (p) => `Reply on ${p.code} within 2 hours.` },
  portal_refund_recommended: { audience: "staff", title: "Refund recommended", line: (p) => `Support recommended a refund on ${p.code}.` },
  portal_decide_fault: { audience: "staff", title: "Decide doer fault", line: (p) => `Support approved a refund on ${p.code}. Decide if the doer was at fault.` },
  portal_refund_ready: { audience: "staff", title: "Refund ready to execute", line: (p) => `The fault decision on ${p.code} is in. The refund can be executed.` },
  // Whoever opened the ticket.
  support_reply: { audience: "requester", title: "Support replied", line: () => "Support replied to your request. Open the app to read it." },
  support_resolved: { audience: "requester", title: "Your request is resolved", line: () => "Support marked your request resolved. Reply if you still need help." },
  // Doers (Dolancer). Never the client's title.
  work_invite: { audience: "doer", title: "A supervisor has new work for you", line: () => "Open Dolancer to see the offer. It ends in 2 hours." },
  offer_expiring: { audience: "doer", title: "An offer ends in 30 minutes", line: () => "Accept or decline it in Dolancer before it goes to someone else." },
  // Clients (AssignX). PRD 16.4 copy.
  task_submitted: { audience: "client", title: "Task submitted", line: () => "Your task has been submitted. We are reviewing it and will send your quote shortly." },
  quote_updated: { audience: "client", title: "Your quote was updated", line: (p) => `Your quote for ${p.title} has been updated.` },
  quote_expiring: { audience: "client", title: "Your quote expires soon", line: (p) => `Your quote for ${p.title} expires within 24 hours.` },
  expert_assigned: { audience: "client", title: "Expert assigned", line: (p) => `An expert has been assigned to ${p.title}.` },
  flag_acknowledged: { audience: "client", title: "Your coordinator replied", line: (p) => `Your coordinator replied about ${p.title}.` },
  refund_initiated: { audience: "client", urgent: true, title: "Refund on its way", line: (p) => `A refund is being processed for ${p.title}.` },
};

interface Claimed {
  queue_id: string;
  attempts: number;
  notification_id: string;
  recipient_id: string;
  template: string;
  deep_link: string | null;
  project_code: string | null;
  project_title: string | null;
  role: string | null;
  segment: string | null;
  country: string | null;
  whatsapp: string | null;
  prefs: { email: boolean; whatsapp: boolean; quiet_from: string | null; quiet_to: string | null; urgent_breaks_quiet: boolean } | null;
}

const COUNTRY_TZ: Record<string, string> = {
  IN: "Asia/Kolkata", US: "America/New_York", CA: "America/Toronto", GB: "Europe/London", IE: "Europe/Dublin",
  AU: "Australia/Sydney", NZ: "Pacific/Auckland", SG: "Asia/Singapore", AE: "Asia/Dubai", DE: "Europe/Berlin",
  FR: "Europe/Paris", NL: "Europe/Amsterdam", ES: "Europe/Madrid", IT: "Europe/Rome", CH: "Europe/Zurich", JP: "Asia/Tokyo",
};

/** Minutes since midnight in a time zone. */
function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const h = Number(parts.find((x) => x.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((x) => x.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

function parseHm(v: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v ?? "");
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** If now is inside [from, to) (wrapping midnight), when quiet ends; otherwise null. */
function quietUntil(now: Date, timeZone: string, from: number, to: number): Date | null {
  const cur = localMinutes(now, timeZone);
  const inside = from <= to ? cur >= from && cur < to : cur >= from || cur < to;
  if (!inside || from === to) return null;
  const wait = (to - cur + 1440) % 1440;
  return new Date(now.getTime() + wait * 60_000);
}

function baseUrl(audience: Audience): string | null {
  const v = audience === "staff" ? Deno.env.get("PORTAL_APP_URL") : audience === "doer" ? Deno.env.get("DOLANCER_APP_URL") : Deno.env.get("CLIENT_APP_URL");
  return v ? v.replace(/\/+$/, "") : null;
}

function safePath(link: string | null): string {
  return link && link.startsWith("/") && !link.startsWith("//") && !/[\s\\]/.test(link) ? link : "/";
}

async function sendEmail(to: string, audience: Audience, subject: string, text: string): Promise<"sent" | "failed" | "skipped"> {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = (audience === "staff" ? Deno.env.get("PORTAL_FROM") : audience === "doer" ? Deno.env.get("DOLANCER_FROM") : null) ?? Deno.env.get("RESEND_FROM");
  if (!apiKey || !from) return "skipped";
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

async function sendWhatsApp(to: string, path: string): Promise<"sent" | "failed" | "skipped"> {
  const token = Deno.env.get("WHATSAPP_TOKEN");
  const phoneId = Deno.env.get("WHATSAPP_PHONE_ID");
  const template = Deno.env.get("WHATSAPP_TEMPLATE");
  if (!token || !phoneId || !template) return "skipped";
  const version = Deno.env.get("WHATSAPP_GRAPH_VERSION") ?? "v21.0";
  try {
    const res = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: Deno.env.get("WHATSAPP_TEMPLATE_LANG") ?? "en" },
          components: [{ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: path }] }],
        },
      }),
    });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

Deno.serve(async (req) => {
  const secret = Deno.env.get("CRON_WORKER_SECRET");
  if (!secret || req.headers.get("x-worker-secret") !== secret) return jsonResponse({ error: "unauthorized" }, 401);
  const admin = createPrivilegedClient();
  if (!admin) return jsonResponse({ error: "not configured" }, 503);

  const { data, error } = await admin.rpc("portal_claim_notifications", { p_limit: 50 });
  if (error) return jsonResponse({ error: "claim failed" }, 500);
  const rows = (Array.isArray(data) ? data : []) as Claimed[];
  const now = new Date();
  const tally = { sent: 0, deferred: 0, skipped: 0, failed: 0 };

  for (const row of rows) {
    const finish = (status: string, err: string | null = null, due: Date | null = null) =>
      admin.rpc("portal_finish_notification", { p_queue: row.queue_id, p_status: status, p_error: err, p_due: due?.toISOString() ?? null });
    const found = COPY[row.template];
    if (!found) {
      await finish("skipped", "no copy for this template");
      tally.skipped++;
      continue;
    }
    const audience: Audience = found.audience === "requester" ? (row.segment ? "staff" : row.role === "doer" ? "doer" : "client") : found.audience;
    const copy = { ...found, audience };

    // Quiet hours.
    let until: Date | null = null;
    if (copy.audience === "staff") {
      const from = parseHm(row.prefs?.quiet_from);
      const to = parseHm(row.prefs?.quiet_to);
      const breaks = copy.urgent && (row.prefs?.urgent_breaks_quiet ?? true);
      if (from !== null && to !== null && !breaks) until = quietUntil(now, "Asia/Kolkata", from, to);
    } else if (!copy.urgent) {
      until = quietUntil(now, COUNTRY_TZ[(row.country ?? "IN").toUpperCase()] ?? "Asia/Kolkata", 22 * 60, 8 * 60);
    }
    if (until) {
      await finish("pending", null, until);
      tally.deferred++;
      continue;
    }

    const wantEmail = copy.audience !== "staff" || (row.prefs?.email ?? true);
    const wantWhatsApp = copy.audience !== "doer" && Boolean(row.whatsapp) && (copy.audience !== "staff" || (row.prefs?.whatsapp ?? false));
    const path = safePath(row.deep_link);
    const base = baseUrl(copy.audience);
    const line = copy.line({ code: row.project_code ?? "A project", title: row.project_title ?? "your project" });
    const deliveries: { channel: string; status: string }[] = [];

    let whatsapp: "sent" | "failed" | "skipped" = "skipped";
    if (wantWhatsApp) {
      whatsapp = await sendWhatsApp(row.whatsapp!, path);
      deliveries.push({ channel: "whatsapp", status: whatsapp });
    }
    // Email when wanted, or as the silent fallback when WhatsApp failed (PRD 16.5).
    if (wantEmail || whatsapp === "failed") {
      const { data: user } = await admin.auth.admin.getUserById(row.recipient_id);
      const email = user?.user?.email ?? null;
      if (!email) {
        deliveries.push({ channel: "email", status: "skipped" });
      } else if (!base) {
        deliveries.push({ channel: "email", status: "skipped" });
      } else {
        deliveries.push({ channel: "email", status: await sendEmail(email, copy.audience, copy.title, `${line}\n\n${base}${path}`) });
      }
    }

    if (deliveries.length) {
      await admin.from("notification_deliveries").insert(
        deliveries.map((d) => ({ notification_id: row.notification_id, channel: `portal_${d.channel}`, status: d.status })),
      );
    }
    const anySent = deliveries.some((d) => d.status === "sent");
    const anyFailed = deliveries.some((d) => d.status === "failed");
    if (anySent || !anyFailed) {
      await finish(anySent ? "sent" : "skipped");
      if (anySent) tally.sent++;
      else tally.skipped++;
    } else if (row.attempts < 5) {
      // Retry with a growing wait: 2, 4, 8, 16 minutes.
      await finish("pending", "provider failed", new Date(now.getTime() + 2 ** row.attempts * 60_000));
      tally.deferred++;
    } else {
      await finish("failed", "provider failed after 5 tries");
      tally.failed++;
    }
  }

  return jsonResponse({ claimed: rows.length, ...tally });
});
