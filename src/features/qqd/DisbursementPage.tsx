import { useState } from "react";
import { AlertTriangle, HandCoins, RotateCw, ShieldCheck } from "lucide-react";
import { useAction, useDisbursements, usePayoutAttention, useProjects } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe, useSession } from "@/providers/session";
import { EmptyState, ErrorState, Money, PageHeader, Panel, SlaClock } from "@/components/portal/kit";
import { CategoryBadge, Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Dialog, DialogContent, Tip } from "@/components/ui/overlay";
import { KpiStrip } from "@/features/overview/widgets";
import { CATEGORIES, RESERVE_PERCENT_OF_MARGIN, SLA, TDS_THRESHOLD_INR } from "@/lib/config";
import { formatInr, parseMajorToMinor, sumMinor } from "@/lib/money";
import { env } from "@/lib/env";
import { formatDate, formatDateTime, formatRelative } from "@/lib/datetime";
import { useDisbursementsRealtime } from "@/lib/realtime";
import type { AttentionRefund, DisbursementItem, DisbursementLine, SupervisorDisbursementLine } from "@/types/domain";

/**
 * Approved projects awaiting doer payout (PRD 11.1 Disbursement). QQD only. Every
 * execution is logged immutably; records are never edited, only reversed.
 */
export default function DisbursementPage() {
  useDisbursementsRealtime();
  const { data, isLoading, error, refetch } = useDisbursements();
  const attention = usePayoutAttention();
  const items = data ?? [];
  const lines = items.flatMap((i) => i.lines);
  const supLines = items.map((i) => i.supervisor_line).filter((s): s is SupervisorDisbursementLine => Boolean(s));
  const queued = lines.filter((l) => l.status === "queued");
  const supQueued = supLines.filter((s) => s.status === "queued");
  const failed = lines.filter((l) => l.status === "failed");
  const supFailed = supLines.filter((s) => s.status === "failed");
  const queuedNetTotal = sumMinor(queued.map((l) => l.net_inr)) + sumMinor(supQueued.map((s) => s.net_inr));
  const queuedTdsTotal = sumMinor(queued.map((l) => l.tds_inr)) + sumMinor(supQueued.map((s) => s.tds_inr));
  const failedCount = failed.length + supFailed.length;

  return (
    <>
      <PageHeader title="Payouts" sub="Approved projects ready to pay." />
      <KpiStrip
        loading={isLoading}
        items={[
          { label: "Lines to pay", value: queued.length + supQueued.length, foot: `${formatInr(queuedNetTotal)} net` },
          { label: "Failed transfers", value: failedCount, chip: failedCount ? { text: "Retry", tone: "danger" } : undefined },
          { label: "TDS to deduct", value: formatInr(queuedTdsTotal), foot: "Section 194J" },
          { label: "Reserve to hold", value: formatInr(sumMinor(items.map((i) => i.reserve_inr))), foot: `${RESERVE_PERCENT_OF_MARGIN}% of margin for 90 days` },
        ]}
      />
      {attention.data ? <AttentionSection data={attention.data} /> : null}
      <div className="mt-5 space-y-4">
        {error ? (
          <Panel><ErrorState error={error} onRetry={() => void refetch()} /></Panel>
        ) : isLoading ? (
          [0, 1].map((i) => <div key={i} className="skeleton h-48 rounded-2xl" />)
        ) : items.length === 0 ? (
          <Panel><EmptyState icon={<HandCoins />} title="Nothing to pay" body="Approved projects show up here." /></Panel>
        ) : (
          items.map((item) => <DisbursementCard key={item.project.id} item={item} />)
        )}
      </div>
    </>
  );
}

