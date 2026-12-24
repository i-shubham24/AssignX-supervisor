import { useState } from "react";
import { BookOpen, CheckCircle2, ExternalLink } from "lucide-react";
import { useAction, useMyTraining } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { EmptyState, ErrorState, PageHeader, Panel } from "@/components/portal/kit";
import { Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import type { TrainingModule } from "@/types/domain";

const httpsOnly = (raw: string | null) => {
  try {
    const u = new URL(raw ?? "");
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
};

type MyModule = TrainingModule & { assigned_to_me: boolean; done_by_me: boolean };

/** Supervisors read and finish the trainings QQD made for them. */
export default function MyTrainingPage() {
  return (
    <>
      <PageHeader title="My training" sub="Trainings from the quality team. Assigned ones come first." />
      <MyTrainingContent />
    </>
  );
}

export function MyTrainingContent() {
  const { data, error, isLoading, refetch } = useMyTraining();
  const rows = [...(data ?? [])].sort((a, b) => Number(a.done_by_me) - Number(b.done_by_me) || Number(b.assigned_to_me) - Number(a.assigned_to_me));
  return error ? (
    <Panel><ErrorState error={error} onRetry={() => void refetch()} /></Panel>
  ) : isLoading ? (
    <div className="skeleton h-56 rounded-2xl" />
  ) : rows.length === 0 ? (
    <Panel><EmptyState icon={<BookOpen />} title="No trainings yet" body="New trainings show up here." /></Panel>
  ) : (
    <div className="space-y-3">{rows.map((m) => <ModuleCard key={m.id} m={m} />)}</div>
  );
}

function ModuleCard({ m }: { m: MyModule }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const done = useAction(() => api.completeSupervisorTraining(m.id, me.id), { success: "Marked as done." });
  const video = httpsOnly(m.video_url);
  return (
    <Panel
      title={m.title}
      sub={m.description}
      actions={m.done_by_me ? <Pill tone="success">Done</Pill> : m.assigned_to_me ? <Pill tone="warning">Assigned to you</Pill> : null}
    >
      {open ? (
        <div className="space-y-2 text-[13px] leading-relaxed text-ink-2">
          {m.body.split(/\n\s*\n/).map((block, i) => <p key={i} className="whitespace-pre-line">{block.replace(/^##\s+/, "").replace(/\*\*/g, "")}</p>)}
          {video ? (
            <a href={video} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 font-semibold text-primary-ink hover:underline">
              Open the video <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>{open ? "Hide" : "Read"}</Button>
        {!m.done_by_me ? (
          <Button size="sm" variant="primary" disabled={!open} loading={done.isPending} onClick={() => done.mutate(undefined)}>
            <CheckCircle2 /> Mark as done
          </Button>
        ) : null}
      </div>
    </Panel>
  );
}
