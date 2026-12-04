import Anthropic from "npm:@anthropic-ai/sdk";
import { applyCors, preflightResponse, jsonResponse } from "../_shared/cors.ts";
import { requireAuthenticatedUser } from "../_shared/admin.ts";

/**
 * screen-message: the only way clients (AssignX app) and doers (Dolancer) post chat
 * (PRD 13.4, BR-014, BR-015). Direct INSERT on public.messages is revoked in 0171.
 *
 *   POST /functions/v1/screen-message   { "thread_id": "<uuid>", "body": "..." }
 *   201  { message_id, state: "delivered" | "held" }
 *
 * Staff post through portal-api (they are never screened, PRD 13.4), so staff tokens are
 * refused here. Who may post where comes from chat_sender (migration 0179): the client in their
 * own client channel; an assigned doer in both channels; nobody once a project is completed or
 * cancelled.
 *
 * Every message is checked by a language model (PRD 13.4 rule: no pattern pre-filter). The
 * model sees the message, the project category and the last five visible messages. If the model
 * is not configured, times out, refuses or answers badly, the message is held (fail closed).
 * Held messages reach only their author and the moderators; recipients see nothing.
 */

type HeldReason = "contact_details" | "identity_reveal";
interface ScreenResult {
  state: "delivered" | "held";
  held_reason: HeldReason | null;
  screen_note: string | null;
}

const FAIL_CLOSED: ScreenResult = {
  state: "held",
  held_reason: "contact_details",
  screen_note: "Held automatically: screening was unavailable, so a moderator needs to check it.",
};

/** Structured output: the model must answer in exactly this shape. */
const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["allow", "hold"] },
    reason: { type: "string", enum: ["contact_details", "identity_reveal", "none"] },
    note: { type: "string" },
  },
  required: ["action", "reason", "note"],
  additionalProperties: false,
} as const;

interface Verdict {
  action: "allow" | "hold";
  reason: "contact_details" | "identity_reveal" | "none";
  note: string;
}

function readVerdict(content: Anthropic.ContentBlock[]): Verdict | null {
  for (const block of content) {
    if (block.type !== "text") continue;
    try {
      const v = JSON.parse(block.text) as Partial<Verdict>;
      if ((v.action === "allow" || v.action === "hold") && typeof v.note === "string") {
        return { action: v.action, reason: v.reason === "identity_reveal" || v.reason === "contact_details" ? v.reason : "none", note: v.note };
      }
    } catch {
      return null;
    }
  }
  return null;
}

function systemPrompt(role: "client" | "expert", channel: "client" | "internal", category: string): string {
  const identityRule =
    role === "expert"
      ? "Also hold an IDENTITY REVEAL by this expert: their real name or any part of it; their city, region, country or timezone; the platform or company they work through, named or described; their education, employment status or experience level; their rate, earnings or what they are paid for this project; or anything implying the client and the expert are on different platforms."
      : "Do not hold a client for revealing their own identity; only contact details apply to clients.";
  return [
    "You screen one chat message on a managed freelance platform. Clients and experts must never contact each other directly or learn who the other is.",
    `The sender is ${role === "expert" ? "an expert (the person doing the work)" : "the client"}, writing in the ${channel === "client" ? "client conversation" : "internal team conversation"} of a ${category.replace(/_/g, " ")} project.`,
    "Hold the message if it shares CONTACT DETAILS for contact purposes: email addresses in any form, including obfuscated ones like 'name at domain dot com'; phone numbers in any format, including spelled-out digits or odd groupings; social handles, usernames or profile links; messaging app IDs; personal websites or portfolio links; payment handles, UPI IDs or bank details; or any invitation to continue the conversation elsewhere.",
    identityRule,
    "Do NOT hold legitimate task content. A phone number printed on a poster design, an email address inside text to be proofread, or a company website the work is about are normal deliverable content. Judge whether details are shared so people can contact each other, or appear as part of the work.",
    "Work-related links to company workspaces (Figma, Google Docs, Canva, GitHub and similar) shared by staff are normal; an expert or client sharing a personal link is not.",
    "Answer with action allow or hold, reason contact_details, identity_reveal or none, and a short note for the moderator (under 20 words). When unsure, hold.",
  ].join("\n");
}

