import { useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { myOrganization } from "../../api/auth";
import { listGroupAssignments } from "../../api/homework";
import { useMyTimezone } from "../../auth/AuthContext";
import { useGroupContext } from "../GroupLayout";
import { EmptyState, SectionCard } from "../../components/ui";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { assignmentStatus } from "../../lib/assignmentStatus";
import { formatDayMonth } from "../../lib/timezones";
import PastPapersPage from "../PastPapersPage";

function StatusBadge({ status, submissionCount }: { status: string; submissionCount: number }) {
  if (status === "published")
    return (
      <span className="rounded-full bg-ok-100 px-2 py-0.5 text-xs font-medium text-ok-700">
        {submissionCount} handed in
      </span>
    );
  const known = assignmentStatus(status);
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${known.classes}`}>
      {known.label}
    </span>
  );
}

/** The class's Work tab: its homework, then its past papers. Past papers used
    to be a top-level menu item; they sit here, filtered to the class's subject,
    so the tutor looks for them where the class is. The section id is the
    target of the old Past papers links (`#past-papers`). */
export default function HomeworkTab() {
  const { group, groupId } = useGroupContext();
  const { hash } = useLocation();
  // Same key as HomeworkList's own query, so this is a cache hit. The jump waits
  // for it: on mount the list is still a skeleton, and the section moves down
  // the page when the rows arrive.
  const assignments = useQuery({
    queryKey: ["assignments", groupId],
    queryFn: () => listGroupAssignments(groupId),
  });
  const settled = !assignments.isLoading;
  const section = useRef<HTMLElement>(null);
  const jumpedFor = useRef<string | null>(null);
  useEffect(() => {
    if (hash !== "#past-papers" || !settled || jumpedFor.current === hash) return;
    jumpedFor.current = hash;
    section.current?.scrollIntoView?.();
    // The heading belongs to PastPapersPage; it is made focusable and named
    // here so the section can be labelled by it rather than by a copy of its text.
    const heading = section.current?.querySelector<HTMLElement>("h2");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
  }, [hash, settled]);
  useEffect(() => {
    section.current?.querySelector("h2")?.setAttribute("id", "past-papers-heading");
  }, []);
  return (
    <div className="space-y-10">
      <HomeworkList />
      <section
        ref={section}
        id="past-papers"
        aria-labelledby="past-papers-heading"
        className="scroll-mt-24"
      >
        <PastPapersPage subjectId={group.subject.id} />
      </section>
    </div>
  );
}

/** In the tutor's own zone, else the organization's, so a date near midnight
    names the same day on every tutor screen. `null` means the organization's
    zone is still loading: show nothing rather than a day in the browser's zone
    that then changes. */
function dueLabel(dueAt: string | null, timeZone: string | null): string {
  if (!dueAt) return "No due date";
  if (timeZone === null) return "";
  return `Due ${formatDayMonth(new Date(dueAt), timeZone)}`;
}

function HomeworkList() {
  const { groupId } = useGroupContext();
  const myZone = useMyTimezone();
  const org = useQuery({
    queryKey: ["my-organization"],
    queryFn: myOrganization,
    enabled: !myZone,
  });
  // A failed organization request reads as UTC, the server's own fallback,
  // so the dates do not stay blank for good.
  let timeZone: string | null = myZone || null;
  if (!timeZone && org.isSuccess) timeZone = org.data.timezone || "UTC";
  if (!timeZone && org.isError) timeZone = "UTC";
  const assignments = useQuery({
    queryKey: ["assignments", groupId],
    queryFn: () => listGroupAssignments(groupId),
  });
  const newHomework = `/tutor/groups/${groupId}/new-homework`;
  const due = (dueAt: string | null) => {
    const label = dueLabel(dueAt, timeZone);
    return label ? `${label} · ` : "";
  };

  if (assignments.isLoading) return <SectionSkeleton rows={4} label="Loading homework" />;

  // A failed load must not read as "no homework yet" — that invites the tutor
  // to re-create work that already exists.
  if (assignments.isError) {
    return (
      <ErrorState
        title="Couldn't load this class's homework"
        error={assignments.error}
        onRetry={() => assignments.refetch()}
      />
    );
  }

  if (assignments.data?.length === 0) {
    return (
      <SectionCard>
        <EmptyState
          title="No homework yet"
          hint="Upload a past paper or worksheet and the questions are pulled out automatically, ready for students to submit against."
          action={
            <Link to={newHomework} className={buttonClasses("primary", "md")}>
              <Plus aria-hidden className="h-4 w-4" />
              Set homework
            </Link>
          }
        />
      </SectionCard>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg text-ink-900">Homework</h2>
        <Link to={newHomework} className={buttonClasses("primary", "sm")}>
          <Plus aria-hidden className="h-4 w-4" />
          Set homework
        </Link>
      </div>

      <ul className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {assignments.data?.map((a) => (
          <li key={a.id}>
            <Link
              to={`/tutor/assignments/${a.id}`}
              className="flex items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-surface-muted"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink-900">{a.title}</span>
                <span className="text-sm text-ink-500">
                  {due(a.due_at)}
                  {a.total_marks} {a.total_marks === 1 ? "mark" : "marks"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <StatusBadge status={a.status} submissionCount={a.submission_count} />
                <ChevronRight aria-hidden className="h-4 w-4 text-ink-500" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
