import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getPastPaperPlan,
  previewPastPaperPlan,
  savePastPaperPlan,
  type PastPaperPlan,
  type PastPaperPlanBody,
  type PastPaperPlanPreview,
  type PlannedPastPaper,
} from "../api/pastPaperPlan";
import { ApiError } from "../api/client";
import { Button, buttonClasses } from "../components/controls";
import { ErrorState, SectionSkeleton } from "../components/page";
import { SectionHeader } from "../components/ui";
import { shortDayYear } from "../lib/dates";
import { friendlyError } from "../lib/errors";
import { useGroupContext } from "./GroupLayout";
import PastPaperChoices, { type Values } from "./PastPaperChoices";
import PastPaperDates, { AddExamPapersFirst, pastPapers, undoneText } from "./PastPaperDates";

/** Long enough that ticking three days asks once, short enough to feel live. */
const PREVIEW_DELAY_MS = 350;

/** How long an answer is trusted, and kept once nothing shows it: enough that a
 *  move just checked is not asked about twice, too short to outlive its plan. */
const PREVIEW_KEPT_MS = 5_000;

/** Where a class's past papers are planned: when they start, on which days, how
 *  often and for which exam papers, with the dates that gives shown underneath. */
export default function PastPapersSetup() {
  const { groupId } = useGroupContext();
  const plan = useQuery({
    queryKey: ["past-paper-plan", groupId],
    queryFn: () => getPastPaperPlan(groupId),
  });
  if (plan.isLoading) return <SectionSkeleton rows={4} label="Loading past papers" />;
  if (!plan.data)
    return (
      <ErrorState
        title="Couldn't load the past paper plan"
        error={plan.error}
        onRetry={() => plan.refetch()}
      />
    );
  return (
    <div className="max-w-4xl">
      <SectionHeader
        level="h2"
        title="Plan past papers"
        description="Past papers get their own plan, so they're never left to the last minute. Choose when they start and how often, and Avora gives you the dates, up to the exams."
      />
      {plan.data.has_teaching_plan ? (
        <SetupForm key={groupId} groupId={groupId} plan={plan.data} />
      ) : (
        <AddExamPapersFirst groupId={groupId} />
      )}
    </div>
  );
}

/** The day the tutor put each paper on, by the day the plan gave it. */
type Moves = Record<string, string>;

/** A first setup starts with every exam paper ticked and no day or start chosen:
 *  those two are the tutor's to say. */
function savedValues(plan: PastPaperPlan): Values {
  const start = plan.start_date ?? "";
  const option = plan.start_options.find((o) => o.start_date === start);
  return {
    startChoice: start ? (option?.kind ?? "own") : null,
    start,
    weekdays: plan.settings?.weekdays ?? [],
    everyWeeks: plan.settings?.every_weeks ?? 1,
    examPapers: plan.settings?.exam_papers ?? plan.exam_papers.map((p) => p.name),
  };
}

/** Always in one order, so the same choices are the same question. */
function bodyOf(values: Values, moves: Moves, plan: PastPaperPlan): string {
  const body: PastPaperPlanBody = {
    start_date: values.start,
    weekdays: [...values.weekdays].sort((a, b) => a - b),
    every_weeks: values.everyWeeks,
    exam_papers: plan.exam_papers
      .map((p) => p.name)
      .filter((name) => values.examPapers.includes(name)),
    moves: Object.entries(moves).map(([pattern_date, scheduled_date]) => ({
      pattern_date,
      scheduled_date,
    })),
  };
  return JSON.stringify(body);
}

function movedBackText(n: number): string {
  return n === 1
    ? "1 date you moved goes back to the new days."
    : `${n} dates you moved go back to the new days.`;
}

/** The dates for `wanted`, asked for once the tutor pauses. An answer belongs to
 *  its own question (the query key), so a late one is never shown for another. */
