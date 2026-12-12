import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { LearnerRow } from "../lib/readiness";
import { ABSENT } from "../lib/labels";
import { subjectSetupPath } from "../lib/subjectSetup";
import { Skeleton } from "./page";
import { EmptyState, InitialsAvatar } from "./ui";
import ReadinessFigure from "./ReadinessFigure";

export type ReadinessFilter = "all" | "needs_attention" | "on_track";

const TABS: { id: ReadinessFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "needs_attention", label: "Needs attention" },
  { id: "on_track", label: "On track" },
];

export function matchesFilter(row: LearnerRow, filter: ReadinessFilter): boolean {
  if (filter === "all") return true;
  if (filter === "on_track") return row.status === "on_track";
  // A learner with no band is in neither group: she is not "on track", and
  // calling her "needs attention" would be a band nobody derived (PROD-2).
  return row.status !== null && row.status !== "on_track";
}

function SkeletonRows() {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <tr key={i} className="border-t border-line">
          <td colSpan={4} className="px-2 py-3">
            <Skeleton className="h-4 w-full" />
          </td>
        </tr>
      ))}
    </>
  );
}

function AttentionSummary({
  flagged,
  onTrack,
  total,
}: Readonly<{ flagged: number; onTrack: number; total: number }>) {
  let body: ReactNode = null;
  if (flagged > 0) {
    body = (
      <>
        <span className="font-semibold text-warn-700">
          {flagged} learner{flagged === 1 ? "" : "s"}
        </span>{" "}
        need attention.
      </>
    );
  } else if (onTrack === total) {
    body = <>Everyone with readiness evidence is currently on track.</>;
  }
  return <p className="text-sm text-ink-700">{body}</p>;
}

