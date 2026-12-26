import { memo, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { myOrganization } from "../api/auth";
import { listGroups } from "../api/groups";
import {
  listMyStudents,
  type LastHomework,
  type TutorStudent,
  type TutorStudentClass,
} from "../api/students";
import { useMyTimezone } from "../auth/AuthContext";
import { buttonClasses, Input } from "../components/controls";
import { ErrorState, PageHeader, SectionSkeleton } from "../components/page";
import { EmptyState, InitialsAvatar, SectionCard } from "../components/ui";
import { formatDate, shortDayYear } from "../lib/dates";
import { groupColour } from "../lib/groupColour";
import { calendarDaysUntil, dayKeyIn } from "../lib/timezones";

const linkClass = "font-medium text-brand-600 hover:text-brand-700";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One line of the table: a student in one group. A student in two groups has
 *  two, because one average over Chemistry and Physics would mean nothing. */
interface Row {
  student: TutorStudent;
  group: TutorStudentClass;
}

/** The words for work that has not come in. Whole days in the tutor's own zone,
 *  so it is late from the next day on and never "0 days late". */
function waitingFor(dueAt: string | null, timeZone: string | null): ReactNode {
  if (!dueAt) return "Not handed in yet";
  const days = calendarDaysUntil(dueAt, timeZone);
  if (days === 0) return "Due today";
  if (days > 0) return `Due ${shortDayYear(dayKeyIn(new Date(dueAt), timeZone))}`;
  return <span className="text-risk-600">Not handed in · {plural(-days, "day", "days")} late</span>;
}

function LastHomeworkWords({
  homework,
  timeZone,
}: Readonly<{ homework: LastHomework | null; timeZone: string | null }>) {
  if (!homework) return <span className="text-ink-500">No homework yet</span>;
  switch (homework.state) {
    case "returned":
      return homework.awarded === null
        ? "Returned"
        : `Returned · ${homework.awarded}/${homework.available}`;
    case "to_check":
      return "Handed in · ready for you to check";
    case "marking":
      return "Handed in · being marked";
    case "redo":
      return "Asked to redo";
    case "not_handed_in":
      return waitingFor(homework.due_at, timeZone);
  }
}

const listed = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** The last few marks as small bars, oldest first. Fewer than five draws fewer:
 *  an empty bar would read as a mark of nought (PROD-2). Ink, not indigo, which
 *  is kept for the plan and for things to press. */
function RecentMarks({ marks }: Readonly<{ marks: number[] }>) {
  if (marks.length === 0) return <span className="sr-only">No marks yet</span>;
  const said = listed.format(marks.map((m) => String(Math.round(m))));
  const label = marks.length === 1 ? "Last mark" : `Last ${marks.length} marks`;
  const bars = marks.map((mark, i) => ({ mark, fromNewest: marks.length - i }));
  return (
    <span role="img" aria-label={`${label}: ${said} percent`} className="flex h-4 items-end gap-1">
      {bars.map(({ mark, fromNewest }) => (
        <span
          key={fromNewest}
          className={`w-[5px] forced-colors:bg-[CanvasText] ${
            fromNewest === 1 ? "bg-ink-900" : "bg-ink-500"
          }`}
          style={{ height: Math.max(2, Math.round((Math.min(mark, 100) / 100) * 16)) }}
        />
      ))}
    </span>
  );
}

const PARENT = {
  linked: <span className="text-ink-500">Linked</span>,
  invited: "Invite sent",
  none: <span className="text-warn-700">Not invited</span>,
};

const NOT_SHOWN = (
  <span className="text-ink-500">
    <span aria-hidden>–</span>
    <span className="sr-only">Not shown</span>
  </span>
);

/** A cell of the table that, on a small screen, is a labelled line of the
 *  student's own block. */
function Fact({
  label,
  className = "",
  children,
}: Readonly<{ label: string; className?: string; children: ReactNode }>) {
  return (
    <td role="cell" className={`py-3 pr-4 align-top max-lg:p-0 ${className}`}>
      <span className="block text-[13px] text-ink-500 lg:hidden">{label}</span>
      {children}
    </td>
  );
}

// Kept between keystrokes of the search: there can be hundreds.
const StudentRow = memo(function StudentRow({
  row,
  timeZone,
}: Readonly<{ row: Row; timeZone: string | null }>) {
  const { student, group } = row;
  // Their work is not sent while they wait to be deleted, so these cells say
  // nothing rather than "No marks yet", which would not be true.
  const waiting = Boolean(student.erasure_scheduled_for);
  return (
    <tr
      role="row"
      className="border-t border-line max-lg:grid max-lg:grid-cols-2 max-lg:gap-x-4 max-lg:gap-y-2.5 max-lg:py-4"
    >
      <th
        scope="row"
        role="rowheader"
        className="py-3 pr-4 align-top font-normal max-lg:col-span-2 max-lg:p-0"
      >
        <span className="flex items-start gap-2.5">
          <InitialsAvatar name={student.name} size="sm" />
          <span className="min-w-0 pt-1">
            <Link
              to={`/tutor/students/${student.id}?group=${group.group_id}&subject=${group.subject_id}`}
              className="font-medium text-ink-900 [overflow-wrap:anywhere] hover:text-brand-600"
            >
              {student.name}
            </Link>
            {/* The page this row opens is where the tutor can undo it. */}
            {student.erasure_scheduled_for && (
              <span className="block text-ink-700">
                To be deleted on {formatDate(student.erasure_scheduled_for)}
              </span>
            )}
          </span>
        </span>
      </th>
      <Fact label="Group" className="max-lg:col-span-2">
        <span className="flex items-baseline gap-2 text-ink-700">
          <span
            aria-hidden
            data-swatch={groupColour(group.group_id)}
            className="h-[9px] w-[9px] shrink-0 rounded-full"
            style={{ backgroundColor: groupColour(group.group_id) }}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{group.group_name}</span>
        </span>
      </Fact>
      <Fact label="Last homework" className="max-lg:col-span-2">
        {waiting ? (
          NOT_SHOWN
        ) : (
          <LastHomeworkWords homework={group.last_homework} timeZone={timeZone} />
        )}
      </Fact>
      <Fact label="Average" className="tabular-nums lg:text-right">
        {waiting && NOT_SHOWN}
        {!waiting &&
          (group.average === null ? (
            <span className="text-ink-500">No marks yet</span>
          ) : (
            `${Math.round(group.average)}%`
          ))}
      </Fact>
      <Fact label="Last 5" className={group.recent.length === 0 ? "max-lg:hidden" : ""}>
        {waiting ? NOT_SHOWN : <RecentMarks marks={group.recent} />}
      </Fact>
      <Fact label="Parent" className="lg:pr-0">
        {student.parent === null ? NOT_SHOWN : PARENT[student.parent]}
      </Fact>
    </tr>
  );
});

const COLUMNS = ["Student", "Group", "Last homework", "Average", "Last 5", "Parent"];

function StudentTable({ rows, timeZone }: Readonly<{ rows: Row[]; timeZone: string | null }>) {
  return (
    // Named roles, because a browser may stop calling a restyled table a table:
    // on a phone the rows are stacked blocks.
    <table role="table" className="w-full text-left text-sm text-ink-900 max-lg:block">
      <caption className="sr-only">Your students, one row for each group they are in</caption>
      <thead role="rowgroup" className="max-lg:sr-only">
        <tr role="row" className="text-[13px] text-ink-500">
          {COLUMNS.map((name) => (
            <th
              key={name}
              scope="col"
              role="columnheader"
              className={`py-2 pr-4 font-medium last:pr-0 ${name === "Average" ? "text-right" : ""}`}
            >
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-lg:block">
        {rows.map((row) => (
          <StudentRow
            key={`${row.student.id}:${row.group.group_id}`}
            row={row}
            timeZone={timeZone}
          />
        ))}
      </tbody>
    </table>
  );
}

function GroupFilter({
  groups,
  picked,
  onPick,
}: Readonly<{
  groups: TutorStudentClass[];
  picked: number | null;
  onPick: (id: number | null) => void;
}>) {
  const choices = [
    { id: null, name: "All groups" },
    ...groups.map((g) => ({ id: g.group_id, name: g.group_name })),
  ];
  return (
    <fieldset className="flex min-w-0 flex-wrap gap-1">
      <legend className="sr-only">Group</legend>
      {choices.map(({ id, name }) => (
        <button
          key={id ?? "all"}
          type="button"
          aria-pressed={id === picked}
          onClick={() => onPick(id)}
          className={`avora-press min-h-11 rounded-md border px-3 text-left text-sm transition [overflow-wrap:anywhere] ${
            id === picked
              ? "border-ink-900 font-medium text-ink-900"
              : "border-transparent text-ink-500 hover:text-ink-900 forced-colors:border-[Canvas]"
          }`}
        >
          {name}
        </button>
      ))}
    </fieldset>
  );
}

/** The groups the rows are in, once each, by name. */
function groupsOf(rows: Row[]): TutorStudentClass[] {
  const byId = new Map(rows.map(({ group }) => [group.group_id, group]));
  return [...byId.values()].sort((a, b) => a.group_name.localeCompare(b.group_name));
}

/** The zone the Homework page names a due date in: the tutor's own, else the
 *  organization's. */
function useListTimezone(): string | null {
  const myZone = useMyTimezone();
  const org = useQuery({
    queryKey: ["my-organization"],
    queryFn: myOrganization,
    enabled: !myZone,
  });
  return myZone || (org.isSuccess ? org.data.timezone || "UTC" : null);
}

/** The filter, the search and the table, once there is somebody to list. */
function StudentList({ rows, groups }: Readonly<{ rows: Row[]; groups: TutorStudentClass[] }>) {
  const timeZone = useListTimezone();
  const [search, setSearch] = useState("");
  const [params, setParams] = useSearchParams();
  // Only ever one of the groups already on the page: any other id shows them all.
  const picked = groups.find((g) => String(g.group_id) === params.get("group")) ?? null;
  const needle = search.trim().toLowerCase();
  const shown = rows.filter(
    ({ student, group }) =>
      (!picked || group.group_id === picked.group_id) &&
      student.name.toLowerCase().includes(needle),
  );
  const shownStudents = new Set(shown.map((r) => r.student.id)).size;

  function pick(id: number | null) {
    // Already showing: nothing for Back to step through.
    if (id === (picked?.group_id ?? null)) return;
    const next = new URLSearchParams(params);
    if (id === null) next.delete("group");
    else next.set("group", String(id));
    setParams(next);
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <GroupFilter groups={groups} picked={picked?.group_id ?? null} onPick={pick} />
        <Input
          type="search"
          aria-label="Find a student"
          placeholder="Find a student"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="sm:max-w-65"
        />
      </div>
      <output aria-live="polite" className="sr-only">
        {needle && plural(shownStudents, "student matches", "students match")}
        {!needle && picked && plural(shownStudents, "student", "students")}
      </output>
      {shown.length === 0 ? (
        <SectionCard>
          <EmptyState
            title="No students match that name"
            hint={
              picked
                ? "Check the spelling, or look in all groups."
                : "Check the spelling or clear the search."
            }
          />
        </SectionCard>
      ) : (
        <StudentTable rows={shown} timeZone={timeZone} />
      )}
    </>
  );
}

/** "22 students in 4 groups". A list that was cut short does not know how many
 *  there are. */
function countWords(total: number, groups: number, truncated: boolean): string {
  return truncated
    ? `More than ${total} students`
    : `${plural(total, "student", "students")} in ${plural(groups, "group", "groups")}`;
}

export default function StudentsPage() {
  const students = useQuery({ queryKey: ["students", "mine"], queryFn: listMyStudents });
  const classes = useQuery({ queryKey: ["groups"], queryFn: listGroups });

  // Derived from the query, never copied out of it (FE-6).
  const rows = useMemo(
    () =>
      (students.data?.items ?? []).flatMap((s) => s.classes.map((g) => ({ student: s, group: g }))),
    [students.data],
  );
  const groups = useMemo(() => groupsOf(rows), [rows]);
  const total = students.data?.items.length ?? 0;
  // Students are added inside a group, so go straight there when there is one.
  const only = classes.data?.length === 1 ? classes.data[0] : null;

  return (
    <div>
      <PageHeader
        title="Students"
        meta={
          students.data &&
          total > 0 && (
            <span className="text-ink-500">
              {countWords(total, groups.length, students.data.truncated)}
            </span>
          )
        }
        actions={
          <>
            <Link to="/tutor/settings#messages" className={buttonClasses("secondary")}>
              Parent updates
            </Link>
            <Link
              to={only ? `/tutor/groups/${only.id}/students` : "/tutor/classes"}
              className={buttonClasses("primary")}
            >
              Add students
            </Link>
          </>
        }
      />
      {students.isLoading ? (
        <SectionSkeleton rows={5} label="Loading students" />
      ) : students.isError ? (
        // A failed load must not read as "no students yet".
        <ErrorState
          title="Couldn't load your students"
          error={students.error}
          onRetry={() => students.refetch()}
        />
      ) : total === 0 ? (
        <SectionCard>
          <EmptyState
            title="No students yet"
            hint="Students join through a class invite."
            action={
              <Link to="/tutor/classes" className={linkClass}>
                Go to Classes
              </Link>
            }
          />
        </SectionCard>
      ) : (
        <>
          <StudentList rows={rows} groups={groups} />
          <p className="mt-4 text-[13px] text-ink-500">
            Averages count only marks that have been returned.
          </p>
          {students.data?.truncated && (
            <p className="mt-1 text-[13px] text-ink-500">
              Showing the first {students.data.limit} students by name. Others are in their
              class&apos;s Students tab.
            </p>
          )}
        </>
      )}
    </div>
  );
}
