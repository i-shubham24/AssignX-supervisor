import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, BadgeCheck, Flag, HandCoins, Link2, MessageSquareWarning, Phone, RotateCcw, ShieldAlert, UserPlus } from "lucide-react";
import { useMe } from "@/providers/session";
import { useActivity, useDisbursements, useEscalations, useHeld, useLanguageFlags, useMyTraining, useOperators, useProjects, useQuality, useRecheck, useRefunds, useResumeReviews, useTickets, useVerification } from "@/api/hooks";
import { formatRelative, HOUR } from "@/lib/datetime";
import { PLATFORM_SHARE_PERCENT, REVENUE_SPLIT, SLA, TICKET_PRIORITY, TICKET_STATUS, URGENCY } from "@/lib/config";
import { readSla } from "@/lib/sla";
import { formatInr, sumMinor } from "@/lib/money";
import { revenueSplit } from "@/lib/margin";
import { PageHeader, Panel, Segmented, SlaClock, EmptyState } from "@/components/portal/kit";
import { useNow } from "@/lib/use-now";
import { Code, Pill, CategoryBadge, PriorityText } from "@/components/portal/pills";
import { SplitBar } from "@/components/portal/charts";
import { Button } from "@/components/ui/button";
import type { ActivityEvent } from "@/types/domain";
import { isActive, isAssignmentQueue, isQc, isQuoteQueue, isSourcing, isUnderway, needsWorkingLink, openFlags } from "@/features/projects/queues";
import { cn } from "@/lib/cn";
import { dueByHour } from "./due-hours";
import { DueChart, HeroCard, KpiStrip, ProjectCard, TodoList, type TodoItem } from "./widgets";

export default function OverviewPage() {
  const me = useMe();
  if (me.segment === "qqd") return <QqdOverview />;
  if (me.segment === "support") return <SupportOverview />;
  return <SupervisorOverview />;
}

/** Share of open items still on time. Drives the hero gauge. */
function onTimeShare(readings: (ReturnType<typeof readSla> | null)[]): number {
  const live = readings.filter(Boolean);
  if (!live.length) return 100;
  return (live.filter((r) => r!.state === "ok" || r!.state === "due_soon").length / live.length) * 100;
}

/* Supervisor --------------------------------------------------------- */

