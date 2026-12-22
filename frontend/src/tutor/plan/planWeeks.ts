import type { PlanBreak, PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate, shortDay } from "../../lib/dates";
import { dayKeyIn } from "../../lib/timezones";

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

/** "Monday" from a calendar date. Read in UTC so no zone moves the day. */
export function dayName(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", {
    weekday: "long",
    timeZone: "UTC",
  });
}

/** Whole days from one calendar date to another. */
function daysBetween(from: string, to: string): number {
  const at = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/** Each lesson's homework: set after that lesson, so due after it and by the next.
 *  Homework carries no planned lesson yet, so this reads its due day (in the
 *  tutor's zone). Homework with no due day, or due before every lesson, sits
 *  under none rather than under a guess. */
export function homeworkByLesson<T extends { due_at?: string | null }>(
  slots: readonly PlanSlot[],
  homework: readonly T[],
  timeZone: string | null | undefined,
): Map<number, T[]> {
  const lessons = slots
    .filter((s) => !s.cancelled)
    .slice()
    .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date) || a.sequence - b.sequence);
  const by = new Map<number, T[]>();
  for (const item of homework) {
    if (!item.due_at) continue;
    const due = dayKeyIn(new Date(item.due_at), timeZone);
    const owner = lessons.filter((s) => s.scheduled_date < due).at(-1);
    if (owner) by.set(owner.id, [...(by.get(owner.id) ?? []), item]);
  }
  return by;
}

/** The chapters a week's lessons teach, each once: "3 Energetics → 4 Organic". */
export function weekChapters(week: PlanWeek): string {
  const names: string[] = [];
  for (const s of week.slots) {
    const name = `${s.chapter_code} ${s.chapter_title}`;
    if (!s.cancelled && !names.includes(name)) names.push(name);
  }
  return names.join(" → ");
}

/** The plan in one or two plain sentences: on plan or not, the chapter being
 *  taught and until when, and how long is left after the syllabus before the exam.
 *  Only what the plan knows: a part it cannot work out is left out, never shown
 *  as nought (`PROD-2`). */
export function planStatus({
  slots,
  examDate,
  today,
  onPlan,
}: {
  slots: readonly PlanSlot[];
  examDate: string;
  today: string;
  onPlan: boolean;
}): string {
  const live = slots.filter((s) => !s.cancelled);
  const exam = shortDay(examDate);
  if (live.length === 0) return `Exam on ${exam}.`;
  const parts: string[] = [];
  if (onPlan) parts.push("On plan.");
  const weeks = planWeeks(live);
  const now = outline(weeks, today).find((c) => c.state === "now");
  if (now) {
    const last = live.filter((s) => s.chapter_id === now.id).at(-1)!;
    parts.push(`${now.name} runs until ${shortDay(last.scheduled_date)}.`);
  }
  const end = live.reduce((a, s) => (s.scheduled_date > a ? s.scheduled_date : a), "");
  const gap = daysBetween(end, examDate);
  const finish = `The syllabus finishes on ${shortDay(end)}`;
  if (gap >= 7) {
    const n = Math.floor(gap / 7);
    parts.push(`${finish}, leaving ${n} ${n === 1 ? "week" : "weeks"} of revision before the exam on ${exam}.`);
  } else if (gap > 0) {
    parts.push(`${finish}, ${gap} ${gap === 1 ? "day" : "days"} before the exam on ${exam}.`);
  } else {
    parts.push(`The last lesson is on ${shortDay(end)}, after the exam on ${exam}.`);
  }
  return parts.join(" ");
}
