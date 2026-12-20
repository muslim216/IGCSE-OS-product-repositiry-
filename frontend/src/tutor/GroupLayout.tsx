import { useLayoutEffect, useState } from "react";
import { Outlet, useLocation, useOutletContext, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Users } from "lucide-react";
import { getGroup, type GroupDetail } from "../api/groups";
import { ApiError } from "../api/client";
import { formatSlot } from "../lib/schedule";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton } from "../components/page";
import { Tabs } from "../components/ui";
import { groupColour } from "../lib/groupColour";

interface GroupContext {
  group: GroupDetail;
  groupId: number;
}

/** Read the class the surrounding layout already loaded, from any tab. */
export function useGroupContext(): GroupContext {
  return useOutletContext<GroupContext>();
}

/* Whether a tab bar for this class is on screen right now, and on a tab. The
   layout remounts on every tab change (AppShell keys the page by pathname), so
   finding the same class here at render time means "the tab changed" and the
   header holds still; finding none means the reader has just arrived. A class
   URL that is on no tab is its bare URL, on its way to being redirected to one,
   so what follows is an arrival too. */
let onScreen: { groupId: number; onTab: boolean } | null = null;

function carriedOver(groupId: number): boolean {
  return onScreen?.groupId === groupId && onScreen.onTab;
}

/** Records, in a layout effect, that this class's tabs are on screen, so the
    outgoing layout is cleared in the same commit that mounts its replacement. */
function MarkOnScreen({ groupId, onTab }: { groupId: number; onTab: boolean }) {
  useLayoutEffect(() => {
    const mine = { groupId, onTab };
    onScreen = mine;
    return () => {
      if (onScreen === mine) onScreen = null;
    };
  }, [groupId, onTab]);
  return null;
}

const ALL_CLASSES = { to: "/tutor/classes", label: "All classes" };

/**
 * The shell every part of a class renders inside: one header, one set of tabs,
 * and the group loaded once and shared. Tabs are real routes, so each can be
 * linked to and survives a refresh.
 */
export default function GroupLayout() {
  const { groupId } = useParams();
  const { pathname } = useLocation();
  const id = Number(groupId);
  // A class URL whose id is not a whole number names no class at all. Asked
  // anyway, it came back a 422 and read as "This class didn't load" with a
  // retry that could never succeed, so it is answered here as not found.
  const validId = Number.isInteger(id);
  // Read once, on mount: by the next render this layout's own tab bar is the
  // one on screen.
  const [sameClassAsLastRender] = useState(() => carriedOver(id));
  const group = useQuery({
    queryKey: ["group", id],
    queryFn: () => getGroup(id),
    enabled: validId,
  });

  if (group.isLoading) return <PageSkeleton label="Loading class" />;
  if (
    !validId ||
    (group.isError && group.error instanceof ApiError && group.error.status === 404)
  ) {
    return (
      <NotFoundState
        title="We couldn't find that class"
        body="It may have been deleted, or the link may be wrong."
        back={ALL_CLASSES}
      />
    );
  }
  if (group.isError || !group.data) {
    return (
      <ErrorState
        title="This class didn't load"
        error={group.error}
        onRetry={() => group.refetch()}
      />
    );
  }

  const g = group.data;
  const base = `/tutor/groups/${id}`;
  const tabs = [
    { id: "plan", label: "Plan" },
    { id: "homework", label: "Homework", badge: g.awaiting_review_count },
    { id: "tests", label: "Tests" },
    { id: "materials", label: "Materials" },
    { id: "past-papers", label: "Past papers" },
    { id: "students", label: "Students" },
    { id: "results", label: "Results" },
    { id: "settings", label: "Settings" },
  ].map((t) => ({ ...t, to: `${base}/${t.id}` }));
  const onTab = tabs.some((t) => pathname === t.to || pathname.startsWith(`${t.to}/`));

  return (
    <div>
      {/* Changing tab re-shows the header rather than arriving at it, so it holds
          still and only the tab's own content comes in. */}
      <div className={sameClassAsLastRender ? "avora-still" : undefined}>
        <PageHeader
          title={
            <span className="inline-flex items-center gap-2.5">
              {/* The same colour the group has in the sidebar. */}
              <span
                aria-hidden
                className="h-3 w-3 shrink-0 rounded-[3px]"
                style={{ backgroundColor: groupColour(id) }}
              />
              {g.name}
            </span>
          }
          documentTitle={g.name}
          back={ALL_CLASSES}
          description={`${g.subject.exam_board} ${g.subject.code} · ${g.subject.name}`}
          meta={
            <>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-2.5 py-1 text-xs text-ink-700">
                <Users aria-hidden className="h-3.5 w-3.5" />
                {g.member_count} {g.member_count === 1 ? "student" : "students"}
              </span>
              {g.next_lesson && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-100 px-2.5 py-1 text-xs font-medium text-brand-600">
                  <CalendarClock aria-hidden className="h-3.5 w-3.5" />
                  Next lesson {formatSlot(g.next_lesson.weekday, g.next_lesson.start_time)}
                </span>
              )}
            </>
          }
        />
      </div>

      <MarkOnScreen groupId={id} onTab={onTab} />
      <Tabs label="Class sections" items={tabs} className="mt-8" />

      <div className="py-6">
        <Outlet context={{ group: g, groupId: id } satisfies GroupContext} />
      </div>
    </div>
  );
}
