import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listMocks } from "../../api/mocks";
import { listAssessments } from "../../api/readiness";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { EmptyState, SectionCard } from "../../components/ui";
import { formatCalendarDate } from "../../lib/dates";
import { useGroupContext } from "../GroupLayout";
import { mockStatusLine } from "../MarkedMocks";

const ROW = "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3.5";
const LIST =
  "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface text-sm";

/** This class's tests: the mocks opened to it, which Avora reads and marks, and
 *  the marks typed in from a test on paper. Those are kept by subject, not by
 *  class, so the list says so rather than passing them off as this class's. */
export default function TestsTab() {
  const { group, groupId } = useGroupContext();
  const mocks = useQuery({ queryKey: ["mocks"], queryFn: listMocks });
  const entered = useQuery({ queryKey: ["assessments"], queryFn: () => listAssessments() });

  const actions = (
    <div className="flex flex-wrap gap-2">
      <Link to={`/tutor/groups/${groupId}/mock`} className={buttonClasses("primary", "sm")}>
        Enter marks from a test
      </Link>
      <Link to="/tutor/mocks" className={buttonClasses("secondary", "sm")}>
        Upload a mock to be marked
      </Link>
    </div>
  );

  if (mocks.isLoading || entered.isLoading)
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

  return (
    <div className="space-y-6">
      {actions}
      {open.length > 0 && (
        <section aria-labelledby="class-mocks">
          <h2 id="class-mocks" className="text-lg text-ink-900">
            Mocks
          </h2>
          <ul className={`mt-3 ${LIST}`}>
            {open.map((m) => (
              <li key={m.id} className={ROW}>
                <Link
                  to={`/tutor/mocks/${m.id}`}
                  className="font-medium text-ink-900 hover:text-brand-600"
                >
                  {m.title}
                </Link>
                <span className="text-ink-500">
                  {m.sat_on ? `${formatCalendarDate(m.sat_on)} · ` : ""}
                  {mockStatusLine(m)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {marks.length > 0 && (
        <section aria-labelledby="class-marks">
          <h2 id="class-marks" className="text-lg text-ink-900">
            {group.subject.name} marks you entered
          </h2>
          <p className="mt-0.5 text-sm text-ink-500">From all your {group.subject.name} classes.</p>
          <ul className={`mt-3 ${LIST}`}>
            {marks.map((a) => (
              <li key={a.id} className={ROW}>
                <span className="font-medium text-ink-900">{a.title}</span>
                <span className="text-ink-500">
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
