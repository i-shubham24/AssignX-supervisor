import { createPrivilegedClient } from "../_shared/admin.ts";

/**
 * razorpay-refund-webhook: settles Razorpay refund events (refund.processed / refund.failed).
 *
 * Server-to-server callback from Razorpay (no browser CORS, verify_jwt off).
 * Authenticates solely via X-Razorpay-Signature HMAC-SHA256 over the exact raw body
 * using RAZORPAY_WEBHOOK_SECRET. Idempotent via portal_handle_refund_webhook.
 */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || normA.length !== normB.length) return false;
  let diff = 0;
  for (let i = 0; i < normA.length; i++) diff |= normA.charCodeAt(i) ^ normB.charCodeAt(i);
  return diff === 0;
}

async function verifySignature(rawBody: string, signature: string, secret: string): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const computed = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeHexEqual(computed, signature);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const secret = Deno.env.get("RAZORPAY_WEBHOOK_SECRET");
  if (!secret) return json({ error: "not configured" }, 503);

  const admin = createPrivilegedClient();
  if (!admin) return json({ error: "not configured" }, 503);

  const rawBody = await req.text();
  const sig = req.headers.get("x-razorpay-signature") ?? "";
  if (!(await verifySignature(rawBody, sig, secret))) {
    return json({ error: "invalid signature" }, 400);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return json({ ok: true, ignored: "malformed_json" });
  }

  const event = typeof payload.event === "string" ? payload.event : "";
  if (event !== "refund.processed" && event !== "refund.failed") {
    return json({ ok: true, ignored: event || "unknown_event" });
  }

  const eventIdHeader = req.headers.get("x-razorpay-event-id");
  const entity = ((payload.payload as Record<string, unknown> | undefined)?.refund as Record<string, unknown> | undefined)
    ?.entity as Record<string, unknown> | undefined;
  const refundId = typeof entity?.id === "string" ? entity.id : "";
  if (!refundId) return json({ ok: true, ignored: "missing_refund_id" });

  const eventId = (eventIdHeader && eventIdHeader.trim()) || `${event}:${refundId}`;
  const status = event === "refund.processed" ? "processed" : "failed";
  const errDesc =
    typeof (entity?.error as { description?: unknown } | undefined)?.description === "string"
      ? String((entity?.error as { description: string }).description)
      : null;

  const { data, error } = await admin.rpc("portal_handle_refund_webhook", {
    p_event_id: eventId,
    p_razorpay_refund_id: refundId,
    p_status: status,
    p_error: errDesc,
  });

  if (error) {
    console.error("[razorpay-refund-webhook] reconciliation error for", refundId);
    return json({ error: "update failed" }, 500);
  }

  return json({ ok: true, result: data ?? null });
});
