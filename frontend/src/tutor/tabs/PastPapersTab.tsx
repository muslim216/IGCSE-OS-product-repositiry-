import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getPastPaperPlan,
  movePlannedPastPaper,
  type PastPaperPlan,
  type PastPaperPlanChange,
  type PlannedPastPaper,
} from "../../api/pastPaperPlan";
import { listPastPapers } from "../../api/pastPapers";
import { useMyTimezone } from "../../auth/AuthContext";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { EmptyState, SectionCard, SectionHeader } from "../../components/ui";
import { formatDate } from "../../lib/dates";
import { useGroupContext } from "../GroupLayout";
import PastPaperDates, {
  AddExamPapersFirst,
  howOften,
  pastPapers,
  undoneText,
} from "../PastPaperDates";
import { nameOf, statusLine } from "../PastPapersPage";

/** The class's past paper plan, then the papers its students can sit. */
export default function PastPapersTab() {
  const { group, groupId } = useGroupContext();
  return (
    <div className="space-y-6">
      <SavedNote />
      <PlanSection groupId={groupId} />
      <UploadedPapers subject={group.subject} />
    </div>
  );
}

/** Setup lands here once it has saved. The words take focus, so a keyboard or
 *  screen reader user is not left at the top of a page that says nothing new. */
function SavedNote() {
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const [saved] = useState((state as { saved?: boolean } | null)?.saved === true);
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!saved) return;
    note.current?.focus();
    // Shown once: left in history state it would return on every refresh and Back.
    navigate(pathname, { replace: true, state: null });
  }, [saved, navigate, pathname]);
  if (!saved) return null;
  return (
    <p ref={note} tabIndex={-1} className="text-sm text-ok-700 outline-none">
      Your past paper plan is saved.
    </p>
  );
}

function PlanSection({ groupId }: Readonly<{ groupId: number }>) {
  const queryClient = useQueryClient();
  const key = ["past-paper-plan", groupId];
  const plan = useQuery({ queryKey: key, queryFn: () => getPastPaperPlan(groupId) });
  const setup = `/tutor/groups/${groupId}/past-papers/setup`;

  async function moveTo(item: PlannedPastPaper, date: string) {
    try {
      // A saved date always has its id; only a preview's can be without one.
      const saved = await movePlannedPastPaper(groupId, item.id!, date);
      // A list asked for before the move must not land on top of it.
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, saved);
      // Setup's previews start from the saved dates.
      queryClient.removeQueries({ queryKey: ["past-paper-plan-preview", groupId] });
    } catch (err) {
      // The dates may have changed since this page read them.
      void queryClient.invalidateQueries({ queryKey: key });
      throw err;
    }
  }

  if (plan.isLoading) return <SectionSkeleton rows={3} label="Loading the past paper plan" />;
  if (!plan.data)
    return (
      <ErrorState
        title="Couldn't load the past paper plan"
        error={plan.error}
        onRetry={() => plan.refetch()}
      />
    );
  const { has_teaching_plan, settings } = plan.data;
  if (!has_teaching_plan)
    return (
      <SectionCard>
        <SectionHeader level="h2" title="Past paper plan" />
        <AddExamPapersFirst groupId={groupId} />
      </SectionCard>
    );
  if (!settings)
    return (
      <SectionCard>
        <SectionHeader level="h2" title="Past paper plan" />
        <EmptyState
          title="No past papers planned yet"
          hint="Choose when they start and how often. Avora gives you the dates, up to the exams."
          action={
            <Link to={setup} className={buttonClasses()}>
              Plan past papers
            </Link>
          }
        />
      </SectionCard>
    );
  return (
    <SectionCard>
      <SectionHeader
        level="h2"
        title="Past paper plan"
        description={`${howOften(settings.weekdays, settings.every_weeks)}. Only you see these dates.`}
        action={
          <Link to={setup} className={buttonClasses("secondary", "sm")}>
            Change the plan
          </Link>
        }
      />
      {plan.data.last_change && <LastChange change={plan.data.last_change} />}
      <NothingAhead plan={plan.data} />
      <PastPaperDates
        items={plan.data.items}
        exams={plan.data.exam_papers.filter((p) => settings.exam_papers.includes(p.name))}
        today={plan.data.today}
        onMove={moveTo}
      />
    </SectionCard>
  );
}

