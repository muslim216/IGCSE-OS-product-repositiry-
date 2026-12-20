import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addPlanBreak,
  deletePlanBreak,
  getPlan,
  savePlanInputs,
  type PlanOverview,
} from "../api/teachingPlan";
import { Plus } from "lucide-react";
import { friendlyError } from "../lib/errors";
import { SectionCard } from "../components/ui";
import { Button, Field, Input } from "../components/controls";
import { ErrorState, SectionSkeleton } from "../components/page";
import { formatCalendarDate } from "../lib/dates";

/** `id` is this form's own, so a row keeps its place when another is removed. */
type Paper = { id: number; name: string; exam_date: string };
type Draft = {
  papers: Paper[];
  revision_start_date: string;
  lessons_per_week: string;
  lesson_minutes: string;
  past_paper_start_date: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2027-05-10" -> "10 May 2027" from the parts: a bare date is not an instant,
 *  and `new Date()` would shift it by the viewer's timezone. */
function humanDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return MONTHS[m - 1] ? `${d} ${MONTHS[m - 1]} ${y}` : iso;
}

type BreakForm = { start_date: string; end_date: string; label: string };
const EMPTY_BREAK: BreakForm = { start_date: "", end_date: "", label: "" };

const NO_PAPER: Paper = { id: 0, name: "", exam_date: "" };
/** The server's own limit (`PAPERS_RANGE` in backend/app/schemas/teaching_plan.py). */
const MAX_PAPERS = 6;

const FROM_TIMETABLE = "From your timetable";

/** Where a blank form starts: the saved draft, else the timetable's numbers.
 *  A missing value stays an empty string, never 0 (`PROD-2`). */
function startingValues(plan: PlanOverview): Draft {
  const saved = plan.draft;
  const defaults = plan.timetable_defaults;
  return {
    papers: saved?.papers.map((p, id) => ({ id, name: p.name, exam_date: p.exam_date })) ?? [
      NO_PAPER,
    ],
    revision_start_date: saved?.revision_start_date ?? "",
    lessons_per_week: String(saved?.lessons_per_week ?? defaults.lessons_per_week ?? ""),
    lesson_minutes: String(saved?.lesson_minutes ?? defaults.lesson_minutes ?? ""),
    past_paper_start_date: saved?.past_paper_start_date ?? "",
  };
}

/** The class's teaching-plan inputs: the exam papers, when revision starts, the
 *  pace, then holidays (T-077). Saved onto the class's draft plan, never a live
 *  one. */
