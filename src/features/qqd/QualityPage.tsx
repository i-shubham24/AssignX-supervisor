import { useState } from "react";
import { Link } from "react-router-dom";
import { MessageSquareWarning, Phone, RotateCcw, ShieldCheck, UserX } from "lucide-react";
import { useAction, useEscalations, useLanguageFlags, useOperators, useProjects, useQuality, useRecheck } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { EmptyState, ErrorState, PageHeader, Panel, Segmented } from "@/components/portal/kit";
import { Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/field";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { formatRelative } from "@/lib/datetime";
import type { Escalation, Project, QualityPerson } from "@/types/domain";

/**
 * QQD quality oversight: doer reports from supervisors, projects the client sent back
 * twice or more, abusive words in chat, and the quality record of every supervisor and doer.
 */
export default function QualityPage() {
  return (
    <>
      <PageHeader title="Quality watch" sub="Doer reports, repeat rejections, abusive chat and the record of every supervisor and doer." />
      <div className="space-y-5">
        <EscalationsPanel />
        <RecheckPanel />
        <PeoplePanel />
        <LanguagePanel />
      </div>
    </>
  );
}

/* Doer reports -------------------------------------------------------- */

function EscalationsPanel() {
  const { data, error, isLoading, refetch } = useEscalations();
  const open = (data ?? []).filter((e) => e.status === "open");
  return (
    <Panel title="Doer reports from supervisors" sub="Call the supervisor when they ask, then close the report.">
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : open.length === 0 ? (
        <EmptyState icon={<Phone />} title="No open reports" className="py-6" />
      ) : (
        <ul className="divide-y divide-line-subtle">
          {open.map((e) => <EscalationRow key={e.id} e={e} />)}
        </ul>
      )}
    </Panel>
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
            <Field label="What was done">{({ id }) => <Textarea id={id} rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="For example: called Kabir, warned the doer" />}</Field>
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
    <Panel title="Sent back twice or more" sub="The client rejected these deliveries at least twice. Check the work and the team again.">
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : !data?.length ? (
        <EmptyState icon={<RotateCcw />} title="Nothing to re-check" className="py-6" />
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
        <p className="mt-1 text-ink-3">Supervisor {supervisor} · Doer {doers.length ? doers.join(", ") : "none"}{p.client_revision_reason ? ` · Last reason: ${p.client_revision_reason}` : ""}</p>
      </div>
      <Button size="sm" className="shrink-0" onClick={() => setOpen(true)}>Mark checked</Button>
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
            <Field label="What you checked">{({ id }) => <Textarea id={id} rows={3} value={note} onChange={(ev) => setNote(ev.target.value)} />}</Field>
          </DialogContent>
        </Dialog>
      ) : null}
    </li>
  );
}

/* People ------------------------------------------------------------- */

type PersonAction = "rule_break" | "suspended" | "removed" | "restored";
const ACTION_LABEL: Record<PersonAction, string> = { rule_break: "Record rule break", suspended: "Suspend", removed: "Remove", restored: "Restore" };

const DONE_TEXT: Record<PersonAction, (name: string) => string> = {
  rule_break: (n) => `Rule break recorded for ${n}.`,
  suspended: (n) => `${n} is suspended.`,
  removed: (n) => `${n} was removed.`,
  restored: (n) => `${n} is active again.`,
};

function PeoplePanel() {
  const [kind, setKind] = useState<"supervisor" | "doer">("supervisor");
  const { data, error, isLoading, refetch } = useQuality();
  const rows = kind === "supervisor" ? data?.supervisors ?? [] : data?.doers ?? [];
  return (
    <Panel
      title="Supervisors and doers"
      sub="Rating, how often the client sent work back, and rule breaks. Removed people cannot get projects."
      actions={<Segmented aria-label="Who" value={kind} onChange={setKind} options={[{ value: "supervisor", label: "Supervisors" }, { value: "doer", label: "Doers" }]} />}
    >
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-40 rounded-xl" /> : rows.length === 0 ? (
        <EmptyState icon={<ShieldCheck />} title="No one yet" className="py-6" />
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
  const highReject = (r.rejection_rate ?? 0) >= 30;
  return (
    <li className="py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setMore((v) => !v)} aria-expanded={more}>
          <span className="flex flex-wrap items-center gap-2 text-[13.5px]">
            {r.code ? <span className="font-mono font-bold">{r.code}</span> : null}
            <span className="font-bold">{r.name}</span>
            {r.status !== "active" ? <Pill tone={removed ? "danger" : "warning"}>{removed ? "Removed" : "Suspended"}</Pill> : null}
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
            <div className="mb-1 font-semibold text-ink-2">Record</div>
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

/* Abusive words ------------------------------------------------------ */

function LanguagePanel() {
  const { data, error, isLoading, refetch } = useLanguageFlags();
  const projects = useProjects();
  const known = new Set((projects.data ?? []).map((p) => p.id));
  return (
    <Panel title="Abusive words in chat" sub="Messages are still sent. Words are masked here.">
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : isLoading ? <div className="skeleton h-20 rounded-xl" /> : !data?.length ? (
        <EmptyState icon={<MessageSquareWarning />} title="Nothing flagged" className="py-6" />
      ) : (
        <ul className="divide-y divide-line-subtle">
          {data.map((f) => (
            <li key={f.id} className="py-2.5 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">{f.sender_label}</span>
                {known.has(f.project_id) ? <Link to={`/projects/${f.project_id}`} className="hover:underline"><Code>{f.project_code}</Code></Link> : <Code>{f.project_code}</Code>}
                <span className="text-ink-3">{f.channel === "client" ? "Client chat" : "Doer chat"} · {formatRelative(f.created_at)}</span>
                <span className="font-mono text-danger-ink">{f.masked_words.join(", ")}</span>
              </div>
              <p className="mt-1 text-ink-muted">{f.masked_body}</p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
