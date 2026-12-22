import type { PlanBreak, PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate, shortDay, shortDayYear, weekdayOf } from "../../lib/dates";
import { assignmentStatus } from "../../lib/assignmentStatus";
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

/** "Monday" from a calendar date. */
export const dayName = weekdayOf;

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

const byDate = (a: PlanSlot, b: PlanSlot) =>
  a.scheduled_date.localeCompare(b.scheduled_date) || a.sequence - b.sequence;

/** The chapter being taught: the one of the next lesson, today's included.
 *  Null once the plan's lessons are all behind it. */
export function currentChapter(slots: readonly PlanSlot[], today: string): number | null {
  const next = slots.filter((s) => !s.cancelled && s.scheduled_date >= today).sort(byDate)[0];
  return next ? next.chapter_id : null;
}

/** The plan in one or two plain sentences: on plan or not, the chapter being
 *  taught and until when, and the time left between the last planned lesson and
 *  the exam. Only what the plan knows: a part it cannot work out is left out,
 *  never shown as nought (`PROD-2`). It says "last planned lesson", not "the
 *  syllabus finishes": a lesson lost to a cancel, or a chapter a failed reflow
 *  left out, would make that untrue. */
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
  const live = slots.filter((s) => !s.cancelled).sort(byDate);
  const exam = shortDayYear(examDate);
  if (live.length === 0) return `Exam on ${exam}.`;
  const end = live.at(-1)!.scheduled_date;
  if (end < today) {
    const past = `The last planned lesson was on ${shortDayYear(end)}.`;
    return examDate >= today ? `${past} The exam is on ${exam}.` : past;
  }
  const parts: string[] = [];
  if (onPlan) parts.push("On plan.");
  const chapterId = currentChapter(live, today);
  const own = live.filter((s) => s.chapter_id === chapterId);
  if (own.length > 0) {
    const name = `${own[0].chapter_code} ${own[0].chapter_title}`;
    parts.push(
      own[0].scheduled_date > today
        ? `${name} starts on ${shortDayYear(own[0].scheduled_date)}.`
        : `${name} runs until ${shortDayYear(own.at(-1)!.scheduled_date)}.`,
    );
  }
  const gap = daysBetween(end, examDate);
  const last = `The last planned lesson is on ${shortDayYear(end)}`;
  if (gap >= 7) {
    const n = Math.floor(gap / 7);
    parts.push(
      `${last}, leaving ${n} ${n === 1 ? "week" : "weeks"} for revision before the exam on ${exam}.`,
    );
  } else if (gap > 0) {
    parts.push(`${last}, ${gap} ${gap === 1 ? "day" : "days"} before the exam on ${exam}.`);
  } else if (gap === 0) {
    parts.push(`${last}, the day of the exam.`);
  } else {
    parts.push(`The last planned lesson, on ${shortDayYear(end)}, is after the exam on ${exam}.`);
  }
  return parts.join(" ");
}

/** A homework's line under its lesson: "Due Mon 23 Nov · 5 of 6 handed in", or
 *  where it stands when students cannot see it yet. "Of 6" only when it is true:
 *  a student who left can make the count higher than the class. */
export function homeworkLine(
  a: { status: string; due_at?: string | null; submission_count: number },
  { timeZone, memberCount }: { timeZone: string | null | undefined; memberCount?: number },
): string {
  if (a.status !== "published" && a.status !== "closed")
    return `${assignmentStatus(a.status).label} · not set yet`;
  const due = a.due_at ? `Due ${shortDay(dayKeyIn(new Date(a.due_at), timeZone))} · ` : "";
  const of =
    memberCount !== undefined && a.submission_count <= memberCount ? ` of ${memberCount}` : "";
  return `${due}${a.submission_count}${of} handed in`;
}
