import { useId, type ReactNode } from "react";
import { WEEKDAYS } from "../api/groups";
import type { PastPaperPlan, PastPaperStartOption } from "../api/pastPaperPlan";
import { Input } from "../components/controls";
import { shortDayYear } from "../lib/dates";
import { howOften } from "./PastPaperDates";

type StartChoice = PastPaperStartOption["kind"] | "own";
export type Values = {
  /** Null until the tutor or an earlier save has chosen. */
  startChoice: StartChoice | null;
  start: string;
  weekdays: number[];
  everyWeeks: number;
  examPapers: string[];
};

function startReason({ kind, break_label }: PastPaperStartOption): string {
  if (kind === "after_break") return break_label ? `After ${break_label}` : "After the break";
  return kind === "revision_start" ? "When revision starts" : "6 weeks before revision";
}

/** One question, its words on the left and its answers beside them. */
function Question({
  title,
  hint,
  children,
}: Readonly<{ title: string; hint?: string; children: ReactNode }>) {
  return (
    <fieldset className="grid min-w-0 gap-3 border-t border-line py-5 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-5">
      {/* A floated legend is laid out like any other block, so it can sit in the
          grid; the float itself does nothing there. */}
      <legend className="float-left text-sm font-medium text-ink-900">
        {title}
        {hint && <span className="mt-1 block text-[13px] font-normal text-ink-500">{hint}</span>}
      </legend>
      <div className="min-w-0 space-y-3">{children}</div>
    </fieldset>
  );
}

/** A radio button or tick box with its words, the whole box pressable. */
function Choice({
  title,
  detail,
  ...input
}: Readonly<{
  type: "radio" | "checkbox";
  name: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  detail?: string;
}>) {
  return (
    <label className="avora-control flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-md border bg-surface px-3 py-2.5 text-sm has-[:checked]:bg-brand-50 has-[:checked]:ring-1 has-[:checked]:ring-brand-600 sm:w-auto sm:min-w-44">
      <input {...input} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" />
      <span className="min-w-0 break-words">
        <span className="font-medium text-ink-900">{title}</span>{" "}
        {detail && <span className="block text-[13px] text-ink-500">{detail}</span>}
      </span>
    </label>
  );
}

/** The questions on the past papers setup screen (T-143). */
export default function PastPaperChoices({
  plan,
  values,
  onDays,
  onPapers,
}: Readonly<{
  plan: PastPaperPlan;
  values: Values;
  /** The start, the days or how often: each lays the dates out again. */
  onDays: (patch: Partial<Values>) => void;
  onPapers: (patch: Partial<Values>) => void;
}>) {
  const name = useId();
  const toggled = <T,>(list: T[], one: T) =>
    list.includes(one) ? list.filter((x) => x !== one) : [...list, one];
  return (
    <>
      <Question title="When do they start?">
        <div className="flex flex-wrap gap-2">
          {plan.start_options.map((o) => (
            <Choice
              key={o.kind}
              type="radio"
              name={`${name}-start`}
              checked={values.startChoice === o.kind}
              onChange={() => onDays({ startChoice: o.kind, start: o.start_date })}
              title={shortDayYear(o.start_date)}
              detail={startReason(o)}
            />
          ))}
          <Choice
            type="radio"
            name={`${name}-start`}
            checked={values.startChoice === "own"}
            onChange={() => onDays({ startChoice: "own" })}
            title="Pick a date"
            detail="Any day you choose"
          />
        </div>
        {values.startChoice === "own" && (
          <label className="flex flex-wrap items-center gap-2 text-sm text-ink-700">
            First past paper date
            <Input
              type="date"
              className="w-44"
              max={plan.latest_start_date ?? undefined}
              value={values.start}
              onChange={(e) => onDays({ start: e.target.value })}
            />
          </label>
        )}
      </Question>

      <Question title="How often?" hint="Pick the days, then how often.">
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">Days</legend>
          {WEEKDAYS.map((day, weekday) => {
            const on = values.weekdays.includes(weekday);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                aria-label={day}
                onClick={() => onDays({ weekdays: toggled(values.weekdays, weekday) })}
                className={`avora-control min-h-11 min-w-12 rounded-md border px-2 text-sm font-medium ${
                  on ? "bg-brand-100 text-brand-700 ring-1 ring-brand-600" : "text-ink-900"
                }`}
              >
                {day.slice(0, 3)}
              </button>
            );
          })}
        </fieldset>
        <div role="radiogroup" aria-label="How often" className="flex flex-wrap gap-2">
          {[1, 2, 3, 4].map((n) => (
            <Choice
              key={n}
              type="radio"
              name={`${name}-every`}
              checked={values.everyWeeks === n}
              onChange={() => onDays({ everyWeeks: n })}
              title={n === 1 ? "Every week" : `Every ${n} weeks`}
            />
          ))}
        </div>
        {values.weekdays.length > 0 && (
          <p className="text-sm text-ink-700">
            {howOften(
              [...values.weekdays].sort((a, b) => a - b),
              values.everyWeeks,
            )}
            .
          </p>
        )}
      </Question>

      <Question
        title="Which exam papers do students practise?"
        hint="These are the papers in your academic calendar. Avora takes turns between the ones you tick."
      >
        <div className="flex flex-wrap gap-2">
          {plan.exam_papers.map((p) => (
            <Choice
              key={p.name}
              type="checkbox"
              name={`${name}-paper`}
              checked={values.examPapers.includes(p.name)}
              onChange={() => onPapers({ examPapers: toggled(values.examPapers, p.name) })}
              title={p.name}
              detail={`Exam ${shortDayYear(p.exam_date)}`}
            />
          ))}
        </div>
      </Question>
    </>
  );
}