function SupervisorOverview() {
  const me = useMe();
  const projects = useProjects();
  const held = useHeld();
  const verification = useVerification();
  const myTraining = useMyTraining();
  const now = useNow();

  const mine = useMemo(() => (projects.data ?? []).filter((p) => p.supervisor_id === me.id), [projects.data, me.id]);
  const heldMine = (held.data ?? []).filter((h) => mine.some((p) => p.id === h.project.id));
  const onboarding = (verification.data ?? []).filter((v) => v.stage === "supervisor_call" && v.assigned_supervisor_id === me.id);

  const readings = [
    ...mine.filter(isSourcing).map((p) => readSla(p.supervisor_assigned_at, SLA.sourcing.target, SLA.sourcing.escalate, now)),
    ...mine.filter(isQc).map((p) => readSla(p.progress_updated_at, SLA.qc.target, SLA.qc.escalate, now)),
    ...heldMine.map((h) => readSla(h.message.created_at, SLA.moderation.target, SLA.moderation.escalate, now)),
  ];
  const due = dueByHour(
    [
      ...mine.filter(isSourcing).map((p) => new Date(p.supervisor_assigned_at ?? p.updated_at).getTime() + SLA.sourcing.target),
      ...mine.filter(isQc).map((p) => new Date(p.progress_updated_at ?? p.updated_at).getTime() + SLA.qc.target),
      ...heldMine.map((h) => new Date(h.message.created_at).getTime() + SLA.moderation.target),
      ...mine.filter(isActive).flatMap((p) => (p.deadline_utc ? [new Date(p.deadline_utc).getTime()] : [])),
      ...mine.flatMap((p) => openFlags(p).map((f) => new Date(f.raised_at).getTime() + SLA.firstFlagResponse)),
    ],
    now,
  );

  const todos: TodoItem[] = [];
  for (const p of mine) {
    for (const f of openFlags(p)) {
      todos.push({
        key: f.id,
        track: "client",
        icon: <Flag />,
        tone: "danger",
        code: p.code,
        title: `Reply to the client's ${f.reason.replace("_", " ")} flag`,
        detail: f.detail,
        due: <SlaClock since={f.raised_at} target={SLA.firstFlagResponse} escalate={SLA.firstFlagResponse * 1.5} />,
        to: `/projects/${p.id}`,
        cta: "Reply",
      });
    }
  }
  if (heldMine.length) {
    const oldest = heldMine[0]!;
    todos.push({
      key: "held",
      track: oldest.message.channel === "client" ? "client" : "dolancer",
      icon: <ShieldAlert />,
      tone: "warning",
      title: `${heldMine.length} message${heldMine.length === 1 ? "" : "s"} on hold`,
      detail: "Approve or remove them.",
      due: <SlaClock since={oldest.message.created_at} target={SLA.moderation.target} escalate={SLA.moderation.escalate} />,
      to: "/moderation",
      cta: "Review",
    });
  }
  for (const p of mine.filter(needsWorkingLink)) {
    todos.push({
      key: `wl-${p.id}`,
      track: "dolancer",
      icon: <Link2 />,
      tone: "warning",
      code: p.code,
      title: "Add the workspace link",
      detail: "The doer cannot start without it.",
      to: `/projects/${p.id}`,
      cta: "Add link",
    });
  }
  for (const p of mine.filter((x) => isUnderway(x) && x.progress_updated_at && now - new Date(x.progress_updated_at).getTime() > SLA.progressStale)) {
    todos.push({
      key: `st-${p.id}`,
      track: "dolancer",
      icon: <AlertTriangle />,
      tone: "info",
      code: p.code,
      title: "Update progress",
      detail: `Last update ${formatRelative(p.progress_updated_at!, now)}`,
      to: `/projects/${p.id}`,
      cta: "Update",
    });
  }
  for (const p of mine.filter((x) => x.status === "delivered" && x.delivered_at && !x.payout_released_at && now - new Date(x.delivered_at).getTime() > SLA.silentRelease)) {
    todos.push({
      key: `rel-${p.id}`,
      track: "client",
      icon: <HandCoins />,
      tone: "info",
      code: p.code,
      title: "Release the payout",
      detail: "No reply from the client in 14 days.",
      to: `/projects/${p.id}`,
      cta: "Release",
    });
  }

  if (onboarding.length) {
    todos.push({
      key: "onboarding",
      icon: <UserPlus />,
      tone: "info",
      title: `${onboarding.length} new doer${onboarding.length === 1 ? "" : "s"} to call`,
      detail: "Book the onboarding call.",
      to: "/onboarding",
      cta: "Open",
    });
  }
  const pendingTraining = (myTraining.data ?? []).filter((m) => m.assigned_to_me && !m.done_by_me);
  if (pendingTraining.length) {
    todos.push({
      key: "training",
      icon: <BadgeCheck />,
      tone: "info",
      title: `${pendingTraining.length} training module${pendingTraining.length === 1 ? "" : "s"} assigned`,
      detail: "From the quality team.",
      to: "/performance",
      cta: "Open",
    });
  }

  const loading = projects.isLoading;
  const underway = mine.filter((p) => p.status === "in_progress" || p.status === "in_review");

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          <Button asChild variant="primary">
            <Link to="/sourcing">
              Find a doer <ArrowRight />
            </Link>
          </Button>
        }
      />

      <div className="grid w-full max-w-full min-w-0 grid-cols-1 gap-4 overflow-hidden lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-5">
        <HeroCard
          className="order-2 lg:order-none"
          name={me.full_name.split(" ")[0] ?? me.full_name}
          health={onTimeShare(readings)}
          lines={[
            { label: "Rating", value: me.average_rating?.toFixed(1) ?? "New" },
            { label: "Active", value: mine.filter(isActive).length },
            { label: "Delivered", value: mine.filter((p) => p.status === "delivered" || p.status === "completed").length },
          ]}
          cta={{ to: "/performance", label: "My stats" }}
        />
        <div className="order-1 flex w-full max-w-full min-w-0 flex-col gap-4 lg:order-none lg:gap-5">
          <KpiStrip
            loading={loading}
            items={[
              { label: "Active", value: mine.filter(isActive).length, to: "/active", spark: [3, 4, 4, 6, 5, mine.filter(isActive).length] },
              { label: "Need a doer", value: mine.filter(isSourcing).length, to: "/sourcing" },
              { label: "Quality check", value: mine.filter(isQc).length, to: "/qc" },
              { label: "On hold", value: heldMine.length, to: "/moderation" },
            ]}
          />
          <DueChart data={due} />
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Panel title={todos.length ? `To do (${todos.length})` : "To do"} padded={false}>
          {loading ? (
            <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-12" />)}</div>
          ) : todos.length === 0 ? (
            <EmptyState icon={<BadgeCheck />} title="All done for now" body="New work shows up here." />
          ) : (
            <TodoList items={todos} />
          )}
        </Panel>
        <ActivityPanel scope={mine.map((p) => p.code)} />
      </div>

      <section className="mt-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em]">In progress</h2>
          <Button asChild variant="ghost" size="sm">
            <Link to="/active">
              View all <ArrowRight />
            </Link>
          </Button>
        </div>
        {underway.length === 0 && !loading ? (
          <Panel><EmptyState title="Nothing in progress" /></Panel>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {underway.slice(0, 6).map((p) => (
              <ProjectCard key={p.id} p={p} to={p.status === "in_review" ? `/qc/${p.id}` : `/projects/${p.id}`} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/* QQD ---------------------------------------------------------------- */

type QqdTab = "flow" | "quality" | "money";

function QqdOverview() {
  const me = useMe();
  const [tab, setTab] = useState<QqdTab>("flow");
  const projects = useProjects();
  const operators = useOperators();
  const disb = useDisbursements();
  const refunds = useRefunds();
  const verification = useVerification();
  const resumes = useResumeReviews();
  const held = useHeld();
  const escalations = useEscalations();
  const recheck = useRecheck();
  const languageFlags = useLanguageFlags();
  const quality = useQuality();
  const now = useNow();

  const all = projects.data ?? [];
  const quotes = [...all.filter(isQuoteQueue)].sort((a, b) => URGENCY[a.urgency].rank - URGENCY[b.urgency].rank || a.created_at.localeCompare(b.created_at));
  const assignment = all.filter(isAssignmentQueue);
  const awaitingPayment = all.filter((p) => p.status === "awaiting_payment");
  const activeExecution = all.filter((p) => p.status === "in_progress" && p.supervisor_id !== null);
  const inReview = all.filter(isQc);
  const delivered = all.filter((p) => p.status === "delivered");
  const queuedPayout = (disb.data ?? []).flatMap((d) => d.lines.filter((l) => l.status === "queued" || l.status === "failed"));
  const supervisors = (operators.data ?? []).filter((o) => o.segment === "supervisor");
  const paidToday = all.filter((p) => p.paid_at && now - new Date(p.paid_at).getTime() < 24 * HOUR);
  const openEsc = (escalations.data ?? []).filter((e) => e.status === "open");
  const callEsc = openEsc.filter((e) => e.call_requested);
  const recheckRows = recheck.data ?? [];
  const unreviewedLang = (languageFlags.data ?? []).filter((f) => !f.reviewed_at);
  const qualityPeople = [...(quality.data?.supervisors ?? []), ...(quality.data?.doers ?? [])];
  const atRiskPeople = qualityPeople.filter((r) => r.status !== "active" || r.strikes > 0 || (r.rejection_rate ?? 0) >= 25);
  const supQualityMap = new Map((quality.data?.supervisors ?? []).map((s) => [s.id, s]));

  const readings = [
    ...quotes.map((p) => readSla(p.created_at, SLA.quote.target, SLA.quote.escalate, now)),
    ...assignment.map((p) => readSla(p.paid_at, SLA.assignment.target, SLA.assignment.escalate, now)),
  ];
  const due = dueByHour(
    [
      ...quotes.map((p) => new Date(p.created_at).getTime() + SLA.quote.target),
      ...assignment.map((p) => new Date(p.paid_at!).getTime() + SLA.assignment.target),
      ...(disb.data ?? []).map((d) => new Date(d.triggered_at).getTime() + SLA.disbursement.target),
      ...awaitingPayment.filter((p) => p.quote_expires_at).map((p) => new Date(p.quote_expires_at!).getTime()),
    ],
    now,
  );
  const lateQuotes = quotes.filter((p) => readSla(p.created_at, SLA.quote.target, SLA.quote.escalate, now)?.state !== "ok").length;
  const activeQuotedInr = sumMinor(all.filter((p) => p.paid_at && p.status !== "cancelled").map((p) => p.quote_amount_inr));
  const activeSplit = revenueSplit(activeQuotedInr);
  const qualityAlertCount = openEsc.length + recheckRows.length + unreviewedLang.length;
  const pendingChecks = (verification.data ?? []).filter((v) => v.stage === "document_check" || v.stage === "awaiting_supervisor").length + (resumes.data ?? []).filter((r) => r.status === "pending").length;

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {qualityAlertCount ? (
              <Button asChild variant="outline">
                <Link to="/quality">
                  Quality watch ({qualityAlertCount}) <ArrowRight />
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="primary">
              <Link to="/quotes">
                Open quotes <ArrowRight />
              </Link>
            </Button>
          </div>
        }
      />

      {callEsc.length || recheckRows.length || unreviewedLang.length ? (
        <Panel
          tone={callEsc.length || recheckRows.length ? "danger" : "warning"}
          className="mb-5"
          title={callEsc.length ? "Urgent doer misconduct ring" : "Quality team attention needed"}
          sub="Review alerts, protect client delivery, and suspend or kick out rule breakers."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {callEsc[0]?.supervisor_phone ? (
                <Button asChild size="sm" variant="primary">
                  <a href={`tel:${callEsc[0].supervisor_phone}`}><Phone /> Call {callEsc[0].supervisor_name.split(" ")[0]}</a>
                </Button>
              ) : null}
              <Button asChild size="sm" variant="outline">
                <Link to="/quality">Open quality watch <ArrowRight /></Link>
              </Button>
            </div>
          }
        >
          <div className="flex flex-wrap gap-2 text-[13px]">
            {openEsc.length ? <Pill tone="danger"><Phone className="h-3 w-3" /> {openEsc.length} doer report{openEsc.length === 1 ? "" : "s"}</Pill> : null}
            {recheckRows.length ? <Pill tone="danger"><RotateCcw className="h-3 w-3" /> {recheckRows.length} sent back 2+ times</Pill> : null}
            {unreviewedLang.length ? <Pill tone="warning"><MessageSquareWarning className="h-3 w-3" /> {unreviewedLang.length} abusive chat flag{unreviewedLang.length === 1 ? "" : "s"}</Pill> : null}
          </div>
        </Panel>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-5">
        <HeroCard
          className="order-2 lg:order-none"
          name={me.full_name.split(" ")[0] ?? me.full_name}
          health={onTimeShare(readings)}
          lines={[
            { label: "Paid today", value: formatInr(sumMinor(paidToday.map((p) => p.quote_amount_inr))) },
            { label: "To quote", value: quotes.length },
            { label: "To assign", value: assignment.length },
          ]}
          cta={{ to: "/quality", label: "Quality watch" }}
        />
        <div className="order-1 flex min-w-0 flex-col gap-4 lg:order-none lg:gap-5">
          <KpiStrip
            loading={projects.isLoading}
            items={[
              { label: "To quote", value: quotes.length, chip: lateQuotes ? { text: `${lateQuotes} late`, tone: "danger" } : undefined, to: "/quotes" },
              { label: "Paid to allot", value: assignment.length, to: "/assignment" },
              { label: "Quality alerts", value: qualityAlertCount, chip: callEsc.length ? { text: "Call", tone: "danger" } : undefined, to: "/quality" },
              { label: "Payouts", value: queuedPayout.length, foot: formatInr(sumMinor(queuedPayout.map((l) => l.net_inr))), to: "/disbursement" },
            ]}
          />
          <DueChart data={due} />
        </div>
      </div>

      <div className="mt-5">
        <Segmented
          aria-label="QQD desk view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "flow", label: "Flow & quotes" },
            { value: "quality", label: "Quality watch", count: qualityAlertCount + atRiskPeople.length },
            { value: "money", label: "Cuts & payouts", count: queuedPayout.length + (refunds.data ?? []).filter((r) => r.status === "awaiting_execution").length },
          ]}
        />
      </div>

      {tab === "flow" ? (
        <>
          <div className="mt-5">
            <Panel title="Task flow (Client to Payout)" sub="Client gives task, QQD sets quote & cuts, client pays, then QQD allots supervisor before a doer gets a workspace link.">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  { label: "1. Quote task", value: quotes.length, to: "/quotes", hint: "Set INR quote" },
                  { label: "2. Client pays", value: awaitingPayment.length, to: "/quotes", hint: "Locked until paid" },
                  { label: "3. Allot supervisor", value: assignment.length, to: "/assignment", hint: "Paid only" },
                  { label: "4. Supervisor & doer", value: activeExecution.length, to: "/projects", hint: "Workspace link" },
                  { label: "5. QC & delivered", value: inReview.length + delivered.length, to: "/projects", hint: "Approval wait" },
                  { label: "6. Payouts queued", value: queuedPayout.length, to: "/disbursement", hint: "33/33/34 split" },
                ].map((stage) => (
                  <Link key={stage.label} to={stage.to} className="rounded-xl border border-line-card bg-surface-2 p-3 transition-colors hover:border-line hover:bg-hover">
                    <div className="truncate text-[12px] font-semibold text-ink-3">{stage.label}</div>
                    <div className="mt-1 font-mono text-[20px] font-semibold tabular text-ink">{stage.value}</div>
                    <div className="truncate text-[11.5px] text-ink-muted">{stage.hint}</div>
                  </Link>
                ))}
              </div>
            </Panel>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Panel title="Quotes" actions={<Button asChild size="xs" variant="ghost"><Link to="/quotes">View all <ArrowRight /></Link></Button>} padded={false}>
              {quotes.length === 0 ? (
                <EmptyState title="No quotes waiting" />
              ) : (
                <ul className="divide-y divide-line-subtle">
                  {quotes.slice(0, 6).map((p) => (
                    <li key={p.id}>
                      <Link to={`/quotes/${p.id}`} className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-hover sm:px-5">
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="block truncate text-[14px] font-semibold">{p.title}</span>
                          <span className="flex items-center gap-2"><Code>{p.code}</Code><CategoryBadge category={p.category} short /></span>
                        </span>
                        {p.urgency !== "standard" ? <Pill tone={URGENCY[p.urgency].tone} dot={false}>{URGENCY[p.urgency].label}</Pill> : null}
                        <SlaClock since={p.requeued_at ?? p.created_at} target={SLA.quote.target} escalate={SLA.quote.escalate} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Supervisor quality & load" actions={<Button asChild size="xs" variant="ghost"><Link to="/quality">Conduct <ArrowRight /></Link></Button>} padded={false}>
              <ul className="divide-y divide-line-subtle">
                {supervisors.map((s) => {
                  const qInfo = supQualityMap.get(s.id);
                  return (
                    <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                      <span className={cn("h-2 w-2 shrink-0 rounded-full", s.on_duty ? "bg-success-dot" : "bg-neutral-dot")} role="img" aria-label={s.on_duty ? "On duty" : "Off duty"} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 truncate text-[14px] font-semibold">
                          <span className="truncate">{s.full_name}</span>
                          {s.status && s.status !== "active" ? <Pill tone="danger">{s.status}</Pill> : null}
                        </span>
                        <span className="block truncate text-[12.5px] text-ink-3">
                          {s.average_rating ? `${s.average_rating.toFixed(1)} rating` : "No rating"}
                          {qInfo?.rejection_rate !== null && qInfo?.rejection_rate !== undefined ? ` · ${qInfo.rejection_rate}% sent back` : ""}
                          {s.strike_count ? ` · ${s.strike_count} break${s.strike_count === 1 ? "" : "s"}` : ""}
                        </span>
                      </span>
                      <LoadMeter value={s.active_project_count} />
                    </li>
                  );
                })}
              </ul>
            </Panel>
          </div>
          <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            <Panel title="Projects by stage">
              <SplitBar
                parts={[
                  { label: "Quoting", value: quotes.length, className: "bg-warning-dot" },
                  { label: "Awaiting payment", value: awaitingPayment.length, className: "bg-info-dot" },
                  { label: "In progress", value: all.filter((p) => p.status === "in_progress").length, className: "bg-primary" },
                  { label: "Quality check", value: inReview.length, className: "bg-violet-dot" },
                  { label: "Delivered", value: delivered.length, className: "bg-success-dot" },
                ]}
              />
            </Panel>
            <Panel title="Waiting on you">
              <div className="grid grid-cols-2 gap-3">
                <Link to="/verification" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                  <div className="text-[13px] text-ink-3">Doer & resume</div>
                  <div className="font-mono text-2xl font-semibold tabular">{pendingChecks}</div>
                </Link>
                <Link to="/moderation" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                  <div className="text-[13px] text-ink-3">Messages on hold</div>
                  <div className="font-mono text-2xl font-semibold tabular">{(held.data ?? []).length}</div>
                </Link>
                <Link to="/quality" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                  <div className="text-[13px] text-ink-3">2+ rejections</div>
                  <div className="font-mono text-2xl font-semibold tabular">{recheckRows.length}</div>
                </Link>
                <Link to="/quality" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                  <div className="text-[13px] text-ink-3">Doer reports</div>
                  <div className="font-mono text-2xl font-semibold tabular">{openEsc.length}</div>
                </Link>
              </div>
            </Panel>
            <Panel title="Waiting for payment" padded={false} className="md:col-span-2 xl:col-span-1">
              <ul className="divide-y divide-line-subtle">
                {awaitingPayment.length === 0 ? (
                  <li className="px-4 py-6 text-center text-[13px] text-ink-3">No unpaid quotes right now.</li>
                ) : awaitingPayment.map((p) => (
                  <li key={p.id}>
                    <Link to={`/quotes/${p.id}`} className="flex min-h-11 items-center gap-2 px-4 py-2.5 hover:bg-hover">
                      <Code>{p.code}</Code>
                      <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{p.title}</span>
                      {p.quote_expires_at ? <SlaClock deadline={p.quote_expires_at} warnWithin={24 * HOUR} /> : <span className="text-[13px] text-ink-3">No expiry</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
        </>
      ) : null}

      {tab === "quality" ? (
        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Panel
            title="Doer reports & 2+ rejections"
            actions={<Button asChild size="xs" variant="ghost"><Link to="/quality">Manage all <ArrowRight /></Link></Button>}
            padded={false}
          >
            {openEsc.length === 0 && recheckRows.length === 0 ? (
              <EmptyState title="No open escalations or 2+ rejections" />
            ) : (
              <ul className="divide-y divide-line-subtle">
                {openEsc.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]">
                    <Code>{e.project_code}</Code>
                    <span className="font-mono font-bold">{e.doer_code}</span>
                    <span className="min-w-0 flex-1 truncate text-ink-muted">{e.reason}</span>
                    {e.call_requested ? <Pill tone="danger">Call {e.supervisor_name.split(" ")[0]}</Pill> : <Pill tone="warning">Report</Pill>}
                  </li>
                ))}
                {recheckRows.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]">
                    <Code>{p.code}</Code>
                    <Link to={`/projects/${p.id}`} className="min-w-0 flex-1 truncate font-semibold hover:underline">{p.title}</Link>
                    <Pill tone="danger">Rejected {p.client_rejection_count ?? p.revision_count}x</Pill>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel
            title="Bad words & at-risk team"
            actions={<Button asChild size="xs" variant="ghost"><Link to="/quality">Enforce conduct <ArrowRight /></Link></Button>}
            padded={false}
          >
            {unreviewedLang.length === 0 && atRiskPeople.length === 0 ? (
              <EmptyState title="No unreviewed chat flags or conduct warnings" />
            ) : (
              <ul className="divide-y divide-line-subtle">
                {unreviewedLang.slice(0, 4).map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]">
                    <Code>{f.project_code}</Code>
                    <span className="font-semibold">{f.sender_label}</span>
                    <span className="font-mono text-danger-ink">{f.masked_words.join(", ")}</span>
                    <Pill tone="warning">Bad word</Pill>
                  </li>
                ))}
                {atRiskPeople.slice(0, 5).map((r) => (
                  <li key={`${r.kind}-${r.id}`} className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]">
                    <Pill tone={r.status === "active" ? "warning" : "danger"}>{r.kind}</Pill>
                    <span className="min-w-0 flex-1 truncate font-semibold">{r.code ? `${r.code} ` : ""}{r.name}</span>
                    <span className="text-ink-3">{r.rejection_rate !== null ? `${r.rejection_rate}% sent back · ` : ""}{r.strikes} break{r.strikes === 1 ? "" : "s"}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      ) : null}

      {tab === "money" ? (
        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Panel
            title="Quote cut breakdown (Paid active & delivered)"
            sub={`${REVENUE_SPLIT.supervisor}% Supervisor / ${REVENUE_SPLIT.doer}% Doer Pool / ${PLATFORM_SHARE_PERCENT}% AssignX`}
            actions={<Button asChild size="xs" variant="ghost"><Link to="/rates">Rate reference <ArrowRight /></Link></Button>}
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-line-card bg-surface-2 p-3">
                <div className="text-[12px] text-ink-3">Paid quote pool</div>
                <div className="mt-1 font-mono text-[17px] font-semibold tabular">{formatInr(activeQuotedInr)}</div>
              </div>
              <div className="rounded-xl border border-line-card bg-surface-2 p-3">
                <div className="text-[12px] text-ink-3">Supervisor ({REVENUE_SPLIT.supervisor}%)</div>
                <div className="mt-1 font-mono text-[17px] font-semibold tabular">{formatInr(activeSplit.supervisor)}</div>
              </div>
              <div className="rounded-xl border border-line-card bg-surface-2 p-3">
                <div className="text-[12px] text-ink-3">Doer pool ({REVENUE_SPLIT.doer}%)</div>
                <div className="mt-1 font-mono text-[17px] font-semibold tabular">{formatInr(activeSplit.doer)}</div>
              </div>
              <div className="rounded-xl border border-line-card bg-surface-2 p-3">
                <div className="text-[12px] text-ink-3">AssignX ({PLATFORM_SHARE_PERCENT}%)</div>
                <div className="mt-1 font-mono text-[17px] font-semibold tabular">{formatInr(activeSplit.platform)}</div>
              </div>
            </div>
          </Panel>
          <Panel
            title="Disbursements & refunds waiting"
            actions={<Button asChild size="xs" variant="ghost"><Link to="/disbursement">Open payouts <ArrowRight /></Link></Button>}
          >
            <div className="grid grid-cols-2 gap-3">
              <Link to="/disbursement" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                <div className="text-[13px] text-ink-3">Queued / failed payouts</div>
                <div className="font-mono text-2xl font-semibold tabular">{queuedPayout.length}</div>
                <div className="text-[12px] text-ink-muted">{formatInr(sumMinor(queuedPayout.map((l) => l.net_inr)))} net</div>
              </Link>
              <Link to="/refunds" className="rounded-xl border border-line-card p-3 hover:bg-hover">
                <div className="text-[13px] text-ink-3">Refunds to execute</div>
                <div className="font-mono text-2xl font-semibold tabular">{(refunds.data ?? []).filter((r) => r.status === "awaiting_execution").length}</div>
                <div className="text-[12px] text-ink-muted">Support recommended</div>
              </Link>
            </div>
          </Panel>
        </div>
      ) : null}
    </>
  );
}

export function LoadMeter({ value }: { value: number }) {
  const near = value > 4;
  return (
    <span className="flex shrink-0 items-center gap-2">
      <span className="flex gap-0.5" aria-hidden="true">
        {Array.from({ length: 6 }).map((_, i) => (
          <span key={i} className={cn("h-3 w-1.5 rounded-full", i < value ? (near ? "bg-warning-dot" : "bg-primary") : "bg-subtle")} />
        ))}
      </span>
      <span className={cn("tabular w-16 text-right text-[13px] font-semibold", near ? "text-warning-ink" : "text-ink-muted")}>{value} active</span>
    </span>
  );
}

/* Support ------------------------------------------------------------ */

function SupportOverview() {
  const me = useMe();
  const tickets = useTickets();
  const held = useHeld();
  const now = useNow();
  const open = (tickets.data ?? []).filter((t) => TICKET_STATUS[t.status].open).sort((a, b) => TICKET_PRIORITY[a.priority].rank - TICKET_PRIORITY[b.priority].rank);
  const unowned = open.filter((t) => !t.owner_id);
  const mine = open.filter((t) => t.owner_id === me.id);
  const awaitingFirst = open.filter((t) => !t.first_response_at);
  const readings = awaitingFirst.map((t) => readSla(t.created_at, TICKET_PRIORITY[t.priority].firstResponse, TICKET_PRIORITY[t.priority].firstResponse * 1.5, now));

  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          <Button asChild variant="primary">
            <Link to="/tickets">
              Open tickets <ArrowRight />
            </Link>
          </Button>
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_minmax(0,1fr)] lg:gap-5">
        <HeroCard
          className="order-2 lg:order-none"
          name={me.full_name.split(" ")[0] ?? me.full_name}
          health={onTimeShare(readings)}
          lines={[
            { label: "Open", value: open.length },
            { label: "Mine", value: mine.length },
            { label: "Unassigned", value: unowned.length },
          ]}
        />
        <div className="order-1 flex min-w-0 flex-col gap-4 lg:order-none lg:gap-5">
          <KpiStrip
            loading={tickets.isLoading}
            items={[
              { label: "Open", value: open.length, to: "/tickets" },
              { label: "Unassigned", value: unowned.length, to: "/tickets" },
              { label: "No reply yet", value: awaitingFirst.length, chip: awaitingFirst.some((t) => t.priority === "critical") ? { text: "Urgent", tone: "danger" } : undefined, to: "/tickets" },
              { label: "Mine", value: mine.length, to: "/tickets" },
            ]}
          />
        <Panel title="Most urgent" padded={false} actions={<Button asChild size="xs" variant="ghost"><Link to="/tickets">View all <ArrowRight /></Link></Button>}>
          {open.length === 0 ? (
            <EmptyState title="No open tickets" />
          ) : (
            <ul className="divide-y divide-line-subtle">
              {open.slice(0, 7).map((t) => (
                <li key={t.id}>
                  <Link to={`/tickets/${t.id}`} className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-hover sm:px-5">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-[14px] font-semibold">{t.subject}</span>
                      <span className="flex items-center gap-2"><Code>{t.reference}</Code><PriorityText priority={t.priority} /></span>
                    </span>
                    {!t.first_response_at ? <SlaClock since={t.created_at} target={TICKET_PRIORITY[t.priority].firstResponse} escalate={TICKET_PRIORITY[t.priority].firstResponse * 1.5} /> : <Pill tone={TICKET_STATUS[t.status].tone}>{TICKET_STATUS[t.status].label}</Pill>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        </div>
      </div>
      <div className="mt-5">
        <Panel title="Messages on hold" padded={false}>
          {(held.data ?? []).length === 0 ? (
            <EmptyState icon={<ShieldAlert />} title="Nothing on hold" />
          ) : (
            <ul className="divide-y divide-line-subtle">
              {(held.data ?? []).map((h) => (
                <li key={h.message.id}>
                  <Link to="/moderation" className="flex items-center gap-3 px-4 py-3 hover:bg-hover">
                    <Code>{h.project.code}</Code>
                    <span className="min-w-0 flex-1 truncate text-[14px]">{h.message.sender_label}: {h.message.body}</span>
                    <SlaClock since={h.message.created_at} target={SLA.moderation.target} escalate={SLA.moderation.escalate} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}

/* Activity ----------------------------------------------------------- */

const ACTIVITY_TONE: Partial<Record<ActivityEvent["kind"], string>> = {
  flag: "bg-danger-dot",
  message_held: "bg-warning-dot",
  delivered: "bg-success-dot",
  approved: "bg-success-dot",
  payout: "bg-success-dot",
  paid: "bg-info-dot",
};

export function ActivityPanel({ scope }: { scope?: string[] }) {
  const { data, isLoading } = useActivity();
  // With a scope (supervisors), events with no project of theirs are left out.
  const items = (data ?? []).filter((e) => !scope || (e.project_code !== null && scope.includes(e.project_code))).slice(0, 12);
  return (
    <Panel title="Recent activity" padded={false} className="self-start">
      {isLoading ? (
        <div className="space-y-2 p-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-8" />)}</div>
      ) : items.length === 0 ? (
        <EmptyState title="Nothing yet" />
      ) : (
        <ol className="max-h-[420px] overflow-y-auto px-4 py-2">
          {items.map((e) => (
            <li key={e.id} className="flex gap-3 py-2">
              <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", ACTIVITY_TONE[e.kind] ?? "bg-neutral-dot")} aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-[14px] leading-snug text-ink">
                  {e.project_code ? <Code className="mr-1.5">{e.project_code}</Code> : null}
                  {e.text}
                </div>
                <div className="text-[13px] text-ink-3">
                  {e.actor_label} · {formatRelative(e.created_at)}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

