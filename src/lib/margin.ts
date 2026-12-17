/**
 * One definition of payout and margin, used by the demo backend and every screen,
 * so the number QQD sees on the payouts page is the number the project page shows.
 */
import type { Project, ProjectDoer } from "@/types/domain";
import type { Minor } from "./money";
import { percentOf } from "./money";
import { RESERVE_PERCENT_OF_MARGIN, REVENUE_SPLIT } from "./config";

export const isWorkingDoer = (pd: ProjectDoer) => pd.status === "accepted" || pd.status === "completed";

/** What a doer is actually paid after the supervisor's fault decision (PRD 11.3). */
export function effectivePayout(pd: ProjectDoer): Minor {
  if (pd.liability_decision === "at_fault") return 0;
  if (pd.liability_decision === "partial") return Math.min(pd.payout_amount_inr, pd.partial_payout_inr ?? pd.payout_amount_inr);
  return pd.payout_amount_inr;
}

export interface RevenueSplit {
  doer: Minor;
  supervisor: Minor;
  platform: Minor;
}

/** 33% doers, 33% supervisor, the rest to AssignX. Same rounding as the database. */
export function revenueSplit(quoteInr: Minor): RevenueSplit {
  const doer = percentOf(quoteInr, REVENUE_SPLIT.doer);
  const supervisor = percentOf(quoteInr, REVENUE_SPLIT.supervisor);
  return { doer, supervisor, platform: quoteInr - doer - supervisor };
}

/**
 * Paid change requests (PRD 9.4) are separate sub-orders, each split 33 / 33 / 34 on its own.
 * Returns the split of the original quote plus every paid change, never mixing the two amounts.
 */
export function projectSplit(p: Pick<Project, "quote_amount_inr" | "change_requests">): RevenueSplit {
  const base = revenueSplit(p.quote_amount_inr ?? 0);
  for (const cr of p.change_requests ?? []) {
    if (cr.status !== "paid" || !cr.quote_amount_inr) continue;
    const s = revenueSplit(cr.quote_amount_inr);
    base.doer += s.doer;
    base.supervisor += s.supervisor;
    base.platform += s.platform;
  }
  return base;
}

/** INR received for paid change requests, on top of the original quote. */
export function paidChangeInr(p: Pick<Project, "change_requests">): Minor {
  return (p.change_requests ?? []).reduce((sum, cr) => sum + (cr.status === "paid" ? cr.quote_amount_inr ?? 0 : 0), 0);
}

/** What can still be offered to doers: the doer pool minus open offers and working doers. */
export function doerPoolLeft(p: Pick<Project, "quote_amount_inr" | "doers" | "change_requests">): Minor {
  const pool = projectSplit(p).doer;
  const used = p.doers.filter((d) => d.status === "offered" || isWorkingDoer(d)).reduce((sum, d) => sum + d.payout_amount_inr, 0);
  return Math.max(0, pool - used);
}

/**
 * Margin = AssignX's take: INR received (after credits) minus the supervisor's share and the
 * doer share. The full doer share stays set aside until doers are paid, so this matches the
 * 34% the quote composer shows; it only drops further if doer payouts ever exceed the share.
 * Open offers are excluded unless asked for, because an offer is not a cost until accepted.
 */
export function projectMargin(
  p: Pick<Project, "quote_amount_inr" | "credits_applied_inr" | "doers" | "change_requests">,
  opts: { includeOffers?: boolean } = {},
): Minor | null {
  if (p.quote_amount_inr === null) return null;
  const split = projectSplit(p);
  const received = p.quote_amount_inr + paidChangeInr(p);
  const lines = p.doers.filter((d) => isWorkingDoer(d) || (opts.includeOffers && d.status === "offered"));
  const payouts = lines.reduce((sum, d) => sum + effectivePayout(d), 0);
  return received - p.credits_applied_inr - split.supervisor - Math.max(payouts, split.doer);
}

export function reserveFor(margin: Minor | null): Minor {
  return margin && margin > 0 ? percentOf(margin, RESERVE_PERCENT_OF_MARGIN) : 0;
}

export interface RefundBreakdown {
  cashPaidInr: Minor;
  gatewayFeeDeductedInr: Minor;
  cashRefundInr: Minor;
  creditsRestoredInr: Minor;
}

/**
 * One canonical refund rule:
 * - Pre-doer full refund: cash paid minus the gateway fee; only the credit portion is restored as credits.
 * - Partial or post-doer refunds: cash refund up to cash paid, no double credit restoration.
 */
export function computeRefundBreakdown(params: {
  quoteInr: Minor;
  creditsAppliedInr: Minor;
  gatewayFeeInr: Minor;
  requestedAmountInr: Minor;
  kind: "full" | "partial";
  preDoer: boolean;
}): RefundBreakdown {
  const cashPaidInr = Math.max(0, params.quoteInr - Math.max(0, params.creditsAppliedInr));
  if (params.kind === "full" && params.preDoer) {
    const gatewayFeeDeductedInr = Math.min(cashPaidInr, Math.max(0, params.gatewayFeeInr));
    const cashRefundInr = Math.max(0, cashPaidInr - gatewayFeeDeductedInr);
    return {
      cashPaidInr,
      gatewayFeeDeductedInr,
      cashRefundInr,
      creditsRestoredInr: Math.max(0, params.creditsAppliedInr),
    };
  }
  return {
    cashPaidInr,
    gatewayFeeDeductedInr: 0,
    cashRefundInr: Math.min(cashPaidInr, Math.max(0, params.requestedAmountInr)),
    creditsRestoredInr: 0,
  };
}