function FilterTabs({
  filter,
  onFilter,
  counts,
}: Readonly<{
  filter: ReadinessFilter;
  onFilter: (filter: ReadinessFilter) => void;
  counts: Record<ReadinessFilter, number>;
}>) {
  return (
    <div className="mt-3 flex flex-wrap gap-5 border-b border-line">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-pressed={filter === tab.id}
          onClick={() => onFilter(tab.id)}
          className={`-mb-px border-b-2 pb-2 text-xs font-medium transition ${
            filter === tab.id
              ? "border-brand-600 text-ink-900"
              : "border-transparent text-ink-500 hover:text-ink-900"
          }`}
        >
          {tab.label}
          {/* The count names its unit for a screen reader; sighted readers
              take it from the tab label and the sentence above. */}
          <span className="ml-1.5 tabular-nums opacity-70">
            {counts[tab.id]}
            <span className="sr-only"> {counts[tab.id] === 1 ? "learner" : "learners"}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function LearnerTable({ visible }: Readonly<{ visible: LearnerRow[] }>) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Learner readiness, lowest first</caption>
        <thead>
          <tr className="text-xs text-ink-500">
            <th scope="col" className="py-2 pr-3 font-medium">
              Learner
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Subject
            </th>
            <th scope="col" className="py-2 pr-3 font-medium">
              Readiness
            </th>
            <th scope="col" className="py-2 font-medium">
              Next step
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => (
            <tr key={`${row.student_id}:${row.subject_name}`} className="border-t border-line">
              <th scope="row" className="py-3 pr-3 font-normal">
                <span className="flex items-center gap-2.5">
                  <InitialsAvatar name={row.student_name} size="sm" />
                  <span className="font-medium text-ink-900">{row.student_name}</span>
                </span>
              </th>
              <td className="py-3 pr-3 text-ink-500">{row.subject_name}</td>
              <td className="py-3 pr-3">
                <ReadinessFigure
                  score={row.score}
                  grade={row.predicted_grade ?? null}
                  status={row.status}
                />
              </td>
              <td className="py-3">
                <Link
                  to={`/tutor/students/${row.student_id}`}
                  className="font-medium text-brand-600 hover:text-brand-700"
                >
                  Review evidence →
                </Link>
              </td>
            </tr>
          ))}
          {visible.length === 0 && (
            <tr className="border-t border-line">
              <td colSpan={4} className="py-6 text-center text-sm text-ink-500">
                No learners match this view.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Learner evidence table. Everything arrives via props so the same table can
 * serve the dashboard, a class view, or a future organization-wide roster.
 * Learners without marked evidence are simply absent — never shown as a zero.
 */
export default function ReadinessTable({
  rows,
  filter,
  onFilter,
  searchQuery = "",
  loading = false,
  error = false,
  capped = false,
  boundariesMissing = false,
  subjectId,
  groupId,
}: Readonly<{
  rows: LearnerRow[];
  filter: ReadinessFilter;
  onFilter: (filter: ReadinessFilter) => void;
  searchQuery?: string;
  loading?: boolean;
  error?: boolean;
  /** A class hit the server's per-class limit, so the list is the lowest-scoring subset. */
  capped?: boolean;
  /** The subject has no grade boundaries, which is why some rows carry a score but no status. */
  boundariesMissing?: boolean;
  /** Which subject the rows are for, so the boundaries link opens it. */
  subjectId?: number | null;
  /** The class the rows are for, so the empty state can lead to its homework. */
  groupId?: number;
}>) {
  const flagged = rows.filter((r) => matchesFilter(r, "needs_attention")).length;
  const onTrack = rows.filter((r) => r.status === "on_track").length;
  const query = searchQuery.trim().toLowerCase();
  const visible = rows.filter(
    (r) => matchesFilter(r, filter) && (!query || r.student_name.toLowerCase().includes(query)),
  );

  const counts: Record<ReadinessFilter, number> = {
    all: rows.length,
    needs_attention: flagged,
    on_track: onTrack,
  };

  return (
    <div>
      {rows.length > 0 && (
        <AttentionSummary flagged={flagged} onTrack={onTrack} total={rows.length} />
      )}

      {!boundariesMissing && rows.some((r) => r.status === null) && (
        <p className="mt-2 text-sm text-ink-500">
          Some learners have a score but not enough data to give a status yet.
        </p>
      )}

      {boundariesMissing && rows.length > 0 && (
        <p className="mt-2 text-sm text-ink-500">
          This subject has no grade boundaries yet. Scores are shown, but no grade or status can be
          worked out until they are set.{" "}
          <Link
            to={subjectSetupPath("boundaries", subjectId)}
            className="font-medium text-brand-600 hover:text-brand-700"
          >
            {ABSENT.noBoundariesAction}
          </Link>
        </p>
      )}

      {rows.length > 0 && <FilterTabs filter={filter} onFilter={onFilter} counts={counts} />}

      {error && rows.length === 0 && (
        <EmptyState title="Readiness evidence couldn't be loaded." hint={ABSENT.loadFailed} />
      )}
      {!error && loading && rows.length === 0 && (
        <table className="mt-3 w-full">
          <caption className="sr-only">Loading learner readiness</caption>
          <tbody>
            <SkeletonRows />
          </tbody>
        </table>
      )}
      {!error && !loading && rows.length === 0 && (
        <EmptyState
          title="No readiness evidence yet."
          hint="Marked homework, assessments and past papers build each learner's picture."
          action={
            <Link
              to={groupId ? `/tutor/groups/${groupId}/homework` : "/tutor/classes"}
              className="font-medium text-brand-600 hover:text-brand-700"
            >
              Go to homework →
            </Link>
          }
        />
      )}
      {rows.length > 0 && <LearnerTable visible={visible} />}

      {rows.length > 0 && (
        <p className="mt-3 text-xs text-ink-500">
          {capped && "Showing the lowest-readiness learners per class. "}
          Learners without marked evidence aren't scored yet.
        </p>
      )}
    </div>
  );
}