async function screen(
  body: string,
  role: "client" | "expert",
  channel: "client" | "internal",
  category: string,
  recent: string[],
): Promise<ScreenResult> {
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return FAIL_CLOSED;
  // The PRD names Claude Haiku for screening (latency and cost on every message).
  const model = Deno.env.get("ANTHROPIC_SCREEN_MODEL") || "claude-haiku-5-5";
  // PRD 13.4: under 800ms at p95, and a timeout holds the message. Raise SCREEN_TIMEOUT_MS only
  // if real traffic shows good messages being held for slowness.
  const timeout = Number(Deno.env.get("SCREEN_TIMEOUT_MS") ?? "800");
  const client = new Anthropic({ maxRetries: 0 });

  const context = recent.length ? `Last messages in this conversation, oldest first:\n${recent.map((m) => `- ${m}`).join("\n")}\n\n` : "";
  try {
    const response = await client.messages.create(
      {
        model,
        max_tokens: 256,
        system: systemPrompt(role, channel, category),
        output_config: { effort: "low", format: { type: "json_schema", schema: VERDICT_SCHEMA } },
        messages: [{ role: "user", content: `${context}Message to screen:\n<message>\n${body}\n</message>` }],
      },
      { timeout: Number.isFinite(timeout) && timeout > 0 ? timeout : 800 },
    );
    // A refusal or an unparsable answer is not a verdict: hold it.
    if (response.stop_reason !== "end_turn") return FAIL_CLOSED;
    const verdict = readVerdict(response.content);
    if (!verdict) return FAIL_CLOSED;
    if (verdict.action === "allow") return { state: "delivered", held_reason: null, screen_note: null };
    const reason: HeldReason = verdict.reason === "identity_reveal" && role === "expert" ? "identity_reveal" : "contact_details";
    return { state: "held", held_reason: reason, screen_note: verdict.note.trim().slice(0, 240) || "Held for a moderator to check." };
  } catch (error) {
    // Timeouts, rate limits and outages all fail closed. Never log the message body.
    const kind = error instanceof Anthropic.APIError ? `api ${error.status ?? "error"}` : error instanceof Error ? error.name : "unknown";
    console.error("[screen-message] screening unavailable:", kind);
    return FAIL_CLOSED;
  }
}

Deno.serve(async (req) => applyCors(await handleScreenMessage(req), req));

async function handleScreenMessage(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return preflightResponse(req);
  if (req.method !== "POST") return jsonResponse({ message: "Method not allowed." }, 405, req);

  const auth = await requireAuthenticatedUser(req);
  if (auth instanceof Response) return auth;

  const role = String(auth.claims.assignx_role ?? "");
  if (role !== "user" && role !== "doer") {
    return jsonResponse({ message: "Staff post through the portal." }, 403);
  }

  const { data: rlData, error: rlErr } = await auth.admin.rpc("portal_check_rate_limit", {
    p_key: `screen:${auth.user.id}`,
    p_limit: 20,
    p_window_seconds: 60,
  });
  if (rlErr) {
    return jsonResponse({ message: "Could not send the message. Try again." }, 500);
  }
  const rl = (rlData ?? {}) as { allowed?: boolean; retry_after_seconds?: number };
  if (rl.allowed === false) {
    const retry = Math.max(1, Number(rl.retry_after_seconds ?? 60));
    return new Response(
      JSON.stringify({ message: "Too many messages right now. Wait a moment and try again.", retry_after_seconds: retry }),
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": String(retry) } },
    );
  }

  const raw = (await req.json().catch(() => ({}))) as { thread_id?: unknown; body?: unknown };
  const threadId = typeof raw.thread_id === "string" ? raw.thread_id.trim() : "";
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) return jsonResponse({ message: "Conversation not found." }, 404);
  if (!body) return jsonResponse({ message: "Write a message first." }, 400);
  if (body.length > 4000) return jsonResponse({ message: "Messages are limited to 4000 characters." }, 400);

  const { data: who, error: whoErr } = await auth.admin.rpc("chat_sender", { p_thread: threadId, p_user: auth.user.id });
  if (whoErr) return jsonResponse({ message: "Could not send the message. Try again." }, 500);
  const sender = who as { allowed: boolean; reason?: string; role?: "client" | "expert"; channel?: "client" | "internal"; category?: string };
  if (!sender.allowed) {
    if (sender.reason === "read_only") return jsonResponse({ message: "This conversation is closed now." }, 409);
    return jsonResponse({ message: "Conversation not found." }, 404);
  }
  // The JWT role must match what the database says this person is in the thread.
  if ((sender.role === "client") !== (role === "user")) return jsonResponse({ message: "Conversation not found." }, 404);

  // Context for the model: the last five visible messages in this thread.
  const { data: recentRows } = await auth.admin
    .from("messages")
    .select("body")
    .eq("thread_id", threadId)
    .in("state", ["delivered", "approved"])
    .order("created_at", { ascending: false })
    .limit(5);
  const recent = ((recentRows ?? []) as { body: string }[]).map((r) => r.body.slice(0, 500)).reverse();

  const outcome = await screen(body, sender.role!, sender.channel!, sender.category ?? "other", recent);

  // The insert fires realtime and alerts (migration 0179): recipients only for delivered
  // messages, the moderators for held ones.
  const { data: inserted, error: insErr } = await auth.admin.rpc("submit_screened_message", {
    p_thread: threadId,
    p_author: auth.user.id,
    p_body: body,
    p_state: outcome.state,
    p_held_reason: outcome.held_reason,
    p_screen_note: outcome.screen_note,
  });
  if (insErr || !inserted) return jsonResponse({ message: "Could not send the message. Try again." }, 500);

  const row = inserted as { id: string };
  // The sender learns it was held. A doer is told why (PRD 13.5); the client app shows only
  // "This message is being reviewed", so the reason is returned to doers alone.
  return jsonResponse(
    {
      message_id: row.id,
      state: outcome.state,
      ...(sender.role === "expert" && outcome.state === "held" ? { held_reason: outcome.held_reason } : {}),
    },
    201,
  );
}
