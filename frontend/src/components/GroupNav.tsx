import { onAllGroups } from "../lib/paths";
import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listGroups } from "../api/groups";
import { groupColour } from "../lib/groupColour";
import { Skeleton } from "./page";

/** The tutor's groups, as a list of links with a colour swatch. The same query
    as the Groups page (`["groups"]`), so opening either warms the other.
    Loading, failure and "none yet" each say so: an empty silent list would read
    as a broken menu. `phone` is the larger touch-target version for the phone's
    Groups panel. The current group has a bar and weight as well as a fill,
    because the fill alone is barely visible against the sidebar. */
export function GroupLinks({
  phone = false,
  onNavigate,
}: Readonly<{
  phone?: boolean;
  onNavigate?: () => void;
}>) {
  const { pathname } = useLocation();
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups });
  const pad = phone ? "px-3" : "px-2";
  const tall = phone ? "min-h-11" : "min-h-[30px]";

  if (groups.data && groups.data.length > 0) {
    return (
      <ul>
        {groups.data.map((g) => {
          const to = `/tutor/groups/${g.id}`;
          const current = pathname === to || pathname.startsWith(`${to}/`);
          return (
            <li key={g.id}>
              <Link
                to={to}
                aria-current={current ? "page" : undefined}
                onClick={onNavigate}
                className={`avora-press flex ${tall} items-center gap-2.5 rounded-md border-l-2 text-sm transition ${pad} ${
                  current
                    ? "border-brand-600 bg-surface-pressed font-semibold text-ink-900"
                    : "border-transparent text-ink-700 hover:bg-surface-pressed/50 hover:text-ink-900"
                }`}
              >
                <span
                  aria-hidden
                  data-swatch={groupColour(g.id)}
                  className="h-[9px] w-[9px] shrink-0 rounded-[3px]"
                  style={{ backgroundColor: groupColour(g.id) }}
                />
                <span className="min-w-0 truncate">{g.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    );
  }
  if (groups.isLoading) {
    return (
      <output className={`block space-y-2 py-2 ${pad}`}>
        <span className="sr-only">Loading your groups</span>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </output>
    );
  }
  if (groups.isError) {
    return (
      <div role="alert" className={`py-1 text-sm text-ink-700 ${pad}`}>
        <p>Couldn't load your groups</p>
        <button
          type="button"
          onClick={() => groups.refetch()}
          className="min-h-11 font-medium text-brand-600 hover:text-brand-700"
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className={`py-1 text-sm text-ink-500 ${pad}`}>
      <p>No groups yet</p>
      <Link
        to="/tutor/classes"
        onClick={onNavigate}
        className="inline-flex min-h-11 items-center font-medium text-brand-600 hover:text-brand-700"
      >
        New group
      </Link>
    </div>
  );
}

/** The sidebar's "Groups" section: a heading with a small link to all of them. */
export default function GroupNav() {
  const { pathname } = useLocation();
  const all = onAllGroups(pathname);
  return (
    <div className="mt-4 flex flex-col gap-px">
      <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-ink-500">
        <h2>Groups</h2>
        <Link
          to="/tutor/classes"
          aria-label="All groups"
          aria-current={all ? "page" : undefined}
          className={`inline-flex min-h-6 items-center hover:text-ink-900 ${
            all ? "font-semibold text-ink-900 underline" : "font-normal"
          }`}
        >
          All
        </Link>
      </div>
      <GroupLinks />
    </div>
  );
}
