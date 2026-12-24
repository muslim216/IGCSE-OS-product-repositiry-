import type { PlanBreak, PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate, shortDayYear } from "../../lib/dates";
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
  /** taught: every lesson recorded. now: the chapter of the latest lesson,
   *  not all recorded, while lessons are still to come. behind: lessons have
   *  passed unrecorded but the class has moved on (a lesson today has not
   *  passed). next: not reached yet, or one the class comes back to. */
  state: "taught" | "now" | "behind" | "next";
  when: string;
}

/** The last item that passes, or undefined. (`findLast` needs ES2023.) */
function lastWhere<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) if (test(items[i])) return items[i];
  return undefined;
}

const inOrder = (a: PlanSlot, b: PlanSlot) =>
  a.scheduled_date.localeCompare(b.scheduled_date) || a.sequence - b.sequence;

/** The chapter being taught: that of the latest lesson on or before today,
 *  unless all its lessons are recorded, and only while the plan has lessons to
 *  come. The one rule the year outline and the status line both use. */
export function currentChapter(slots: readonly PlanSlot[], today: string): number | null {
  const live = slots.filter((s) => !s.cancelled).sort(inOrder);
  if (!live.some((s) => s.scheduled_date >= today)) return null;
  const latest = lastWhere(live, (s) => s.scheduled_date <= today);
  if (!latest) return null;
  const own = live.filter((s) => s.chapter_id === latest.chapter_id);
  return own.every(isTaught) ? null : latest.chapter_id;
}

/** The year in chapters. "Taught" is read from the lessons recorded, never from
 *  the date alone: a chapter whose lessons have passed unrecorded is never
 *  called taught. */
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
  const now = currentChapter(
    weeks.flatMap((w) => w.slots),
    today,
  );
  return [...chapters.entries()].map(([id, { name, rows }]) => {
    const from = rows[0][0].number;
    const to = rows.at(-1)![0].number;
    const span = from === to ? `Week ${from}` : `Weeks ${from} to ${to}`;
    if (rows.every(([, slot]) => isTaught(slot)))
      return { id, name, state: "taught" as const, when: `${span} · taught` };
    if (id === now) return { id, name, state: "now" as const, when: `${span} · teaching now` };
    if (rows.some(([, slot]) => !isTaught(slot) && slot.scheduled_date < today))
      return { id, name, state: "behind" as const, when: `${span} · not all recorded` };
    const left = rows.filter(([, slot]) => !isTaught(slot));
    const lessons = `${left.length} ${left.length === 1 ? "lesson" : "lessons"}`;
    const when =
      left.length === rows.length
        ? `From week ${from} · ${lessons}`
        : `Returns in week ${left[0][0].number} · ${lessons} left`;
    return { id, name, state: "next" as const, when };
  });
}

/** "Monday" from a calendar date. */
export { weekdayOf as dayName } from "../../lib/dates";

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
    const owner = lastWhere(lessons, (s) => s.scheduled_date < due);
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

/** What comes next, never a date already past: the chapter of the next lesson
 *  still to teach, and until when it runs. "Runs until" when the lesson before
 *  it is the same chapter (also earlier the same day), "returns" when the
 *  chapter was taught before, else "starts". Null when every lesson to come is
 *  already recorded. */
function nextSentence(live: readonly PlanSlot[], today: string): string | null {
  const at = live.findIndex((s) => s.scheduled_date >= today && !isTaught(s));
  if (at < 0) return null;
  const next = live[at];
  const name = `${next.chapter_code} ${next.chapter_title}`;
  if (live[at - 1]?.chapter_id === next.chapter_id) {
    let end = at;
    while (live[end + 1]?.chapter_id === next.chapter_id) end += 1;
    return `${name} runs until ${shortDayYear(live[end].scheduled_date)}.`;
  }
  const before = live.slice(0, at).some((s) => s.chapter_id === next.chapter_id);
  return `${name} ${before ? "returns" : "starts"} on ${shortDayYear(next.scheduled_date)}.`;
}

/** The time between the last planned lesson and the exam, never "0 weeks". */
function gapSentence(end: string, examDate: string): string {
  const exam = shortDayYear(examDate);
  const gap = daysBetween(end, examDate);
  const last = `The last planned lesson is on ${shortDayYear(end)}`;
  if (gap >= 7) {
    const n = Math.floor(gap / 7);
    return `${last}, leaving ${n} ${n === 1 ? "week" : "weeks"} for revision before the exam on ${exam}.`;
  }
  if (gap > 0) return `${last}, ${gap} ${gap === 1 ? "day" : "days"} before the exam on ${exam}.`;
  if (gap === 0) return `${last}, the day of the exam.`;
  return `The last planned lesson, on ${shortDayYear(end)}, is after the exam on ${exam}.`;
}

/** The plan in one or two plain sentences: on plan or not, what comes next,
 *  and the time left between the last planned lesson and the exam. Only what
 *  the plan knows: a part it cannot work out is left out, never shown as
 *  nought (`PROD-2`). It says "last planned lesson", not "the syllabus
 *  finishes": a lesson lost to a cancel, or a chapter a failed reflow left out,
 *  would make that untrue. */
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
  const live = slots.filter((s) => !s.cancelled).sort(inOrder);
  const exam = shortDayYear(examDate);
  if (live.length === 0) return `Exam on ${exam}.`;
  const end = live.at(-1)!.scheduled_date;
  if (end < today) {
    const past = `The last planned lesson was on ${shortDayYear(end)}.`;
    return examDate >= today ? `${past} The exam is on ${exam}.` : past;
  }
  const next = nextSentence(live, today);
  return [onPlan ? "On plan." : null, next, gapSentence(end, examDate)].filter(Boolean).join(" ");
}

/** The homework the plan cannot put under a lesson: no due date, or due on or
 *  before its first lesson. Listed beside the plan, never dropped. */
export function unplacedHomework<T extends { id: number; due_at?: string | null }>(
  slots: readonly PlanSlot[],
  homework: readonly T[],
  timeZone: string | null | undefined,
): T[] {
  const placed = new Set(
    [...homeworkByLesson(slots, homework, timeZone).values()].flat().map((a) => a.id),
  );
  return homework.filter((a) => !placed.has(a.id));
}

/** A homework's line under its lesson: "Due Mon 23 Nov · 5 of 6 handed in", or
 *  where it stands when students cannot see it yet. The count includes anyone
 *  who handed in, a student who has since left too, so "of 6" is dropped when
 *  the count is above the class rather than show "7 of 6". */
export function homeworkLine(
  a: { status: string; due_at?: string | null; submission_count: number },
  { timeZone, memberCount }: { timeZone: string | null | undefined; memberCount?: number },
): string {
  if (a.status !== "published" && a.status !== "closed")
    return `${assignmentStatus(a.status).label} · not set yet`;
  const due = a.due_at ? `Due ${shortDayYear(dayKeyIn(new Date(a.due_at), timeZone))} · ` : "";
  const of =
    memberCount !== undefined && a.submission_count <= memberCount ? ` of ${memberCount}` : "";
  return `${due}${a.submission_count}${of} handed in`;
}
