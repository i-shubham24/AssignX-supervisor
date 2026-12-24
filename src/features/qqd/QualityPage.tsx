import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCheck, Eye, MessageSquareWarning, Phone, RotateCcw, ShieldCheck, UserX } from "lucide-react";
import { useAction, useEscalations, useLanguageFlags, useOperators, useProjects, useQuality, useRecheck } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { EmptyState, ErrorState, PageHeader, Panel, Segmented } from "@/components/portal/kit";
import { Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { ChangeSupervisorButton } from "@/features/projects/extras";
import { BAD_WORDS } from "@/lib/bad-words";
import { formatRelative } from "@/lib/datetime";
import type { Escalation, LanguageFlag, Project, QualityPerson } from "@/types/domain";

type QualityTab = "escalations" | "recheck" | "language" | "people";

/**
 * QQD quality oversight: doer misconduct rings, projects sent back 2+ times,
 * abusive words in chat, and conduct enforcement (rule breaks, suspend, kick out).
 */
export default function QualityPage() {
  const [tab, setTab] = useState<QualityTab>("escalations");
  const escalations = useEscalations();
  const recheck = useRecheck();
  const flags = useLanguageFlags();
  const quality = useQuality();

  const openEsc = (escalations.data ?? []).filter((e) => e.status === "open");
  const recheckCount = (recheck.data ?? []).length;
  const unreviewedFlags = (flags.data ?? []).filter((f) => !f.reviewed_at).length;
  const allPeople = [...(quality.data?.supervisors ?? []), ...(quality.data?.doers ?? [])];
  const atRiskCount = allPeople.filter(isAtRisk).length;

  return (
    <>
      <PageHeader
        title="Quality watch"
        sub="Monitor supervisor and doer conduct, handle repeat rejections, track abusive chat, and suspend or remove rule breakers."
        actions={
          openEsc.some((e) => e.call_requested) ? (
            <Pill tone="danger">
              <Phone className="h-3 w-3" /> Call requested
            </Pill>
          ) : null
        }
      />

      <Segmented
        className="mb-4"
        aria-label="Quality tools"
        value={tab}
        onChange={setTab}
        options={[
          { value: "escalations", label: "Misconduct & rings", count: openEsc.length },
          { value: "recheck", label: "2+ Rejections", count: recheckCount },
          { value: "language", label: "Bad words", count: unreviewedFlags },
          { value: "people", label: "Supervisors & doers", count: atRiskCount || undefined },
        ]}
      />

      {tab === "escalations" ? <EscalationsPanel /> : null}
      {tab === "recheck" ? <RecheckPanel /> : null}
      {tab === "language" ? <LanguagePanel /> : null}
      {tab === "people" ? <PeoplePanel /> : null}
    </>
  );
}

const isAtRisk = (p: QualityPerson) => p.status !== "active" || p.strikes > 0 || (p.rejection_rate ?? 0) >= 25;

/* Doer reports & urgent rings ----------------------------------------- */

function EscalationsPanel() {
  const { data, error, isLoading, refetch } = useEscalations();
  const open = useMemo(
    () => [...(data ?? []).filter((e) => e.status === "open")].sort((a, b) => Number(b.call_requested) - Number(a.call_requested) || b.created_at.localeCompare(a.created_at)),
    [data],
  );
  const closed = (data ?? []).filter((e) => e.status === "resolved");

  return (
    <div className="space-y-4">
      <Panel title="Open doer reports from supervisors" sub="Urgent call requests sit first. Call the supervisor, then record what you did.">
        {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : open.length === 0 ? (
          <EmptyState icon={<Phone />} title="No open misconduct reports" body="When a supervisor flags a doer or asks for a call, it rings here at once." className="py-6" />
        ) : (
          <ul className="divide-y divide-line-subtle">
            {open.map((e) => <EscalationRow key={e.id} e={e} />)}
          </ul>
        )}
      </Panel>
      {closed.length ? (
        <Panel title={`Closed reports (${closed.length})`} padded={false}>
          <ul className="divide-y divide-line-subtle">
            {closed.slice(0, 8).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13px] text-ink-3 sm:px-5">
                <Code>{e.project_code}</Code>
                <span className="font-mono font-semibold text-ink-2">{e.doer_code}</span>
                <span className="min-w-0 flex-1 truncate">{e.reason}</span>
                <span>Closed {e.resolved_at ? formatRelative(e.resolved_at) : ""} by {e.resolved_by ?? "QQD"}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

function EscalationRow({ e }: { e: Escalation }) {
  const me = useMe();
  const [closing, setClosing] = useState(false);
  const [note, setNote] = useState("");
  const resolve = useAction(() => api.resolveEscalation(e.id, note, me.id), { success: "Report closed.", onSuccess: () => setClosing(false) });

  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/projects/${e.project_id}`} className="hover:underline"><Code>{e.project_code}</Code></Link>
          <span className="font-mono font-bold">{e.doer_code}</span>
          <span className="text-ink-3">reported by {e.supervisor_name} {formatRelative(e.created_at)}</span>
          {e.call_requested ? <Pill tone="danger">Wants a call</Pill> : null}
        </div>
        <p className="mt-1 text-ink-2">{e.reason}</p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {e.supervisor_phone ? (
          <Button asChild size="sm" variant={e.call_requested ? "primary" : "outline"}>
            <a href={`tel:${e.supervisor_phone}`}><Phone /> Call {e.supervisor_name.split(" ")[0]}</a>
          </Button>
        ) : null}
        <Button asChild size="sm" variant="outline">
          <Link to={`/projects/${e.project_id}`}>Open project</Link>
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setClosing(true)}>Close</Button>
      </div>
      {closing ? (
        <Dialog open onOpenChange={setClosing}>
          <DialogContent
            title={`Close the report on ${e.doer_code}`}
            footer={
              <>
                <Button variant="ghost" onClick={() => setClosing(false)}>Cancel</Button>
                <Button variant="primary" disabled={note.trim().length < 5} loading={resolve.isPending} onClick={() => resolve.mutate(undefined)}>Close report</Button>
              </>
            }
          >
            <Field label="What was done">{({ id }) => <Textarea id={id} rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="For example: called Kabir, warned the doer and kept watch" />}</Field>
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}

/* Sent back twice or more -------------------------------------------- */

function RecheckPanel() {
  const { data, error, isLoading, refetch } = useRecheck();
  const operators = useOperators();
  const supName = (id: string | null) => operators.data?.find((o) => o.id === id)?.full_name ?? "No supervisor";

  return (
    <Panel title="Sent back twice or more" sub="The client rejected these deliveries at least twice. Re-check the work, swap the supervisor or doer if needed, then mark checked.">
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : !data?.length ? (
        <EmptyState icon={<RotateCcw />} title="Nothing waiting for re-check" body="Projects rejected 2 or more times by the client appear here for quality team sign-off." className="py-6" />
      ) : (
        <ul className="divide-y divide-line-subtle">
          {data.map((p) => <RecheckRow key={p.id} p={p} supervisor={supName(p.supervisor_id)} />)}
        </ul>
      )}
    </Panel>
  );
}

function RecheckRow({ p, supervisor }: { p: Project; supervisor: string }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const clear = useAction(() => api.clearRecheck(p.id, note, me.id), { success: "Marked as checked.", onSuccess: () => setOpen(false) });
  const doers = p.doers.filter((d) => d.status === "accepted" || d.status === "completed").map((d) => d.doer_code);

  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <Code>{p.code}</Code>
          <Link to={`/projects/${p.id}`} className="min-w-0 truncate font-semibold hover:underline">{p.title}</Link>
          <Pill tone="danger">Rejected {p.client_rejection_count ?? p.revision_count} times</Pill>
        </div>
        <p className="mt-1 text-ink-3">
          Supervisor: <b className="text-ink-2">{supervisor}</b> · Doer: <b className="text-ink-2">{doers.length ? doers.join(", ") : "none"}</b>
          {p.client_revision_reason ? ` · Last client note: ${p.client_revision_reason}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <ChangeSupervisorButton p={p} />
        <Button asChild size="sm" variant="outline">
          <Link to={`/projects/${p.id}`}><Eye /> Review work</Link>
        </Button>
        <Button size="sm" variant="primary" onClick={() => setOpen(true)}>Mark checked</Button>
      </div>
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            title={`Re-check ${p.code}`}
            footer={
              <>
                <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                <Button variant="primary" disabled={note.trim().length < 5} loading={clear.isPending} onClick={() => clear.mutate(undefined)}>Save</Button>
              </>
            }
          >
            <Field label="What you checked">{({ id }) => <Textarea id={id} rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="For example: reviewed brief vs file, coached supervisor and kept doer on watch" />}</Field>
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}

/* Abusive words in chat ----------------------------------------------- */

function LanguagePanel() {
  const { data, error, isLoading, refetch } = useLanguageFlags();
  const projects = useProjects();
  const [showWords, setShowWords] = useState(false);
  const known = new Set((projects.data ?? []).map((p) => p.id));
  const list = data ?? [];
  const unreviewedCount = list.filter((f) => !f.reviewed_at).length;

  return (
    <div className="space-y-4">
      <Panel
        title="Abusive words in chat"
        sub={`${unreviewedCount} unreviewed. Messages stay delivered so work keeps moving while QQD tracks conduct.`}
        actions={
          <Button size="xs" variant="outline" onClick={() => setShowWords((v) => !v)}>
            {showWords ? "Hide word list" : `Tracked words (${BAD_WORDS.length})`}
          </Button>
        }
      >
        {showWords ? (
          <div className="mb-4 rounded-xl border border-line-card bg-surface-2 p-3">
            <div className="mb-1.5 text-[12px] font-semibold text-ink-3">Currently watched terms (matched as whole words)</div>
            <div className="flex flex-wrap gap-1.5">
              {BAD_WORDS.map((w) => (
                <span key={w} className="rounded-md border border-line-card bg-surface px-2 py-0.5 font-mono text-[11.5px] text-ink-2">{w}</span>
              ))}
            </div>
          </div>
        ) : null}

        {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : !list.length ? (
          <EmptyState icon={<MessageSquareWarning />} title="Nothing flagged" className="py-6" />
        ) : (
          <ul className="divide-y divide-line-subtle">
            {list.map((f) => <LanguageFlagRow key={f.id} f={f} known={known.has(f.project_id)} />)}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function LanguageFlagRow({ f, known }: { f: LanguageFlag; known: boolean }) {
  const me = useMe();
  const review = useAction(() => api.reviewLanguageFlag(f.id, me.id), { success: "Marked as reviewed." });

  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">{f.sender_label}</span>
          {known ? <Link to={`/projects/${f.project_id}`} className="hover:underline"><Code>{f.project_code}</Code></Link> : <Code>{f.project_code}</Code>}
          <span className="text-ink-3">{f.channel === "client" ? "Client chat" : "Doer chat"} · {formatRelative(f.created_at)}</span>
          <span className="font-mono text-danger-ink">{f.masked_words.join(", ")}</span>
          {f.reviewed_at ? <Pill tone="success">Reviewed</Pill> : <Pill tone="warning">Needs review</Pill>}
        </div>
        <p className="mt-1 text-ink-muted">{f.masked_body}</p>
        {f.reviewed_at ? <p className="mt-0.5 text-[12px] text-ink-3">Reviewed {formatRelative(f.reviewed_at)} by {f.reviewed_by ?? "QQD"}</p> : null}
      </div>
      {!f.reviewed_at ? (
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {known ? (
            <Button asChild size="xs" variant="outline">
              <Link to={`/projects/${f.project_id}`}>Open chat</Link>
            </Button>
          ) : null}
          <Button size="xs" variant="outline" loading={review.isPending} onClick={() => review.mutate(undefined)}>
            <CheckCheck /> Mark reviewed
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/* Supervisors & doers (conduct / kick out) ----------------------------- */

type PersonAction = "rule_break" | "suspended" | "removed" | "restored";
const ACTION_LABEL: Record<PersonAction, string> = { rule_break: "Record rule break", suspended: "Suspend", removed: "Kick out", restored: "Restore" };

const DONE_TEXT: Record<PersonAction, (name: string) => string> = {
  rule_break: (n) => `Rule break recorded for ${n}.`,
  suspended: (n) => `${n} is suspended.`,
  removed: (n) => `${n} was removed.`,
  restored: (n) => `${n} is active again.`,
};

function PeoplePanel() {
  const [kind, setKind] = useState<"supervisor" | "doer">("supervisor");
  const [filter, setFilter] = useState<"all" | "risk" | "out">("all");
  const [q, setQ] = useState("");
  const { data, error, isLoading, refetch } = useQuality();
  const baseRows = kind === "supervisor" ? data?.supervisors ?? [] : data?.doers ?? [];
  const query = q.trim().toLowerCase();
  const rows = baseRows.filter((r) => {
    if (filter === "risk" && !isAtRisk(r)) return false;
    if (filter === "out" && r.status === "active") return false;
    if (query && !r.name.toLowerCase().includes(query) && !(r.code ?? "").toLowerCase().includes(query)) return false;
    return true;
  });

  return (
    <Panel
      title="Supervisors and doers"
      sub="Track ratings, client rejections, and rule breaks. Kick out or suspend anyone breaking rules."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Segmented aria-label="Who" value={kind} onChange={setKind} options={[{ value: "supervisor", label: "Supervisors", count: data?.supervisors.length }, { value: "doer", label: "Doers", count: data?.doers.length }]} />
          <Segmented aria-label="Filter" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "risk", label: "At risk", count: baseRows.filter(isAtRisk).length }, { value: "out", label: "Suspended/Out", count: baseRows.filter((r) => r.status !== "active").length }]} />
        </div>
      }
    >
      <div className="mb-3 max-w-xs">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${kind === "supervisor" ? "supervisor" : "doer"} by name or code`} aria-label="Search quality directory" />
      </div>
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-40 rounded-xl" /> : rows.length === 0 ? (
        <EmptyState icon={<ShieldCheck />} title="No matching records" className="py-6" />
      ) : (
        <ul className="divide-y divide-line-subtle">
          {rows.map((r) => <PersonRow key={r.id} r={r} />)}
        </ul>
      )}
    </Panel>
  );
}

function PersonRow({ r }: { r: QualityPerson }) {
  const me = useMe();
  const [action, setAction] = useState<PersonAction | null>(null);
  const [reason, setReason] = useState("");
  const [more, setMore] = useState(false);
  const run = useAction(
    () => {
      if (!action) throw new Error("PORTAL: Pick an action.");
      if (r.kind === "supervisor") return api.conductSupervisorAction(r.id, { action, reason }, me.id);
      if (action === "rule_break") return api.recordDoerRuleBreak(r.id, reason, me.id);
      return api.conductDoerAction(r.id, { action, reason }, me.id);
    },
    { success: () => DONE_TEXT[action ?? "rule_break"](r.name), onSuccess: () => { setAction(null); setReason(""); } },
  );
  const removed = r.status === "removed";
  const actions: PersonAction[] = removed || r.status === "suspended" ? ["restored"] : ["rule_break", "suspended", "removed"];
  const highReject = (r.rejection_rate ?? 0) >= 25;

  return (
    <li className="py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setMore((v) => !v)} aria-expanded={more}>
          <span className="flex flex-wrap items-center gap-2 text-[13.5px]">
            {r.code ? <span className="font-mono font-bold">{r.code}</span> : null}
            <span className="font-bold">{r.name}</span>
            {r.status !== "active" ? <Pill tone={removed ? "danger" : "warning"}>{removed ? "Kicked out" : "Suspended"}</Pill> : null}
          </span>
          <span className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-[12.5px] text-ink-3 sm:flex sm:flex-wrap">
            <span>Rating <b className="text-ink-2">{r.rating?.toFixed(1) ?? "none"}</b></span>
            <span>Projects <b className="text-ink-2">{r.projects}</b></span>
            <span>Sent back <b className={highReject ? "text-danger-ink" : "text-ink-2"}>{r.rejection_rate === null ? "none" : `${r.rejection_rate}%`}</b></span>
            <span>Rule breaks <b className={r.strikes ? "text-warning-ink" : "text-ink-2"}>{r.strikes}</b></span>
          </span>
        </button>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {actions.map((a) => (
            <Button key={a} size="xs" variant={a === "removed" ? "danger-soft" : "outline"} onClick={() => setAction(a)}>
              {a === "removed" ? <UserX /> : null}{ACTION_LABEL[a]}
            </Button>
          ))}
        </div>
      </div>
      {more ? (
        <div className="mt-2 grid grid-cols-1 gap-3 rounded-xl bg-surface-2 p-3 text-[12.5px] md:grid-cols-2">
          <div>
            <div className="mb-1 font-semibold text-ink-2">{r.kind === "supervisor" ? "Reviews from doers" : "Reviews from supervisors"}</div>
            {r.reviews.length ? (
              <ul className="space-y-1.5">
                {r.reviews.map((v, i) => (
                  <li key={i}><Code>{v.project_code}</Code> <b>{v.stars} of 5</b> by {v.by}{v.note ? <span className="block text-ink-muted">{v.note}</span> : null}</li>
                ))}
              </ul>
            ) : <p className="text-ink-3">No reviews yet.</p>}
          </div>
          <div>
            <div className="mb-1 font-semibold text-ink-2">Conduct log</div>
            {r.conduct_log.length ? (
              <ul className="space-y-1.5">
                {r.conduct_log.map((c) => (
                  <li key={c.id}><b>{c.action.replace(/_/g, " ")}</b> {formatRelative(c.created_at)} by {c.actor_label}<span className="block text-ink-muted">{c.reason}</span></li>
                ))}
              </ul>
            ) : <p className="text-ink-3">Nothing recorded.</p>}
          </div>
        </div>
      ) : null}
      {action ? (
        <Dialog open onOpenChange={(o) => !o && setAction(null)}>
          <DialogContent
            title={`${ACTION_LABEL[action]}: ${r.name}`}
            description={
              action === "removed"
                ? "They lose access and cannot be given projects. Open offers are withdrawn."
                : action === "suspended"
                  ? "They cannot be given new projects until you restore them."
                  : action === "restored"
                    ? "They can be given projects again."
                    : "This adds a rule break to their record."
            }
            footer={
              <>
                <Button variant="ghost" onClick={() => setAction(null)}>Cancel</Button>
                <Button variant={action === "removed" ? "danger" : "primary"} disabled={reason.trim().length < 10} loading={run.isPending} onClick={() => run.mutate(undefined)}>
                  Confirm
                </Button>
              </>
            }
          >
            <Field label="Reason" hint="At least a sentence. It goes on their record.">
              {({ id }) => <Textarea id={id} rows={3} value={reason} onChange={(ev) => setReason(ev.target.value)} />}
            </Field>
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}
