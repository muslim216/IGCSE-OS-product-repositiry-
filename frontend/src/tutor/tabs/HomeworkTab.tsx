import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { listGroupAssignments, type Assignment } from "../../api/homework";
import { useGroupContext } from "../GroupLayout";
import { EmptyState, SectionCard } from "../../components/ui";
import { buttonClasses } from "../../components/controls";
import { ErrorState, SectionSkeleton } from "../../components/page";
import { assignmentStatus } from "../../lib/assignmentStatus";
import { shortDayYear } from "../../lib/dates";
import { dayKeyIn } from "../../lib/timezones";
import { groupByChapter } from "../plan/byChapter";
import { ChapterItems, type ChapterItem } from "./ChapterItems";
import { usePlanDays } from "./usePlanDays";

/** "5/6" handed in, or just "7" when more handed in than are in the class now
 *  (a student who left still counts): never a fraction that is not true. */
export function handedIn(count: number, members: number): string {
  return count <= members ? `${count}/${members}` : String(count);
}

export default function HomeworkTab() {
  const { group, groupId } = useGroupContext();
  const assignments = useQuery({
    queryKey: ["assignments", groupId],
    queryFn: () => listGroupAssignments(groupId),
  });
  const { slots, today, timeZone, loading } = usePlanDays(groupId);
  const newHomework = `/tutor/groups/${groupId}/new-homework`;

  if (assignments.isLoading || loading)
    return <SectionSkeleton rows={4} label="Loading homework" />;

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

  const create = (
    <Link to={newHomework} className={buttonClasses("primary", "lg")}>
      <Plus aria-hidden className="h-4 w-4" />
      Create
    </Link>
  );

  if (assignments.data?.length === 0) {
    return (
      <SectionCard>
        <EmptyState
          title="No homework yet"
          hint="Upload a past paper or worksheet and the questions are pulled out automatically, ready for students to submit against."
          action={create}
        />
      </SectionCard>
    );
  }

  const dueDay = (a: Assignment) => (a.due_at ? dayKeyIn(new Date(a.due_at), timeZone) : null);
  const toItem = (a: Assignment): ChapterItem => {
    const out = a.status === "published" || a.status === "closed";
    const due = dueDay(a);
    return {
      key: a.id,
      kind: out ? "homework" : "unset",
      title: a.title,
      to: `/tutor/assignments/${a.id}`,
      meta: out
        ? [
            due ? `Due ${shortDayYear(due)}` : "No due date",
            a.status === "closed" ? "closed" : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : `${assignmentStatus(a.status).label} · not set yet`,
      stats: out
        ? [{ value: handedIn(a.submission_count, group.member_count), label: "handed in" }]
        : undefined,
    };
  };

  return (
    <ChapterItems
      label="Homework"
      action={create}
      groups={groupByChapter(assignments.data ?? [], dueDay, slots, today, { strict: true })}
      toItem={toItem}
    />
  );
}
