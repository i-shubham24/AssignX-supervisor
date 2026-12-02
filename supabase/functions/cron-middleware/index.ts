import { createPrivilegedClient } from "../_shared/admin.ts";
import { jsonResponse } from "../_shared/cors.ts";

/**
 * cron-middleware: Scheduled sweeper for PRD time-based gates (triggered every 5-15m
 * via Supabase pg_cron + Vault secret). Covers:
 *   1. 2-hour Doer Offer Expiry Sweeper (PRD 10.5)
 *   2. 24-hour Post-Expiry Quote Auto-Cancel (PRD 6.8)
 *   3. Stalled monitor and 14-day silent release reminders (PRD 5.2, BR-007)
 *   4. Stalled Queue SLA Scan (PRD 5.2)
 *   5. 30-day Raw PAN Document Purge keeping pan_hash (BR-024)
 */
Deno.serve(async (req) => {
  const secret = Deno.env.get("CRON_WORKER_SECRET");
  if (!secret || req.headers.get("x-worker-secret") !== secret) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  const admin = createPrivilegedClient();
  if (!admin) return jsonResponse({ error: "not configured" }, 503);

  const now = new Date();
  const nowIso = now.toISOString();

  // 1. Expire doer offers past their window, count them per project and alert the supervisor,
  //    in one statement (migration 0177), so two runs can't double count.
  const { data: expiredCount } = await admin.rpc("portal_expire_offers");

  // 1b. Time-based notifications (migration 0182): quote expiring in 24h, offer ending in 30 min.
  const { data: sweep } = await admin.rpc("portal_notification_sweep");

  // 2. Cancel unpaid quotes 24h after quote_expires_at.
  const cancelCutoff = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const { data: cancelledQuotes } = await admin
    .from("projects")
    .update({
      status: "cancelled",
      cancellation_reason: "quote_expired",
      cancelled_at: nowIso,
      updated_at: nowIso,
    })
    .eq("status", "quoted")
    .not("quote_expires_at", "is", null)
    .lt("quote_expires_at", cancelCutoff)
    .select("id");

  // 3. Stalled monitor (migration 0184): PRD 5.2 time limits alert the owner, then QQD leads.
  //    It also reminds the supervisor to release a payout after 14 days of client silence;
  //    releasing is the supervisor's call (PRD), so nothing is released automatically any more.
  //    Reserves older than 90 days are released here too.
  const { data: stalled } = await admin.rpc("portal_stalled_scan");

  // 4. Broadcast stalled queues for QQD dashboard SLA refresh.
  await admin.channel("queue:stalled").send({
    type: "broadcast",
    event: "change",
    payload: { scanned_at: nowIso },
  });

  // 5. Purge raw KYC PAN storage files 30 days post-approval (pan_hash stays on profiles, BR-024).
  const kycPurgeCutoff = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const { data: staleKyc } = await admin
    .from("kyc")
    .select("id, national_id_doc_ref")
    .eq("status", "approved")
    .not("national_id_doc_ref", "is", null)
    .lt("updated_at", kycPurgeCutoff)
    .limit(50);

  let purgedKycFiles = 0;
  for (const row of (staleKyc ?? []) as { id: string; national_id_doc_ref: string }[]) {
    if (row.national_id_doc_ref) {
      await admin.storage.from("kyc-docs").remove([row.national_id_doc_ref]);
      await admin.from("kyc").update({ national_id_doc_ref: null, updated_at: nowIso }).eq("id", row.id);
      purgedKycFiles += 1;
    }
  }

  return jsonResponse({
    ok: true,
    expired_offers: typeof expiredCount === "number" ? expiredCount : 0,
    notifications: sweep ?? null,
    cancelled_quotes: cancelledQuotes?.length ?? 0,
    stalled: stalled ?? null,
    purged_kyc_files: purgedKycFiles,
  });
});
