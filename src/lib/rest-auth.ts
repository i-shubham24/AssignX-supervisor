import { CATEGORY_SLUGS } from "./config";
import type { CategorySlug, Operator, Segment } from "@/types/domain";

const REST_ACCESS_KEY = "assignx.portal.rest.access";
const REST_REFRESH_KEY = "assignx.portal.rest.refresh";

/** Translates backend `WorkCategory` values (upper/snake) and legacy slugs into the 8 PRD categories. */
const CATEGORY_MAP: Record<string, CategorySlug> = {
  writing: "writing",
  "writing-content": "writing",
  writing_content: "writing",
  content_writing: "writing",
  design: "design",
  ui_ux: "design",
  ui_ux_design: "design",
  graphic_design: "design",
  creative: "creative",
  "creative-media": "creative",
  video_editing: "creative",
  it: "it",
  "it-software": "it",
  custom_software: "it",
  website_development: "it",
  mobile_app_development: "it",
  ai: "ai",
  "ai-automation": "ai",
  ai_automation: "ai",
  marketing: "marketing",
  digital_marketing: "marketing",
  seo_digital_marketing: "marketing",
  research: "research",
  "research-business": "research",
  data_analysis_research: "research",
  "something-else": "other",
  other: "other",
};

/** Slugs representing academic or cyber-security work that must be declined per PRD 3.2 / BR-038. */
export const OUT_OF_SCOPE_CATEGORY_SLUGS = new Set([
  "academic_technical_writing",
  "security",
  "cyber-security",
  "cyber_security",
]);

export function isOutOfScopeCategory(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  return OUT_OF_SCOPE_CATEGORY_SLUGS.has(raw.trim().toLowerCase());
}

export function normalizeCategorySlug(raw: unknown): CategorySlug {
  if (typeof raw !== "string") return "other";
  const key = raw.trim().toLowerCase();
  if (key in CATEGORY_MAP) return CATEGORY_MAP[key]!;
  if ((CATEGORY_SLUGS as string[]).includes(key)) return key as CategorySlug;
  return "other";
}

export function getRestAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(REST_ACCESS_KEY);
  } catch {
    return null;
  }
}

export function getRestRefreshToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(REST_REFRESH_KEY);
  } catch {
    return null;
  }
}

export function setRestTokens(accessToken?: string | null, refreshToken?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (accessToken) window.sessionStorage.setItem(REST_ACCESS_KEY, accessToken);
    else window.sessionStorage.removeItem(REST_ACCESS_KEY);

    if (refreshToken !== undefined) {
      if (refreshToken) window.sessionStorage.setItem(REST_REFRESH_KEY, refreshToken);
      else window.sessionStorage.removeItem(REST_REFRESH_KEY);
    }
  } catch {
    // Restricted storage context.
  }
}

export function clearRestTokens(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(REST_ACCESS_KEY);
    window.sessionStorage.removeItem(REST_REFRESH_KEY);
  } catch {
    // Restricted storage context.
  }
}

/**
 * Normalize a role or segment claim from NestJS assignX-backend (`QQD`, `SUPERVISOR`,
 * `SUPPORT`, `ADMIN`, `FOUNDER`) or lowercase portal strings.
 */
export function parsePortalSegment(raw: unknown): Segment | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "qqd" || v === "supervisor" || v === "support") return v;
  if (v === "admin" || v === "founder") return "qqd";
  return null;
}

export interface RestUserPayload {
  id: string;
  email?: string;
  role?: string;
  segment?: string;
  fullName?: string | null;
  full_name?: string | null;
  name?: string | null;
  categories?: unknown;
  onDuty?: boolean;
  on_duty?: boolean;
  activeProjects?: number;
  active_project_count?: number;
  averageRating?: number | null;
  average_rating?: number | null;
  isLead?: boolean;
  is_lead?: boolean;
  createdAt?: string;
  created_at?: string;
}

export function extractRestUser(payload: unknown): RestUserPayload | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidate =
    obj.user && typeof obj.user === "object" ? (obj.user as Record<string, unknown>) : obj;
  if (typeof candidate.id !== "string" || !candidate.id) return null;
  return candidate as unknown as RestUserPayload;
}

export function operatorFromRestUser(u: RestUserPayload): Operator | null {
  const segment = parsePortalSegment(u.segment ?? u.role);
  if (!segment || !u.id) return null;
  const rawCats = Array.isArray(u.categories) ? u.categories : [];
  const categories = [...new Set(rawCats.map((c) => normalizeCategorySlug(c)))];
  const displayName = (u.full_name ?? u.fullName ?? u.name ?? u.email ?? "Portal staff").trim();
  const activeCount =
    typeof u.active_project_count === "number"
      ? u.active_project_count
      : typeof u.activeProjects === "number"
        ? u.activeProjects
        : 0;
  const avgRating =
    typeof u.average_rating === "number"
      ? u.average_rating
      : typeof u.averageRating === "number"
        ? u.averageRating
        : null;
  return {
    id: u.id,
    full_name: displayName || "Portal staff",
    email: u.email ?? "",
    segment,
    categories,
    on_duty: typeof u.on_duty === "boolean" ? u.on_duty : typeof u.onDuty === "boolean" ? u.onDuty : true,
    active_project_count: activeCount,
    average_rating: avgRating,
    is_lead: Boolean(u.is_lead ?? u.isLead),
    joined_at: u.created_at ?? u.createdAt ?? new Date().toISOString(),
  };
}
