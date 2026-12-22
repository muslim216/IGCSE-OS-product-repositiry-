import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  acceptPlan,
  cancelPlanSlot,
  draftPlan,
  editPlanSlot,
  getPlan,
  replanPlan,
  type DraftOutcome,
  type PlanInputs,
  type PlanProgress,
  type ReflowOutcome,
  type PlanSlot,
  type PlanBreak,
} from "../api/teachingPlan";
import { myOrganization } from "../api/auth";
import { useMyTimezone } from "../auth/AuthContext";
import type { Assignment } from "../api/homework";
import { listChapters, type Chapter } from "../api/syllabus";
import { Check, Clock, MoreHorizontal } from "lucide-react";
import { friendlyError } from "../lib/errors";
import { formatCalendarDate, formatDate, shortDay } from "../lib/dates";
import { dayKeyIn } from "../lib/timezones";
import { SectionCard } from "../components/ui";
import { Button, Input, Select } from "../components/controls";
import { ConfirmDialog, ErrorState, SectionSkeleton } from "../components/page";
import YearOutline from "./plan/YearOutline";
import {
  addDays,
  breaksAfter,
  dayName,
  homeworkByLesson,
  homeworkLine,
  isTaught,
  unplacedHomework,
  lessonTimes,
  planStatus,
  planWeeks,
  weekChapters,
  weekRange,
  weekStart,
  type PlanWeek,
} from "./plan/planWeeks";

const POLL_MS = 3000;

/** A plan adopted mid-year has every earlier homework before its first lesson;
 *  a few are named here and the rest are on the Homework tab. */
const UNPLACED_SHOWN = 5;

/** "17:00:00" -> "17:00". null stays null: an unknown time is not midnight. */
function hhmm(time: string | null | undefined): string | null {
  return time ? time.slice(0, 5) : null;
}

type SlotPatch = { scheduled_date?: string; chapter_id?: number; start_time?: string };

/** Splits weeks into earlier / open / later: this week and the next three stay
 *  open. A plan with nothing in that window (a draft for next term, or one that
 *  is wholly past) still opens on something rather than showing a bare fold.
 *  `today` is the tutor's own day (their zone, else the organization's), not the
 *  browser's. */
function splitWeeks(weeks: PlanWeek[], today: string) {
  const thisWeek = weekStart(today);
  const lastOpen = addDays(thisWeek, 21);
  let open = weeks.filter((w) => w.start >= thisWeek && w.start <= lastOpen);
  if (open.length === 0) {
    const firstFuture = weeks.find((w) => w.start >= thisWeek);
    open = firstFuture
      ? weeks.filter(
          (w) => w.start >= firstFuture.start && w.start <= addDays(firstFuture.start, 21),
        )
      : weeks.slice(-1);
  }
  const first = open[0].start;
  const last = open.at(-1)!.start;
  return {
    earlier: weeks.filter((w) => w.start < first),
    open,
    later: weeks.filter((w) => w.start > last),
  };
}

type OutcomeNote = { tone: "risk" | "warn"; text: string };

/** Says plainly when the weights did not come from the AI, and why (`PROD-1`). */
function outcomeNotes(outcome: DraftOutcome | null, jobFailed: boolean): OutcomeNote[] {
  const notes: OutcomeNote[] = [];
  if (jobFailed) {
    notes.push({
      tone: "risk",
      text: "The last attempt to draft the plan did not run. Try again.",
    });
  }
  if (outcome?.status === "failed") {
    notes.push({
      tone: "risk",
      text: outcome.failure_message ?? "The plan could not be drafted.",
    });
  } else if (outcome?.status === "stale") {
    notes.push({
      tone: "warn",
      text: "Inputs changed since this draft — draft again before accepting.",
    });
  } else if (outcome?.status === "skipped") {
    notes.push({
      tone: "warn",
      text: "This draft was not generated, so there is nothing to accept. Draft the plan again.",
    });
  } else if (outcome?.status === "drafted" && outcome.weight_source !== "ai") {
    notes.push({
      tone: "warn",
      text: `These lesson counts did not come from the AI's advice. ${
        outcome.degraded_reason ?? "No reason was recorded."
      }`,
    });
  } else if (outcome?.status === "drafted" && outcome.defaulted_chapters > 0) {
    notes.push({
      tone: "warn",
      text: `${outcome.defaulted_chapters} chapter${
        outcome.defaulted_chapters === 1 ? " got a default share" : "s got a default share"
      } — the AI gave no advice for ${outcome.defaulted_chapters === 1 ? "it" : "them"}.`,
    });
  }
  return notes;
}

function OutcomeBanner({ notes }: Readonly<{ notes: OutcomeNote[] }>) {
  return (
    <div className="mt-3 space-y-2">
      {notes.map((n) => (
        <p
          key={n.text}
          role="status"
          className={`rounded-md px-3 py-2 text-sm ${
            n.tone === "risk" ? "bg-risk-100 text-risk-600" : "bg-warn-100 text-warn-700"
          }`}
        >
          {n.text}
        </p>
      ))}
    </div>
  );
}

/** Says what the last automatic syllabus-change reflow did (task 6.8). A failure
 *  is stated; a skip and a success stay quiet. */
