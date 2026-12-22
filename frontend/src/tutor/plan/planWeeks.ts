import type { PlanBreak, PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate } from "../../lib/dates";

/* The year plan's arithmetic, on ISO dates throughout: a planned lesson is a day
   in the class's calendar, not an instant, so no zone ever moves it. */

/** ISO date plus whole days (UTC arithmetic, so no timezone drift). */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The Monday of the ISO date's week, as an ISO date. */
export function weekStart(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return addDays(iso, -((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7));
}

export interface PlanWeek {
  /** The week's Monday. */
  start: string;
  /** Counted over the weeks that have lessons, so a holiday does not use one up. */
  number: number;
  slots: PlanSlot[];
}

export function planWeeks(slots: readonly PlanSlot[]): PlanWeek[] {
  const weeks = new Map<string, PlanSlot[]>();
  for (const slot of slots) {
    const key = weekStart(slot.scheduled_date);
    weeks.set(key, [...(weeks.get(key) ?? []), slot]);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, rows], i) => ({ start, number: i + 1, slots: rows }));
}

/** "11 to 17 Jan", or "28 Dec to 3 Jan" across a month. */
export function weekRange(start: string): string {
  const end = addDays(start, 6);
  const to = formatCalendarDate(end);
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${Number(start.slice(8))} to ${to}`
    : `${formatCalendarDate(start)} to ${to}`;
}

/** "17:00 to 18:30", or just the start when the length is unknown. Null stays
 *  null: an unknown time is not midnight. */
export function lessonTimes(
  start: string | null | undefined,
  minutes: number | null | undefined,
): string | null {
  if (!start) return null;
  const from = start.slice(0, 5);
  if (!minutes) return from;
  const [h, m] = from.split(":").map(Number);
  const end = (h * 60 + m + minutes) % (24 * 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${from} to ${two(Math.floor(end / 60))}:${two(end % 60)}`;
}

/** The breaks that begin in this week or in the empty weeks after it. */
export function breaksAfter(
  week: string,
  next: string | undefined,
  breaks: readonly PlanBreak[],
): PlanBreak[] {
  return breaks.filter((b) => b.start_date >= week && (next === undefined || b.start_date < next));
}

export const isTaught = (slot: PlanSlot) =>
  slot.provenance === "confirmed" || slot.provenance === "completed";

export interface OutlineChapter {
  id: number;
  name: string;
  state: "taught" | "now" | "next";
  when: string;
}

/** The year in chapters. "Taught" is read from the lessons recorded, never from
 *  the date alone: a chapter whose lessons have passed unrecorded is still the
 *  one being taught. */
export function outline(weeks: readonly PlanWeek[], today: string): OutlineChapter[] {
  const chapters = new Map<number, { name: string; rows: [PlanWeek, PlanSlot][] }>();
  for (const week of weeks)
    for (const slot of week.slots) {
      if (slot.cancelled) continue;
      const entry = chapters.get(slot.chapter_id) ?? {
        name: `${slot.chapter_code} ${slot.chapter_title}`,
        rows: [],
      };
      entry.rows.push([week, slot]);
      chapters.set(slot.chapter_id, entry);
    }
  return [...chapters.entries()].map(([id, { name, rows }]) => {
    const from = rows[0][0].number;
    const to = rows.at(-1)![0].number;
    const span = from === to ? `Week ${from}` : `Weeks ${from} to ${to}`;
    if (rows.every(([, slot]) => isTaught(slot)))
      return { id, name, state: "taught" as const, when: `${span} · taught` };
    if (rows.some(([, slot]) => isTaught(slot) || slot.scheduled_date <= today))
      return { id, name, state: "now" as const, when: `${span} · teaching now` };
    const lessons = `${rows.length} ${rows.length === 1 ? "lesson" : "lessons"}`;
    return { id, name, state: "next" as const, when: `From week ${from} · ${lessons}` };
  });
}
