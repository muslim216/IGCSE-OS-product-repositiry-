import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import type { PastPaperExam, PlannedPastPaper, UndoneMove } from "../api/pastPaperPlan";
import { WEEKDAYS } from "../api/groups";
import { Button, Field, Input, buttonClasses } from "../components/controls";
import { PlanLine, type PlanStop } from "../components/drawings";
import { EmptyState } from "../components/ui";
import { shortDayYear } from "../lib/dates";
import { friendlyError } from "../lib/errors";
import { joinAnd } from "../lib/schedule";

/* What the past paper plan's tab and its setup screen share (T-143): the dates on
   the plan line, the way to move one, and the sentences both of them say. */

export const pastPapers = (n: number) => `${n} past ${n === 1 ? "paper" : "papers"}`;

/** "One past paper a week, on Monday", "2 past papers every 3 weeks, on ...". */
export function howOften(weekdays: readonly number[], everyWeeks: number): string {
  const count = weekdays.length === 1 ? "One past paper" : pastPapers(weekdays.length);
  const every = everyWeeks === 1 ? "a week" : `every ${everyWeeks} weeks`;
  return `${count} ${every}, on ${joinAnd(weekdays.map((d) => WEEKDAYS[d]))}`;
}

/** A day the tutor chose that the exam dates no longer allow. "That date", not the
 *  paper: a date put back can take a different paper's turn. */
export function undoneText({ exam_paper, moved_date, new_date }: UndoneMove): string {
  const now = new_date ? `is back on ${shortDayYear(new_date)}` : "was taken out";
  return `You had moved ${exam_paper} to ${shortDayYear(moved_date)}, which is too late now. That date ${now}.`;
}

/** Past papers are planned up to the exams, so without a teaching plan in use
 *  there is nothing to plan towards. */
export function AddExamPapersFirst({ groupId }: Readonly<{ groupId: number }>) {
  return (
    <EmptyState
      title="Add your exam papers first"
      hint="Past papers are planned up to the exams. Add the exam dates in Plan settings, then draft your teaching plan and use it."
      action={
        <Link to={`/tutor/groups/${groupId}/plan?settings=1`} className={buttonClasses()}>
          Open Plan settings
        </Link>
      }
    />
  );
}

/** Opens in the row, in place of its date. */
function MoveForm({
  item,
  pending,
  error,
  onMove,
  onCancel,
}: Readonly<{
  item: PlannedPastPaper;
  pending: boolean;
  error: Error | null;
  onMove: (date: string) => void;
  onCancel: () => void;
}>) {
  const [date, setDate] = useState(item.scheduled_date);
  const form = useRef<HTMLFormElement>(null);
  // On opening, and again when the day is refused: the button that was pressed
  // was switched off meanwhile, and the date is what needs changing.
  useEffect(() => {
    form.current?.querySelector("input")?.focus();
  }, [error]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!date || pending) return;
    if (date === item.scheduled_date) onCancel();
    else onMove(date);
  }

  return (
    <form ref={form} noValidate onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field
        label={`New date for this ${item.exam_paper} past paper`}
        error={error && friendlyError(error)}
        className="w-full max-w-sm"
      >
        <Input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !pending) onCancel();
          }}
        />
      </Field>
      <Button type="submit" disabled={!date} loading={pending}>
        Move
      </Button>
      <Button variant="ghost" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/**
 * Every past paper and the exams they lead to, on the plan line. Dates already past
 * are folded away above it.
 *
 * `onMove` settles once `items` can show the new day, and rejects with the server's
 * reason. The date then takes focus wherever in the list it has gone.
 */