function ReflowNote({ reflow }: { reflow: ReflowOutcome | null | undefined }) {
  if (!reflow || !reflow.at) return null;
  const when = formatDate(reflow.at);
  if (reflow.status === "failed") {
    return (
      <p role="alert" className="mt-3 rounded-md bg-risk-100 px-3 py-2 text-sm text-risk-600">
        Your syllabus changed on {when}, but the plan couldn&apos;t be reshuffled:{" "}
        {reflow.failure_message ?? "no reason was recorded."}
      </p>
    );
  }
  if (reflow.status === "skipped") {
    return (
      <p className="mt-2 text-[13px] text-ink-500">
        Your syllabus changed on {when}; the plan was left as it was
        {reflow.reason ? ` (${reflow.reason})` : ""}.
      </p>
    );
  }
  if (reflow.status === "reflowed") {
    return (
      <p className="mt-2 text-[13px] text-ink-500">Updated for your syllabus changes on {when}.</p>
    );
  }
  // An unknown status is not guessed at: say nothing rather than something false.
  return null;
}

/** Planned lessons with no recorded lesson (task 6.6, AV-18). "Not recorded" is
 *  the fact: the lesson may have been taught and never logged, so this does not
 *  blame. Its button offers a re-plan that only drafts; the tutor still accepts it. */
function behindText(progress: PlanProgress): string | null {
  if (progress.missed < 1 || !progress.earliest_missed_date) return null;
  const n = progress.missed;
  return `${n} planned ${n === 1 ? "lesson hasn't" : "lessons haven't"} been recorded since ${shortDay(
    progress.earliest_missed_date,
  )}. Record ${n === 1 ? "it" : "them"}, or re-plan from today.`;
}

