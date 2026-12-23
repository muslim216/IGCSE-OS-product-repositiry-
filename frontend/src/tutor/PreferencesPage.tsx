import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listSubjects } from "../api/groups";
import {
  getReadinessWeights,
  removeReadinessOverride,
  updateReadinessWeights,
  type ReadinessWeights,
} from "../api/readiness";
import { Button, Field, Input, Select } from "../components/controls";
import { ErrorState, PageHeader, SectionSkeleton } from "../components/page";
import { SectionCard } from "../components/ui";
import { friendlyError } from "../lib/errors";
import SetupState from "./SetupState";
import { useSubjectSetup } from "./SubjectSetupContext";

type WeightKey = Extract<keyof ReadinessWeights, `weight_${string}`>;
type EnabledKey = Extract<keyof ReadinessWeights, `enabled_${string}`>;

/** The six factors the Readiness Engine scores, in the order a tutor is
 * most likely to care about them. */
const FACTORS: { weight: WeightKey; enabled: EnabledKey; label: string; hint: string }[] = [
  {
    weight: "weight_topic_mastery",
    enabled: "enabled_topic_mastery",
    label: "Topic mastery",
    hint: "Marks on each topic, from homework and past papers",
  },
  {
    weight: "weight_past_paper_performance",
    enabled: "enabled_past_paper_performance",
    label: "Past papers",
    hint: "Whole papers under exam conditions",
  },
  {
    weight: "weight_homework_performance",
    enabled: "enabled_homework_performance",
    label: "Homework",
    hint: "Homework marks overall",
  },
  {
    weight: "weight_assessment_performance",
    enabled: "enabled_assessment_performance",
    label: "Mocks and tests",
    hint: "Mock exams and class tests",
  },
  {
    weight: "weight_syllabus_coverage",
    enabled: "enabled_syllabus_coverage",
    label: "Syllabus coverage",
    hint: "How much of the syllabus has been taught and has marked work",
  },
  {
    weight: "weight_mistake_analysis",
    enabled: "enabled_mistake_analysis",
    label: "Repeated mistakes",
    hint: "Mistakes that keep coming back, and how serious they are",
  },
];

/** Mirrors the API's own test for whether a save recomputes: any score input
 * changed. The weak threshold is not one — it is applied when read. Unknown
 * previous values (nothing cached) count as a change, the safe claim. */
function rescores(next: ReadinessWeights, prev: ReadinessWeights | undefined): boolean {
  if (!prev) return true;
  return (
    next.half_life_days !== prev.half_life_days ||
    FACTORS.some((f) => next[f.weight] !== prev[f.weight] || next[f.enabled] !== prev[f.enabled])
  );
}

function Slider({
  label,
  value,
  display,
  min,
  max,
  step,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  /** The value as read aloud on screen — a bare number never says what it is. */
  display: string;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-ink-900">{label}</span>
        <span className={`tabular-nums ${disabled ? "text-ink-500" : "text-ink-700"}`}>
          {display}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full accent-brand-600 disabled:opacity-50"
      />
    </div>
  );
}

/** A weight as the next save will send it. Not `toFixed(1)`: the slider steps
 * in tenths, but the API stores any value from 0 to 3, so a saved 1.25 read
 * "1.3" on screen and to a screen reader while 1.25 was what got submitted. */
function formatWeight(weight: number): string {
  return Number.isInteger(weight) ? weight.toFixed(1) : String(weight);
}

function sourceNote(data: ReadinessWeights): string | null {
  if (data.subject_id === null) {
    return data.source === "default"
      ? "The standard choice, for every subject without its own settings."
      : "For every subject without its own settings.";
  }
  if (data.source === "subject") return "This subject has its own settings.";
  return data.source === "account"
    ? "Using your settings for all subjects. Saving here changes this subject only."
    : "Using the standard choice. Saving here changes this subject only.";
}

