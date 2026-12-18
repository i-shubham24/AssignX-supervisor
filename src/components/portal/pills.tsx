import { cn } from "@/lib/cn";
import { Eye, EyeOff } from "lucide-react";
import { categoryMeta, STATUS, TICKET_PRIORITY, URGENCY, type Tone } from "@/lib/config";
import type { CategorySlug, ProjectStatus, TicketPriority, Urgency } from "@/types/domain";

const TONE: Record<Tone, string> = {
  neutral: "bg-neutral-bg text-neutral-ink",
  info: "bg-info-bg text-info-ink",
  success: "bg-success-bg text-success-ink",
  warning: "bg-warning-bg text-warning-ink",
  danger: "bg-danger-bg text-danger-ink",
  violet: "bg-violet-bg text-violet-ink",
  primary: "bg-primary-light text-primary-ink",
};

const DOT: Record<Tone, string> = {
  neutral: "bg-neutral-dot",
  info: "bg-info-dot",
  success: "bg-success-dot",
  warning: "bg-warning-dot",
  danger: "bg-danger-dot",
  violet: "bg-violet-dot",
  primary: "bg-primary",
};

/** Status is never colour alone: every pill carries its text label (NFR-032). */
export function Pill({ tone = "neutral", dot = true, pulse = false, className, children }: { tone?: Tone; dot?: boolean; pulse?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[12px] font-medium", TONE[tone], className)}>
      {dot ? <span className={cn("h-1.5 w-1.5 rounded-full", DOT[tone], pulse && "animate-[pulse-dot_1.6s_ease-in-out_infinite]")} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function StatusPill({ status, className }: { status: ProjectStatus; className?: string }) {
  const s = STATUS[status];
  return (
    <Pill tone={s.tone} className={className}>
      {s.label}
    </Pill>
  );
}

/** Urgency is only worth a pill when it is not Standard. */
export function UrgencyPill({ urgency, hideStandard = false }: { urgency: Urgency; hideStandard?: boolean }) {
  const u = URGENCY[urgency];
  if (urgency === "standard") return hideStandard ? null : <span className="text-[13px] text-ink-muted">{u.label}</span>;
  return (
    <Pill tone={u.tone} dot={false}>
      {u.label}
    </Pill>
  );
}

/** Ticket priority: only Critical stands out (red dot plus the word). The rest are plain text. */
export function PriorityText({ priority, className }: { priority: TicketPriority; className?: string }) {
  const p = TICKET_PRIORITY[priority];
  if (priority === "critical") {
    return (
      <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold text-danger-ink", className)}>
        <span className="h-2 w-2 rounded-full bg-danger-dot" aria-hidden="true" />
        {p.label}
      </span>
    );
  }
  return <span className={cn("whitespace-nowrap text-[13px] text-ink-muted", className)}>{p.label}</span>;
}

/** Category is context, not state: plain muted text. `raw` is the config slug; a category added in config after this release shows its own name. */
export function CategoryBadge({ category, raw, short = false, className }: { category: CategorySlug; raw?: string | null; short?: boolean; className?: string }) {
  const c = categoryMeta(category, raw);
  return <span className={cn("shrink-0 whitespace-nowrap text-[13px] text-ink-3", className)}>{short ? c.short : c.label}</span>;
}

/** Marks which side of the anonymity boundary something faces. */
export function SideTag({ side, children, className }: { side: "client" | "doer" | "internal"; children?: React.ReactNode; className?: string }) {
  const label = children ?? (side === "client" ? "Client sees this" : side === "doer" ? "Doer sees this" : "Internal only");
  const Icon = side === "internal" ? EyeOff : Eye;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap text-[12.5px] font-medium", side === "client" ? "text-client-ink" : side === "doer" ? "text-doer-ink" : "text-ink-3", className)}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}

export function Code({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[12.5px] font-medium tracking-tight text-ink-muted", className)}>{children}</span>;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-card bg-surface-2 px-1 font-mono text-[10.5px] font-medium text-ink-muted">
      {children}
    </kbd>
  );
}
