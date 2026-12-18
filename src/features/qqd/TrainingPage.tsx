import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { useAction, useTraining } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { PageHeader, Panel, ProgressBar, Segmented } from "@/components/portal/kit";
import { QueueTable } from "@/components/portal/QueueTable";
import { CategoryBadge, Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { CATEGORIES, CATEGORY_SLUGS } from "@/lib/config";
import { formatDate, formatRelative } from "@/lib/datetime";
import type { CategorySlug, TrainingModule } from "@/types/domain";

/**
 * Create, publish and archive modules for doers and supervisors (FR-SV-013).
 * Training never gates onboarding or offers at platform level (BR-022); a supervisor
 * may require a module for one specific project.
 */
export default function TrainingPage() {
  const { data, isLoading } = useTraining();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"modules" | "by_doer">("modules");
  const doerRows = useMemo(
    () =>
      (data ?? []).flatMap((m) =>
        (m.completion_by_doer ?? []).map((r) => ({ ...r, module_id: m.id, module_title: m.title })),
      ),
    [data],
  );
  return (
    <>
      <PageHeader
        title="Training"
        sub="Optional for everyone. You can require it for one project only."
        actions={<Button variant="primary" onClick={() => setOpen(true)}><Plus /> New module</Button>}
      />
      <Segmented
        className="mb-4"
        aria-label="Training view"
        value={view}
        onChange={setView}
        options={[
          { value: "modules", label: "Modules", count: data?.length },
          { value: "by_doer", label: "Per-doer completions", count: doerRows.length },
        ]}
      />
      {view === "by_doer" ? (
        <Panel padded={false}>
          <QueueTable
            caption="Training completions per doer"
            rows={doerRows}
            loading={isLoading}
            rowKey={(r) => `${r.module_id}-${r.doer_id}`}
            href={(r) => `/doers/${r.doer_id}`}
            empty={{ title: "No completions recorded yet" }}
            columns={[
              { key: "d", header: "Doer", cell: (r) => <div><Code className="text-ink">{r.doer_code}</Code><div className="text-[13px] font-semibold">{r.doer_name}</div></div>, sort: (r) => r.doer_code },
              { key: "m", header: "Module", cell: (r) => <Link to={`/training/${r.module_id}`} className="text-[13px] font-semibold hover:text-primary-ink hover:underline">{r.module_title}</Link> },
              { key: "c", hideOnMobile: true, header: "Category", width: "140px", cell: (r) => <CategoryBadge category={r.category} short /> },
              { key: "s", header: "Assessment", width: "110px", cell: (r) => (r.score_pct != null ? <b className="tabular">{r.score_pct}%</b> : <span className="text-ink-3">N/A</span>) },
              { key: "dt", hideOnMobile: true, header: "Completed", width: "130px", cell: (r) => <span className="text-[13px] text-ink-muted">{formatDate(r.completed_at)}</span> },
            ]}
          />
        </Panel>
      ) : isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-44 rounded-2xl" />)}</div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{(data ?? []).map((m) => <ModuleCard key={m.id} m={m} />)}</div>
      )}
      <NewModuleDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function ModuleCard({ m }: { m: TrainingModule }) {
  const me = useMe();
  const set = useAction((next: TrainingModule["state"]) => api.setModuleState(m.id, next, me.id), { success: (_r, n) => `Module ${n}.` });
  return (
    <section className="flex flex-col rounded-2xl border border-line-card bg-surface p-5 shadow-soft-sm">
      <div className="flex items-center gap-2">
        <Pill tone={m.state === "published" ? "success" : m.state === "draft" ? "warning" : "neutral"} className="ml-auto">{m.state}</Pill>
      </div>
      <h3 className="mt-3 text-[15px] font-bold">
        <Link to={`/training/${m.id}`} className="hover:text-primary-ink hover:underline">{m.title}</Link>
      </h3>
      <p className="mt-1 line-clamp-2 text-[14px] text-ink-muted">{m.description}</p>
      <p className="mt-3 text-[13px] text-ink-3">
        For {m.audience === "both" ? "doers and supervisors" : `${m.audience}s`}
        {" · "}
        {m.categories.length ? m.categories.map((c) => <CategoryBadge key={c} category={c} short className="after:content-[','] last:after:content-none" />) : "All categories"}
        {m.has_assessment ? " · Has an assessment" : ""}
      </p>
      <div className="mt-4">
        <div className="mb-1 flex justify-between text-[13px]"><span className="text-ink-3">{m.completions} completions</span><b className="tabular">{Math.round(m.completion_rate * 100)}%</b></div>
        <ProgressBar value={m.completion_rate * 100} tone="success" />
      </div>
      <div className="mt-auto flex items-center gap-2 pt-4">
        <span className="text-[13px] text-ink-3">Updated {formatRelative(m.updated_at)}</span>
        <Button asChild size="xs" variant="ghost" className="ml-auto"><Link to={`/training/${m.id}`}>Edit</Link></Button>
        {m.state === "draft" ? <Button size="xs" variant="primary" onClick={() => set.mutate("published")}>Publish</Button> : null}
        {m.state === "published" ? <Button size="xs" onClick={() => set.mutate("archived")}>Archive</Button> : null}
        {m.state === "archived" ? <Button size="xs" onClick={() => set.mutate("published")}>Restore</Button> : null}
      </div>
    </section>
  );
}

function NewModuleDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const me = useMe();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [audience, setAudience] = useState<TrainingModule["audience"]>("doer");
  const [category, setCategory] = useState<CategorySlug | "all">("all");
  const [assessment, setAssessment] = useState(false);
  const create = useAction(() => api.createModule({ title, description, audience, categories: category === "all" ? [] : [category], has_assessment: assessment }, me.id), {
    success: "Draft created. Add content, then publish.",
    onSuccess: (mod) => {
      onOpenChange(false);
      navigate(`/training/${mod.id}`);
      setTitle("");
      setDescription("");
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New training module" footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" loading={create.isPending} onClick={() => create.mutate(undefined)}>Create draft</Button></>}>
        <div className="space-y-4">
          <Field label="Title" required>{({ id }) => <Input id={id} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />}</Field>
          <Field label="Description">{({ id }) => <Textarea id={id} value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />}</Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Audience">{({ id }) => <Select id={id} value={audience} onChange={setAudience} options={[{ value: "doer", label: "Doers" }, { value: "supervisor", label: "Supervisors" }, { value: "both", label: "Both" }]} />}</Field>
            <Field label="Category">{({ id }) => <Select id={id} value={category} onChange={setCategory} options={[{ value: "all", label: "All categories" }, ...CATEGORY_SLUGS.map((c) => ({ value: c, label: CATEGORIES[c].label }))]} />}</Field>
          </div>
          <Checkbox checked={assessment} onChange={setAssessment} label="Include a short assessment" />
        </div>
      </DialogContent>
    </Dialog>
  );
}
