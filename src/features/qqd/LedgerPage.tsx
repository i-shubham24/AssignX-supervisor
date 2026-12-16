import { useState } from "react";
import { Lock } from "lucide-react";
import { useAuditLog, useLedger } from "@/api/hooks";
import { PageHeader, Panel, Segmented } from "@/components/portal/kit";
import { QueueTable } from "@/components/portal/QueueTable";
import { Code, Pill } from "@/components/portal/pills";
import { Input } from "@/components/ui/field";
import { KpiStrip } from "@/features/overview/widgets";
import { formatDateTime } from "@/lib/datetime";
import { formatInr, formatMoney, sumMinor } from "@/lib/money";
import type { LedgerEntry } from "@/types/domain";

const TYPE: Record<LedgerEntry["type"], { label: string; tone: React.ComponentProps<typeof Pill>["tone"]; sign: 1 | -1 }> = {
  payment_captured: { label: "Payment captured", tone: "success", sign: 1 },
  refund_executed: { label: "Refund", tone: "danger", sign: -1 },
  payout_executed: { label: "Payout executed", tone: "info", sign: -1 },
  reserve_held: { label: "Reserve held", tone: "warning", sign: -1 },
  reserve_released: { label: "Reserve released", tone: "success", sign: 1 },
  chargeback: { label: "Chargeback", tone: "danger", sign: -1 },
  credits_applied: { label: "Credits applied", tone: "neutral", sign: -1 },
};

/** Money in, money out, margin, and append-only audit trail (BR-031, FR-SV-004). */
export default function LedgerPage() {
  const [projectFilter, setProjectFilter] = useState("");
  const trimmedFilter = projectFilter.trim() || undefined;
  const { data, isLoading } = useLedger(trimmedFilter);
  const audit = useAuditLog();
  const [view, setView] = useState<"ledger" | "audit">("ledger");
  const rows = data ?? [];
  const auditRows = audit.data ?? [];
  const sum = (t: LedgerEntry["type"]) => sumMinor(rows.filter((r) => r.type === t).map((r) => r.inr_equivalent));
  return (
    <>
      <PageHeader
        title="Transactions"
        sub="Every payment in, payout, reserve movement and privileged audit action."
        actions={<Pill tone="neutral"><Lock className="h-3 w-3" /> Read only</Pill>}
      />
      <KpiStrip
        loading={isLoading}
        items={[
          { label: "Captured", value: formatInr(sum("payment_captured")), foot: "INR at payment rate" },
          { label: "Payouts", value: formatInr(sum("payout_executed")), foot: "Net of TDS" },
          { label: "Refunds", value: formatInr(sum("refund_executed")) },
          { label: "Reserve held", value: formatInr(sum("reserve_held") - sum("reserve_released") - sum("chargeback")), foot: "Released 90d after approval" },
        ]}
      />
      <div className="mt-5 mb-3 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          aria-label="Ledger view"
          value={view}
          onChange={setView}
          options={[
            { value: "ledger", label: "Ledger entries", count: rows.length },
            { value: "audit", label: "Audit log", count: auditRows.length },
          ]}
        />
        {view === "ledger" ? (
          <Input
            aria-label="Filter by project code"
            className="w-48"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            placeholder="Filter by project (e.g. AX-001219)"
          />
        ) : null}
      </div>
      {view === "ledger" ? (
        <Panel padded={false}>
          <QueueTable
            caption="Transactions"
            rows={isLoading ? undefined : rows}
            loading={isLoading}
            rowKey={(r) => r.id}
            empty={{ title: "No entries yet" }}
            columns={[
              { key: "t", header: "When", width: "155px", sort: (r) => r.created_at, cell: (r) => <span className="text-[12.5px] text-ink-muted">{formatDateTime(r.created_at)}</span> },
              { key: "y", header: "Type", width: "150px", cell: (r) => <Pill tone={TYPE[r.type].tone}>{TYPE[r.type].label}</Pill> },
              { key: "p", header: "Project", width: "110px", cell: (r) => <Code>{r.project_code}</Code> },
              { key: "rec", header: "Recipient", width: "130px", cell: (r) => <span className="text-[12.5px] text-ink-2">{r.recipient ?? "Portal"}</span> },
              { key: "a", header: "Amount", align: "right", cell: (r) => <span className="tabular font-semibold">{formatMoney(r.amount * TYPE[r.type].sign, r.currency)}</span> },
              { key: "tds", header: "Gross / TDS", width: "160px", align: "right", cell: (r) => r.gross_inr ? <span className="text-[12px] tabular text-ink-muted">{formatInr(r.gross_inr)} / {formatInr(r.tds_inr ?? 0)}</span> : <span className="text-ink-3">-</span> },
              { key: "o", header: "By", width: "140px", cell: (r) => <span className="text-[12.5px]">{r.actor}</span> },
              { key: "r", header: "Reference", width: "150px", cell: (r) => <span className="font-mono text-[11.5px] text-ink-3">{r.reversal_of ? `rev ${r.reversal_of}` : (r.provider_ref ?? "")}</span> },
            ]}
          />
        </Panel>
      ) : (
        <Panel padded={false}>
          <QueueTable
            caption="Audit log"
            rows={audit.isLoading ? undefined : auditRows}
            loading={audit.isLoading}
            rowKey={(r) => r.id}
            empty={{ title: "No privileged actions recorded yet" }}
            columns={[
              { key: "t", header: "When", width: "155px", sort: (r) => r.created_at, cell: (r) => <span className="text-[12.5px] text-ink-muted">{formatDateTime(r.created_at)}</span> },
              { key: "who", header: "Actor", width: "160px", cell: (r) => <span className="text-[12.5px] font-medium">{r.actor_label} ({r.role.toUpperCase()})</span> },
              { key: "act", header: "Action", width: "170px", cell: (r) => <Code>{r.action}</Code> },
              { key: "tgt", header: "Target", width: "150px", cell: (r) => <span className="font-mono text-[11.5px]">{r.target_type}:{r.target_id}</span> },
              { key: "diff", header: "Transition", cell: (r) => <span className="text-[12px] text-ink-muted">{r.before ?? "none"} -&gt; {r.after ?? "none"}</span> },
            ]}
          />
        </Panel>
      )}
    </>
  );
}
