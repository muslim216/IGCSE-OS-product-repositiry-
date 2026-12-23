import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { classOverview, type ClassLearnerRow, type ClassOverview } from "../api/today";
import { createInvite, generateClassBrief } from "../api/groups";
import { groupNarrative } from "../api/narrative";
import { groupAnalytics, type TutorAnalytics } from "../api/readiness";
import { DirectionMark, Kpi, SectionCard, SectionHeader } from "../components/ui";
import { Button } from "../components/controls";
import { VerdictLine } from "../components/VerdictLine";
import { ErrorState, SectionSkeleton } from "../components/page";
import ReadinessFigure from "../components/ReadinessFigure";
import { ABSENT } from "../lib/labels";
import { bandOf } from "../lib/readiness";
import { friendlyError } from "../lib/errors";

/** One student: their work handed in, their readiness, which way it is moving,
 *  and what is behind it. */
function StudentRow({ row, href }: Readonly<{ row: ClassLearnerRow; href: string }>) {
  const measured = row.score != null || row.predicted_grade != null;
  // A subject with no grade boundaries has scores but no status, and its verdict
  // reads "Not enough data yet": untrue beside a score, so the score stands
  // alone. The line under the figures says the boundaries are missing.
  const hasVerdict = !measured || row.verdict.status !== "not_enough_data";
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line py-3">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <Link to={href} className="font-medium text-ink-900 hover:text-brand-600">
          {row.student_name}
        </Link>
        {/* A fact, not part of the score (AV-32) — same rule and loose `!= null`
            as ReadinessView's profile line (deploy skew leaves these undefined). */}
        {row.homework_assignment_count != null && row.homework_submitted_count != null && (
          <span className="text-sm text-ink-500">
            {row.homework_submitted_count} of {row.homework_assignment_count} handed in
          </span>
        )}
      </span>
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {/* The status is in the verdict beside it, so it is not said twice. With
            nothing measured the verdict alone says so (PROD-2). */}
        {measured && <ReadinessFigure score={row.score} grade={row.predicted_grade} />}
        <DirectionMark direction={row.direction} />
        {/* The shared verdict in the tutor's wording — "Needs attention: Moles".
            The next step is left to the learner's profile; a roster row has no
            room for a sentence per learner. */}
        {hasVerdict && <VerdictLine role="tutor" verdict={row.verdict} showNextStep={false} />}
      </span>
    </li>
  );
}

const listed = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** "Ali and Mona have slipped recently." Three names at most: the arrow on each
 *  row marks the rest. */
function slippedText(names: string[]): string {
  const more = names.length - 3;
  const shown =
    more > 0 ? [...names.slice(0, 3), `${more} ${more === 1 ? "other" : "others"}`] : names;
  return `${listed.format(shown)} ${names.length === 1 ? "has" : "have"} slipped recently.`;
}

/** Every student once, lowest readiness first, those with none after them. Who
 *  has slipped is said above the list, chosen on direction and not level: a
 *  student sliding from an 8 to a 6 is named, one steady on a 4 is not. */
function Students({
  overview,
  subjectId,
}: Readonly<{ overview: ClassOverview; subjectId: number }>) {
  const slipping = overview.needs_you.map((r) => r.student_name);
  return (
    <SectionCard>
      <SectionHeader title="Students" level="h2" />
      {slipping.length > 0 && <p className="mt-1 text-sm text-ink-700">{slippedText(slipping)}</p>}
      <ul className="mt-3">
        {overview.learners.map((row) => (
          <StudentRow
            key={row.student_id}
            row={row}
            // The class and subject travel with it, so the student opens on this
            // subject and "Back to class" goes to this class.
            href={`/tutor/students/${row.student_id}?group=${overview.group_id}&subject=${subjectId}`}
          />
        ))}
      </ul>
    </SectionCard>
  );
}

/**
 * The empty room: a configured class with nobody in it yet.
 *
 * **A dashboard is the wrong surface here.** Readiness is computed from marked
 * evidence, there is none, so every panel would honestly and correctly render
 * "not enough data yet" — and a screen of empty circles reads as a broken
 * product rather than a new one (spec §7.2).
 *
 * Tutors create classes; students attach themselves with an invite code, so
 * this window is not an edge case — it is every class's first hours or days,
 * and the tutor can do nothing to shorten it except share the code again. That
 * is therefore the only control here.
 *
 * The state **changes between visits**, which is the whole requirement: it
 * gives a new tutor a reason to open Avora tomorrow, in the exact window when
 * the product can otherwise show them nothing.
 */
