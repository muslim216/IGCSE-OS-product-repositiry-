import { Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listGroups } from "../api/groups";
import { groupColour } from "../lib/groupColour";
import { Skeleton } from "./page";

/** The tutor's groups, as links with a colour swatch. The same query as the
    Groups page (`["groups"]`), so opening either warms the other. Loading,
    failure and "none yet" each say so: an empty silent list would read as a
    broken menu. In the phone menu the links are menu items. */
export function GroupLinks({
  menu = false,
  onNavigate,
}: {
  menu?: boolean;
  onNavigate?: () => void;
}) {
  const { pathname } = useLocation();
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups });
  const pad = menu ? "px-3 py-2.5" : "px-2 py-1.5";

  if (groups.data && groups.data.length > 0) {
    return (
      <>
        {groups.data.map((g) => {
          const to = `/tutor/groups/${g.id}`;
          const current = pathname === to || pathname.startsWith(`${to}/`);
          return (
            <Link
              key={g.id}
              to={to}
              role={menu ? "menuitem" : undefined}
              aria-current={current ? "page" : undefined}
              onClick={onNavigate}
              className={`avora-press flex min-h-[30px] items-center gap-2.5 rounded-md text-sm transition ${pad} ${
                current
                  ? "bg-surface-pressed font-medium text-ink-900"
                  : "text-ink-700 hover:bg-surface-pressed/50 hover:text-ink-900"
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
          );
        })}
      </>
    );
  }
  if (groups.isLoading) {
    return (
      <div role="status" aria-label="Loading your groups" className={`space-y-2 ${pad}`}>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }
  if (groups.isError) {
    return (
      <div className={`text-sm text-ink-700 ${pad}`}>
        <p>Couldn't load your groups</p>
        <button
          type="button"
          onClick={() => groups.refetch()}
          className="mt-1 min-h-8 font-medium text-brand-600 hover:text-brand-700"
        >
          Retry
        </button>
      </div>
    );
  }
  return (
    <div className={`text-sm text-ink-500 ${pad}`}>
      <p>No groups yet</p>
      <Link
        to="/tutor/classes"
        onClick={onNavigate}
        className="mt-1 inline-block font-medium text-brand-600 hover:text-brand-700"
      >
        New group
      </Link>
    </div>
  );
}

/** The sidebar's "Groups" section: a heading with a small link to all of them. */
export default function GroupNav() {
  return (
    <div className="mt-4 flex flex-col gap-px">
      <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-ink-500">
        <h2>Groups</h2>
        <Link to="/tutor/classes" className="font-normal hover:text-ink-900">
          All
        </Link>
      </div>
      <GroupLinks />
    </div>
  );
}