/** Why there are no dates to come, when there are none. */
function NothingAhead({ plan }: Readonly<{ plan: PastPaperPlan }>) {
  if (plan.settings?.exam_papers.length === 0)
    return (
      <p className="mt-3 text-sm text-warn-700">
        The exam papers you planned for are no longer in your academic calendar. Change the plan to
        choose which exam papers to practise.
      </p>
    );
  if (plan.items.some((i) => i.scheduled_date >= plan.today))
    return <p className="mt-3 text-[13px] text-ink-500">Click a date to move it.</p>;
  return <p className="mt-3 text-sm text-ink-700">No more past papers before the exams.</p>;
}

/** What using a new teaching plan did to these dates. Only what happened is said:
 *  a count of nothing is left out. */
function LastChange({ change }: Readonly<{ change: PastPaperPlanChange }>) {
  const zone = useMyTimezone();
  const lines = [
    change.dates_added > 0 && `${pastPapers(change.dates_added)} added.`,
    change.dates_removed > 0 && `${pastPapers(change.dates_removed)} taken out.`,
    ...change.undone_moves.map(undoneText),
    ...change.papers_gone.map((name) => `${name} is no longer in your academic calendar.`),
    change.capped &&
      "There were more past papers than one plan can hold, so the last ones were left out. Pick fewer days or a later start.",
  ].filter((line): line is string => Boolean(line));
  if (lines.length === 0) return null;
  return (
    <div className="mt-3 rounded-md bg-surface-muted px-3 py-2 text-sm text-ink-700">
      <p>
        You started using a new teaching plan on {formatDate(change.at, zone)}. It changed these
        dates:
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** The past papers this class's students can sit. A paper belongs to the subject,
 *  so it is added and fixed on the past-papers page, which every link opens at
 *  this subject. */
function UploadedPapers({ subject }: Readonly<{ subject: { id: number; name: string } }>) {
  const papers = useQuery({ queryKey: ["past-papers"], queryFn: () => listPastPapers() });
  const shelf = `/tutor/past-papers?subject=${subject.id}`;
  const add = (
    <Link to={shelf} className={buttonClasses("secondary", "sm")}>
      Add a past paper
    </Link>
  );

  if (papers.isLoading) return <SectionSkeleton rows={3} label="Loading past papers" />;
  if (papers.isError)
    return (
      <ErrorState
        title="Couldn't load the past papers"
        error={papers.error}
        onRetry={() => papers.refetch()}
      />
    );
  const mine = (papers.data ?? []).filter((p) => p.subject_id === subject.id);
  if (mine.length === 0)
    return (
      <SectionCard>
        <SectionHeader level="h2" title="Uploaded past papers" />
        <EmptyState
          title={`No ${subject.name} past papers yet`}
          hint="Add one and every student in this class can sit it."
          action={add}
        />
      </SectionCard>
    );
  return (
    <SectionCard>
      <SectionHeader
        level="h2"
        title="Uploaded past papers"
        description={`Shared by all your ${subject.name} classes. Students sit them whenever they like.`}
        action={add}
      />
      <ul className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface text-sm">
        {mine.map((p) => (
          <li key={p.id}>
            <Link
              to={`${shelf}#paper-${p.id}`}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3.5 hover:bg-surface-muted"
            >
              <span className="font-medium text-ink-900">{nameOf(p)}</span>
              <span className={p.extraction_error ? "text-risk-600" : "text-ink-500"}>
                {statusLine(p)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