function SlotRow({
  slot,
  chapters,
  chaptersReady,
  chaptersError,
  onRetryChapters,
  locked,
  saving,
  onSave,
  onCancel,
  cancelling = false,
  cancelBusy = false,
  wantsFocus = false,
  onFocusDone,
  onRestoreFocus,
  lessonMinutes,
  chapterStarts = false,
  recordLink,
  overviewLink,
}: {
  slot: PlanSlot;
  chapters: Chapter[];
  /** False until the subject's chapter list has loaded: the select would be empty. */
  chaptersReady: boolean;
  /** The chapter list failed to load; said out loud rather than shown as no chapters. */
  chaptersError: boolean;
  onRetryChapters: () => void;
  /** A draft job is running and will replace generated slots under the tutor's hands. */
  locked: boolean;
  saving: boolean;
  onSave: (patch: SlotPatch, done: () => void) => void;
  /** Only the accepted plan's untaught lessons can be cancelled (AV-120). */
  onCancel?: () => void;
  cancelling?: boolean;
  /** Any cancel is in flight: the shift is one at a time, so none may start. */
  cancelBusy?: boolean;
  /** Editing ended: the row's Edit button should take focus back (the row may
   *  have been rebuilt by then, so the list remembers the request). */
  wantsFocus?: boolean;
  onFocusDone: () => void;
  onRestoreFocus: (date: string) => void;
  lessonMinutes: number;
  /** The first lesson of its chapter. */
  chapterStarts?: boolean;
  /** Where to record this lesson, once its day has passed and nobody has. */
  recordLink?: string;
  /** Where to see what happened in this lesson, once it is recorded. */
  overviewLink?: string;
}) {
  const [editing, setEditing] = useState(false);
  // On a phone the row's actions sit behind a "…" button; on a wide screen hover
  // or focus reveals them. Neither path is mouse-only.
  const [menuOpen, setMenuOpen] = useState(false);
  const [date, setDate] = useState(slot.scheduled_date);
  const [chapterId, setChapterId] = useState(slot.chapter_id);
  const [startTime, setStartTime] = useState(hhmm(slot.start_time) ?? "");
  const dateLabelRef = useRef<HTMLLabelElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const actionsId = useId();

  useEffect(() => {
    if (editing) dateLabelRef.current?.querySelector("input")?.focus();
  }, [editing]);
  useEffect(() => {
    if (!wantsFocus || editing) return;
    const edit = editRef.current;
    // Below md the actions are folded away until "…" opens them: focus that then.
    const shown = edit?.parentElement && getComputedStyle(edit.parentElement).display !== "none";
    (shown ? edit : moreRef.current)?.focus();
    onFocusDone();
  }, [wantsFocus, editing, onFocusDone]);

  if (editing) {
    const startChanged = startTime !== "" && startTime !== hhmm(slot.start_time);
    const changed = date !== slot.scheduled_date || chapterId !== slot.chapter_id || startChanged;
    return (
      <li className="flex flex-wrap items-end gap-3 border-b border-line px-4 py-3 lg:col-span-full">
        <label ref={dateLabelRef} className="text-sm text-ink-700">
          <span className="block text-[13px] text-ink-500">Date</span>
          <Input
            type="date"
            aria-label="Lesson date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="text-sm text-ink-700">
          <span className="block text-[13px] text-ink-500">Starts at</span>
          <Input
            type="time"
            aria-label="Lesson start time"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
          />
        </label>
        <label className="min-w-40 text-sm text-ink-700">
          <span className="block text-[13px] text-ink-500">Chapter</span>
          <Select
            aria-label="Lesson chapter"
            disabled={!chaptersReady}
            value={chapterId}
            onChange={(e) => setChapterId(Number(e.target.value))}
          >
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} {c.title}
              </option>
            ))}
          </Select>
          {chaptersError && (
            <span role="alert" className="mt-1 block text-[13px] text-risk-600">
              The chapter list didn&apos;t load.{" "}
              <button type="button" className="underline" onClick={onRetryChapters}>
                Retry
              </button>
            </span>
          )}
        </label>
        <Button
          size="sm"
          disabled={!changed || !date}
          loading={saving}
          onClick={() =>
            onSave(
              {
                ...(date !== slot.scheduled_date ? { scheduled_date: date } : {}),
                ...(chapterId !== slot.chapter_id ? { chapter_id: chapterId } : {}),
                ...(startChanged ? { start_time: startTime } : {}),
              },
              () => {
                setEditing(false);
                onRestoreFocus(date);
              },
            )
          }
        >
          Save lesson
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setDate(slot.scheduled_date);
            setChapterId(slot.chapter_id);
            setStartTime(hhmm(slot.start_time) ?? "");
            setEditing(false);
            onRestoreFocus(slot.scheduled_date);
          }}
        >
          Cancel
        </Button>
      </li>
    );
  }
  const taught = isTaught(slot);
  const quiet = taught || slot.cancelled;
  const times = lessonTimes(slot.start_time, lessonMinutes);
  const label = formatCalendarDate(slot.scheduled_date);
  // Two lessons can share a date: the time, then the chapter, tell them apart.
  const at = hhmm(slot.start_time) ? ` at ${hhmm(slot.start_time)}` : "";
  const which = `${label}${at}, ${slot.chapter_code} ${slot.chapter_title}`;
  // The row's own cancel in flight keeps its actions on screen so the spinner is seen.
  const shown = menuOpen || cancelling;
  // Hidden until hover or focus only where a fine pointer can hover and no
  // touch input exists: a touch laptop with a trackpad reports a fine hovering
  // pointer, and must never be left with invisible, tappable buttons.
  const fineOnly = "[@media(hover:hover)_and_(pointer:fine)_and_(not_(any-pointer:coarse))]";
  const hoverOnly = !shown
    ? ` ${fineOnly}:opacity-0 ${fineOnly}:group-hover:opacity-100 ${fineOnly}:group-focus-within:opacity-100`
    : "";
  return (
    <li
      data-slot-id={slot.id}
      className="group flex min-w-0 flex-col items-start border-b border-line px-3.5 py-3 lg:border-l"
    >
      <p className="mb-2 flex w-full flex-wrap items-center gap-2 border-b border-dashed border-line pb-2">
        <span className={`text-[15px] font-semibold ${quiet ? "text-ink-500" : "text-ink-900"}`}>
          {dayName(slot.scheduled_date)}
        </span>
        <span className="text-[13px] tabular-nums text-ink-500">
          {shortDay(slot.scheduled_date).split(" ").slice(1).join(" ")}
        </span>
        {times && (
          <span
            className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold tabular-nums ${
              quiet ? "bg-surface-muted text-ink-500" : "bg-brand-100 text-brand-700"
            }`}
          >
            <Clock aria-hidden className="h-3 w-3" />
            {times}
          </span>
        )}
      </p>
      {chapterStarts && (
        <span className="mb-0.5 text-[13px] font-semibold text-remark-600">
          Chapter {slot.chapter_code} starts
        </span>
      )}
      <span className="min-w-0 text-sm leading-snug">
        <span
          className={`${slot.cancelled ? "line-through" : ""} ${
            quiet ? "text-ink-500" : "font-medium text-ink-900"
          }`}
        >
          {slot.chapter_code} {slot.chapter_title}
        </span>
        {/* Status is one quiet tick, not four pills. What the old pills said is
            still said, to screen readers. Hand-edited marks a lesson a redraft
            keeps, so it is said in words (PROD-7). */}
        {taught && (
          <span className="ml-1.5 inline-flex align-middle text-ok-700">
            <Check aria-hidden className="h-4 w-4" />
            <span className="sr-only"> taught</span>
          </span>
        )}
        {slot.cancelled && <span className="ml-2 text-[13px] text-ink-500">cancelled</span>}
        {slot.lesson_origin === "plan" && <span className="sr-only"> Recorded from the plan</span>}
        {slot.provenance === "manually_modified" && (
          <span className="ml-2 text-[13px] text-ink-500">hand-edited</span>
        )}
      </span>
      {overviewLink && (
        <Link
          to={overviewLink}
          className="mt-2 inline-flex h-7 items-center rounded-md border border-line-strong bg-surface px-2.5 text-[13px] font-medium text-ink-900 hover:bg-surface-muted"
        >
          Lesson overview<span className="sr-only">, {which}</span>
        </Link>
      )}
      {!slot.cancelled && (
        <span className="-ml-2.5 mt-1.5 flex flex-wrap items-center gap-1">
          {recordLink && (
            <Link
              to={recordLink}
              className="mr-1 px-2.5 text-sm font-medium text-brand-600 hover:text-brand-700"
            >
              How did it go?<span className="sr-only"> Record {which}</span>
            </Link>
          )}
          {/* On a phone the actions sit behind this button; wide screens show
              them. Neither path is mouse-only. */}
          <Button
            ref={moreRef}
            size="sm"
            variant="ghost"
            className="max-md:min-h-11 max-md:min-w-11 md:hidden"
            aria-label={`More actions, ${which}`}
            aria-expanded={menuOpen}
            aria-controls={actionsId}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
          <span
            id={actionsId}
            className={`${shown ? "flex" : "hidden"} flex-wrap items-center gap-1 pl-2.5 md:flex${hoverOnly}`}
          >
            {onCancel && !taught && (
              <Button
                size="sm"
                variant="secondary"
                className="max-md:min-h-11 max-md:min-w-11"
                data-slot-action
                aria-label={`Cancel lesson, ${which}`}
                disabled={locked || cancelBusy}
                loading={cancelling}
                onClick={() => {
                  setMenuOpen(false);
                  onCancel();
                }}
              >
                Cancel lesson
              </Button>
            )}
            <Button
              ref={editRef}
              size="sm"
              variant="secondary"
              className="max-md:min-h-11 max-md:min-w-11"
              data-slot-action
              aria-label={`Edit, ${which}`}
              disabled={locked}
              onClick={() => {
                // The row is no longer rebuilt when it changes, so what the
                // form starts from is read afresh each time it opens.
                setDate(slot.scheduled_date);
                setChapterId(slot.chapter_id);
                setStartTime(hhmm(slot.start_time) ?? "");
                setMenuOpen(false);
                setEditing(true);
              }}
            >
              Edit
            </Button>
          </span>
        </span>
      )}
    </li>
  );
}

/** A native disclosure whose rows are not rendered until it is opened, so a
 *  year-long plan does not mount every lesson. The click is handled here rather
 *  than left to the browser so the open state is ours and the content mounts
 *  only when it shows. */
function Fold({
  label,
  children,
  wantsFocus = false,
  onFocusDone,
}: Readonly<{
  label: string;
  children: ReactNode;
  /** A lesson moved in here while the fold was closed: its summary takes focus. */
  wantsFocus?: boolean;
  onFocusDone?: () => void;
}>) {
  const [open, setOpen] = useState(false);
  const summaryRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!wantsFocus || open) return;
    summaryRef.current?.focus();
    onFocusDone?.();
  }, [wantsFocus, open, onFocusDone]);
  return (
    <details open={open} className="mt-3">
      <summary
        ref={summaryRef}
        className="cursor-pointer text-[13px] font-medium text-ink-500"
        onClick={(e) => {
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        {label}
      </summary>
      {open && children}
    </details>
  );
}

const weeksLabel = (n: number) => `${n} ${n === 1 ? "week" : "weeks"}`;

type PlanExtras = {
  groupId: number;
  /** Undefined while loading or after a failed load: only the homework row goes. */
  homework?: Assignment[];
  timeZone: string | null;
  /** Students in the class, for "5 of 6 handed in"; unknown leaves it out. */
  memberCount?: number;
};

function RowLabel({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="border-b border-line bg-surface-muted/60 px-4 pt-3.5 pb-2 text-[13px] font-medium text-ink-500 sm:px-[18px]">
      {children}
    </div>
  );
}

/** The week's lessons, or their homework, one column a lesson on a wide screen
 *  so a lesson's homework sits under it; one below the other on a phone. */
function Cells({ count, children }: Readonly<{ count: number; children: ReactNode }>) {
  return (
    <ul
      className="grid min-w-0 lg:[grid-template-columns:repeat(var(--cols),minmax(0,1fr))]"
      style={{ "--cols": Math.max(count, 1) } as CSSProperties}
    >
      {children}
    </ul>
  );
}

function HomeworkCell({
  slot,
  items,
  extras,
  today,
}: Readonly<{ slot: PlanSlot; items: Assignment[]; extras: PlanExtras; today: string }>) {
  const lesson = `${dayName(slot.scheduled_date)} ${formatCalendarDate(slot.scheduled_date)}`;
  const taught = isTaught(slot);
  // Homework is set just after a lesson, which is when it is recorded: a lesson
  // in the last week still offers to add some.
  const canAdd = !slot.cancelled && (!taught || slot.scheduled_date >= addDays(today, -7));
  return (
    <li className="min-w-0 border-b border-line px-3.5 py-3 lg:border-l">
      {/* Below lg the homework stacks under all the lessons, so it says which
          lesson it follows; a screen reader always hears it. */}
      {!slot.cancelled && (
        <span className="mb-1 block text-[13px] font-medium text-ink-500 lg:sr-only">
          After {lesson}
        </span>
      )}
      {items.map((a) => (
        <Link
          key={a.id}
          to={`/tutor/assignments/${a.id}`}
          className="-mx-1.5 block rounded-[5px] px-1.5 py-0.5 text-[13.5px] leading-snug text-ink-900 hover:bg-brand-50"
        >
          {a.title}
          <span className="block text-[13px] text-ink-500">
            {homeworkLine(a, { timeZone: extras.timeZone, memberCount: extras.memberCount })}
          </span>
        </Link>
      ))}
      {items.length === 0 && canAdd && (
        <Link
          to={`/tutor/groups/${extras.groupId}/new-homework`}
          className="-ml-1.5 rounded-[5px] px-1.5 py-0.5 text-[13px] text-ink-500 hover:bg-surface-muted hover:text-ink-900"
        >
          + Add homework<span className="sr-only"> after {lesson}</span>
        </Link>
      )}
      {items.length === 0 && !canAdd && !slot.cancelled && (
        <span className="text-[13px] text-ink-500">None</span>
      )}
    </li>
  );
}

/** One week as a card: a row of its lessons and, on the live plan, a row of the
 *  homework set after each one. */
function WeekCard({
  week,
  current,
  extras,
  homeworkBy,
  today,
  children,
}: Readonly<{
  week: PlanWeek;
  current: boolean;
  today: string;
  extras?: PlanExtras;
  homeworkBy?: Map<number, Assignment[]>;
  children: ReactNode;
}>) {
  const headingId = useId();
  const chapters = weekChapters(week);
  return (
    <section
      // Only the live plan's weeks are what the year outline jumps to.
      id={extras ? `plan-week-${week.number}` : undefined}
      tabIndex={extras ? -1 : undefined}
      aria-labelledby={headingId}
      className={`scroll-mt-4 overflow-hidden rounded-lg border bg-surface ${
        current ? "border-brand-600/40 ring-[3px] ring-brand-100" : "border-line"
      }`}
    >
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 border-b border-line px-4 py-3 sm:px-[18px]">
        <h4 id={headingId} className="text-[15px] font-semibold text-ink-900">
          Week {week.number}
        </h4>
        <span className="text-[13px] text-ink-500">{weekRange(week.start)}</span>
        {current && (
          <span className="self-center rounded-full bg-brand-100 px-2 py-0.5 text-[13px] font-medium text-brand-700">
            This week
          </span>
        )}
        {chapters && (
          <span className="w-full text-[13px] text-ink-500 sm:ml-auto sm:w-auto">{chapters}</span>
        )}
      </div>
      <div className="grid lg:grid-cols-[96px_minmax(0,1fr)]">
        <RowLabel>Lessons</RowLabel>
        <Cells count={week.slots.length}>{children}</Cells>
        {extras && homeworkBy && (
          <>
            <RowLabel>Homework</RowLabel>
            <Cells count={week.slots.length}>
              {week.slots.map((slot) => (
                <HomeworkCell
                  key={slot.id}
                  slot={slot}
                  items={homeworkBy.get(slot.id) ?? []}
                  extras={extras}
                  today={today}
                />
              ))}
            </Cells>
          </>
        )}
      </div>
    </section>
  );
}

function SlotList({
  slots,
  chapters,
  chaptersReady,
  chaptersError,
  onRetryChapters,
  locked = false,
  saving,
  onSave,
  onCancel,
  cancellingId = null,
  cancelBusy = false,
  today,
  version,
  lessonMinutes,
  breaks,
  extras,
}: {
  slots: PlanSlot[];
  chapters: Chapter[];
  chaptersReady: boolean;
  chaptersError: boolean;
  onRetryChapters: () => void;
  locked?: boolean;
  saving: boolean;
  onSave: (slotId: number, patch: SlotPatch, done: () => void) => void;
  /** `done` runs once the cancel has gone through. */
  onCancel?: (slotId: number, done: () => void) => void;
  cancellingId?: number | null;
  cancelBusy?: boolean;
  today: string;
  /** How many times the plan has been fetched: tells a stale list from a fresh one. */
  version: number;
  lessonMinutes: number;
  breaks: PlanBreak[];
  /** What only the live plan shows beside a week: its homework, and the way to
   *  record a lesson whose day has passed. */
  extras?: PlanExtras;
}) {
  const weeks = planWeeks(slots);
  const homeworkBy = extras?.homework && homeworkByLesson(slots, extras.homework, extras.timeZone);
  const { earlier, open, later } = splitWeeks(weeks, today);
  const firstOfChapter = new Map<number, number>();
  for (const slot of weeks.flatMap((w) => w.slots))
    if (!slot.cancelled && !firstOfChapter.has(slot.chapter_id))
      firstOfChapter.set(slot.chapter_id, slot.id);
  // Which row's Edit button gets focus back, and on which date: a save that
  // moves a lesson is only done once the list shows it on its new date.
  // A newer fetch than the one the request was made against also counts: the
  // server may have put the lesson somewhere other than where it was asked to.
  const [focusReq, setFocusReq] = useState<{
    id: number;
    date: string;
    version: number;
  } | null>(null);
  const due = (r: PlanSlot) =>
    focusReq !== null &&
    r.id === focusReq.id &&
    (r.scheduled_date === focusReq.date || version !== focusReq.version);
  const focusSlotId = focusReq?.id ?? null;
  const focusDone = useCallback(() => setFocusReq(null), []);
  const listRef = useRef<HTMLDivElement>(null);
  const inWeeks = (some: PlanWeek[]) => focusReq !== null && some.some((w) => w.slots.some(due));
  // A request for a lesson that is no longer anywhere (or was never shown)
  // must not wait for ever to steal focus later.
  const known = slots.some((s) => s.id === focusSlotId);
  useEffect(() => {
    if (focusSlotId !== null && !known) setFocusReq(null);
  }, [focusSlotId, known]);
  // After a cancel the row's buttons are gone: hand focus to the next lesson
  // that has actions (else the one before), decided from what is on screen now.
  const cancelAndMoveFocus = (slotId: number) => {
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("li[data-slot-id]") ?? [],
    );
    const at = rows.findIndex((r) => r.dataset.slotId === String(slotId));
    const hasActions = (r: HTMLElement) => r.querySelector("[data-slot-action]") !== null;
    const next =
      rows.slice(at + 1).find(hasActions) ??
      rows.slice(0, Math.max(at, 0)).reverse().find(hasActions);
    onCancel?.(slotId, () => {
      const target = slots.find((x) => String(x.id) === next?.dataset.slotId);
      if (target) setFocusReq({ id: target.id, date: target.scheduled_date, version });
    });
  };
  const renderWeeks = (some: PlanWeek[]) =>
    some.map((week) => (
      <Fragment key={week.start}>
        <WeekCard
          week={week}
          current={week.start === weekStart(today)}
          extras={extras}
          homeworkBy={homeworkBy}
          today={today}
        >
          {week.slots.map((slot) => (
            <SlotRow
              key={slot.id}
              slot={slot}
              chapters={chapters}
              chaptersReady={chaptersReady}
              chaptersError={chaptersError}
              onRetryChapters={onRetryChapters}
              locked={locked}
              saving={saving}
              onSave={(patch, done) => onSave(slot.id, patch, done)}
              onCancel={onCancel ? () => cancelAndMoveFocus(slot.id) : undefined}
              cancelling={cancellingId === slot.id}
              cancelBusy={cancelBusy}
              wantsFocus={due(slot)}
              onFocusDone={focusDone}
              onRestoreFocus={(date) => setFocusReq({ id: slot.id, date, version })}
              lessonMinutes={lessonMinutes}
              chapterStarts={firstOfChapter.get(slot.chapter_id) === slot.id}
              recordLink={
                extras && !isTaught(slot) && !slot.lesson_id && slot.scheduled_date < today
                  ? `/tutor/groups/${extras.groupId}/plan?slot=${slot.id}`
                  : undefined
              }
              overviewLink={
                extras && slot.lesson_id
                  ? `/tutor/groups/${extras.groupId}/plan#lesson-${slot.lesson_id}`
                  : undefined
              }
            />
          ))}
        </WeekCard>
        {breaksAfter(week.start, weeks[week.number]?.start, breaks).map((b) => (
          <p
            key={b.id}
            className="rounded-lg border border-dashed border-line-strong bg-surface-muted/60 px-4 py-2.5 text-center text-[13px] text-ink-500"
          >
            {b.label} · {shortDay(b.start_date)}
            {b.end_date !== b.start_date && ` to ${shortDay(b.end_date)}`} · no lessons
          </p>
        ))}
      </Fragment>
    ));
  return (
    <div ref={listRef} className="mt-3 space-y-4">
      {earlier.length > 0 && (
        <Fold
          label={`Earlier: ${weeksLabel(earlier.length)}`}
          wantsFocus={inWeeks(earlier)}
          onFocusDone={focusDone}
        >
          <div className="mt-2 space-y-4">{renderWeeks(earlier)}</div>
        </Fold>
      )}
      {renderWeeks(open)}
      {later.length > 0 && (
        <Fold
          label={`Later: ${weeksLabel(later.length)}`}
          wantsFocus={inWeeks(later)}
          onFocusDone={focusDone}
        >
          <div className="mt-2 space-y-4">{renderWeeks(later)}</div>
        </Fold>
      )}
    </div>
  );
}

