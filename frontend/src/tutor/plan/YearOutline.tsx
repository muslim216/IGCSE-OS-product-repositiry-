import type { PlanInputs } from "../../api/teachingPlan";
import { shortDay } from "../../lib/dates";
import { Check } from "lucide-react";
import { outline, type PlanWeek } from "./planWeeks";

/** The year down the side of the plan: which chapters are taught, which one is
 *  being taught, and when the exam is. Wide screens only, since the weeks beside
 *  it say the same thing in full. */
export default function YearOutline({
  weeks,
  plan,
  today,
}: Readonly<{ weeks: PlanWeek[]; plan: PlanInputs; today: string }>) {
  return (
    <aside aria-label="The year" className="sticky top-6 mt-4 hidden self-start text-sm xl:block">
      <h4 className="px-2 text-xs font-medium text-ink-500">The year</h4>
      <ol className="mt-2">
        {outline(weeks, today).map((c) => (
          <li
            key={c.id}
            className={`flex gap-2 rounded-md border-l-2 px-2 py-1.5 leading-snug ${
              c.state === "now" ? "border-brand-600 bg-surface-muted" : "border-transparent"
            }`}
          >
            <span className="w-3.5 shrink-0 pt-0.5 text-ok-700">
              {c.state === "taught" && <Check aria-hidden className="h-3.5 w-3.5" />}
            </span>
            <span className={c.state === "taught" ? "text-ink-500" : "text-ink-900"}>
              {c.name}
              <span className="block text-xs text-ink-500">{c.when}</span>
            </span>
          </li>
        ))}
      </ol>
      <h4 className="mt-5 px-2 text-xs font-medium text-ink-500">Exam</h4>
      <p className="mt-1 px-2 pl-7.5 text-ink-900">{shortDay(plan.exam_date)}</p>
    </aside>
  );
}
