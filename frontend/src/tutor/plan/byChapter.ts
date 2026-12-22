import type { PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate } from "../../lib/dates";
import { outline, planWeeks } from "./planWeeks";

export interface ChapterGroup<T> {
  key: string;
  /** "3 Physical chemistry"; "Not in the plan" for what fits no lesson;
   *  "No date yet" for what has no date; null
   *  when the class has no plan, so the list shows no heading at all. */
  name: string | null;
  /** "Teaching now · lesson 2 of 8", "Done 13 Nov", "Starts 25 Jan". */
  sub: string | null;
  items: T[];
}

const OTHER = "Not in the plan";
const UNDATED = "No date yet";

/** Where a chapter stands: "Done 13 Nov", "Starts 25 Jan", "Teaching now ·
 *  lesson 2 of 8". A chapter whose lessons passed unrecorded (the plan's
 *  "behind") says so rather than being called done or current. */
function chapterSub(state: string, own: readonly PlanSlot[], today: string): string {
  switch (state) {
    case "taught":
      return `Done ${formatCalendarDate(own.at(-1)!.scheduled_date)}`;
    case "next": {
      // A chapter the plan comes back to later: its first lesson is past, so
      // "Starts" would name a date already gone.
      const upcoming = own.find((s) => s.scheduled_date >= today) ?? own[0];
      const back = own[0].scheduled_date < today;
      return `${back ? "Returns" : "Starts"} ${formatCalendarDate(upcoming.scheduled_date)}`;
    }
    case "now": {
      const reached = own.filter((s) => s.scheduled_date <= today).length;
      return reached > 0 ? `Teaching now · lesson ${reached} of ${own.length}` : "Teaching now";
    }
    default:
      return "Not all lessons recorded";
  }
}

/** Puts a class's homework, tests or materials under the chapter of the lesson
 *  each belongs to: the last lesson on or before its day. `strict` is for
 *  homework: the last lesson before its due day that has already happened,
 *  since homework is set at a lesson, not ahead of one. Nothing carries its
 *  chapter yet, so this reads the plan's dates. An item before the plan is put
 *  aside rather than guessed, and one with no date yet comes first, since it
 *  is usually the newest. Chapters are ordered by their newest item. */
export function groupByChapter<T>(
  items: readonly T[],
  dayOf: (item: T) => string | null,
  slots: readonly PlanSlot[],
  today: string,
  { strict = false }: { strict?: boolean } = {},
): ChapterGroup<T>[] {
  if (items.length === 0) return [];
  // Newest first, and an item with no date before every dated one: it is
  // usually the newest (a draft, or homework not checked yet).
  const newestFirst = (a: T, b: T) => {
    const [da, db] = [dayOf(a), dayOf(b)];
    if (da === db) return 0;
    if (da === null) return -1;
    if (db === null) return 1;
    return db.localeCompare(da);
  };
  const lessons = slots
    .filter((s) => !s.cancelled)
    .slice()
    .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date) || a.sequence - b.sequence);
  if (lessons.length === 0)
    return [{ key: "all", name: null, sub: null, items: [...items].sort(newestFirst) }];

  const byChapter = new Map<number, T[]>();
  const other: T[] = [];
  const undated: T[] = [];
  const owns = (s: PlanSlot, day: string) =>
    strict ? s.scheduled_date < day && s.scheduled_date <= today : s.scheduled_date <= day;
  for (const item of items) {
    const day = dayOf(item);
    if (day === null) {
      undated.push(item);
      continue;
    }
    let owner: PlanSlot | undefined;
    for (let i = lessons.length - 1; i >= 0 && !owner; i--)
      if (owns(lessons[i], day)) owner = lessons[i];
    if (owner) byChapter.set(owner.chapter_id, [...(byChapter.get(owner.chapter_id) ?? []), item]);
    else other.push(item);
  }

  const chapters = outline(planWeeks(lessons), today);
  const newestDay = (list: T[]) => dayOf(list[0]) ?? "";
  const groups: ChapterGroup<T>[] = chapters
    .filter((c) => byChapter.has(c.id))
    .reverse()
    .map((c) => {
      const own = lessons.filter((s) => s.chapter_id === c.id);
      return {
        key: `c${c.id}`,
        name: c.name,
        sub: chapterSub(c.state, own, today),
        items: [...byChapter.get(c.id)!].sort(newestFirst),
      };
    })
    // No ties: an item's day picks one lesson, so two chapters never share one.
    .sort((a, b) => newestDay(b.items).localeCompare(newestDay(a.items)));
  if (undated.length > 0)
    groups.unshift({ key: "undated", name: UNDATED, sub: null, items: undated });
  if (other.length > 0)
    groups.push({ key: "other", name: OTHER, sub: null, items: [...other].sort(newestFirst) });
  return groups;
}