function usePreview(groupId: number, wanted: string | null) {
  const queryClient = useQueryClient();
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    if (wanted === asked) return;
    const timer = setTimeout(() => setAsked(wanted), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted, asked]);

  const question = (body: string | null) => ({
    queryKey: ["past-paper-plan-preview", groupId, body],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      previewPastPaperPlan(groupId, JSON.parse(body!) as PastPaperPlanBody, signal),
    staleTime: PREVIEW_KEPT_MS,
    gcTime: PREVIEW_KEPT_MS,
  });
  const preview = useQuery({ ...question(asked), enabled: asked !== null });
  const [lastGood, setLastGood] = useState<PastPaperPlanPreview | null>(null);
  if (preview.data && preview.data !== lastGood) setLastGood(preview.data);

  const settled = wanted !== null && wanted === asked;
  return {
    /** What to show: these choices' dates, or the last ones that worked. */
    shown: lastGood,
    /** `shown` is the server's answer to exactly what is chosen now. */
    current: settled && preview.isSuccess,
    error: settled ? preview.error : null,
    retry: () => void preview.refetch(),
    /** Asks at once, and rejects with the server's reason. */
    ask: (body: string) => queryClient.fetchQuery(question(body)),
    /** Shows an answer `ask` has already brought back, without the pause. */
    show: setAsked,
  };
}

