/**
 * One RazorpayX payout. Same request as assign-x's execute-payout (functions/execute-payout/payout.ts):
 * INR, UPI or IMPS to a tokenised fund account, queued if the balance is low, with RazorpayX's
 * idempotency header so a retried request can't pay twice. Secrets come from the environment
 * and are only used in the Authorization header.
 */
export interface PayoutRequest {
  fundAccountId: string;
  amountPaise: number;
  mode: "UPI" | "IMPS";
  referenceId: string;
  idempotencyKey: string;
}

/** uncertain: no answer came back, so the request may or may not have taken effect. */
export type PayoutOutcome = { ok: true; id: string; status: string } | { ok: false; error: string; uncertain?: boolean };

export function razorpayxConfigured(): boolean {
  return Boolean(Deno.env.get("RAZORPAY_KEY_ID") && Deno.env.get("RAZORPAY_KEY_SECRET") && Deno.env.get("RAZORPAYX_ACCOUNT_NUMBER"));
}

export async function createPayout(req: PayoutRequest): Promise<PayoutOutcome> {
  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  const accountNumber = Deno.env.get("RAZORPAYX_ACCOUNT_NUMBER");
  if (!keyId || !keySecret || !accountNumber) return { ok: false, error: "Payouts are not set up yet." };

  let res: Response;
  try {
    res = await fetch("https://api.razorpay.com/v1/payouts", {
      method: "POST",
      signal: AbortSignal.timeout(25_000),
      headers: {
        authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`,
        "content-type": "application/json",
        "X-Payout-Idempotency": req.idempotencyKey,
      },
      body: JSON.stringify({
        account_number: accountNumber,
        fund_account_id: req.fundAccountId,
        amount: req.amountPaise,
        currency: "INR",
        mode: req.mode,
        purpose: "payout",
        queue_if_low_balance: true,
        reference_id: req.referenceId.slice(0, 40),
        narration: "AssignX payout",
      }),
    });
  } catch {
    return { ok: false, error: "RazorpayX did not respond." };
  }
  const parsed = (await res.json().catch(() => null)) as { id?: unknown; status?: unknown; error?: { description?: string } } | null;
  if (!res.ok) return { ok: false, error: parsed?.error?.description?.slice(0, 300) || `RazorpayX error ${res.status}.` };
  if (typeof parsed?.id !== "string" || typeof parsed?.status !== "string") return { ok: false, error: "RazorpayX returned no payout id." };
  return { ok: true, id: parsed.id, status: parsed.status };
}

/**
 * Refund (part of) a captured Razorpay payment: POST /v1/payments/:id/refund. Uses the payment
 * gateway keys (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET), not RazorpayX. The receipt carries our
 * refund id so a refund can be traced back; the database lock in portal_prepare_refund stops a
 * second click sending it twice.
 */
export async function refundPayment(paymentId: string, amountPaise: number, receipt: string): Promise<PayoutOutcome> {
  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret) return { ok: false, error: "Refunds are not set up yet." };
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return { ok: false, error: "That isn't a Razorpay payment id." };
  let res: Response;
  try {
    res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
      method: "POST",
      signal: AbortSignal.timeout(25_000),
      headers: { authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`, "content-type": "application/json" },
      body: JSON.stringify({ amount: amountPaise, speed: "normal", receipt: receipt.slice(0, 40), notes: { source: "assignx-portal" } }),
    });
  } catch {
    return { ok: false, error: "Razorpay did not respond.", uncertain: true };
  }
  const parsed = (await res.json().catch(() => null)) as { id?: unknown; status?: unknown; error?: { description?: string } } | null;
  if (!res.ok) return { ok: false, error: parsed?.error?.description?.slice(0, 300) || `Razorpay error ${res.status}.` };
  if (typeof parsed?.id !== "string") return { ok: false, error: "Razorpay returned no refund id." };
  return { ok: true, id: parsed.id, status: typeof parsed.status === "string" ? parsed.status : "pending" };
}