function Reasons({ outcome }: { outcome: DraftOutcome }) {
  if (outcome.chapters.length === 0) return null;
  return (
    <details className="mt-3 rounded-lg border border-line px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium text-ink-900">
        Why each chapter got its share
      </summary>
      <ul className="mt-2 space-y-1 text-sm text-ink-700">
        {outcome.chapters.map((c) => (
          <li key={c.chapter_id}>
            <span className="font-medium text-ink-900">
              {c.chapter_code ?? "Chapter"} {c.chapter_title ?? "(removed)"}
            </span>{" "}
            <span className="tabular-nums text-ink-500">weight {c.weight}</span>
            {c.reason ? ` — ${c.reason}` : ""}
            {!c.reason && outcome.weight_source === "ai" && outcome.defaulted_chapters > 0 && (
              <span className="ml-2 rounded-full bg-warn-100 px-2 py-0.5 text-[13px] text-warn-700">
                default share
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function cancelNotice(result: { shifted?: boolean; message?: string | null }): string {
  if (result.shifted) return "Lesson cancelled; later lessons moved.";
  return result.message ?? "Lesson cancelled.";
}

/** "On plan." only when lessons were due and none was missed. */
function isOnPlan(progress: PlanProgress | null | undefined): boolean {
  return !!progress && progress.missed === 0 && progress.planned_to_date > 0;
}

function draftLabel(drafting: boolean, accepted: boolean): string {
  if (drafting) return "Drafting…";
  return accepted ? "Draft a new plan" : "Draft my plan";
}

/** The live plan's one notice region shows the most urgent of these. */
function pickMessage(error: string | null, notice: string | null, behind: string | null) {
  if (error) return { tone: "bg-risk-100 text-risk-600", text: error };
  if (notice) return { tone: "bg-brand-50 text-brand-700", text: notice };
  if (behind) return { tone: "bg-warn-100 text-warn-700", text: behind };
  return null;
}

/** The class's teaching plan (task 6.4): draft it, read the outcome, accept it,
 *  and edit any lesson. A draft is only proposed until the tutor accepts it. */
export default function TeachingPlanView({
  groupId,
  subjectId,
  homework,
  memberCount,
}: {
  groupId: number;
  subjectId: number;
  /** The class's homework, where the page has it: shown under the lesson it follows. */
  homework?: Assignment[];
  /** Students in the class, for "5 of 6 handed in". */
  memberCount?: number;
}) {
  const queryClient = useQueryClient();
  const plan = useQuery({
    queryKey: ["plan", groupId],
    queryFn: () => getPlan(groupId),
    // Poll only while a draft job is queued or running.
    refetchInterval: (query) => (query.state.data?.draft?.drafting ? POLL_MS : false),
  });
  const chapters = useQuery({
    queryKey: ["chapters", subjectId],
    queryFn: () => listChapters(subjectId),
  });
  // "Today" is the tutor's effective day (their own zone, else the
  // organization's), as the record form reads it, not the browser's.
  const myZone = useMyTimezone();
  const org = useQuery({ queryKey: ["my-organization"], queryFn: myOrganization });
  const timeZone = myZone ?? org.data?.timezone ?? null;
  const today = dayKeyIn(new Date(), timeZone);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmingReplan, setConfirmingReplan] = useState(false);
  // Said when a cancelled lesson could not be rescheduled (AV-120).
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["plan", groupId] });
  const draft = useMutation({
    mutationFn: () => draftPlan(groupId),
    onMutate: () => setError(null),
    onSuccess: (overview) => queryClient.setQueryData(["plan", groupId], overview),
    onError: (err) => setError(friendlyError(err)),
  });
  const accept = useMutation({
    mutationFn: () => acceptPlan(groupId),
    onMutate: () => setError(null),
    onSuccess: (overview) => {
      queryClient.setQueryData(["plan", groupId], overview);
      // The home's plan-check list reads the accepted plan.
      queryClient.invalidateQueries({ queryKey: ["today"] });
      // Accepting is the onboarding finish line: the server's state decides
      // whether the home is still the setup flow.
      queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      setConfirming(false);
    },
    onError: (err) => {
      setConfirming(false);
      setError(friendlyError(err));
    },
  });
  const replan = useMutation({
    mutationFn: () => replanPlan(groupId),
    onMutate: () => setError(null),
    onSuccess: (overview) => {
      queryClient.setQueryData(["plan", groupId], overview);
      setConfirmingReplan(false);
    },
    onError: (err) => {
      setConfirmingReplan(false);
      setError(friendlyError(err));
    },
  });
  const cancelSlot = useMutation({
    mutationFn: (slotId: number) => cancelPlanSlot(groupId, slotId),
    onMutate: () => {
      setError(null);
      setNotice(null);
    },
    onSuccess: (result) => {
      queryClient.setQueryData(["plan", groupId], result.plan);
      // The shift moved lessons the home and the next-lesson suggestion read.
      for (const key of [["today"], ["lesson-reminders"], ["next-lesson", groupId]]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
      // Said in the polite region: the row's buttons are gone, so nothing else tells.
      setNotice(cancelNotice(result));
    },
    onError: (err) => setError(friendlyError(err)),
  });
  const edit = useMutation({
    mutationFn: (v: { slotId: number; patch: SlotPatch; done: () => void }) =>
      editPlanSlot(groupId, v.slotId, v.patch),
    onMutate: () => setError(null),
    onSuccess: async (_saved, v) => {
      queryClient.invalidateQueries({ queryKey: ["today"] });
      // Focus goes back only once the list shows the lesson where it now is.
      await refresh();
      v.done();
    },
    onError: (err) => setError(friendlyError(err)),
  });

  if (plan.isLoading) return <SectionSkeleton rows={3} label="Loading the lesson plan" />;
  if (plan.isError || !plan.data) {
    return (
      <ErrorState
        title="The lesson plan didn't load"
        error={plan.error}
        onRetry={() => plan.refetch()}
      />
    );
  }

  const { draft: proposed, accepted } = plan.data;
  const chapterList = chapters.data ?? [];
  const chaptersReady = chapters.isSuccess;
  const drafting = Boolean(proposed?.drafting) || draft.isPending || replan.isPending;
  const proposedSlots = proposed?.slots ?? [];
  const canAccept =
    !!proposed && !drafting && proposed.outcome?.status === "drafted" && proposedSlots.length > 0;
  const onSave = (slotId: number, patch: SlotPatch, done: () => void) =>
    edit.mutate({ slotId, patch, done });

  // Any existing draft is replaced by a re-plan (its inputs and breaks too, not
  // only its slots), so it is confirmed whenever one exists.
  const startReplan = () => (proposed ? setConfirmingReplan(true) : replan.mutate());

  // The draft's own notes (ReflowNote is separate again) sit with the draft.
  const outcomeList = outcomeNotes(proposed?.outcome ?? null, !!proposed?.draft_job_failed);
  const behindMessage = plan.data.progress ? behindText(plan.data.progress) : null;
  const behind = behindMessage !== null;
  // The live plan's one notice region: an error, then a note from the last
  // action (AV-120), then the "behind" nudge.
  const message = pickMessage(error, notice, behindMessage);

  const onPlan = isOnPlan(plan.data.progress);

  // The live plan's one notice region and its Re-plan button.
  const messages = (
    <div className={`${message || behind ? "mt-3 " : ""}flex flex-wrap items-center gap-3`}>
      <div className="min-w-0 flex-1">
        <div role="alert">
          {error && (
            <p className="rounded-md bg-risk-100 px-3 py-2 text-sm text-risk-600">{error}</p>
          )}
        </div>
        <div role="status" aria-live="polite">
          {!error && message && (
            <p className={`rounded-md px-3 py-2 text-sm ${message.tone}`}>{message.text}</p>
          )}
        </div>
      </div>
      {behind && (
        <Button
          size="sm"
          variant="secondary"
          loading={replan.isPending || drafting}
          disabled={replan.isPending || drafting}
          onClick={startReplan}
        >
          Re-plan
        </Button>
      )}
    </div>
  );

  const draftButton = (proposed || !accepted) && (
    <Button
      variant={accepted ? "secondary" : "primary"}
      disabled={!proposed || drafting}
      loading={drafting}
      onClick={() => draft.mutate()}
    >
      {draftLabel(drafting, !!accepted)}
    </Button>
  );

  const liveSection = (live: PlanInputs) => {
    const slots = live.slots ?? [];
    const weeks = planWeeks(slots);
    const open = weeks.length > 0 ? splitWeeks(weeks, today).open : [];
    const unplaced = unplacedHomework(slots, homework ?? [], timeZone);
    return (
      <div className="xl:grid xl:grid-cols-[210px_minmax(0,1fr)]">
        <h2 className="sr-only xl:col-span-full">Lesson plan</h2>
        <h3 className="sr-only xl:col-span-full">Live plan</h3>
        <YearOutline
          weeks={weeks}
          plan={live}
          today={today}
          linked={new Set(open.map((w) => w.number))}
        />
        <div className="min-w-0 p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-[760px] text-[14.5px] leading-relaxed text-ink-700">
              {planStatus({ slots, examDate: live.exam_date, today, onPlan })}
            </p>
            {/* A new draft only starts from changed settings, so the button
                shows once there is one to draft from. */}
            {proposed && draftButton}
          </div>
          {messages}
          <ReflowNote reflow={live.outcome?.reflow} />
          {slots.length === 0 ? (
            <p className="mt-2 text-sm text-ink-500">This plan has no lessons.</p>
          ) : (
            <SlotList
              slots={slots}
              chapters={chapterList}
              chaptersReady={chaptersReady}
              chaptersError={chapters.isError}
              onRetryChapters={() => chapters.refetch()}
              saving={edit.isPending}
              onSave={onSave}
              onCancel={(slotId, done) => cancelSlot.mutate(slotId, { onSuccess: done })}
              cancellingId={cancelSlot.isPending ? (cancelSlot.variables ?? null) : null}
              cancelBusy={cancelSlot.isPending}
              today={today}
              version={queryClient.getQueryState(["plan", groupId])?.dataUpdateCount ?? 0}
              lessonMinutes={live.lesson_minutes}
              breaks={live.breaks}
              extras={{ groupId, homework, timeZone, memberCount }}
            />
          )}
          {unplaced.length > 0 && (
            <section
              aria-labelledby={`unplaced-${groupId}`}
              className="mt-4 rounded-lg border border-line bg-surface px-4 py-3"
            >
              <h4 id={`unplaced-${groupId}`} className="text-[13px] font-semibold text-ink-900">
                Homework not under a lesson
              </h4>
              <p className="text-[13px] text-ink-500">
                No due date, or due on or before the plan&apos;s first lesson.
              </p>
              <ul className="mt-2 space-y-1">
                {unplaced.slice(0, UNPLACED_SHOWN).map((a) => (
                  <li key={a.id}>
                    <Link
                      to={`/tutor/assignments/${a.id}`}
                      className="text-[13.5px] text-ink-900 hover:text-brand-600"
                    >
                      {a.title}
                      <span className="text-[13px] text-ink-500">
                        {" "}
                        · {homeworkLine(a, { timeZone, memberCount })}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {unplaced.length > UNPLACED_SHOWN && (
                <Link
                  to={`/tutor/groups/${groupId}/homework`}
                  className="mt-1 inline-block text-[13px] text-brand-600 hover:text-brand-700"
                >
                  And {unplaced.length - UNPLACED_SHOWN} more on the Homework tab
                </Link>
              )}
            </section>
          )}
        </div>
      </div>
    );
  };

  const proposedSection = proposed &&
    (proposedSlots.length > 0 || proposed.outcome || proposed.draft_job_failed) && (
      <div className={accepted ? "" : "mt-6 border-t border-line pt-4"}>
        <h3 className="text-sm font-medium text-ink-900">
          {accepted ? "Proposed changes" : "Draft plan"}
        </h3>
        {outcomeList.length > 0 && <OutcomeBanner notes={outcomeList} />}
        <ReflowNote reflow={proposed.outcome?.reflow} />
        {proposed.outcome && <Reasons outcome={proposed.outcome} />}
        {proposedSlots.length > 0 && (
          <SlotList
            slots={proposedSlots}
            chapters={chapterList}
            chaptersReady={chaptersReady}
            chaptersError={chapters.isError}
            onRetryChapters={() => chapters.refetch()}
            locked={drafting}
            saving={edit.isPending}
            onSave={onSave}
            today={today}
            version={queryClient.getQueryState(["plan", groupId])?.dataUpdateCount ?? 0}
            lessonMinutes={proposed.lesson_minutes}
            breaks={proposed.breaks}
          />
        )}
        <div className="mt-4 flex justify-end">
          <Button disabled={!canAccept} onClick={() => setConfirming(true)}>
            Accept plan
          </Button>
        </div>
      </div>
    );

  const dialogs = (
    <>
      <ConfirmDialog
        open={confirming}
        title="Accept this plan?"
        body={
          accepted
            ? "It replaces the live plan. You can still edit any lesson afterwards."
            : "It becomes the live plan. You can still edit any lesson afterwards."
        }
        confirmLabel="Accept plan"
        busy={accept.isPending}
        onConfirm={() => accept.mutate()}
        onCancel={() => setConfirming(false)}
      />
      <ConfirmDialog
        open={confirmingReplan}
        title="Re-plan from today?"
        body="This replaces the draft you have with a fresh one. Your live plan stays as it is until you accept the new draft."
        confirmLabel="Re-plan"
        busy={replan.isPending}
        onConfirm={() => replan.mutate()}
        onCancel={() => setConfirmingReplan(false)}
      />
    </>
  );

  if (accepted) {
    return (
      <div className="space-y-4">
        {/* The plan as on the board: a grey page, the year down the side, the
            weeks as white cards. */}
        <div className="-mx-4 bg-surface-muted md:mx-0 md:rounded-xl">{liveSection(accepted)}</div>
        {proposedSection && <SectionCard>{proposedSection}</SectionCard>}
        {dialogs}
      </div>
    );
  }

  return (
    <SectionCard>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-medium text-ink-900">Lesson plan</h2>
          <p className="mt-1 text-sm text-ink-500">
            Chapters laid across the calendar up to the exam. Nothing counts until you accept it.
          </p>
        </div>
        {draftButton}
      </div>
      {!proposed && (
        <p className="mt-3 text-sm text-ink-500">
          Open Plan settings and save the plan inputs to draft a plan.
        </p>
      )}
      {messages}
      {proposedSection}
      {dialogs}
    </SectionCard>
  );
}