function SetupForm({ groupId, plan }: Readonly<{ groupId: number; plan: PastPaperPlan }>) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const statusId = useId();
  const saved = savedValues(plan);
  // Only what the tutor changed; the rest is read from the query (FE-6).
  const [edits, setEdits] = useState<Partial<Values>>({});
  const [moves, setMoves] = useState<Moves>({});
  // Dates moved on this screen that new days have since taken back.
  const [takenBack, setTakenBack] = useState<string[]>([]);
  const values = { ...saved, ...edits };
  const body = bodyOf(values, moves, plan);
  const dirty = body !== bodyOf(saved, {}, plan);
  const wanted = values.start ? body : null;
  const preview = usePreview(groupId, wanted);
  // How many times the choices have changed, so a move asked about under the old
  // ones is dropped, even when they have since been put back.
  const changes = useRef(0);
  // Counted, so one that was dropped cannot end the wait for the next.
  const [moving, setMoving] = useState(0);

  // As on the class's other settings: only the browser's own leave prompt.
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  const saveButton = useRef<HTMLButtonElement>(null);
  const datesHeading = useRef<HTMLHeadingElement>(null);
  const save = useMutation({
    mutationFn: () => savePastPaperPlan(groupId, JSON.parse(body) as PastPaperPlanBody),
    onSuccess: async (result) => {
      // A list asked for before the save must not land on top of it.
      await queryClient.cancelQueries({ queryKey: ["past-paper-plan", groupId] });
      queryClient.setQueryData(["past-paper-plan", groupId], result);
      // A preview compares with what was saved before, and the teaching plan
      // holds the start date.
      queryClient.removeQueries({ queryKey: ["past-paper-plan-preview", groupId] });
      void queryClient.invalidateQueries({ queryKey: ["plan", groupId] });
    },
  });

  // It was switched off while saving, which can drop focus to the page.
  useEffect(() => {
    if (save.isError) saveButton.current?.focus();
  }, [save.isError]);

  const change = (patch: Partial<Values>) => {
    changes.current += 1;
    save.reset();
    setEdits((now) => ({ ...now, ...patch }));
  };
  /** The start, the days and how often lay every date out again, so dates moved
   *  for the old ones no longer mean anything. */
  function changeDays(patch: Partial<Values>) {
    change(patch);
    const next = { ...values, ...patch };
    if (bodyOf(next, moves, plan) === body) return;
    setTakenBack((now) => [...new Set([...now, ...Object.keys(moves)])]);
    setMoves({});
  }

  async function moveTo(item: PlannedPastPaper, date: string) {
    const next = { ...moves, [item.pattern_date]: date };
    const asking = bodyOf(values, next, plan);
    const before = changes.current;
    // Save waits for the answer: it would store the old day and call it saved.
    setMoving((n) => n + 1);
    try {
      await preview.ask(asking);
    } finally {
      setMoving((n) => n - 1);
    }
    if (changes.current !== before) return; // Something else was changed meanwhile.
    save.reset();
    setMoves(next);
    setTakenBack((now) => now.filter((pattern) => pattern !== item.pattern_date));
    preview.show(asking);
  }

  // The server counts the dates moved and saved before; add the ones moved only
  // here, leaving out any it has counted already.
  const savedMoves = plan.items.filter((i) => i.moved && i.scheduled_date > plan.today);
  const movedBack =
    (preview.current ? (preview.shown?.moves_dropped ?? 0) : 0) +
    takenBack.filter((p) => !savedMoves.some((i) => i.pattern_date === p)).length;
  const refused = preview.error instanceof ApiError && preview.error.status < 500;

  return (
    <>
      {/* Held still while saving: what is saved is exactly what is on screen. */}
      <fieldset disabled={save.isPending} className="mt-6 min-w-0">
        <legend className="sr-only">Past paper plan</legend>
        <PastPaperChoices plan={plan} values={values} onDays={changeDays} onPapers={change} />

        <section aria-labelledby={`${statusId}-dates`} className="border-t border-line-strong py-5">
          <h3
            id={`${statusId}-dates`}
            ref={datesHeading}
            tabIndex={-1}
            className="font-serif text-lg font-medium text-ink-900 outline-none"
          >
            Your past paper plan
          </h3>
          <output id={statusId} className="mt-1 block text-sm text-ink-700">
            {statusText(wanted, preview)}
          </output>
          {preview.error && !refused && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => {
                datesHeading.current?.focus();
                preview.retry();
              }}
            >
              Try again
            </Button>
          )}
          {refused && Object.keys(moves).length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-2"
              onClick={() => {
                datesHeading.current?.focus();
                change({});
                setMoves({});
              }}
            >
              Put back the dates you moved
            </Button>
          )}
          {preview.shown && (
            <>
              <p className="mt-1 text-[13px] text-ink-500">Click a date to move it.</p>
              <PastPaperDates
                items={preview.shown.items}
                exams={plan.exam_papers.filter((p) => values.examPapers.includes(p.name))}
                today={plan.today}
                canMove={preview.current && !save.isPending}
                onMove={moveTo}
              />
            </>
          )}
        </section>
      </fieldset>

      <div className="border-t border-line-strong pt-4">
        <output className="block space-y-1 text-sm text-ink-700">
          {dirty && movedBack > 0 && <span className="block">{movedBackText(movedBack)}</span>}
          {preview.current &&
            preview.shown?.undone_moves.map((u) => (
              <span key={undoneText(u)} className="block">
                {undoneText(u)}
              </span>
            ))}
        </output>
        {save.isError && (
          <p role="alert" className="mt-2 text-sm text-risk-600">
            {friendlyError(save.error)}
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-3">
          {dirty && <span className="text-sm text-ink-500">Not saved yet.</span>}
          <Link to={`/tutor/groups/${groupId}/past-papers`} className={buttonClasses("ghost")}>
            Back to past papers
          </Link>
          <Button
            ref={saveButton}
            disabled={!preview.current || moving > 0}
            loading={save.isPending}
            aria-describedby={preview.current ? undefined : statusId}
            // Here rather than on the mutation: a tutor who has left the page
            // meanwhile must not be brought back.
            onClick={() =>
              save.mutate(undefined, {
                onSuccess: () =>
                  navigate(`/tutor/groups/${groupId}/past-papers`, { state: { saved: true } }),
              })
            }
          >
            Save
          </Button>
        </div>
      </div>
    </>
  );
}

function statusText(wanted: string | null, preview: ReturnType<typeof usePreview>): string {
  if (wanted === null) return "Choose when past papers start to see the dates.";
  if (preview.error) {
    const before = preview.shown ? " The dates below are from before that change." : "";
    return friendlyError(preview.error) + before;
  }
  if (!preview.current || !preview.shown)
    return preview.shown ? "Working out the new dates…" : "Working out the dates…";
  const { items } = preview.shown;
  const first = shortDayYear(items[0].scheduled_date);
  if (items.length === 1) return `One past paper, ${first}.`;
  return `${pastPapers(items.length)}, ${first} to ${shortDayYear(items.at(-1)!.scheduled_date)}.`;
}