export default function PastPaperDates({
  items,
  exams,
  today,
  canMove = true,
  onMove,
}: Readonly<{
  items: PlannedPastPaper[];
  /** Of the exam papers being practised. */
  exams: PastPaperExam[];
  /** The class's day, from the server. */
  today: string;
  /** Off while `items` are not the answer to what is chosen on the page. */
  canMove?: boolean;
  onMove: (item: PlannedPastPaper, date: string) => Promise<unknown>;
}>) {
  // Rows are known by `pattern_date`: a date in a preview has no id yet.
  const [open, setOpen] = useState<string | null>(null);
  const [focusOn, setFocusOn] = useState<{ pattern: string; date: string } | null>(null);
  const [said, setSaid] = useState("");
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const move = useMutation({
    mutationFn: ({ item, date }: { item: PlannedPastPaper; date: string }) => onMove(item, date),
  });
  const { reset } = move;

  useEffect(() => {
    if (canMove) return;
    // The dates are about to be replaced under the form. `reset` also lets go of
    // a move in flight, so its answer cannot take focus from what changed them.
    setOpen(null);
    setSaid("");
    reset();
  }, [canMove, reset]);

  useEffect(() => {
    if (!focusOn) return;
    const row = items.find((i) => i.pattern_date === focusOn.pattern);
    if (row && row.scheduled_date !== focusOn.date) return; // Not shown there yet.
    buttons.current.get(focusOn.pattern)?.focus();
    setFocusOn(null);
  }, [focusOn, items]);

  function close(item: PlannedPastPaper, date = item.scheduled_date) {
    setOpen(null);
    setFocusOn({ pattern: item.pattern_date, date });
    reset();
  }

  function row(item: PlannedPastPaper): ReactNode {
    const name = `${item.exam_paper} past paper`;
    const key = item.pattern_date;
    if (open === key)
      return (
        <MoveForm
          item={item}
          pending={move.isPending}
          error={move.error}
          onCancel={() => close(item)}
          onMove={(date) =>
            move.mutate(
              { item, date },
              {
                onSuccess: () => {
                  setSaid(`${name} moved to ${shortDayYear(date)}.`);
                  close(item, date);
                },
              },
            )
          }
        />
      );
    return (
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm">
        <button
          type="button"
          ref={(el) => {
            if (el) buttons.current.set(key, el);
            else buttons.current.delete(key);
          }}
          // One at a time: a second is worked out without the first.
          disabled={!canMove || move.isPending}
          aria-label={`${shortDayYear(item.scheduled_date)}, move ${name}`}
          onClick={() => {
            reset();
            setSaid("");
            setOpen(key);
          }}
          // The space above and below makes it big enough to tap without
          // moving the words off the line's circle.
          className="-my-2 min-w-32 py-2 text-left font-medium tabular-nums text-brand-600 hover:text-brand-700 hover:underline disabled:text-ink-500 disabled:no-underline"
        >
          {shortDayYear(item.scheduled_date)}
        </button>
        <span className="min-w-0 break-words text-ink-900">{name}</span>
        {item.scheduled_date === today && (
          <span className="text-[13px] font-medium text-ink-900">Today</span>
        )}
        {item.moved && <span className="text-[13px] text-ink-500">You moved this</span>}
      </div>
    );
  }

  const earlier = items.filter((i) => i.scheduled_date < today);
  const stops: (PlanStop & { date: string })[] = [
    ...items
      .filter((i) => i.scheduled_date >= today)
      .map((i) => ({
        id: i.pattern_date,
        state: "next" as const,
        date: i.scheduled_date,
        content: row(i),
      })),
    ...exams
      .filter((e) => e.exam_date >= today)
      .map((e) => ({
        id: `exam-${e.name}`,
        state: "exam" as const,
        date: e.exam_date,
        content: (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm">
            <span className="min-w-32 font-medium tabular-nums text-ink-900">
              {shortDayYear(e.exam_date)}
            </span>
            <span className="min-w-0 break-words text-ink-900">{e.name} exam</span>
          </div>
        ),
      })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div>
      {/* Mounted for good, so a change to its text is announced. */}
      <output className="block text-sm text-ok-700 empty:sr-only">{said}</output>
      {earlier.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[13px] font-medium text-ink-500">
            Earlier: {pastPapers(earlier.length)}
          </summary>
          <ul className="mt-3 space-y-4 pl-9">
            {earlier.map((i) => (
              <li key={i.pattern_date}>{row(i)}</li>
            ))}
          </ul>
        </details>
      )}
      {stops.length > 0 && (
        <div className="mt-4">
          <PlanLine label="Past papers and exams to come" stops={stops} />
        </div>
      )}
    </div>
  );
}