function EmptyRoom({ groupId }: { groupId: number }) {
  const [link, setLink] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => createInvite(groupId),
    onSuccess: (created) => setLink(`${window.location.origin}/join/${created.code}`),
  });

  // The class's name is the page title directly above, so the room opens on
  // the one fact that matters here rather than repeating it.
  return (
    <SectionCard className="space-y-3">
      <h2 className="text-lg text-ink-900">No one has joined yet.</h2>
      <p className="max-w-prose text-sm text-ink-500">
        Readiness appears once you've marked their first work. There is nothing to set up until
        then.
      </p>
      <Button
        variant="secondary"
        size="sm"
        loading={invite.isPending}
        onClick={() => invite.mutate()}
      >
        Share again
      </Button>
      {link && (
        <p className="break-all rounded-md bg-surface-muted px-3 py-2 font-mono text-[13px] text-ink-700">
          {link}
        </p>
      )}
      {invite.isError && (
        <p role="alert" className="text-sm text-risk-600">
          {friendlyError(invite.error, "Couldn't make a new invite link. Try again.")}
        </p>
      )}
    </SectionCard>
  );
}

/** How often to re-ask whether the regenerated narrative has landed. */
const NARRATIVE_POLL_MS = 4000;
/** And how long to keep asking before accepting that it is not coming. */
const NARRATIVE_POLL_TIMEOUT_MS = 60_000;

/** The summary, or why there is none. */
function SummaryText({
  text,
  loading,
  failed,
  updating,
  preparing,
  canPrepare,
}: Readonly<{
  text: string | null | undefined;
  loading: boolean;
  failed: boolean;
  /** A newer text may be on its way: said beside the one on screen. */
  updating: boolean;
  preparing: boolean;
  canPrepare: boolean;
}>) {
  // Loading is its own state: "No summary yet" before the request has answered
  // is a claim about a row nobody has read (PROD-2).
  if (loading) return <SectionSkeleton rows={2} label="Loading the class summary" />;
  if (text) {
    return (
      <p className="max-w-prose text-sm leading-relaxed text-ink-700">
        {text}
        {updating && (
          <span className="ml-2 text-[13px] text-ink-500" aria-live="polite">
            {ABSENT.updating}
          </span>
        )}
      </p>
    );
  }
  if (failed) return <p className="text-sm text-ink-500">{ABSENT.loadFailed}</p>;
  if (preparing) {
    return (
      <p className="text-sm text-ink-500" aria-live="polite">
        Writing the summary. It appears here in a moment.
      </p>
    );
  }
  return (
    <p className="max-w-prose text-sm text-ink-500">
      {canPrepare
        ? "No summary yet. One is written once work is marked, or you can prepare one now."
        : "No summary yet. One is written once work is marked."}
    </p>
  );
}

/** Read-only, below the fold, and only where the tutor already chose to
 * look. Never pushed at them: a paragraph waiting to be read is a task,
 * and this deliberately is not one (D2).
 *
 * This is the CLASS narrative (audience tutor_class) — the tutor's own
 * paragraph. It was briefly labelled "What the parents see", which was
 * simply untrue: the parent paragraph is a different audience with
 * different rules (aggregates only, no gendered pronoun) and is stored
 * per student, not per class. Surfacing the real per-child parent text
 * to the tutor belongs with the parent screen (PR 25); mislabelling this
 * one as parent-facing told the tutor they had checked something they
 * had not.
 */
