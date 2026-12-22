import type { PlanInputs } from "../../api/teachingPlan";
import { shortDay } from "../../lib/dates";
import { Check } from "lucide-react";
import { outline, weekStart, type PlanWeek } from "./planWeeks";

const heading = "mb-2 ml-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-500";

/** The year down the side of the plan: which chapters are taught, which one is
 *  being taught with its weeks, and when the exam is. Wide screens only, since
 *  the weeks beside it say the same thing in full. */
export default function YearOutline({
  weeks,
  plan,
  today,
  linked,
}: Readonly<{
  weeks: PlanWeek[];
  plan: PlanInputs;
  today: string;
  /** Week numbers on screen, which a week in the outline can jump to. A folded
   *  week is not in the page, so it is named but not linked. */
  linked?: ReadonlySet<number>;
}>) {
  const thisWeek = weeks.find((w) => w.start === weekStart(today))?.number;
  return (
    <aside
      aria-label="The year"
      className="sticky top-0 hidden self-start py-6 pr-2.5 pl-[18px] text-[13px] xl:block"
    >
      <h4 className={heading}>The year</h4>
      <ol>
        {outline(weeks, today).map((c) => (
          <li key={c.id}>
            <div
              className={`flex gap-2 rounded-md px-2 py-[7px] leading-snug ${
                c.state === "now" ? "bg-surface shadow-[inset_2px_0_0_var(--color-brand-600)]" : ""
              }`}
            >
              <span className="w-3.5 shrink-0 pt-0.5 text-ink-500">
                {c.state === "taught" && <Check aria-hidden className="h-3.5 w-3.5" />}
                {c.state === "now" && (
                  <span aria-hidden className="text-brand-600">
                    ●
                  </span>
                )}
              </span>
              <span className={c.state === "taught" ? "text-ink-500" : "text-ink-900"}>
                {c.name}
                <span className="mt-px block text-xs text-ink-500">{c.when}</span>
              </span>
            </div>
            {c.state === "now" && (
              <ul>
                {Array.from({ length: c.to - c.from + 1 }, (_, i) => c.from + i).map((n) => {
                  const now = n === thisWeek;
                  const text = `Week ${n}${now ? " · this week" : ""}`;
                  const cls = `block py-[3px] pr-2 pl-[30px] text-[12.5px] ${
                    now ? "font-semibold text-brand-600" : "text-ink-700"
                  }`;
                  return (
                    <li key={n}>
                      {linked?.has(n) ? (
                        <a href={`#plan-week-${n}`} className={`${cls} hover:text-brand-700`}>
                          {text}
                        </a>
                      ) : (
                        <span className={cls}>{text}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        ))}
      </ol>
      <h4 className={`${heading} mt-5`}>Exams</h4>
      <div className="flex gap-2 px-2 py-[7px] leading-snug text-ink-900">
        <span className="w-3.5 shrink-0" />
        <span>
          Exam
          <span className="mt-px block text-xs text-ink-500">{shortDay(plan.exam_date)}</span>
        </span>
      </div>
    </aside>
  );
}
