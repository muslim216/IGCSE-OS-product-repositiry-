import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import type { ClassStripRow, WeekLesson } from "../../api/today";
import { shortDay } from "../../lib/dates";
import { groupColour } from "../../lib/groupColour";
import { addDays } from "../plan/planWeeks";

const lessonKey = (l: WeekLesson) =>
  [l.group_id, l.slot_id, l.lesson_id, l.start_time].map((v) => v ?? "x").join("-");

/** One lesson in its day: when, what it covers, and whether it is recorded. One
 *  that is over and is not asks how it went, which is what keeps the plan true. */
function Lesson({
  lesson,
  group,
  today,
  ended,
}: Readonly<{
  lesson: WeekLesson;
  /** The class's name, so each "How did it go?" says which lesson it means. */
  group: string | undefined;
  today: string;
  ended: ReadonlySet<number>;
}>) {
  const record = `/tutor/groups/${lesson.group_id}/plan?slot=${lesson.slot_id}&date=${lesson.lesson_date}`;
  return (
    <div className="text-sm leading-snug">
      {lesson.start_time && (
        <span className="block text-[13px] tabular-nums text-ink-500">
          {lesson.start_time.slice(0, 5)}
        </span>
      )}
      <Link
        to={`/tutor/groups/${lesson.group_id}/plan`}
        className={`hover:text-brand-600 ${lesson.recorded ? "text-ink-500" : "font-medium text-ink-900"}`}
      >
        {lesson.chapter_title ?? "Lesson"}
      </Link>
      {lesson.recorded && (
        <span className="ml-1 inline-flex align-middle text-ok-700">
          <Check aria-hidden className="h-3.5 w-3.5" />
          <span className="sr-only">recorded</span>
        </span>
      )}
      {/* Only for a lesson the plan is counting on. A class that only has a
          timetable may have met on another day, and has no plan to fall behind. */}
      {!lesson.recorded &&
        lesson.slot_id != null &&
        (lesson.lesson_date < today || ended.has(lesson.slot_id)) && (
          <Link
            to={record}
            className="mt-0.5 block font-medium text-brand-600 hover:text-brand-700"
          >
            How did it go?
            <span className="sr-only">
              {" "}
              {[group, shortDay(lesson.lesson_date)].filter(Boolean).join(", ")}
            </span>
          </Link>
        )}
    </div>
  );
}

/** The same week on a phone or tablet: the days that have lessons, one under
 *  another, as a phone's own calendar shows them. Seven columns would hide today
 *  off the edge. */
function WeekList({
  days,
  lessons,
  classes,
  today,
  ended,
}: Readonly<{
  days: string[];
  lessons: WeekLesson[];
  classes: ClassStripRow[];
  today: string;
  ended: ReadonlySet<number>;
}>) {
  const names = new Map(classes.map((c) => [c.group_id, c.name]));
  return (
    <ul className="border-y border-line-strong min-[1200px]:hidden">
      {days.map((day) => {
        const here = lessons.filter((l) => l.lesson_date === day);
        if (here.length === 0) return null;
        return (
          <li key={day} className="flex gap-4 border-line px-2 py-3 not-first:border-t">
            <span
              className={`w-14 shrink-0 text-sm font-medium ${
                day === today ? "text-brand-700" : "text-ink-500"
              }`}
            >
              {day === today ? "Today" : shortDay(day).split(" ").slice(0, 2).join(" ")}
            </span>
            <div className="min-w-0 flex-1 space-y-3">
              {here.map((l) => (
                <div key={lessonKey(l)}>
                  <span className="flex items-center gap-2 text-[13px] text-ink-500">
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 rounded-[3px]"
                      style={{ backgroundColor: groupColour(l.group_id) }}
                    />
                    {names.get(l.group_id)}
                  </span>
                  <Lesson lesson={l} group={names.get(l.group_id)} today={today} ended={ended} />
                </div>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The tutor's week: a row for each class, a column for each day, today's
 *  column marked. A lesson that is over and not recorded asks how it went; the
 *  rest of what can be done about a lesson is on its class's Plan tab. */
export default function WeekGrid({
  weekStart,
  lessons,
  classes,
  today,
  ended = new Set(),
}: Readonly<{
  weekStart: string;
  lessons: WeekLesson[];
  classes: ClassStripRow[];
  today: string;
  /** Plan slots of today's lessons that have ended unrecorded: they ask too. */
  ended?: ReadonlySet<number>;
}>) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  return (
    <section aria-labelledby="week-grid-heading">
      <h2 id="week-grid-heading" className="avora-label mb-3">
        The week
      </h2>
      {lessons.length === 0 ? (
        <p className="text-sm text-ink-500">No lessons this week.</p>
      ) : (
        <>
          <WeekList days={days} lessons={lessons} classes={classes} today={today} ended={ended} />
          {/* Each row holds links, so a keyboard scrolls it by moving through them. */}
          <div className="overflow-x-auto border-y border-line-strong max-[1199px]:hidden">
            <table className="w-full min-w-[48rem] table-fixed border-collapse text-left">
              <thead>
                <tr>
                  <th scope="col" className="w-44">
                    <span className="sr-only">Class</span>
                  </th>
                  {days.map((day) => (
                    <th
                      key={day}
                      scope="col"
                      aria-current={day === today ? "date" : undefined}
                      className={`border-l border-line px-3 py-2 text-[13px] font-medium ${
                        day === today ? "bg-brand-50 text-brand-700" : "text-ink-500"
                      }`}
                    >
                      {day === today ? "Today" : shortDay(day).split(" ")[0]}
                      <span
                        className={`block text-base font-semibold tabular-nums ${
                          day === today ? "text-brand-700" : "text-ink-900"
                        }`}
                      >
                        {Number(day.slice(8))}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {classes.map((c) => (
                  <tr key={c.group_id} className="border-t border-line align-top">
                    <th scope="row" className="px-3 py-3 text-sm font-medium">
                      <Link
                        to={`/tutor/groups/${c.group_id}/plan`}
                        className="flex items-baseline gap-2 text-ink-900 hover:text-brand-600"
                      >
                        <span
                          aria-hidden
                          className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
                          style={{ backgroundColor: groupColour(c.group_id) }}
                        />
                        {c.name}
                      </Link>
                    </th>
                    {days.map((day) => (
                      <td
                        key={day}
                        className={`space-y-2 border-l border-line px-3 py-3 ${
                          day === today ? "bg-brand-50/50" : ""
                        }`}
                      >
                        {lessons
                          .filter((l) => l.group_id === c.group_id && l.lesson_date === day)
                          .map((l) => (
                            <Lesson
                              key={lessonKey(l)}
                              lesson={l}
                              group={c.name}
                              today={today}
                              ended={ended}
                            />
                          ))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