function AttentionSection({ data }: { data: NonNullable<ReturnType<typeof usePayoutAttention>["data"]> }) {
  const me = useMe();
  const projects = useProjects();
  const [resolving, setResolving] = useState<AttentionRefund | null>(null);
  const [rfndId, setRfndId] = useState("");
  const [cbOpen, setCbOpen] = useState(false);
  const [cbProjectId, setCbProjectId] = useState("");
  const [cbRupees, setCbRupees] = useState("");
  const [cbRef, setCbRef] = useState("");
  const [cbReason, setCbReason] = useState("");
  const retryDoer = useAction((id: string) => api.retryPayout(id, me.id), { success: "Retried transfer." });
  const retrySup = useAction((projectId: string) => api.paySupervisor(projectId, me.id), { success: "Retried supervisor transfer." });
  const chargebackAction = useAction(
    () => {
      // Exact paise from the typed rupees, never through floating point.
      const amount = parseMajorToMinor(cbRupees);
      if (amount === null || amount <= 0) throw new Error("PORTAL: Enter the chargeback amount in rupees, for example 1250.50.");
      return api.recordChargeback(cbProjectId, amount, cbRef.trim(), cbReason.trim(), me.id);
    },
    {
      success: "Chargeback recorded against held reserve.",
      onSuccess: () => {
        setCbOpen(false);
        setCbProjectId("");
        setCbRupees("");
        setCbRef("");
        setCbReason("");
      },
    },
  );
  const resolveRefund = useAction(
    (vars: { id: string; wentThrough: boolean; ref: string | null }) =>
      api.resolveStuckRefund(vars.id, vars.wentThrough, vars.ref, me.id),
    {
      success: (_r, vars) => (vars.wentThrough ? "Refund recorded as settled." : "Refund returned to the queue."),
      onSuccess: () => {
        setResolving(null);
        setRfndId("");
      },
    },
  );

  const hasIssues = data.payouts.length > 0 || data.refunds.length > 0;
  return (
    <Panel
      className="mt-5"
      title="Retry queue and reserves"
      sub={
        data.reserves
          ? `Held reserve: ${formatInr(data.reserves.held_inr)}, released: ${formatInr(data.reserves.released_inr)}${data.reserves.next_release_at ? `, next unlock ${formatDate(data.reserves.next_release_at)}` : ""}`
          : "Reserve totals are not available here yet."
      }
      actions={
        <Button size="xs" variant="outline" onClick={() => setCbOpen(true)}>
          Record chargeback
        </Button>
      }
    >
      {!hasIssues ? (
        <p className="text-[13px] text-ink-muted">No failed transfers or stuck refunds right now.</p>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {data.payouts.map((po) => (
            <li key={po.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13px]">
              <AlertTriangle className="h-4 w-4 text-danger-dot" aria-hidden="true" />
              <Code>{po.project_code ?? "Project"}</Code>
              <span className="font-semibold">{po.payee ?? (po.role === "supervisor" ? "Supervisor" : "Doer")}</span>
              <Pill tone={po.kind === "failed" ? "danger" : "warning"}>{po.kind === "failed" ? "Failed payout" : "Stuck payout"}</Pill>
              <span className="min-w-0 flex-1 text-xs text-ink-3">{po.reason}</span>
              <b className="tabular">{formatInr(po.net_inr)}</b>
              {po.kind === "failed" && po.role === "doer" && po.project_doer_id ? (
                <Button size="xs" variant="outline" loading={retryDoer.isPending} onClick={() => retryDoer.mutate(po.project_doer_id!)}>
                  <RotateCw /> Retry
                </Button>
              ) : po.kind === "failed" && po.role === "supervisor" ? (
                <Button size="xs" variant="outline" loading={retrySup.isPending} onClick={() => retrySup.mutate(po.project_id)}>
                  <RotateCw /> Retry
                </Button>
              ) : null}
            </li>
          ))}
          {data.refunds.map((rf) => (
            <li key={rf.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13px]">
              <AlertTriangle className="h-4 w-4 text-warning-dot" aria-hidden="true" />
              <Code>{rf.project_code ?? "Refund"}</Code>
              <Pill tone={rf.kind === "stuck" ? "warning" : "danger"}>{rf.kind === "stuck" ? "Stuck refund" : "Failed refund"}</Pill>
              <span className="min-w-0 flex-1 text-xs text-ink-3">{rf.reason}</span>
              <b className="tabular">{formatInr(rf.amount_inr)}</b>
              {rf.kind === "stuck" ? (
                <Button size="xs" variant="outline" onClick={() => { setRfndId(""); setResolving(rf); }}>
                  Resolve
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {resolving ? (
        <Dialog open onOpenChange={(o) => !o && setResolving(null)}>
          <DialogContent
            title="Check stuck refund in Razorpay"
            description={`${resolving.project_code ?? "Project"} · ${formatInr(resolving.amount_inr)}`}
            footer={
              <>
                <Button variant="ghost" onClick={() => setResolving(null)}>Cancel</Button>
                <Button
                  variant="outline"
                  loading={resolveRefund.isPending}
                  onClick={() => resolveRefund.mutate({ id: resolving.id, wentThrough: false, ref: null })}
                >
                  Did not go through
                </Button>
                <Button
                  variant="primary"
                  loading={resolveRefund.isPending}
                  disabled={!/^rfnd_[A-Za-z0-9]+$/.test(rfndId.trim())}
                  onClick={() => resolveRefund.mutate({ id: resolving.id, wentThrough: true, ref: rfndId.trim() })}
                >
                  Confirm settled
                </Button>
              </>
            }
          >
            <Field label="Razorpay refund ID" hint="If it succeeded in Razorpay, enter its ID (starts with rfnd_).">
              {({ id, describedBy }) => (
                <Input id={id} value={rfndId} onChange={(e) => setRfndId(e.target.value)} placeholder="rfnd_..." aria-describedby={describedBy} autoFocus />
              )}
            </Field>
          </DialogContent>
        </Dialog>
      ) : null}
      {cbOpen ? (
        <Dialog open onOpenChange={(o) => !o && setCbOpen(false)}>
          <DialogContent
            title="Record received chargeback"
            description="Draws down the project's held 90-day reserve and logs an immutable ledger entry."
            footer={
              <>
                <Button variant="ghost" onClick={() => setCbOpen(false)}>Cancel</Button>
                <Button
                  variant="primary"
                  loading={chargebackAction.isPending}
                  disabled={!cbProjectId || !((parseMajorToMinor(cbRupees) ?? 0) > 0) || cbRef.trim().length < 4 || cbReason.trim().length < 8}
                  onClick={() => chargebackAction.mutate(undefined)}
                >
                  Record chargeback
                </Button>
              </>
            }
          >
            <div className="space-y-3">
              <Field label="Project">
                {({ id }) => (
                  <select
                    id={id}
                    value={cbProjectId}
                    onChange={(e) => setCbProjectId(e.target.value)}
                    className="h-9 w-full rounded-lg border border-line-card bg-surface px-2.5 text-sm text-ink outline-none focus:border-ink"
                  >
                    <option value="">Select project</option>
                    {(projects.data ?? []).filter((pr) => pr.paid_at !== null).map((pr) => (
                      <option key={pr.id} value={pr.id}>{pr.code} · {pr.title}</option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Dispute reference" hint="From Razorpay dashboard, e.g. dp_...">
                {({ id, describedBy }) => (
                  <Input id={id} value={cbRef} onChange={(e) => setCbRef(e.target.value)} placeholder="dp_..." aria-describedby={describedBy} />
                )}
              </Field>
              <Field label="Chargeback amount (INR)">
                {({ id }) => (
                  <Input id={id} type="number" min="1" step="1" value={cbRupees} onChange={(e) => setCbRupees(e.target.value)} placeholder="e.g. 1200" />
                )}
              </Field>
              <Field label="Dispute summary">
                {({ id }) => (
                  <Input id={id} value={cbReason} onChange={(e) => setCbReason(e.target.value)} placeholder="Bank dispute code and brief context" />
                )}
              </Field>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </Panel>
  );
}

function DisbursementCard({ item }: { item: DisbursementItem }) {
  const p = item.project;
  return (
    <section className="overflow-hidden rounded-2xl border border-line-card bg-surface shadow-soft-sm">
      <header className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-5 py-3">
        <Code>{p.code}</Code>
        <CategoryBadge category={p.category} short />
        <span className="min-w-0 flex-1 truncate text-[15px] font-bold">{p.title}</span>
        <Pill tone={item.trigger === "client_approved" ? "success" : "warning"}>{item.trigger === "client_approved" ? "Client approved" : "Auto-released"} {formatRelative(item.triggered_at)}</Pill>
        <SlaClock since={item.triggered_at} target={SLA.disbursement.target} escalate={SLA.disbursement.escalate} />
      </header>
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="border-b border-line-subtle bg-surface-2 text-[11px] font-bold uppercase tracking-[0.06em] text-ink-3">
                <th className="px-5 py-2">Payee</th>
                <th className="px-3 py-2 text-right">Gross</th>
                <th className="px-3 py-2 text-right">TDS</th>
                <th className="px-3 py-2 text-right">Net payable</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-5 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {item.lines.map((l) => <LineRow key={l.project_doer_id} l={l} />)}
              {item.supervisor_line ? <SupervisorRow projectId={p.id} line={item.supervisor_line} /> : null}
            </tbody>
          </table>
        </div>
        <dl className="space-y-2 border-t border-line-subtle bg-surface-2 p-4 text-[12.5px] lg:border-l lg:border-t-0">
          <Row k="Client paid" v={<Money amount={p.quote_amount} currency={p.quote_currency} />} />
          <Row k="INR at capture" v={<Money amount={p.quote_amount_inr} />} />
          {p.credits_applied_inr ? <Row k="Credits applied" v={<Money amount={-p.credits_applied_inr} />} /> : null}
          <Row k="Doer payouts" v={<Money amount={sumMinor(item.lines.map((l) => l.gross_inr))} />} />
          {item.supervisor_line ? <Row k="Supervisor fee" v={<Money amount={item.supervisor_line.gross_inr} />} /> : null}
          <div className="border-t border-line-card pt-2" />
          <Row k="Margin" v={<b className={item.margin_inr < 0 ? "text-danger-ink" : "text-success-ink"}>{formatInr(item.margin_inr)}</b>} />
          <Row k={`Reserve (${RESERVE_PERCENT_OF_MARGIN}%)`} v={<Money amount={item.reserve_inr} />} />
        </dl>
      </div>
    </section>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-ink-3">{k}</dt>
      <dd className="tabular">{v}</dd>
    </div>
  );
}

/**
 * Paying needs a fresh authenticator check on the server before money moves. Until the
 * backend has that step-up check, live mode keeps the pay buttons off (see BACKEND-ASKS).
 */
const PAYOUTS_LIVE = env.demoMode;

function PayLater() {
  return (
    <Tip content="Paying from the portal needs a fresh authenticator check that is not available yet.">
      <span>
        <Button size="sm" variant="outline" disabled>
          <ShieldCheck /> Pay
        </Button>
      </span>
    </Tip>
  );
}

function LineRow({ l }: { l: DisbursementLine }) {
  const me = useMe();
  const { verifyStepUp } = useSession();
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [code, setCode] = useState("");
  const [stepUpErr, setStepUpErr] = useState<string | null>(null);
  const exec = useAction(
    async () => {
      const ok = await verifyStepUp(code);
      if (!ok) {
        setStepUpErr("Invalid authenticator code. Try again.");
        throw new Error("PORTAL: Invalid authenticator code.");
      }
      // The confirmed net amount guards against paying a figure the screen no longer shows.
      return api.executePayout(l.payout_id ?? l.project_doer_id, me.id, undefined, l.net_inr);
    },
    {
      success: `Paid ${l.doer_code} ${formatInr(l.net_inr)}.`,
      onSuccess: () => {
        setStepUpOpen(false);
        setCode("");
        setStepUpErr(null);
      },
    },
  );
  const crossed = l.fy_paid_before_inr <= TDS_THRESHOLD_INR && l.fy_paid_before_inr + l.gross_inr > TDS_THRESHOLD_INR;
  return (
    <tr>
      <td className="px-5 py-3">
        <div className="font-mono text-[13px] font-bold">{l.doer_code}</div>
        <div className="text-[11.5px] text-ink-3">{CATEGORIES[l.discipline].short}{l.liability_decision ? `, liability: ${l.liability_decision.replace(/_/g, " ")}` : ""}</div>
      </td>
      <td className="px-3 py-3 text-right tabular">{formatInr(l.gross_inr)}</td>
      <td className="px-3 py-3 text-right tabular">
        <Tip content={`Paid this financial year: ${formatInr(l.fy_paid_before_inr)}${crossed ? ". This payment crosses the TDS limit, so TDS is on the full amount." : ""}`}>
          <span className={crossed ? "border-b border-dashed border-warning-dot text-warning-ink" : ""}>{formatInr(l.tds_inr)}</span>
        </Tip>
      </td>
      <td className="px-3 py-3 text-right font-bold tabular">{formatInr(l.net_inr)}</td>
      <td className="px-3 py-3">
        {l.status === "paid" ? (
          <Tip content={`${l.executed_by} at ${l.executed_at ? formatDateTime(l.executed_at) : ""}, ref ${l.provider_ref}`}><span><Pill tone="success">Paid</Pill></span></Tip>
        ) : l.status === "failed" ? (
          <div><Pill tone="danger">Failed</Pill><div className="mt-0.5 max-w-[200px] text-[11px] text-danger-ink">{l.failure_reason}</div></div>
        ) : l.status === "withheld" ? (
          <Pill tone="neutral">Withheld</Pill>
        ) : (
          <Pill tone="info">Queued</Pill>
        )}
      </td>
      <td className="px-5 py-3 text-right">
        {(l.status === "queued" || l.status === "failed") && !PAYOUTS_LIVE ? (
          <PayLater />
        ) : l.status === "queued" || l.status === "failed" ? (
          <>
            <Button size="sm" variant={l.status === "failed" ? "outline" : "primary"} onClick={() => setStepUpOpen(true)}>
              {l.status === "failed" ? <><RotateCw /> Retry</> : <><ShieldCheck /> Pay</>}
            </Button>
            <Dialog open={stepUpOpen} onOpenChange={setStepUpOpen}>
              <DialogContent
                title="Confirm payout with authenticator"
                description={`Enter your 6-digit authenticator code to pay ${l.doer_code} ${formatInr(l.net_inr)}.`}
                footer={
                  <>
                    <Button variant="ghost" onClick={() => setStepUpOpen(false)}>Cancel</Button>
                    <Button variant="primary" loading={exec.isPending} disabled={code.replace(/\s+/g, "").length !== 6} onClick={() => exec.mutate(undefined)}>
                      Confirm &amp; pay
                    </Button>
                  </>
                }
              >
                <Field label="6-digit authenticator code" error={stepUpErr} required>
                  {({ id, describedBy, invalid }) => (
                    <Input
                      id={id}
                      inputMode="numeric"
                      maxLength={6}
                      value={code}
                      onChange={(e) => {
                        setStepUpErr(null);
                        setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                      }}
                      placeholder="123456"
                      aria-describedby={describedBy}
                      aria-invalid={invalid}
                      autoFocus
                    />
                  )}
                </Field>
              </DialogContent>
            </Dialog>
          </>
        ) : null}
      </td>
    </tr>
  );
}

function SupervisorRow({ projectId, line }: { projectId: string; line: SupervisorDisbursementLine }) {
  const me = useMe();
  const { verifyStepUp } = useSession();
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [code, setCode] = useState("");
  const [stepUpErr, setStepUpErr] = useState<string | null>(null);
  const exec = useAction(
    async () => {
      const ok = await verifyStepUp(code);
      if (!ok) {
        setStepUpErr("Invalid authenticator code. Try again.");
        throw new Error("PORTAL: Invalid authenticator code.");
      }
      return api.paySupervisor(projectId, me.id);
    },
    {
      success: `Paid supervisor ${line.name ?? "Supervisor"} ${formatInr(line.net_inr)}.`,
      onSuccess: () => {
        setStepUpOpen(false);
        setCode("");
        setStepUpErr(null);
      },
    },
  );
  const crossed = line.fy_paid_before_inr <= TDS_THRESHOLD_INR && line.fy_paid_before_inr + line.gross_inr > TDS_THRESHOLD_INR;
  return (
    <tr className="bg-surface-2/40">
      <td className="px-5 py-3">
        <div className="text-[13px] font-bold">{line.name ?? "Supervisor"}</div>
        <div className="text-[11.5px] text-ink-3">Supervisor share (33%)</div>
      </td>
      <td className="px-3 py-3 text-right tabular">{formatInr(line.gross_inr)}</td>
      <td className="px-3 py-3 text-right tabular">
        <Tip content={`Paid this financial year: ${formatInr(line.fy_paid_before_inr)}${crossed ? ". This payment crosses the TDS limit, so TDS is on the full amount." : ""}`}>
          <span className={crossed ? "border-b border-dashed border-warning-dot text-warning-ink" : ""}>{formatInr(line.tds_inr)}</span>
        </Tip>
      </td>
      <td className="px-3 py-3 text-right font-bold tabular">{formatInr(line.net_inr)}</td>
      <td className="px-3 py-3">
        {line.status === "paid" ? (
          <Tip content={`${line.executed_at ? formatDateTime(line.executed_at) : ""}, ref ${line.provider_ref ?? "settled"}`}>
            <span><Pill tone="success">Paid</Pill></span>
          </Tip>
        ) : line.status === "failed" ? (
          <div><Pill tone="danger">Failed</Pill><div className="mt-0.5 max-w-[200px] text-[11px] text-danger-ink">{line.failure_reason}</div></div>
        ) : line.status === "executing" ? (
          <Pill tone="warning">Sending</Pill>
        ) : (
          <Pill tone="info">Queued</Pill>
        )}
      </td>
      <td className="px-5 py-3 text-right">
        {(line.status === "queued" || line.status === "failed") && !PAYOUTS_LIVE ? (
          <PayLater />
        ) : line.status === "queued" || line.status === "failed" ? (
          <>
            <Button size="sm" variant={line.status === "failed" ? "outline" : "primary"} onClick={() => setStepUpOpen(true)}>
              {line.status === "failed" ? <><RotateCw /> Retry</> : <><ShieldCheck /> Pay</>}
            </Button>
            <Dialog open={stepUpOpen} onOpenChange={setStepUpOpen}>
              <DialogContent
                title="Confirm payout with authenticator"
                description={`Enter your 6-digit authenticator code to pay ${line.name ?? "Supervisor"} ${formatInr(line.net_inr)}.`}
                footer={
                  <>
                    <Button variant="ghost" onClick={() => setStepUpOpen(false)}>Cancel</Button>
                    <Button variant="primary" loading={exec.isPending} disabled={code.replace(/\s+/g, "").length !== 6} onClick={() => exec.mutate(undefined)}>
                      Confirm &amp; pay
                    </Button>
                  </>
                }
              >
                <Field label="6-digit authenticator code" error={stepUpErr} required>
                  {({ id, describedBy, invalid }) => (
                    <Input
                      id={id}
                      inputMode="numeric"
                      maxLength={6}
                      value={code}
                      onChange={(e) => {
                        setStepUpErr(null);
                        setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                      }}
                      placeholder="123456"
                      aria-describedby={describedBy}
                      aria-invalid={invalid}
                      autoFocus
                    />
                  )}
                </Field>
              </DialogContent>
            </Dialog>
          </>
        ) : null}
      </td>
    </tr>
  );
}
