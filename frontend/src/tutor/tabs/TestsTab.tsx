import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { listMocks, type Mock } from "../../api/mocks";
import { listAssessments } from "../../api/readiness";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { EmptyState, SectionCard } from "../../components/ui";
import { formatCalendarDate, shortDayYear } from "../../lib/dates";
import { groupByChapter } from "../plan/byChapter";
import { ChapterItems, type ChapterItem } from "./ChapterItems";
import { usePlanDays } from "./usePlanDays";
import { useGroupContext } from "../GroupLayout";
import { mockStatusLine } from "../MarkedMocks";

/** This class's tests: the mocks opened to it, which Avora reads and marks, and
 *  the marks typed in from a test on paper. Those are kept by subject, not by
 *  class, so the list says so rather than passing them off as this class's. */
export default function TestsTab() {
  const { group, groupId } = useGroupContext();
  const mocks = useQuery({ queryKey: ["mocks"], queryFn: listMocks });
  const entered = useQuery({ queryKey: ["assessments"], queryFn: () => listAssessments() });

  const { slots, today, loading } = usePlanDays(groupId);
  const actions = (
    <div className="flex flex-wrap gap-2">
      <Link to={`/tutor/groups/${groupId}/mock`} className={buttonClasses("primary", "lg")}>
        <Plus aria-hidden className="h-4 w-4" />
        New test
      </Link>
      <Link to="/tutor/mocks" className={buttonClasses("secondary", "lg")}>
        Upload a mock to be marked
      </Link>
    </div>
  );

  if (mocks.isLoading || entered.isLoading || loading)
    return <SectionSkeleton rows={3} label="Loading this class's tests" />;
  // Either list missing must not read as "no tests": that is a claim about work
  // nobody has looked at.
  if (mocks.isError || entered.isError)
    return (
      <ErrorState
        title="Couldn't load this class's tests"
        error={mocks.error ?? entered.error}
        onRetry={() => {
          void mocks.refetch();
          void entered.refetch();
        }}
      />
    );

  const open = (mocks.data ?? []).filter((m) => m.group_id === groupId);
  const marks = (entered.data ?? []).filter((a) => a.subject_id === group.subject.id);
  if (open.length === 0 && marks.length === 0)
    return (
      <SectionCard>
        <EmptyState
          title="No tests yet"
          hint="Type in the marks from a test on paper, or upload a mock for Avora to mark."
          action={actions}
        />
      </SectionCard>
    );

  const toItem = (m: Mock): ChapterItem => ({
    key: m.id,
    kind: m.status === "extracting" || m.status === "extraction_failed" ? "unset" : "test",
    title: m.title,
    to: `/tutor/mocks/${m.id}`,
    meta: [m.sat_on ? `Sat ${shortDayYear(m.sat_on)}` : null, mockStatusLine(m)]
      .filter(Boolean)
      .join(" · "),
  });

  return (
    <div className="space-y-10">
      {open.length > 0 ? (
        <ChapterItems
          label="Tests"
          action={actions}
          groups={groupByChapter(open, (m) => m.sat_on ?? null, slots, today)}
          toItem={toItem}
        />
      ) : (
        <div className="mx-auto max-w-[960px]">{actions}</div>
      )}
      {marks.length > 0 && (
        <section aria-labelledby="class-marks" className="mx-auto max-w-[960px]">
          <h2 id="class-marks" className="border-b border-ink-900 pb-2 text-lg text-ink-900">
            {group.subject.name} marks you entered
          </h2>
          <p className="mt-1 text-[13px] text-ink-500">
            From all your {group.subject.name} classes.
          </p>
          <ul className="mt-1">
            {marks.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-2 py-3 text-sm"
              >
                <span className="font-medium text-ink-900">{a.title}</span>
                <span className="text-[13px] text-ink-500">
                  {formatCalendarDate(a.date)} · {a.score_count}{" "}
                  {a.score_count === 1 ? "score" : "scores"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
