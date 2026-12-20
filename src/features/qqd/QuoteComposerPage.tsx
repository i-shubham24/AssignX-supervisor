import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertTriangle, ArrowRight, CalendarClock, Eye, Paperclip, Send } from "lucide-react";
import { useAction, useProject, useRateBands } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { CATEGORIES, CATEGORY_SLUGS, FREE_REVISIONS, PLATFORM_SHARE_PERCENT, QUOTE_CURRENCY, QUOTE_NOTE_MAX, REVENUE_SPLIT, SLA, URGENCY } from "@/lib/config";
import { formatDateTime, formatRelative, HOUR, hoursToLabel } from "@/lib/datetime";
import { formatInr, formatMoney, parseMajorToMinor } from "@/lib/money";
import { revenueSplit } from "@/lib/margin";
import { cn } from "@/lib/cn";
import { env } from "@/lib/env";
import { isOutOfScopeCategory } from "@/lib/rest-auth";
import { AttachmentPreviewDialog, type PreviewTarget } from "@/components/portal/AttachmentPreviewDialog";
import { DemoNote, ErrorState, KeyValue, PageHeader, Panel, SlaClock } from "@/components/portal/kit";
import { CategoryBadge, Code, SideTag, StatusPill, UrgencyPill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { ChatThread } from "@/features/projects/ChatThread";
import type { CategorySlug, Project } from "@/types/domain";

export default function QuoteComposerPage() {
  const { id = "" } = useParams();
  const { data: p, isLoading, error, refetch } = useProject(id);
  if (error) return <ErrorState error={error} onRetry={() => void refetch()} />;
  if (isLoading || !p) return <div className="skeleton h-[640px] rounded-2xl" aria-busy="true" />;
  // Keyed by project so a half-typed quote never follows you to another task.
  return <Composer key={p.id} p={p} />;
}

const DURATIONS = [12, 24, 48, 72, 96, 120, 168, 240, 336];

function Composer({ p }: { p: Project }) {
  const me = useMe();
  const bands = useRateBands();
  const [amount, setAmount] = useState("");
  const [duration, setDuration] = useState<string>("72");
  const [note, setNote] = useState(p.quote_note ?? "");
  const [changing, setChanging] = useState(false);
  const [nextCategory, setNextCategory] = useState<CategorySlug>(p.category);
  const [declineReason, setDeclineReason] = useState("Academic or coursework task (out of scope per service terms).");
  const [declineOpen, setDeclineOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  // INR only for now (PM decision).
  const currency = QUOTE_CURRENCY;

  // A paid change (PRD 9.4) is its own record; the original quote never changes.
  const openChange = (p.change_requests ?? []).find((c) => c.status === "awaiting_quote" || c.status === "quoted") ?? null;
  const changeQuoted = openChange?.status === "quoted" && !changing;
  const isPaidRevisionTarget =
    p.status === "delivered" && !changeQuoted && (p.revision_count >= FREE_REVISIONS + (p.extra_free_revisions ?? 0) || Boolean(openChange));

  const recategorize = useAction(
    () => api.changeProjectCategory(p.id, nextCategory, me.id),
    { success: () => `Category updated to ${CATEGORIES[nextCategory].label}.` },
  );
  const decline = useAction(
    () => api.declineProject(p.id, declineReason, me.id),
    { success: "Project declined as out of scope.", onSuccess: () => setDeclineOpen(false) },
  );

  const send = useAction(
    () => {
      const minor = parseMajorToMinor(amount);
      if (minor === null || minor <= 0) throw new Error("PORTAL: Enter the quote in INR, for example 12000.");
      const payload = { amount: minor, currency, delivery_duration_hours: Number(duration), note };
      return isPaidRevisionTarget ? api.sendPaidRevisionQuote(p.id, payload, me.id) : api.sendQuote(p.id, payload, me.id, undefined, p.quote_version ?? 0);
    },
    { success: () => (isPaidRevisionTarget ? "Paid revision quote sent to the client." : p.status === "awaiting_payment" ? "Quote updated. The client is told." : "Quote sent to the client."), onSuccess: () => setChanging(false) },
  );
  const reopen = useAction(() => api.reopenQuote(p.id, me.id), { success: "Back in the quote queue." });
  const pay = useAction(() => api.demo.clientPays(p.id), { success: "Demo: client paid. Project moved to assignment." });

  const minor = parseMajorToMinor(amount);
  const split = minor !== null && minor > 0 ? revenueSplit(minor) : null;
  const expiry = p.deadline_utc ? new Date(new Date(p.deadline_utc).getTime() - Number(duration) * HOUR) : null;
  const expiryPast = expiry ? expiry.getTime() <= Date.now() : false;

  const relevant = useMemo(() => (bands.data ?? []).filter((b) => b.category === p.category && b.currency === currency), [bands.data, p.category, currency]);

  const expired = p.status === "awaiting_payment" && p.quote_expires_at !== null && new Date(p.quote_expires_at).getTime() <= Date.now();
  const cancelledExpired = p.status === "cancelled" && p.cancellation_reason === "quote_expired";
  const quoted = p.status !== "awaiting_quote" && !isPaidRevisionTarget && !changing && !changeQuoted;

  return (
    <>
      <PageHeader
        back={{ to: "/quotes", label: "Quotes" }}
        eyebrow={
          <>
            <Code>{p.code}</Code>
            <CategoryBadge category={p.category} raw={p.category_raw} />
            <UrgencyPill urgency={p.urgency} hideStandard />
            <StatusPill status={p.status} />
            {!quoted ? <SlaClock since={p.requeued_at ?? p.created_at} target={SLA.quote.target} escalate={SLA.quote.escalate} /> : null}
          </>
        }
        title={p.title}
        sub={<>Client: <b className="text-ink-2">{p.client.display_name}</b> · {p.client.segment} · {p.client.country} · {p.client.projects_count} previous project{p.client.projects_count === 1 ? "" : "s"} · quotes in <b>{currency}</b></>}
      />

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          <Panel title="Task details">
            <p className="prose-plain text-[14px] leading-relaxed text-ink-2">{p.description}</p>
            {(p.out_of_scope || isOutOfScopeCategory(p.category_raw) || /\b(homework|assignment|coursework|exam|dissertation|thesis|essay)\b/i.test(`${p.title} ${p.description}`)) ? (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-warning-dot/40 bg-warning-bg p-3 text-[13px] font-medium text-warning-ink">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Possible out-of-scope academic or security request. Review and decline if it breaches service terms.</span>
              </div>
            ) : null}
            {p.category_answers.length ? (
              <dl className="mt-4 divide-y divide-line-subtle rounded-xl border border-line-card">
                {p.category_answers.map((a) => (
                  <div key={a.question} className="grid grid-cols-1 gap-0.5 px-3 py-2 text-[13px] sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] sm:gap-3">
                    <dt className="text-ink-3">{a.question}</dt>
                    <dd className="font-medium">{a.answer}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <KeyValue
              className="mt-4 grid-cols-2 sm:grid-cols-3"
              cols={3}
              items={[
                { k: "Deadline", v: p.deadline_utc ? formatDateTime(p.deadline_utc) : "None given" },
                { k: "Urgency", v: URGENCY[p.urgency].label },
                { k: "Submitted", v: formatRelative(p.created_at) },
              ]}
            />
            {p.attachments.length ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {p.attachments.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setPreview({ id: a.id, filename: a.filename, mime_type: a.mime_type, size_bytes: a.size_bytes, scan_status: a.scan_status, download_url: a.download_url, subtitle: `${a.kind} attachment` })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line-card bg-surface-2 px-2.5 py-1.5 text-[13px] font-medium hover:border-line"
                  >
                    <Paperclip className="h-3.5 w-3.5 text-ink-3" aria-hidden="true" />
                    {a.filename}
                    <Eye className="h-3.5 w-3.5 text-ink-3" aria-hidden="true" />
                  </button>
                ))}
              </div>
            ) : null}
            {p.status === "awaiting_quote" ? (
              <div className="mt-4 rounded-xl border border-line-card bg-surface-2 p-3 text-[13px] space-y-2.5">
                {p.category === "other" ? (
                  <p className="font-semibold text-info-ink">Set an internal discipline before quoting, or decline academic / cyber-security work.</p>
                ) : null}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[200px] flex-1">
                    <Field label="Discipline category">
                      {({ id }) => (
                        <Select
                          id={id}
                          value={nextCategory}
                          onChange={(v) => setNextCategory(v as CategorySlug)}
                          options={CATEGORY_SLUGS.map((slug) => ({ value: slug, label: CATEGORIES[slug].label }))}
                        />
                      )}
                    </Field>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={nextCategory === p.category}
                    loading={recategorize.isPending}
                    onClick={() => recategorize.mutate(undefined)}
                  >
                    Save category
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setDeclineOpen((o) => !o)}>
                    Decline out-of-scope
                  </Button>
                </div>
                {declineOpen ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-line-subtle pt-2.5">
                    <Input
                      value={declineReason}
                      onChange={(e) => setDeclineReason(e.target.value)}
                      placeholder="Reason shown in cancellation log"
                      className="min-w-[220px] flex-1"
                    />
                    <Button size="sm" variant="danger" disabled={declineReason.trim().length < 10} loading={decline.isPending} onClick={() => decline.mutate(undefined)}>
                      Confirm decline
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </Panel>
          <section className="flex h-[70vh] flex-col xl:h-[460px] overflow-hidden rounded-2xl border border-line-card bg-surface shadow-soft-sm">
            <div className="flex items-center justify-between border-b border-line-subtle px-4 py-2.5">
              <span className="text-[13px] font-bold">Chat with client</span>
              <SideTag side="client" />
            </div>
            <ChatThread project={p} channel="client" className="flex-1" />
          </section>
        </div>

        <div className="space-y-4 xl:sticky xl:top-3">
          <Panel title="Price guide" sub="Guide only. The client never sees it.">
            {bands.isLoading ? (
              <div className="skeleton h-24" />
            ) : relevant.length === 0 ? (
              <p className="text-sm text-ink-3">No price guide for {CATEGORIES[p.category].label} in {currency}.</p>
            ) : (
              <ul className="space-y-2.5">
                {relevant.map((b) => (
                  <li key={b.id}>
                    <div className="text-[12.5px] font-semibold">{b.scope_band}</div>
                    <div className="mt-1 flex items-center gap-2 text-[12px] tabular">
                      <span className="text-ink-3">{formatMoney(b.low, currency)}</span>
                      <span className="relative h-1.5 flex-1 rounded-full bg-subtle">
                        <span className="absolute inset-y-0 rounded-full bg-primary/30" style={{ left: "0%", right: "0%" }} />
                        <span className="absolute -top-1 h-3.5 w-1 rounded-full bg-primary" style={{ left: `${((b.typical - b.low) / Math.max(1, b.high - b.low)) * 100}%` }} />
                      </span>
                      <span className="text-ink-3">{formatMoney(b.high, currency)}</span>
                    </div>
                    <div className="mt-0.5 text-center text-[13px] font-bold">{formatMoney(b.typical, currency)} typical</div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {changeQuoted && openChange ? (
            <Panel title="Paid change quote sent" tone="client">
              <KeyValue
                items={[
                  { k: "Change quote", v: openChange.quote_amount_inr !== null ? formatInr(openChange.quote_amount_inr) : "" },
                  { k: "Delivery", v: openChange.delivery_duration_hours ? hoursToLabel(openChange.delivery_duration_hours) : "" },
                  { k: "Original quote", v: p.quote_amount_inr !== null ? `${formatInr(p.quote_amount_inr)} (unchanged)` : "" },
                ]}
              />
              <p className="mt-3 text-[13px] text-ink-3">{openChange.details}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="primary" onClick={() => setChanging(true)}>Change this quote</Button>
                <Button asChild variant="outline">
                  <Link to={`/projects/${p.id}`}>Open project <ArrowRight /></Link>
                </Button>
              </div>
              {env.demoMode ? (
                <DemoNote className="mt-3">
                  Simulate:
                  <Button size="xs" variant="outline" loading={pay.isPending} onClick={() => pay.mutate(undefined)}>Client pays the change</Button>
                </DemoNote>
              ) : null}
            </Panel>
          ) : quoted ? (
            <Panel title={expired ? "Quote expired" : cancelledExpired ? "Cancelled: quote expired" : "Quote sent"} tone={expired || cancelledExpired ? "warning" : "client"}>
              <KeyValue
                items={[
                  { k: "Client quote", v: p.quote_amount_inr !== null ? formatInr(p.quote_amount_inr) : "" },
                  { k: "Delivery", v: p.delivery_duration_hours ? hoursToLabel(p.delivery_duration_hours) : "" },
                  { k: "Expires", v: p.quote_expires_at ? formatDateTime(p.quote_expires_at) : "No expiry" },
                ]}
              />
              {p.quote_amount_inr ? <SplitBox quoteInr={p.quote_amount_inr} className="mt-3" /> : null}
              {expired ? <p className="mt-3 text-[13px] text-warning-ink">The client can't pay an expired quote. It cancels itself 24 hours after expiry.</p> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                {p.status === "awaiting_payment" && !expired ? (
                  <Button variant="primary" onClick={() => setChanging(true)}>Change quote</Button>
                ) : null}
                {expired || cancelledExpired ? (
                  <Button variant="primary" loading={reopen.isPending} onClick={() => reopen.mutate(undefined)}>Reopen for a new quote</Button>
                ) : null}
                <Button asChild variant="outline">
                  <Link to={`/projects/${p.id}`}>Open project <ArrowRight /></Link>
                </Button>
              </div>
              {env.demoMode && p.status === "awaiting_payment" && !expired ? (
                <DemoNote className="mt-3">
                  Simulate:
                  <Button size="xs" variant="outline" loading={pay.isPending} onClick={() => pay.mutate(undefined)}>Client pays</Button>
                </DemoNote>
              ) : null}
            </Panel>
          ) : (
            <Panel title={isPaidRevisionTarget ? "Set paid revision quote" : changing ? "Change the quote" : "Set the quote"} actions={changing ? <Button size="xs" variant="ghost" onClick={() => setChanging(false)}>Cancel</Button> : null}>
              {isPaidRevisionTarget && p.client_revision_reason ? (
                <p className="mb-3 rounded-xl bg-warning-bg p-3 text-[13px] text-warning-ink">
                  <b>Revision request (free limit reached):</b> {p.client_revision_reason}
                </p>
              ) : null}
              <div className="space-y-4">
                <Field label={`Client quote (${currency})`} required hint="One fixed price, paid upfront.">
                  {({ id, describedBy }) => (
                    <div className="relative">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[13px] font-semibold text-ink-3">{currency}</span>
                      <Input id={id} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" className="pl-12 text-[15px] font-semibold tabular" aria-describedby={describedBy} />
                    </div>
                  )}
                </Field>
                <Field label="Delivery duration" required hint="Working time needed. Sets the quote expiry.">
                  {({ id }) => <Select id={id} value={duration} onChange={setDuration} options={DURATIONS.map((h) => ({ value: String(h), label: hoursToLabel(h) }))} />}
                </Field>
                <Field label="Coordinator note" hint={`Optional. ${note.length}/${QUOTE_NOTE_MAX}`} aside={<SideTag side="client" />}>
                  {({ id, describedBy }) => <Textarea id={id} value={note} maxLength={QUOTE_NOTE_MAX} onChange={(e) => setNote(e.target.value)} rows={3} aria-describedby={describedBy} placeholder="For example: editable source files included." />}
                </Field>

                <div className={cn("rounded-xl border p-3 text-[12.5px]", expiryPast ? "border-danger-dot/40 bg-danger-bg" : "border-line-card bg-surface-2")}>
                  <div className="flex items-center gap-2 font-semibold">
                    {expiryPast ? <AlertTriangle className="h-4 w-4 text-danger-ink" /> : <CalendarClock className="h-4 w-4 text-ink-3" />}
                    {expiry ? (expiryPast ? "Too long to meet the deadline" : `Quote expires ${formatDateTime(expiry)}`) : "No deadline, so the quote does not expire"}
                  </div>
                  {expiryPast ? <p className="mt-1 text-ink-muted">Shorten the duration or check the deadline with the client.</p> : null}
                </div>

                {split ? <SplitBox quoteInr={minor ?? 0} /> : null}

                <Button variant="primary" size="lg" className="w-full" disabled={expiryPast || !amount} loading={send.isPending} onClick={() => send.mutate(undefined)}>
                  <Send /> Send quote
                </Button>
                <p className="text-center text-[13px] text-ink-3">The client sees you as Coordinator.</p>
              </div>
            </Panel>
          )}
        </div>
      </div>
      <AttachmentPreviewDialog item={preview} open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)} />
    </>
  );
}

/** Where the client's money goes: supervisor, doer pool and AssignX, in INR. */
function SplitBox({ quoteInr, className }: { quoteInr: number; className?: string }) {
  const split = revenueSplit(quoteInr);
  return (
    <div className={`rounded-xl border border-line-card p-3 text-[12.5px] ${className ?? ""}`}>
      <div className="mb-2 flex items-center justify-between">
        <span className="font-medium text-ink-3">How it splits</span>
        <SideTag side="internal" />
      </div>
      <div className="grid grid-cols-3 gap-2 tabular">
        <span><span className="block text-ink-3">Supervisor {REVENUE_SPLIT.supervisor}%</span>{formatInr(split.supervisor)}</span>
        <span><span className="block text-ink-3">Doer pool {REVENUE_SPLIT.doer}%</span>{formatInr(split.doer)}</span>
        <span><span className="block text-ink-3">AssignX {PLATFORM_SHARE_PERCENT}%</span><b>{formatInr(split.platform)}</b></span>
      </div>
      <p className="mt-2 text-[12.5px] text-ink-3">All doers on the project share the doer pool.</p>
    </div>
  );
}
