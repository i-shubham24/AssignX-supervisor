import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/stores/useUiStore";
import { EmptyState, ErrorState, SkeletonRows } from "./kit";

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  /** Return a comparable value to make the column sortable. */
  sort?: (row: T) => string | number;
  className?: string;
  align?: "left" | "right";
  width?: string;
  /** Leave this column out of the phone card (the table still shows it). */
  hideOnMobile?: boolean;
}

/**
 * The dense list every queue uses (PRD component inventory: queue row). Rows open
 * with a click or Enter; sorting is local. Queue order defaults to whatever the page
 * passes in, which is always SLA risk first.
 *
 * Below md each row becomes a card: the first column on top, the other columns
 * as a short meta line. Dense ledgers can pass `mobileCards={false}` to keep a
 * scrolling table instead.
 */
export function QueueTable<T>({
  rows,
  columns,
  rowKey,
  href,
  loading,
  error,
  onRetry,
  empty,
  rowClassName,
  caption,
  mobileCards = true,
}: {
  rows: T[] | undefined;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  href?: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty: { icon?: React.ReactNode; title: string; body?: React.ReactNode; action?: React.ReactNode };
  rowClassName?: (row: T) => string | undefined;
  caption: string;
  mobileCards?: boolean;
}) {
  const navigate = useNavigate();
  const density = useUiStore((s) => s.density);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);

  const sorted = useMemo(() => {
    if (!rows || !sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sort) return rows;
    return [...rows].sort((a, b) => {
      const va = col.sort!(a);
      const vb = col.sort!(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [rows, sort, columns]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && (active.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Only rows that are on screen: the table and the phone cards swap at md.
      const queueRows = Array.from(document.querySelectorAll<HTMLElement>("[data-queue-row]")).filter((r) => r.getClientRects().length > 0);
      if (!queueRows.length) return;

      if (e.key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const currentIndex = queueRows.findIndex((r) => r === active || r.contains(active));
        const nextIndex = currentIndex === -1 ? 0 : Math.min(queueRows.length - 1, currentIndex + 1);
        queueRows[nextIndex]?.focus();
      } else if (e.key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const currentIndex = queueRows.findIndex((r) => r === active || r.contains(active));
        const prevIndex = currentIndex === -1 ? 0 : Math.max(0, currentIndex - 1);
        queueRows[prevIndex]?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (loading || !sorted) return <SkeletonRows rows={6} />;
  if (sorted.length === 0) return <EmptyState {...empty} />;

  const [first, ...rest] = columns;
  const metaColumns = rest.filter((c) => !c.hideOnMobile);

  return (
    <>
    {mobileCards && first ? (
      <ul className="divide-y divide-line-subtle md:hidden" aria-label={caption}>
        {sorted.map((row) => {
          const to = href?.(row);
          const body = (
            <>
              <div className="min-w-0 flex-1">
                <div className="min-w-0 text-[14px]">{first.cell(row)}</div>
                {metaColumns.length ? (
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-ink-muted">
                    {metaColumns.map((c) => (
                      <span key={c.key} className="inline-flex min-w-0 items-center gap-1.5">
                        {typeof c.header === "string" && c.header ? <span className="text-ink-3">{c.header}</span> : null}
                        {c.cell(row)}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
              {to ? <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" /> : null}
            </>
          );
          return (
            <li key={rowKey(row)} className={cn(rowClassName?.(row))}>
              {to ? (
                <div
                  role="link"
                  tabIndex={0}
                  data-queue-row="true"
                  onClick={() => navigate(to)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") navigate(to);
                  }}
                  className="group flex min-h-[56px] cursor-pointer items-start gap-3 px-4 py-3.5 transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                >
                  {body}
                </div>
              ) : (
                <div className="flex items-start gap-3 px-4 py-3.5">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    ) : null}
    <div className={cn("overflow-x-auto", mobileCards && "hidden md:block")}>
      <table className={cn("w-full border-collapse text-left", !mobileCards && "min-w-[640px]")}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line-subtle bg-surface-2">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th
                  key={c.key}
                  scope="col"
                  style={c.width ? { width: c.width } : undefined}
                  className={cn(
                    density === "compact" ? "h-9 px-3" : "h-10 px-4",
                    "text-[12px] font-medium text-ink-3",
                    c.align === "right" && "text-right",
                    c.className,
                  )}
                  aria-sort={active ? (sort?.dir === 1 ? "ascending" : "descending") : undefined}
                >
                  {c.sort ? (
                    <button
                      type="button"
                      onClick={() => setSort((s) => (s?.key === c.key ? (s.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }))}
                      className={cn("inline-flex items-center gap-1 hover:text-ink", active && "text-ink")}
                    >
                      {c.header}
                      {active ? sort?.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" /> : null}
                    </button>
                  ) : (
                    c.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {sorted.map((row) => {
            const to = href?.(row);
            return (
              <tr
                key={rowKey(row)}
                tabIndex={to ? 0 : undefined}
                data-queue-row={to ? "true" : undefined}
                onClick={to ? () => navigate(to) : undefined}
                onKeyDown={
                  to
                    ? (e) => {
                        // Enter opens; j/k or the arrow keys move between rows.
                        if (e.key === "Enter") navigate(to);
                        const row = e.currentTarget;
                        const next = e.key === "ArrowDown" || e.key === "j" ? row.nextElementSibling : e.key === "ArrowUp" || e.key === "k" ? row.previousElementSibling : null;
                        if (next instanceof HTMLElement) {
                          e.preventDefault();
                          next.focus();
                        }
                      }
                    : undefined
                }
                className={cn(
                  "group transition-colors",
                  to && "cursor-pointer hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary focus-visible:ring-inset",
                  rowClassName?.(row),
                )}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn(
                      density === "compact" ? "px-3 py-2.5 text-[13.5px]" : "px-4 py-3.5 text-[14px]",
                      "align-middle",
                      c.align === "right" && "text-right",
                      c.className,
                    )}
                  >
                    {c.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
