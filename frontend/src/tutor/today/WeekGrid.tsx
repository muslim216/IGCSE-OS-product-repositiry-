import { Link } from "react-router-dom";
import { Check } from "lucide-react";
import type { ClassStripRow, WeekLesson } from "../../api/today";
import { shortDay } from "../../lib/dates";
import { groupColour } from "../../lib/groupColour";
import { addDays } from "../plan/planWeeks";

/** One lesson in its day: when, what it covers, and whether it is recorded. One
 *  that is over and is not asks how it went, which is what keeps the plan true. */
function Lesson({ lesson, today }: Readonly<{ lesson: WeekLesson; today: string }>) {
  // Without a slot there is nothing to record it against by link, so the class's
  // plan opens on the form for that day instead.
  const record = `/tutor/groups/${lesson.group_id}/plan?${
    lesson.slot_id == null ? "" : `slot=${lesson.slot_id}&`
  }date=${lesson.lesson_date}`;
  return (
    <div className="text-sm leading-snug">
      {lesson.start_time && (
        <span className="block text-xs tabular-nums text-ink-500">
          {lesson.start_time.slice(0, 5)}
        </span>
      )}
      <span className={lesson.recorded ? "text-ink-500" : "font-medium text-ink-900"}>
        {lesson.chapter_title ?? "Lesson"}
      </span>
      {lesson.recorded && (
        <span className="ml-1 inline-flex align-middle text-ok-700">
          <Check aria-hidden className="h-3.5 w-3.5" />
          <span className="sr-only">recorded</span>
        </span>
      )}
      {!lesson.recorded && lesson.lesson_date < today && (
        <Link to={record} className="mt-0.5 block font-medium text-brand-600 hover:text-brand-700">
          How did it go?
        </Link>
      )}
    </div>
  );
}

/** The tutor's week: a row for each class, a column for each day. Today's own
 *  lessons are in the list above it, with what can be done about them; this is
 *  for seeing the week. */
export default function WeekGrid({
  weekStart,
  lessons,
  classes,
  today,
}: Readonly<{
  weekStart: string;
  lessons: WeekLesson[];
  classes: ClassStripRow[];
  today: string;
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
        // Focusable, so the scroll on a narrow screen is reachable by keyboard.
        <div
          role="region"
          aria-label="The week, day by day"
          tabIndex={0}
          className="overflow-x-auto rounded-xl border border-line bg-surface"
        >
          <table className="w-full min-w-[56rem] table-fixed border-collapse text-left">
            <thead>
              <tr>
                <td className="w-44" />
                {days.map((day) => (
                  <th
                    key={day}
                    scope="col"
                    aria-current={day === today ? "date" : undefined}
                    className={`border-l border-line px-3 py-2 text-xs font-medium ${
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
                            key={`${l.slot_id ?? "x"}-${l.start_time ?? "x"}`}
                            lesson={l}
                            today={today}
                          />
                        ))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