function ClassSummary({ groupId, canPrepare }: Readonly<{ groupId: number; canPrepare: boolean }>) {
  const queryClient = useQueryClient();
  // The regenerated text is written by a background job, so the POST returning
  // is not the text being ready. Invalidating once would refetch the *old* row
  // and look like the button did nothing. This holds the generated_at that was
  // on screen when "Prepare again" was pressed; the narrative query polls until
  // the stored row moves past it.
  const [awaitedSince, setAwaitedSince] = useState<string | null>(null);

  const narrative = useQuery({
    queryKey: ["narrative", "group", groupId],
    queryFn: () => groupNarrative(groupId),
    // While a regenerate is in flight the stored row has not changed yet; keep
    // asking until it does, then stop. The previous text stays on screen
    // throughout, marked "Updating…" (UX-21).
    refetchInterval: (query) =>
      awaitedSince !== null && (query.state.data?.generated_at ?? "") === awaitedSince
        ? NARRATIVE_POLL_MS
        : false,
  });

  // Stop polling once the new row lands.
  useEffect(() => {
    if (awaitedSince !== null && (narrative.data?.generated_at ?? "") !== awaitedSince) {
      setAwaitedSince(null);
    }
  }, [awaitedSince, narrative.data?.generated_at]);

  // And stop regardless once the wait is up. The row only moves if the job runs
  // and succeeds; if it failed, or the worker never picked it up, nothing will
  // ever change the condition above — so an unbounded poll would keep asking
  // every few seconds for as long as the tutor leaves the page open, with
  // "Updating…" pinned on screen claiming work is in progress that has stopped.
  useEffect(() => {
    if (awaitedSince === null) return;
    const timer = setTimeout(() => setAwaitedSince(null), NARRATIVE_POLL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [awaitedSince]);

  // "Prepare again" is D2's correction, not an approval step: a tutor who reads
  // something wrong regenerates it. No review state, no badge, no queue, and
  // nothing here implies anything is expected of them.
  const prepare = useMutation({
    mutationFn: () => generateClassBrief(groupId),
    onSuccess: () => {
      setAwaitedSince(narrative.data?.generated_at ?? "");
      queryClient.invalidateQueries({ queryKey: ["narrative", "group", groupId] });
    },
  });

  const hasSummary = Boolean(narrative.data?.text);
  const preparing = prepare.isPending || awaitedSince !== null;
  return (
    <SectionCard>
      <div className="mb-2">
        <SectionHeader title="Class summary" level="h2" />
      </div>
      <SummaryText
        text={narrative.data?.text}
        loading={narrative.isPending}
        failed={narrative.isError}
        updating={narrative.isFetching || awaitedSince !== null}
        preparing={preparing}
        canPrepare={canPrepare}
      />
      {/* The label follows the state: "again" only makes sense once there is
            something on screen to redo — so it waits for the narrative to
            answer. Busy for the whole wait, not just the POST: the job runs
            after the request returns, and a second press meanwhile queues a
            second forced regeneration. */}
      {canPrepare && !narrative.isPending && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-3"
          loading={preparing}
          onClick={() => prepare.mutate()}
        >
          {hasSummary ? "Prepare again" : "Prepare summary"}
        </Button>
      )}
      {prepare.isError && <p className="mt-2 text-sm text-ink-500">{ABSENT.aiUnavailable}</p>}
    </SectionCard>
  );
}

/** Rounded, but 100 only when every mark was kept. */
const wholeRate = (rate: number) => (rate < 100 ? Math.min(99, Math.round(rate)) : 100);

/** The figures along the top, as on the once-built board. "Handed in on time" is
 *  on the board too, and is left out until Avora can count it for a class. */
function Figures({
  overview: c,
  analytics,
}: Readonly<{ overview: ClassOverview; analytics?: TutorAnalytics }>) {
  const weakest = analytics?.weak_topics[0];
  const rate = analytics?.agreement.agreement_rate ?? null;
  const rounded = c.score == null ? null : `${Math.round(c.score)}%`;
  return (
    <div className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
      <Kpi label="Class average" value={rounded} />
      {analytics && (
        <>
          {/* Topics exist and none is weak: a strong class, not a missing figure. */}
          {weakest || analytics.topic_mean_count === 0 ? (
            <Kpi
              label="Weakest topic"
              value={weakest?.topic_title}
              suffix={weakest?.includes_tutor_estimate ? "includes tutor estimate" : undefined}
            />
          ) : (
            <Kpi label="Weakest topic" value="None is weak" />
          )}
          <Kpi
            label="Avora marks you kept"
            value={rate === null ? null : `${wholeRate(rate)}%`}
            suffix={`of ${analytics.agreement.total_marked_questions} you checked`}
          />
        </>
      )}
    </div>
  );
}

/** Why the weak-topic list is empty. It holds only topics at or below the tutor's
 *  weak threshold (60 unless they changed it, task 5.6), from the class means,
 *  which count medium/high-confidence marks only. So empty has three meanings,
 *  and each claim must be one the data supports (PROD-2): means exist and none
 *  is weak; students are scored but no topic has a mean, so nothing was
 *  compared; or there is nothing at all. The count of means tells the first two
 *  apart. */
function NoWeakTopics({ means, scored }: Readonly<{ means: number; scored: boolean }>) {
  if (means > 0) {
    return (
      <p>
        No topic is at or below the weak threshold. You set the threshold in{" "}
        <Link
          to="/tutor/subject-setup#preferences"
          className="font-medium text-brand-600 hover:text-brand-700"
        >
          Preferences
        </Link>
        .
      </p>
    );
  }
  if (scored) {
    return (
      <p>
        Not enough confident topic data yet. A topic's class average appears once marked work is
        tagged to it.
      </p>
    );
  }
  return <p>No topic scores yet. They appear once work is marked.</p>;
}

/** The class's weak topics, lowest first. Scores are in plain ink: the feed has
 *  no band, and a literal 70/50 cut would claim a threshold the subject never
 *  set (UX-28). */
function WeakTopics({
  analytics: a,
  scored,
}: Readonly<{ analytics: TutorAnalytics; scored: boolean }>) {
  return (
    <SectionCard>
      <SectionHeader
        title="Weakest topics"
        description="Class average on each topic, lowest first."
        level="h2"
      />
      {a.weak_topics.length > 0 ? (
        <>
          <ul className="mt-3 text-sm">
            {a.weak_topics.map((t) => (
              <li
                key={t.topic_code}
                className="flex items-center justify-between gap-4 border-t border-line py-3"
              >
                <span className="min-w-0 text-ink-900">
                  {t.topic_title}
                  <span className="ml-2 text-[13px] text-ink-500">{t.topic_code}</span>
                  {t.includes_tutor_estimate && (
                    <span className="ml-2 text-[13px] text-ink-500">includes tutor estimate</span>
                  )}
                </span>
                <span className="shrink-0 text-right tabular-nums text-ink-500">
                  <span className="font-medium text-ink-900">{Math.round(t.avg_score)}%</span>
                  {" · "}
                  {t.student_count} {t.student_count === 1 ? "student" : "students"}
                </span>
              </li>
            ))}
          </ul>
          {/* A student's own weak topics also count low-confidence marks, so
              the two lists can differ. */}
          <p className="mt-2 text-[13px] text-ink-500">
            Class averages count medium- and high-confidence marks only.
          </p>
        </>
      ) : (
        <div className="mt-3 text-sm text-ink-500">
          <NoWeakTopics means={a.topic_mean_count} scored={scored} />
        </div>
      )}
    </SectionCard>
  );
}

/**
 * How a class is doing, as on the once-built Results board: the figures, the
 * students, the topics pulling the class down, then the written summary. Each
 * student and each topic is listed once. The board's topic-by-student grid needs
 * figures the server does not send for a class yet.
 */
export default function ClassOverviewPanel({
  groupId,
  subjectId,
}: Readonly<{ groupId: number; subjectId: number }>) {
  const overview = useQuery({
    queryKey: ["class-overview", groupId],
    queryFn: () => classOverview(groupId),
  });
  const analytics = useQuery({
    queryKey: ["analytics", groupId],
    queryFn: () => groupAnalytics(groupId),
  });

  if (overview.isLoading) return <SectionSkeleton rows={5} label="Loading the class's results" />;
  // A failed load is stated, not rendered as nothing: an empty region here reads
  // as a class with no data, which is a different and wrong claim (PROD-2).
  if (!overview.data) {
    return (
      <ErrorState
        title="Couldn't load this class's results"
        error={overview.error}
        onRetry={() => overview.refetch()}
      />
    );
  }

  const c = overview.data;
  // A class nobody has joined gets the empty room rather than a dashboard.
  if (c.member_count === 0) return <EmptyRoom groupId={groupId} />;
  // Nothing can be prepared for a class without evidence: POST /brief answers
  // "not enough evidence" without queueing the narrative job, and the job
  // itself writes nothing without marked evidence. Offering the button there
  // sent the panel polling for a minute for a row that never comes. This is
  // that endpoint's own test — no scored learner and no weak topic — read off
  // the same class readiness this overview is built from.
  const canPrepare = c.students_with_evidence > 0 || c.weak_topics.length > 0;

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <Figures overview={c} analytics={analytics.data} />
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-500">
          <ReadinessFigure
            score={c.score}
            grade={c.predicted_grade}
            status={bandOf(c.status)}
            boundariesMissing={c.boundaries_missing}
          />
          {/* Coverage, so a status drawn from part of the class never reads as
              one drawn from all of it. member_count is non-zero here: the empty
              room returned above. */}
          <span>
            Readiness scores for {c.students_with_evidence} of {c.member_count}{" "}
            {c.member_count === 1 ? "student" : "students"}
          </span>
        </p>
      </div>
      {/* Above the students: it is why two of the figures are missing. */}
      {!analytics.data && analytics.isError && (
        <ErrorState
          title="Couldn't load the class's topics"
          error={analytics.error}
          onRetry={() => analytics.refetch()}
        />
      )}
      <Students overview={c} subjectId={subjectId} />
      {analytics.isLoading && <SectionSkeleton rows={3} label="Loading the class's topics" />}
      {analytics.data && (
        <WeakTopics analytics={analytics.data} scored={c.students_with_evidence > 0} />
      )}
      <ClassSummary groupId={groupId} canPrepare={canPrepare} />
    </div>
  );
}
