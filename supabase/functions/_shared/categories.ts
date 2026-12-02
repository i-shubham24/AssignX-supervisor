/**
 * One mapping between the backend's category codes (projects.category, project_doers.discipline,
 * profiles.categories) and the portal's short slugs (src/lib/config.ts CATEGORIES).
 *
 * The database keeps its own codes; portal-api translates at the edge, both ways, so neither
 * side has to change its names. ai_automation and marketing were added to the backend in
 * migration 0176 to match the PRD's eight categories (PRD 3.3); cyber_security is a backend
 * category the portal shows as "security".
 */
const DB_TO_PORTAL = {
  writing_content: "writing",
  design: "design",
  creative_media: "creative",
  it_software: "it",
  ai_automation: "ai",
  marketing: "marketing",
  cyber_security: "security",
  research_business: "research",
  other: "other",
} as const;

export type DbCategory = keyof typeof DB_TO_PORTAL;
export type PortalCategory = (typeof DB_TO_PORTAL)[DbCategory];

const PORTAL_TO_DB = Object.fromEntries(Object.entries(DB_TO_PORTAL).map(([db, portal]) => [portal, db])) as Record<PortalCategory, DbCategory>;

/** Backend code to portal slug. Unknown or missing codes show as "other" rather than breaking a screen. */
export function toPortalCategory(code: unknown): PortalCategory {
  return (typeof code === "string" && (DB_TO_PORTAL as Record<string, PortalCategory>)[code]) || "other";
}

/** Portal slug to backend code, or null when the slug isn't a known category (reject the request). */
export function toDbCategory(slug: unknown): DbCategory | null {
  return (typeof slug === "string" && (PORTAL_TO_DB as Record<string, DbCategory>)[slug]) || null;
}

/** For staff and doer category lists. Drops anything unknown instead of guessing. */
export function toPortalCategories(codes: unknown): PortalCategory[] {
  if (!Array.isArray(codes)) return [];
  return codes.filter((c): c is DbCategory => typeof c === "string" && c in DB_TO_PORTAL).map((c) => DB_TO_PORTAL[c]);
}
