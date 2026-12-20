import { useState } from "react";
import { AlertTriangle, ExternalLink, FileText, Link2 } from "lucide-react";
import { toast } from "sonner";
import { useAction, useResumeReviews } from "@/api/hooks";
import * as api from "@/api/portal";
import { useMe } from "@/providers/session";
import { AttachmentPreviewDialog, type PreviewTarget } from "@/components/portal/AttachmentPreviewDialog";
import { EmptyState, Panel } from "@/components/portal/kit";
import { Code, Pill } from "@/components/portal/pills";
import { Button } from "@/components/ui/button";
import { Field, Textarea } from "@/components/ui/field";
import { Dialog, DialogContent } from "@/components/ui/overlay";
import { formatRelative } from "@/lib/datetime";
import { env } from "@/lib/env";
import { toUserError } from "@/lib/user-error";
import { safeHttpsLink } from "@/lib/safe-url";
import type { ResumeReview } from "@/types/domain";

const TYPE_LABEL: Record<NonNullable<ResumeReview["file"]>["mime_type"], string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPG",
  "image/png": "PNG",
};

function formatSize(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

/** QQD approves the resume and portfolio a doer sends after the ID step. */
export function ResumeReviews() {
  const { data, isLoading, error } = useResumeReviews();
  const rows = data ?? [];
  return (
    <section className="mt-8" aria-labelledby="resume-heading">
      <div className="mb-3 flex items-center gap-2">
        <h2 id="resume-heading" className="text-[17px] font-bold">Resumes and portfolios</h2>
        {rows.length ? <Pill tone="warning">{rows.length} to review</Pill> : null}
      </div>
      {!api.isLiveCallAvailable("fetchResumeReviews") ? (
        <Panel><EmptyState icon={<FileText />} title="Not connected yet" body="Resume review opens here once the backend supports it." /></Panel>
      ) : isLoading ? (
        <div className="skeleton h-40 rounded-2xl" />
      ) : error ? (
        <Panel><EmptyState icon={<FileText />} title="Could not load resumes" body={toUserError(error, "Reload to try again.")} /></Panel>
      ) : rows.length === 0 ? (
        <Panel><EmptyState icon={<FileText />} title="No resumes to review" /></Panel>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">{rows.map((r) => <ResumeCard key={r.id} r={r} />)}</div>
      )}
    </section>
  );
}

function ResumeCard({ r }: { r: ResumeReview }) {
  const me = useMe();
  const [mode, setMode] = useState<"approved" | "changes" | null>(null);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [opening, setOpening] = useState(false);
  const decide = useAction(
    (v: { decision: "approved" | "changes"; note: string }) => api.decideResumeReview(r.id, v.decision, v.note, me.id),
    {
      success: (_res, v) => (v.decision === "approved" ? `${r.doer_code} approved.` : `Sent your note to ${r.doer_code}.`),
      onSuccess: () => {
        setMode(null);
        setNote("");
      },
    },
  );

  const openFile = async () => {
    if (!r.file) return;
    if (env.backendMode !== "rest") {
      setPreview({
        id: r.file.id,
        filename: r.file.name,
        mime_type: r.file.mime_type,
        size_bytes: r.file.size_bytes,
        subtitle: `Resume from ${r.doer_code}`,
        demoLines: [`Doer: ${r.full_name} (${r.doer_code})`, `File type: ${TYPE_LABEL[r.file.mime_type]}`, `Size: ${formatSize(r.file.size_bytes)}`, "Demo preview. No real file is stored."],
      });
      return;
    }
    // Live: open a short-lived signed URL in a new tab. Never embed the file.
    setOpening(true);
    try {
      const url = safeHttpsLink(await api.fetchResumeFileUrl(r.id));
      if (!url) throw new Error("That file link is not safe to open.");
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (e) {
      toast.error(toUserError(e, "Could not open the file."));
    } finally {
      setOpening(false);
    }
  };

  const noteOk = mode !== "changes" || note.trim().length >= 10;

  return (
    <section className="rounded-2xl border border-line-card bg-surface p-5 shadow-soft-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Code>{r.doer_code}</Code>
        <Pill tone="warning" className="ml-auto">Waiting for review</Pill>
      </div>
      <h3 className="mt-2 text-[16px] font-bold">{r.full_name}</h3>
      <p className="text-[13px] text-ink-3">Sent {formatRelative(r.submitted_at)}.</p>

      <div className="mt-4 space-y-2">
        {r.file ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line-card p-3 text-[13px]">
            <FileText className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
            <span className="min-w-0 break-all font-bold">{r.file.name}</span>
            <span className="text-ink-3">{TYPE_LABEL[r.file.mime_type]}, {formatSize(r.file.size_bytes)}</span>
            <Button type="button" size="xs" variant="ghost" className="ml-auto" loading={opening} onClick={() => void openFile()}>
              <ExternalLink className="h-3.5 w-3.5" /> Open file
            </Button>
          </div>
        ) : (
          <p className="text-[13px] text-ink-3">No resume file. Links only.</p>
        )}
        {r.links.length ? (
          <ul className="space-y-1.5" aria-label="Portfolio links">
            {r.links.map((link) => {
              const href = safeHttpsLink(link);
              return (
                <li key={link} className="flex flex-wrap items-center gap-2 rounded-xl border border-line-card p-3 text-[13px]">
                  <Link2 className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
                  <span className="min-w-0 break-all">{link}</span>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 font-bold text-primary-ink underline-offset-2 hover:underline">
                      Open <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  ) : (
                    <span className="ml-auto inline-flex items-center gap-1 text-warning-ink">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" /> Not https. Do not open.
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setMode("approved")}>Approve</Button>
        <Button variant="ghost" onClick={() => setMode("changes")}>Ask for changes</Button>
      </div>

      <AttachmentPreviewDialog item={preview} open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)} />

      {mode ? (
        <Dialog open onOpenChange={(o) => !o && setMode(null)}>
          <DialogContent
            title={mode === "approved" ? `Approve ${r.doer_code}?` : `Ask ${r.doer_code} for changes`}
            description={mode === "approved" ? "The resume and links are marked as approved." : undefined}
            footer={
              <>
                <Button variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
                <Button
                  variant={mode === "approved" ? "primary" : "danger"}
                  disabled={!noteOk}
                  loading={decide.isPending}
                  onClick={() => decide.mutate({ decision: mode, note })}
                >
                  {mode === "approved" ? "Approve" : "Send to doer"}
                </Button>
              </>
            }
          >
            {mode === "changes" ? (
              <Field label="What to change" hint="The doer sees this.">
                {({ id, describedBy }) => (
                  <Textarea id={id} rows={3} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={describedBy} placeholder="For example: the PDF is cut off. Upload the full resume." autoFocus />
                )}
              </Field>
            ) : (
              <p className="text-[14px] text-ink-2">{r.full_name} can take work once their other checks pass.</p>
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
