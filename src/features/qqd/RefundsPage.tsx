import { useState } from "react";
import { Download, ReceiptText } from "lucide-react";
import { Link } from "react-router-dom";
import { useAction, useProjects, useRefunds } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe, useSession } from "@/providers/session";
import { EmptyState, ErrorState, KeyValue, Money, PageHeader, Panel } from "@/components/portal/kit";
import { CategoryBadge, Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { triggerFileDownload } from "@/lib/attachment-files";
import { formatDateTime, formatRelative } from "@/lib/datetime";
import { formatInr } from "@/lib/money";
import type { RefundRequest } from "@/types/domain";

const LIABILITY: Record<string, string> = {
  not_at_fault: "Not at fault: doer paid in full",
  partial: "Partly at fault: partial payout",
  at_fault: "At fault: payout withheld",
  company_process: "Our error: doer still paid",
};

/**
 * Refunds approved by Support, awaiting execution (PRD 6.6, 11.1). Only QQD moves
 * money; the role that investigated never executes.
 */
export default function RefundsPage() {
  const { data, isLoading, error, refetch } = useRefunds();
  const projects = useProjects().data ?? [];
  const waiting = (data ?? []).filter((r) => r.status === "awaiting_execution");
  const done = (data ?? []).filter((r) => r.status !== "awaiting_execution");
  const isPreDoer = (r: RefundRequest) => {
    const proj = projects.find((p) => p.id === r.project.id);
    if (!proj) return false;
    return !proj.doers.some((d) => d.status === "accepted" || d.status === "completed");
  };
  return (
    <>
      <PageHeader title="Refunds" sub="Refunds Support has approved." />
      {error ? (
        <Panel><ErrorState error={error} onRetry={() => void refetch()} /></Panel>
      ) : isLoading ? (
        <div className="skeleton h-48 rounded-2xl" />
      ) : waiting.length === 0 ? (
        <Panel><EmptyState icon={<ReceiptText />} title="No refunds waiting" body="Approved refunds show up here." /></Panel>
      ) : (
        <div className="space-y-4">{waiting.map((r) => <RefundCard key={r.id} r={r} preDoer={isPreDoer(r)} />)}</div>
      )}
      {done.length ? (
        <Panel className="mt-6" title="Done" padded={false}>
          <ul className="divide-y divide-line-subtle">
            {done.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
                <Code>{r.project.code}</Code>
                <span className="min-w-0 flex-1 truncate font-semibold">{r.project.title}</span>
                <Money amount={r.amount} currency={r.currency} />
                <span className="text-[13px] text-ink-3">{r.executed_by}, {r.executed_at ? formatRelative(r.executed_at) : ""}</span>
                <Pill tone={r.status === "rejected" ? "neutral" : "success"}>
                  {r.status === "rejected" ? "Rejected" : "Refunded"}
                </Pill>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </>
  );
}

function RefundCard({ r, preDoer }: { r: RefundRequest; preDoer: boolean }) {
  const me = useMe();
  const { verifyStepUp } = useSession();
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [stepUpError, setStepUpError] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const exec = useAction(
    async () => {
      const ok = await verifyStepUp(totpCode);
      if (!ok) {
        setStepUpError("Invalid authenticator code. Try again.");
        throw new Error("PORTAL: Invalid authenticator code.");
      }
      return api.executeRefund(r.id, me.id, undefined, r.amount);
    },
    {
      success: "Refund started. The project is now cancelled.",
      onSuccess: () => {
        setStepUpOpen(false);
        setTotpCode("");
        setStepUpError(null);
      },
    },
  );
  const reject = useAction(() => api.rejectRefund(r.id, rejectReason, me.id), {
    success: "Refund rejected.",
    onSuccess: () => {
      setRejectOpen(false);
      setRejectReason("");
    },
  });
  const exportPack = useAction(
    async () => {
      const pack = await api.fetchChargebackEvidence(r.project.id, me.id);
      triggerFileDownload(new Blob([JSON.stringify(pack, null, 2)], { type: "application/json;charset=utf-8" }), `chargeback-${r.project.code}.json`);
      return pack;
    },
    { success: `Downloaded evidence bundle for ${r.project.code}.` },
  );
  return (
    <section className="rounded-2xl border border-line-card bg-surface p-5 shadow-soft-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Code>{r.project.code}</Code>
        <CategoryBadge category={r.project.category} short />
        <span className="text-[15px] font-bold">{r.project.title}</span>
        <Pill tone={r.kind === "full" ? "danger" : "warning"} dot={false} className="ml-auto">{r.kind === "full" ? "Full refund" : "Partial refund"}</Pill>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_240px]">
        <div>
          <p className="rounded-xl bg-surface-2 p-3 text-[13px] leading-relaxed text-ink-2">{r.recommendation}</p>
          <KeyValue
            className="mt-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3"
            cols={3}
            items={[
              { k: "Ticket", v: <Link to="/tickets" className="font-mono text-[13px] hover:underline">{r.ticket_reference}</Link> },
              { k: "Recommended by", v: r.recommended_by },
              { k: "Approved", v: formatDateTime(r.approved_at) },
              {
                k: "Doer fault",
                v: r.liability_decision
                  ? `${LIABILITY[r.liability_decision]}${r.liability_decided_by ? ` (${r.liability_decided_by})` : ""}`
                  : preDoer
                    ? "No doer assigned (company process)"
                    : "Waiting for the supervisor",
              },
              { k: "Client paid", v: <Money amount={r.project.quote_amount} currency={r.project.quote_currency} /> },
              ...(r.gateway_fee_inr ? [{ k: "Gateway fee deduction", v: formatInr(r.gateway_fee_inr) }] : []),
              ...(r.credits_restored_inr ? [{ k: "Credits restored", v: formatInr(r.credits_restored_inr) }] : []),
              ...(r.credit_note_number ? [{ k: "Credit note", v: <span className="font-mono text-[13px]">{r.credit_note_number}</span> }] : []),
            ]}
          />
          <div className="mt-3">
            <Button size="xs" variant="outline" loading={exportPack.isPending} onClick={() => exportPack.mutate(undefined)}>
              <Download /> Chargeback evidence pack
            </Button>
          </div>
        </div>
        <div className="flex flex-col justify-between rounded-xl border border-line-card bg-surface-2 p-4">
          <div>
            <div className="text-[13px] text-ink-3">Refund amount</div>
            <div className="mt-1 text-[26px] font-bold tabular"><Money amount={r.amount} currency={r.currency} /></div>
            <p className="mt-1 text-[13px] text-ink-3">In the client's currency.</p>
          </div>
          {!r.liability_decision && !preDoer ? <p className="mt-3 text-[13px] font-semibold text-warning-ink">The supervisor must decide doer fault first.</p> : null}
          {!r.liability_decision && preDoer ? <p className="mt-3 text-[13px] text-ink-3">Pre-doer refund: no supervisor decision needed.</p> : null}
          <div className="mt-4 flex flex-col gap-2">
            <Button variant="primary" disabled={!r.liability_decision && !preDoer} onClick={() => setStepUpOpen(true)}>
              Issue refund
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRejectOpen(true)}>
              Reject refund
            </Button>
          </div>
        </div>
      </div>
      <Dialog open={stepUpOpen} onOpenChange={setStepUpOpen}>
        <DialogContent
          title="Confirm with authenticator"
          description={`Enter your 6-digit authenticator code before issuing ${r.project.code} refund.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setStepUpOpen(false)}>Cancel</Button>
              <Button variant="primary" loading={exec.isPending} disabled={totpCode.replace(/\s+/g, "").length !== 6} onClick={() => exec.mutate(undefined)}>
                Confirm &amp; issue
              </Button>
            </>
          }
        >
          <Field label="6-digit authenticator code" error={stepUpError} required>
            {({ id, describedBy, invalid }) => (
              <Input
                id={id}
                inputMode="numeric"
                maxLength={6}
                value={totpCode}
                onChange={(e) => {
                  setStepUpError(null);
                  setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6));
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
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent
          title="Reject refund request"
          description="Explain why this refund request is declined."
          footer={
            <>
              <Button variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
              <Button variant="danger" loading={reject.isPending} disabled={rejectReason.trim().length < 10} onClick={() => reject.mutate(undefined)}>
                Reject refund
              </Button>
            </>
          }
        >
          <Field label="Reason" required>
            {({ id }) => <Textarea id={id} rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} autoFocus />}
          </Field>
        </DialogContent>
      </Dialog>
    </section>
  );
}
