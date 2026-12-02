/**
 * Quality check lists by backend category code. Mirrors QC_CHECKLISTS in the portal
 * (src/lib/config.ts), so the server decides whether a checklist is complete instead of
 * trusting the browser. "other" has no fixed list: the supervisor adds their own checks.
 */
export const QC_CHECKS: Record<string, string[]> = {
  writing_content: ["brief", "report", "facts", "tone", "format"],
  design: ["source", "licensed", "formats", "brand"],
  creative_media: ["licensed", "export", "aspect", "audio"],
  it_software: ["tested", "review", "security", "handover"],
  ai_automation: ["e2e", "credentials", "errors", "handover"],
  marketing: ["goal", "sources", "access"],
  cyber_security: ["scope", "findings", "repro", "fixes"],
  research_business: ["sources", "accuracy", "originality", "conclusions"],
  other: [],
};

export interface QcInput {
  checks: Record<string, boolean>;
  custom_checks: { label: string; done: boolean }[];
  notes: string;
  originality_pct: number | null;
  ai_score_pct: number | null;
}

function pct(value: unknown): number | null {
  const n = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(n) ? null : Math.max(0, Math.min(100, Math.round(n)));
}

/** Keep only known fields and sane values. Unknown check ids are dropped. */
export function cleanQc(category: string, raw: Record<string, unknown>): QcInput {
  const allowed = QC_CHECKS[category] ?? [];
  const checksIn = (raw.checks && typeof raw.checks === "object" ? raw.checks : {}) as Record<string, unknown>;
  const checks: Record<string, boolean> = {};
  for (const id of allowed) checks[id] = checksIn[id] === true;
  const custom = Array.isArray(raw.custom_checks) ? raw.custom_checks : [];
  return {
    checks,
    custom_checks: custom
      .slice(0, 20)
      .map((c) => c as { label?: unknown; done?: unknown })
      .filter((c) => typeof c.label === "string" && c.label.trim())
      .map((c) => ({ label: String(c.label).trim().slice(0, 120), done: c.done === true })),
    notes: typeof raw.notes === "string" ? raw.notes.trim().slice(0, 2000) : "",
    originality_pct: pct(raw.originality_pct),
    ai_score_pct: pct(raw.ai_score_pct),
  };
}

/** Same rule as the portal: every fixed check, plus every custom one; "other" needs at least one. */
export function qcComplete(category: string, qc: QcInput): boolean {
  const allowed = QC_CHECKS[category] ?? [];
  if (allowed.length === 0) return qc.custom_checks.length > 0 && qc.custom_checks.every((c) => c.done);
  return allowed.every((id) => qc.checks[id]) && qc.custom_checks.every((c) => c.done);
}
