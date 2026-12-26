import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { studentRecord, type StudentHomework } from "../../api/students";
import { useMyTimezone } from "../../auth/AuthContext";
import { SectionSkeleton } from "../../components/page";
import { SectionCard, SectionHeader } from "../../components/ui";
import LoadFailed from "./LoadFailed";
import { dueDay, homeworkState } from "./homeworkState";

const RECENT = 3;

/** The student's homework list, loaded once and shared by the two sections
 *  below. Loading, failed and "none set" each say so: a failed load must never
 *  read as a student with no homework. */
function HomeworkItems({
  studentId,
  children,
}: Readonly<{ studentId: number; children: (items: StudentHomework[]) => ReactNode }>) {
  const record = useQuery({
    queryKey: ["student-record", studentId],
    queryFn: () => studentRecord(studentId),
  });
  if (record.isPending) {
    return (
      <div className="mt-3">
        <SectionSkeleton rows={3} label="Loading homework" />
      </div>
    );
  }
  const items = record.data?.homework;
  // A 200 that isn't the record is a failed load too.
  if (record.isError || !Array.isArray(items)) {
    return (
      <LoadFailed
        message="The homework didn't load."
        retrying={record.isFetching}
        onRetry={() => record.refetch()}
      />
    );
  }
  if (items.length === 0) return <p className="mt-3 text-sm text-ink-500">No homework set yet.</p>;
  return children(items);
}

/** The record has no link to the student's own marking page, so a piece opens
 *  the homework, where their work is listed. */
function PieceLink({ item }: Readonly<{ item: StudentHomework }>) {
  return (
    <Link
      to={`/tutor/assignments/${item.assignment_id}`}
      className="font-medium text-ink-900 underline-offset-4 hover:text-brand-600 hover:underline"
    >
      {item.title}
    </Link>
  );
}

/** The top of the homework list, on Summary. */
export function RecentWork({
  studentId,
  allWork,
}: Readonly<{ studentId: number; allWork: string }>) {
  const timeZone = useMyTimezone();
  return (
    <SectionCard>
      <SectionHeader
        title="Recent work"
        action={
          <Link to={allWork} className="font-medium text-brand-600 hover:text-brand-700">
            All work
          </Link>
        }
      />
      <HomeworkItems studentId={studentId}>
        {(items) => (
          <ul className="mt-3 divide-y divide-line">
            {items.slice(0, RECENT).map((item) => {
              const state = homeworkState(item, timeZone);
              return (
                <li
                  key={item.assignment_id}
                  className="flex items-center justify-between gap-4 py-3 text-sm"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <PieceLink item={item} />
                    <span className={`block ${state.classes}`}>{state.label}</span>
                  </span>
                  {state.mark && (
                    <span className="shrink-0 font-medium tabular-nums text-ink-900">
                      {state.mark}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </HomeworkItems>
    </SectionCard>
  );
}

const HEAD = "py-2 pr-3 font-medium";
const CELL = "py-3 pr-3 align-top";

/** Every piece the record holds, on All work. */
export function HomeworkTable({ studentId }: Readonly<{ studentId: number }>) {
  const timeZone = useMyTimezone();
  return (
    <SectionCard>
      <SectionHeader
        title="Homework"
        description="The last 20, latest due date first. Past papers and mocks aren't in this list."
      />
      <HomeworkItems studentId={studentId}>
        {(items) => (
          // Long titles wrap, so the four columns fit a phone without scrolling.
          <table className="mt-3 w-full text-left text-sm [overflow-wrap:anywhere]">
            <caption className="sr-only">Homework, latest due date first</caption>
            <thead className="text-xs text-ink-500">
              <tr>
                <th scope="col" className={HEAD}>
                  Work
                </th>
                <th scope="col" className={HEAD}>
                  Due
                </th>
                <th scope="col" className={HEAD}>
                  State
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Mark
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const state = homeworkState(item, timeZone);
                return (
                  <tr key={item.assignment_id} className="border-t border-line">
                    <th scope="row" className={`${CELL} font-normal`}>
                      <PieceLink item={item} />
                    </th>
                    <td className={`${CELL} text-ink-700`}>
                      {dueDay(item, timeZone) ?? "No due date"}
                    </td>
                    <td className={`${CELL} ${state.classes}`}>{state.label}</td>
                    <td className="py-3 text-right align-top tabular-nums text-ink-900">
                      {state.mark ?? <span className="text-ink-500">No mark yet</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </HomeworkItems>
    </SectionCard>
  );
}