export default function PreferencesPage() {
  const queryClient = useQueryClient();
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  // null is the account row ("All subjects").
  const setup = useSubjectSetup();
  const [ownSubjectId, setSubjectId] = useState<number | null>(null);
  // Inside Subject setup the page-level picker has no "All subjects" entry, and
  // the account-wide default is still a thing a tutor edits here, so it is
  // reached by a switch beside the section instead of a second picker.
  const [accountScope, setAccountScope] = useState(false);
  const subjectId = setup ? (accountScope ? null : setup.subjectId) : ownSubjectId;
  // In the page, no subject yet means the list has not loaded: asking for the
  // account row then would show it under a subject that is about to be chosen.
  const awaitingSubject = setup !== null && !accountScope && setup.subjectId === null;
  const prefs = useQuery({
    queryKey: ["readiness-weights", subjectId],
    queryFn: () => getReadinessWeights(subjectId),
    enabled: !awaitingSubject,
  });

  // The draft the tutor is editing, seeded once per scope rather than on every
  // query update — a refetch would otherwise copy the stored values over
  // unsaved edits (the same guard MistakeCategoriesPage carries). `undefined`
  // means "not seeded"; the form is gated on it matching the scope so one
  // render cannot show the previous scope's values under the new selector.
  const [form, setForm] = useState<ReadinessWeights | null>(null);
  const [hydratedFor, setHydratedFor] = useState<number | null | undefined>(undefined);
  // Seeded only from a settled fetch: revisiting a scope whose cache went
  // stale (an account save changes every subject without an override) would
  // otherwise seed the stale copy, then ignore the refetch as "already seeded"
  // — and saving that form writes the old values as an override.
  useEffect(() => {
    if (prefs.data && !prefs.isFetching && hydratedFor !== prefs.data.subject_id) {
      setHydratedFor(prefs.data.subject_id);
      setForm(prefs.data);
    }
  }, [prefs.data, prefs.isFetching, hydratedFor]);
  // "rescoring" | "threshold": a threshold-only save recomputes nothing (the
  // API skips it — weak topics are read against the threshold at display
  // time), so the banner must not claim a recompute is on its way.
  const [saved, setSaved] = useState<"rescoring" | "threshold" | null>(null);

  // Each mutation carries the scope it was sent for: its callbacks settle after
  // the tutor may have switched the selector, and must not act on the new one.
  const save = useMutation({
    mutationFn: ({ scope, payload }: { scope: number | null; payload: ReadinessWeights }) =>
      updateReadinessWeights(scope, payload),
    onSuccess: (data, { scope, payload }) => {
      // Read before the cache is overwritten: what this scope resolved to
      // until now, which is what the API compared the save against.
      const before = queryClient.getQueryData<ReadinessWeights>(["readiness-weights", scope]);
      // Saving the account row changes what every subject without an override
      // shows, so every scope is refetched, not only this one.
      void queryClient.invalidateQueries({ queryKey: ["readiness-weights"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      queryClient.setQueryData(["readiness-weights", scope], data);
      setSaved(rescores(payload, before) ? "rescoring" : "threshold");
      setTimeout(() => setSaved(null), 2000);
    },
  });

  const remove = useMutation({
    mutationFn: (id: number) => removeReadinessOverride(id),
    onSuccess: async (_data, id) => {
      // Re-seed from the account values the subject falls back to — only once
      // the refetch has landed. Resetting first re-seeds from the cached
      // override that was just deleted, and the refetch then arrives for a
      // scope already marked seeded.
      await queryClient.invalidateQueries({ queryKey: ["readiness-weights", id] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      // Only re-seed if the tutor is still looking at that subject.
      setHydratedFor((current) => (current === id ? undefined : current));
    },
  });

  const ready = form !== null && prefs.data !== undefined && hydratedFor === subjectId;
  // Mirrors the API's own refusal: a score from no factors is not a score.
  const noneEnabled = form !== null && FACTORS.every((f) => !form[f.enabled]);
  // A cleared box is NaN, never sent: the API would refuse it, and 0 would
  // silently hide every weak topic.
  const badThreshold =
    form !== null &&
    !(
      Number.isFinite(form.weak_threshold) &&
      form.weak_threshold >= 0 &&
      form.weak_threshold <= 100
    );

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Preferences"
        meta={<SetupState item="weak_threshold" prefix="When a topic counts as weak" />}
        description="When a topic counts as weak, and how much each kind of work counts towards readiness."
        back={{ to: "/tutor/subject-setup", label: "Subject setup" }}
      />

      <div className="space-y-6">
        {setup ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-700">
              Settings for{" "}
              <span className="font-medium text-ink-900">
                {accountScope ? "All subjects" : "this subject"}
              </span>
            </p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                // A message about the last scope's save must not read as this one's.
                save.reset();
                remove.reset();
                setSaved(null);
                setAccountScope(!accountScope);
              }}
            >
              {accountScope ? "Back to this subject" : "Edit the settings for all subjects"}
            </Button>
          </div>
        ) : (
          <Field label="Settings for" className="max-w-sm">
            <Select
              value={subjectId ?? ""}
              onChange={(e) => {
                // A message about the last scope's save must not read as this one's.
                save.reset();
                remove.reset();
                setSaved(null);
                setSubjectId(e.target.value === "" ? null : Number(e.target.value));
              }}
            >
              <option value="">All subjects</option>
              {subjects.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.exam_board} {s.code})
                </option>
              ))}
            </Select>
          </Field>
        )}

        {prefs.isError ? (
          <ErrorState error={prefs.error} onRetry={() => prefs.refetch()} />
        ) : !ready ? (
          <SectionCard>
            <SectionSkeleton rows={8} label="Loading readiness settings" />
          </SectionCard>
        ) : (
          <SectionCard className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-muted px-3 py-2.5">
              <p className="text-sm text-ink-700">{sourceNote(prefs.data)}</p>
              {prefs.data.subject_id !== null && prefs.data.source !== "subject" && (
                <Button
                  variant="secondary"
                  size="sm"
                  // Saves the draft on screen — the inherited values plus any
                  // edit already made — as this subject's own override. Sending
                  // `prefs.data` would store the unedited values while the
                  // sliders kept showing the edit as if it had saved.
                  onClick={() => {
                    remove.reset();
                    save.mutate({ scope: subjectId, payload: form });
                  }}
                  disabled={save.isPending || noneEnabled || badThreshold}
                >
                  Customise for this subject
                </Button>
              )}
              {prefs.data.subject_id !== null && prefs.data.source === "subject" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    save.reset();
                    remove.mutate(prefs.data.subject_id!);
                  }}
                  loading={remove.isPending}
                >
                  Use the settings for all subjects
                </Button>
              )}
            </div>

            <fieldset className="space-y-5">
              <legend className="mb-1 text-sm font-medium text-ink-900">
                What counts, and how much
              </legend>
              {FACTORS.map((factor) => (
                <div key={factor.weight} className="space-y-1.5 border-t border-line pt-4">
                  <Slider
                    label={factor.label}
                    value={form[factor.weight]}
                    display={
                      form[factor.enabled]
                        ? `Weight ${formatWeight(form[factor.weight])}`
                        : "Switched off"
                    }
                    min={0}
                    max={3}
                    step={0.1}
                    disabled={!form[factor.enabled]}
                    onChange={(v) => setForm({ ...form, [factor.weight]: v })}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-ink-500">{factor.hint}</p>
                    <label className="flex items-center gap-2 text-xs text-ink-700">
                      <input
                        type="checkbox"
                        aria-label={`Counts towards readiness: ${factor.label}`}
                        checked={form[factor.enabled]}
                        onChange={(e) => setForm({ ...form, [factor.enabled]: e.target.checked })}
                        className="h-4 w-4 accent-brand-600"
                      />
                      Counts towards readiness
                    </label>
                  </div>
                </div>
              ))}
            </fieldset>

            <div className="space-y-5 border-t border-line pt-5">
              <div className="space-y-1.5">
                <Slider
                  label="How fast older work fades"
                  value={form.half_life_days}
                  display={`${form.half_life_days} days`}
                  min={7}
                  max={180}
                  step={1}
                  onChange={(v) => setForm({ ...form, half_life_days: v })}
                />
                <p className="text-xs text-ink-500">
                  After this many days, a piece of work counts half as much as new work.
                </p>
              </div>
              {/* Spelled out rather than a <Field>: the box is a few digits wide
                  while its hint runs the full width, and Field sizes both alike. */}
              <div>
                <label htmlFor="weak-threshold" className="block text-sm font-medium text-ink-900">
                  A topic counts as weak at or below (%)
                </label>
                <div className="mt-1.5 w-24">
                  <Input
                    id="weak-threshold"
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    aria-invalid={badThreshold || undefined}
                    aria-describedby={badThreshold ? "weak-threshold-error" : "weak-threshold-hint"}
                    value={Number.isNaN(form.weak_threshold) ? "" : form.weak_threshold}
                    onChange={(e) => setForm({ ...form, weak_threshold: e.target.valueAsNumber })}
                    className="tabular-nums"
                  />
                </div>
                {badThreshold ? (
                  <p
                    id="weak-threshold-error"
                    role="alert"
                    className="mt-1.5 text-xs text-risk-600"
                  >
                    Enter a number from 0 to 100.
                  </p>
                ) : (
                  <p id="weak-threshold-hint" className="mt-1.5 text-xs text-ink-500">
                    Weak topics are flagged for you. The standard choice is 60.
                  </p>
                )}
              </div>
            </div>

            <p className="text-xs leading-relaxed text-ink-500">
              Anything with nothing to go on yet is left out, not counted as zero.
            </p>

            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
              <Button
                onClick={() => {
                  remove.reset();
                  save.mutate({ scope: subjectId, payload: form });
                }}
                disabled={noneEnabled || badThreshold}
                loading={save.isPending}
              >
                Save
              </Button>
              {saved && (
                <span role="status" className="text-sm text-ok-700">
                  {saved === "rescoring" ? "Saved. Updating readiness…" : "Saved."}
                </span>
              )}
              {noneEnabled && (
                <span className="text-sm text-risk-600">Keep at least one switched on.</span>
              )}
            </div>
            {/* One line for both actions, so each resets the other's failure
                when it starts: the line then always speaks for the last one
                tried — a failed removal is not reported as a failed save. */}
            {(save.isError || remove.isError) && (
              <p className="text-sm text-risk-600" role="alert">
                {remove.isError ? "That didn't change back." : "That didn't save."}{" "}
                {friendlyError(
                  remove.isError ? remove.error : save.error,
                  "Try again in a moment.",
                )}
              </p>
            )}
          </SectionCard>
        )}
      </div>
    </div>
  );
}