export default function TeachingPlanInputs({ groupId }: { groupId: number }) {
  const queryClient = useQueryClient();
  const plan = useQuery({ queryKey: ["plan", groupId], queryFn: () => getPlan(groupId) });
  // Only what the tutor has typed; everything else is read from the server
  // query, so a refetch is never shadowed by a stale copy (FE-6).
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [breakForm, setBreakForm] = useState<BreakForm>(EMPTY_BREAK);
  const [error, setError] = useState<string | null>(null);

  const onSettled = () => {
    // Saved inputs are what makes the plan-details onboarding step done.
    void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    return queryClient.invalidateQueries({ queryKey: ["plan", groupId] });
  };
  const save = useMutation({
    mutationFn: (v: Draft) =>
      savePlanInputs(groupId, {
        papers: v.papers.map(({ name, exam_date }) => ({ name, exam_date })),
        // Sent even when empty: the server keeps what a save leaves out, so a
        // cleared date has to be said.
        revision_start_date: v.revision_start_date || null,
        lessons_per_week: Number(v.lessons_per_week),
        lesson_minutes: Number(v.lesson_minutes),
        past_paper_start_date: v.past_paper_start_date || null,
      }),
    onMutate: () => setError(null),
    onSuccess: (saved, submitted) => {
      // Seed the cache from the response so the saved values show at once and
      // survive a failed refetch; clear only what was submitted, so anything
      // typed while the save was in flight is kept.
      queryClient.setQueryData(["plan", groupId], saved);
      setEdits((current) => {
        const kept: Partial<Draft> = {};
        for (const key of Object.keys(current) as (keyof Draft)[]) {
          // Compared as text because the papers are a list, made anew on each edit.
          if (JSON.stringify(current[key]) !== JSON.stringify(submitted[key]))
            Object.assign(kept, { [key]: current[key] });
        }
        return kept;
      });
    },
    onError: (err) => setError(friendlyError(err)),
    onSettled,
  });
  const addBreak = useMutation({
    mutationFn: (submitted: BreakForm) => addPlanBreak(groupId, submitted),
    onMutate: () => setError(null),
    onSuccess: (_created, submitted) =>
      // Clear only if nothing was typed while the request was pending.
      setBreakForm((current) =>
        current.start_date === submitted.start_date &&
        current.end_date === submitted.end_date &&
        current.label === submitted.label
          ? EMPTY_BREAK
          : current,
      ),
    onError: (err) => setError(friendlyError(err)),
    onSettled,
  });
  const removeBreak = useMutation({
    mutationFn: (id: number) => deletePlanBreak(groupId, id),
    onMutate: () => setError(null),
    onError: (err) => setError(friendlyError(err)),
    onSettled,
  });

  if (plan.isLoading) return <SectionSkeleton rows={3} label="Loading the teaching plan" />;
  if (plan.isError || !plan.data) {
    return (
      <ErrorState
        title="The teaching plan didn't load"
        error={plan.error}
        onRetry={() => plan.refetch()}
      />
    );
  }

  const data = plan.data;
  const values: Draft = { ...startingValues(data), ...edits };
  const set = (patch: Partial<Draft>) => setEdits((current) => ({ ...current, ...patch }));
  const defaults = data.timetable_defaults;
  // Marked only while the tutor has not touched it and no draft is saved.
  // Provenance, not equality: typing the timetable's number back in makes the
  // value theirs, so it must not be labelled as the timetable's again.
  const fromTimetable = (key: "lessons_per_week" | "lesson_minutes") =>
    !data.draft && defaults[key] != null && edits[key] === undefined ? FROM_TIMETABLE : undefined;
  const setPaper = (id: number, patch: Partial<Paper>) =>
    set({ papers: values.papers.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const addPaper = () =>
    set({
      papers: [
        ...values.papers,
        { ...NO_PAPER, id: Math.max(...values.papers.map((p) => p.id)) + 1 },
      ],
    });
  const papersReady =
    values.papers.length > 0 && values.papers.every((p) => p.name.trim() && p.exam_date);
  const complete = Boolean(papersReady && values.lessons_per_week && values.lesson_minutes);
  const breaks = data.draft?.breaks ?? [];
  const breakReady = Boolean(breakForm.start_date && breakForm.end_date && breakForm.label.trim());

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Enter submits a form whose button is disabled; hold the same line.
    // A second save in flight could land out of order and overwrite newer edits.
    if (complete && !save.isPending) save.mutate(values);
  }

  return (
    <SectionCard>
      <h3 className="font-medium text-ink-900">Teaching plan</h3>
      <p className="mt-1 text-sm text-ink-500">Only you see this.</p>
      {data.accepted && (
        <p className="mt-3 rounded-md bg-surface-muted px-3 py-2 text-sm text-ink-700">
          Your current plan runs to the exam on {humanDate(data.accepted.exam_date)}. Changes here
          make a new draft, and your plan stays as it is until you accept it.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-md bg-risk-100 px-3 py-2 text-sm text-risk-600">
          {error}
        </p>
      )}

      <form onSubmit={onSubmit} className="mt-4 space-y-5">
        <fieldset>
          <legend className="text-sm font-medium text-ink-900">Exam papers</legend>
          <div className="mt-2 space-y-3">
            {values.papers.map((paper, i) => (
              <div key={paper.id} className="flex flex-wrap items-end gap-3">
                <Field label="Paper" className="min-w-0 grow basis-40">
                  <Input
                    aria-label={`Paper ${i + 1} name`}
                    placeholder="e.g. Paper 2"
                    maxLength={80}
                    value={paper.name}
                    onChange={(e) => setPaper(paper.id, { name: e.target.value })}
                  />
                </Field>
                <Field label="Exam date" className="grow basis-40">
                  <Input
                    aria-label={`Paper ${i + 1} exam date`}
                    type="date"
                    value={paper.exam_date}
                    onChange={(e) => setPaper(paper.id, { exam_date: e.target.value })}
                  />
                </Field>
                {values.papers.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={`Remove ${paper.name.trim() || "paper " + (i + 1)}`}
                    onClick={() => set({ papers: values.papers.filter((p) => p.id !== paper.id) })}
                  >
                    Remove
                  </Button>
                )}
              </div>
            ))}
          </div>
          {values.papers.length < MAX_PAPERS && (
            <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={addPaper}>
              <Plus aria-hidden className="h-4 w-4" />
              Add a paper
            </Button>
          )}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Revision starts" optional hint="Every chapter is taught before this day.">
            <Input
              type="date"
              value={values.revision_start_date}
              onChange={(e) => set({ revision_start_date: e.target.value })}
            />
          </Field>
          <Field label="Past papers start" optional>
            <Input
              type="date"
              value={values.past_paper_start_date}
              onChange={(e) => set({ past_paper_start_date: e.target.value })}
            />
          </Field>
          <Field
            label="Lessons per week"
            hint={
              fromTimetable("lessons_per_week") ??
              (defaults.lessons_per_week == null ? "No timetable yet, enter it" : undefined)
            }
          >
            <Input
              type="number"
              min={1}
              max={14}
              value={values.lessons_per_week}
              onChange={(e) => set({ lessons_per_week: e.target.value })}
            />
          </Field>
          <Field
            label="Lesson length (minutes)"
            hint={
              fromTimetable("lesson_minutes") ??
              (defaults.lesson_minutes == null ? "No timetable yet, enter it" : undefined)
            }
          >
            <Input
              type="number"
              min={15}
              max={300}
              value={values.lesson_minutes}
              onChange={(e) => set({ lesson_minutes: e.target.value })}
            />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!complete && (
            <p id={`plan-inputs-needed-${groupId}`} className="text-sm text-ink-500">
              Needs a paper with its date, lessons a week and lesson length.
            </p>
          )}
          <Button
            type="submit"
            disabled={!complete}
            loading={save.isPending}
            aria-describedby={complete ? undefined : `plan-inputs-needed-${groupId}`}
          >
            Save
          </Button>
        </div>
      </form>

      <div className="mt-6 border-t border-line pt-4">
        <h4 className="text-sm font-medium text-ink-900">Holidays and breaks</h4>
        {!data.draft ? (
          <p className="mt-1 text-sm text-ink-500">
            Save the details above first, then add holidays.
          </p>
        ) : (
          <>
            {breaks.length === 0 ? (
              <p className="mt-1 text-sm text-ink-500">No breaks added.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                {breaks.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="text-sm text-ink-700">
                      <span className="font-medium text-ink-900">{b.label}</span>{" "}
                      <span className="tabular-nums text-ink-500">
                        {b.start_date === b.end_date
                          ? formatCalendarDate(b.start_date)
                          : `${formatCalendarDate(b.start_date)} to ${formatCalendarDate(b.end_date)}`}
                      </span>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={removeBreak.isPending}
                      aria-label={`Remove the ${b.label} break`}
                      onClick={() => removeBreak.mutate(b.id)}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (breakReady && !addBreak.isPending) addBreak.mutate(breakForm);
              }}
            >
              <Field label="Break starts">
                <Input
                  type="date"
                  value={breakForm.start_date}
                  onChange={(e) => setBreakForm({ ...breakForm, start_date: e.target.value })}
                />
              </Field>
              <Field label="Break ends">
                <Input
                  type="date"
                  value={breakForm.end_date}
                  onChange={(e) => setBreakForm({ ...breakForm, end_date: e.target.value })}
                />
              </Field>
              <Field label="Label">
                <Input
                  placeholder="e.g. Easter"
                  maxLength={120}
                  value={breakForm.label}
                  onChange={(e) => setBreakForm({ ...breakForm, label: e.target.value })}
                />
              </Field>
              <div className="flex items-end">
                <Button type="submit" disabled={!breakReady} loading={addBreak.isPending}>
                  Add break
                </Button>
              </div>
            </form>
          </>
        )}
      </div>
    </SectionCard>
  );
}
