import type { BarDatum } from "@/components/portal/charts";
import { HOUR } from "@/lib/datetime";

export function dueByHour(dueTimes: number[], now = Date.now()): BarDatum[] {
  const start = new Date(now);
  start.setMinutes(0, 0, 0);
  const fmt = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
  return Array.from({ length: 12 }).map((_, i) => {
    const from = start.getTime() + i * HOUR;
    const to = from + HOUR;
    const count = dueTimes.filter((t) => (i === 0 ? t < to : t >= from && t < to)).length;
    return { label: i === 0 ? "Now" : fmt.format(from).replace(/\s/g, "").toLowerCase(), value: count, detail: count === 1 ? "item" : "items" };
  });
}
