import type { PlanSlot } from "../../api/teachingPlan";
import { formatCalendarDate } from "../../lib/dates";
import { outline, planWeeks } from "./planWeeks";

export interface ChapterGroup<T> {
  key: string;
  /** "3 Physical chemistry"; "Not in the plan" for what fits no lesson; null
   *  when the class has no plan, so the list shows no heading at all. */
  name: string | null;
  /** "Teaching now · lesson 2 of 8", "Done 13 Nov", "Starts 25 Jan". */
  sub: string | null;
  items: T[];
}

const OTHER = "Not in the plan";

/** Where a chapter stands: "Done 13 Nov", "Starts 25 Jan", "Teaching now ·
 *  lesson 2 of 8". A chapter whose lessons passed unrecorded (the plan's
 *  "behind") says so rather than being called done or current. */
function chapterSub(state: string, own: readonly PlanSlot[], today: string): string {
  switch (state) {
    case "taught":
      return `Done ${formatCalendarDate(own.at(-1)!.scheduled_date)}`;
    case "next":
      return `Starts ${formatCalendarDate(own[0].scheduled_date)}`;
    case "now": {
      const reached = own.filter((s) => s.scheduled_date <= today).length;
      return reached > 0 ? `Teaching now · lesson ${reached} of ${own.length}` : "Teaching now";
    }
    default:
      return "Not all lessons recorded";
  }
}

/** Puts a class's homework, tests or materials under the chapter of the lesson
 *  each belongs to: the last lesson on or before its day (`strict`: before it,
 *  for homework due on a lesson's day, which was set at the lesson before).
 *  Nothing carries its chapter yet, so this reads the plan's dates; an item with
 *  no day, or before the plan, is put aside rather than guessed. Newest chapter
 *  first, newest item first. */
export function groupByChapter<T>(
  items: readonly T[],
  dayOf: (item: T) => string | null,
  slots: readonly PlanSlot[],
  today: string,
  { strict = false }: { strict?: boolean } = {},
): ChapterGroup<T>[] {
  if (items.length === 0) return [];
  const newestFirst = (a: T, b: T) => (dayOf(b) ?? "").localeCompare(dayOf(a) ?? "");
  const lessons = slots
    .filter((s) => !s.cancelled)
    .slice()
    .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date) || a.sequence - b.sequence);
  if (lessons.length === 0)
    return [{ key: "all", name: null, sub: null, items: [...items].sort(newestFirst) }];

  const byChapter = new Map<number, T[]>();
  const other: T[] = [];
  for (const item of items) {
    const day = dayOf(item);
    const owner =
      day === null
        ? undefined
        : lessons.filter((s) => (strict ? s.scheduled_date < day : s.scheduled_date <= day)).at(-1);
    if (owner) byChapter.set(owner.chapter_id, [...(byChapter.get(owner.chapter_id) ?? []), item]);
    else other.push(item);
  }

  const chapters = outline(planWeeks(lessons), today);
  const groups: ChapterGroup<T>[] = chapters
    .filter((c) => byChapter.has(c.id))
    .reverse()
    .map((c) => {
      const own = lessons.filter((s) => s.chapter_id === c.id);
      return {
        key: `c${c.id}`,
        name: c.name,
        sub: chapterSub(c.state, own, today),
        items: byChapter.get(c.id)!.sort(newestFirst),
      };
    });
  if (other.length > 0)
    groups.push({ key: "other", name: OTHER, sub: null, items: other.sort(newestFirst) });
  return groups;
}
