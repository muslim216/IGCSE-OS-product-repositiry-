import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listPastPapers } from "../../api/pastPapers";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { EmptyState, SectionCard } from "../../components/ui";
import { useGroupContext } from "../GroupLayout";
import { nameOf, statusLine } from "../PastPapersPage";

/** The past papers this class's students can sit. A paper belongs to the subject,
 *  so it is added and fixed on the past-papers page, which every link opens at
 *  this subject. */
export default function PastPapersTab() {
  const { group } = useGroupContext();
  const papers = useQuery({ queryKey: ["past-papers"], queryFn: () => listPastPapers() });
  const shelf = `/tutor/past-papers?subject=${group.subject.id}`;
  const add = (
    <Link to={shelf} className={buttonClasses("primary", "sm")}>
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
  const mine = (papers.data ?? []).filter((p) => p.subject_id === group.subject.id);
  if (mine.length === 0)
    return (
      <SectionCard>
        <EmptyState
          title={`No ${group.subject.name} past papers yet`}
          hint="Add one and every student in this class can sit it."
          action={add}
        />
      </SectionCard>
    );
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-500">
          Shared by all your {group.subject.name} classes. Students sit them whenever they like.
        </p>
        {add}
      </div>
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
    </div>
  );
}
