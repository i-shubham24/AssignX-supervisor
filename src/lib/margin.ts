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

/** What can still be offered to doers: the doer pool minus open offers and working doers. */
export function doerPoolLeft(p: Pick<Project, "quote_amount_inr" | "doers">): Minor {
  const pool = revenueSplit(p.quote_amount_inr ?? 0).doer;
  const used = p.doers.filter((d) => d.status === "offered" || isWorkingDoer(d)).reduce((sum, d) => sum + d.payout_amount_inr, 0);
  return Math.max(0, pool - used);
}

/**
 * Margin = AssignX's take: INR received (after credits) minus the supervisor's share and the
 * doer share. The full doer share stays set aside until doers are paid, so this matches the
 * 34% the quote composer shows; it only drops further if doer payouts ever exceed the share.
 * Open offers are excluded unless asked for, because an offer is not a cost until accepted.
 */
export function projectMargin(p: Pick<Project, "quote_amount_inr" | "credits_applied_inr" | "doers">, opts: { includeOffers?: boolean } = {}): Minor | null {
  if (p.quote_amount_inr === null) return null;
  const split = revenueSplit(p.quote_amount_inr);
  const lines = p.doers.filter((d) => isWorkingDoer(d) || (opts.includeOffers && d.status === "offered"));
  const payouts = lines.reduce((sum, d) => sum + effectivePayout(d), 0);
  return p.quote_amount_inr - p.credits_applied_inr - split.supervisor - Math.max(payouts, split.doer);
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
