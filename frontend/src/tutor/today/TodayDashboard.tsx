import { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { CalendarPlus } from "lucide-react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { todayOverview, todayView, type TodayOverview, type TodayView } from "../../api/today";
import type { OnboardingState } from "../../api/onboarding";
import type { Dismissals } from "../../lib/dismissals";
import { listGroups, type Group } from "../../api/groups";
import { myOrganization } from "../../api/auth";
import { useMyTimezone } from "../../auth/AuthContext";
import { assignmentsNeedingAttention, type AssignmentAttention } from "../../api/homework";
import { useToast } from "../../components/ui";
import { Button } from "../../components/controls";
import { ErrorState, PageHeader, PageSkeleton } from "../../components/page";
import { useOnboarding } from "../../lib/onboarding";
import { useDismissals } from "../../lib/dismissals";
import { DismissalStatus, HiddenFooter } from "../../components/NotNow";
import { START_KEY, StartCard } from "../start/StartPage";
import { isClearDay } from "../../lib/verdict";
import LessonReminders from "./LessonReminders";
import WeeklySendLink from "../../components/WeeklySendLink";
import CreateLessonModal from "./CreateLessonModal";
import NeedsYou, { promptKey } from "./NeedsYou";
import SetupChecklist from "./SetupChecklist";
import WeekGlance from "./WeekGlance";
import WeekGrid from "./WeekGrid";
import { longToday } from "../../lib/dates";
import { dayKeyIn } from "../../lib/timezones";

/**
 * The tutor's Today, as on the once-built board: the date and "This week", what
 * needs the tutor (lessons to record, work to check, chapters with nothing set),
 * then the week. Class cards, "what changed" and today's agenda came off it
 * (owner, 22 Dec 2026): a class's readiness, its narrative and the students to
 * watch are on its Results tab, a lesson's actions and attendance on its Plan
 * tab, and a lesson about to start still shows as a reminder here.
 *
 * The rule that shapes every branch below: a section with nothing to report is
 * NOT RENDERED (UX-29) unless saying so is the answer ("No lessons this week.").
 * It never becomes an empty card, or a `0` standing in for a missing
 * measurement (PROD-2, UX-19). A completely clear day ends with a sentence.
 */
export default function TodayDashboard() {
  // Who is still to make a first class is the server's to say (SEC-10): a tutor
  // `in_flow` with no class starts on the three steps (T-094).
  const onboarding = useOnboarding();
  // What the tutor has put aside with "Not now". While it loads, or if it fails,
  // nothing is hidden: the page is what it was before this existed.
  const dismissals = useDismissals();
  const { state } = useLocation();
  const status = <DismissalStatus dismissals={dismissals} />;
  const footer = <HiddenFooter dismissals={dismissals} />;
  const hasClass = onboarding.data?.subjects.some((s) => s.classes.length > 0) ?? false;
  // Not on a failed read: the answer still held may be from before they made the
  // class, and the first step would have them make it twice.
  const starting = onboarding.data?.in_flow === true && !hasClass && !onboarding.isError;
  // "Finish later" is remembered, and also carried by the link that came here: it
  // must hold at once, not only when the server has answered.
  const later = (state as { later?: boolean } | null)?.later === true;
  // Asked again before sending anyone to the first step: the answer already held
  // may be from before they made the class they have just come from.
  // Only while the steps could still be shown: for a tutor who put them aside,
  // a refetch on returning to the tab must not swap the page for a skeleton.
  const deciding =
    starting &&
    !later &&
    (!dismissals.settled || (onboarding.isFetching && !dismissals.isHidden(START_KEY)));
  const start = starting && !later && !deciding && !dismissals.isHidden(START_KEY);

  // Skeleton on the first answer only. A failed read is retried when the Setup
  // card below mounts and reads the same query, which puts it back to "loading":
  // gating on that would unmount the card, fail again, and loop.
  const [onboardingSettled, setOnboardingSettled] = useState(false);
  const onboardingPending = onboarding.isLoading && !onboardingSettled;
  useEffect(() => {
    if (!onboarding.isLoading) setOnboardingSettled(true);
  }, [onboarding.isLoading]);
  // The dashboard's own reads stop once the server says this tutor has no class.
  // They are NOT held back while that answer is loading: this is the most-viewed
  // page, and waiting would put an extra round trip in front of it for every
  // tutor on every visit, to save a new tutor one set of requests once.
  const dashboardEnabled = !starting;

  const today = useQuery({ queryKey: ["today"], queryFn: todayView, enabled: dashboardEnabled });
  // The overview feeds the week strip, the agenda and the cards. Polled so
  // "in 10 min" and a lesson that has just ended are never long out of date.
  const overview = useQuery({
    queryKey: ["today-overview"],
    queryFn: todayOverview,
    refetchInterval: 60_000,
    enabled: dashboardEnabled,
  });
  const attention = useQuery({
    queryKey: ["assignments-attention"],
    queryFn: assignmentsNeedingAttention,
    enabled: dashboardEnabled,
  });
  // Only the lesson modal needs full Group objects; the surface itself renders
  // from the aggregate, so this never gates what the tutor reads.
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups, enabled: dashboardEnabled });
  // The zone the API decided "today" in: the tutor's own override, else the
  // organization's, else UTC (`effective_timezone`). The organization is only
  // asked for when there is no override to win over it.
  const myZone = useMyTimezone();
  const org = useQuery({
    queryKey: ["my-organization"],
    queryFn: myOrganization,
    enabled: !myZone && dashboardEnabled,
  });
  // Data first, then the error: a refetch that fails must not blank a zone
  // already known, and a first load that fails falls back to UTC, as the server
  // does, rather than leaving the page without its date.
  let orgZone: string | null = null;
  if (org.data) orgZone = org.data.timezone || "UTC";
  else if (org.isError) orgZone = "UTC";
  const dayZone = myZone || orgZone;

  const body = renderBody({
    onboarding,
    today,
    overview,
    attention,
    groups: groups.data,
    dayZone,
    dismissals,
    flags: { starting, waiting: deciding || onboardingPending },
  });

  // Rendered here, once, around every state the page can be in: the same DOM
  // nodes survive a change of branch, so the live region is not remounted holding
  // text (which is often not read) and focus placed on it is not lost. The footer
  // is the way back for everything hidden above, in the setup checklist,
  // the plan prompts and the lesson reminders. Not "Needs you", which has no "Not
  // now" at all: hiding it would let a student's work silently never be marked.
  if (start) return <Navigate to="/tutor/start" replace />;
  return (
    <>
      {body}
      {footer}
      {status}
    </>
  );
}

type Flags = {
  /** No class yet: nothing below has anything to show. */
  starting: boolean;
  waiting: boolean;
};

type BodyContext = {
  onboarding: UseQueryResult<OnboardingState>;
  today: UseQueryResult<TodayView>;
  overview: UseQueryResult<TodayOverview>;
  attention: UseQueryResult<AssignmentAttention[]>;
  groups: Group[] | undefined;
  dayZone: string | null;
  dismissals: Dismissals;
  flags: Flags;
};

const SKELETON = <PageSkeleton rows={3} label="Loading overview" />;

/** Which state the page is in, one at a time. The status line and footer are
 *  rendered by the caller around this, so they are the same nodes in every state. */
function renderBody(ctx: Readonly<BodyContext>) {
  const { onboarding, today, dismissals, flags } = ctx;
  // A failed or malformed onboarding read falls through to the dashboard: a read
  // that failed must not trap a tutor on a home they cannot use. The Setup card
  // says on its own that it did not load.
  if (flags.waiting) return SKELETON;
  if (flags.starting) return <StartCard />;

  if (today.isLoading) {
    return SKELETON;
  }
  if (today.isError || !today.data) {
    return (
      <>
        <ErrorState
          title="Overview couldn't be loaded"
          error={today.error}
          onRetry={() => {
            void today.refetch();
            // The onboarding read may be what failed: the home also hangs on it.
            void onboarding.refetch();
          }}
        />
        {/* Fetches its own data: a lesson about to start must not hide behind a
            failed home aggregate. */}
        <LessonReminders dismissals={dismissals} />
      </>
    );
  }
  if (today.data.class_count === 0) return <StartCard />;
  return <DashboardMain ctx={ctx} view={today.data} />;
}

/** Today's plan lessons that are over and nobody has recorded: the week grid
 *  asks how they went, as it does for earlier days. `now` is when the overview
 *  last answered: reading it re-renders the page on every minute's poll, even
 *  one with the same data, so a lesson that ends while Today is open asks. */
function endedToday(agenda: TodayOverview["agenda"], now: number): Set<number> {
  return new Set(
    agenda
      .filter(
        (a) =>
          !a.recorded && a.slot_id != null && a.ends_at != null && Date.parse(a.ends_at) <= now,
      )
      .map((a) => a.slot_id as number),
  );
}

function QuietRetry({ children, onRetry }: Readonly<{ children: string; onRetry: () => void }>) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-ink-500">
      {children}
      <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
        Retry
      </Button>
    </p>
  );
}

function DashboardMain({ ctx, view }: Readonly<{ ctx: BodyContext; view: TodayView }>) {
  const { overview, attention, dayZone, dismissals } = ctx;
  const [createOpen, setCreateOpen] = useState(false);
  // Counts acknowledgements from the setup card; see the status region below.
  const [setupSaves, setSetupSaves] = useState(0);
  const { toast, showToast } = useToast();

  // Count today's lessons from the agenda: it follows the teaching plan (a moved
  // or cancelled lesson), the timetable alone does not, and the line must agree
  // with the list under it (T-083). Unknown until it loads: no clause, never the
  // timetable's count standing in for it.
  const lessonsToday = overview.data?.agenda.length ?? null;
  const attentionItems = attention.data ?? [];
  const remarks = overview.data?.remarks ?? [];
  // The aggregate's review_count and the attention list are different measures
  // from different endpoints — attention also carries extraction failures, which
  // are not submissions awaiting review. So the day is only "clear" when neither
  // has anything, or the surface could print "That's everything" directly above
  // a NEEDS YOU section listing work.
  //
  // And only when both reads actually succeeded: a failed read is not an empty
  // one, so the sign-off must not be printed over a Needs-you list we could not
  // load (PROD-2).
  const loaded = overview.isSuccess && attention.isSuccess;
  const clear =
    loaded && isClearDay(view, lessonsToday) && attentionItems.length === 0 && remarks.length === 0;
  // Classes with lessons not recorded against their plan keep the sign-off from
  // being printed, but do not change which sections open (task 6.6).
  // Nor while a chapter row is still in Needs you: "That's everything" under a
  // list would contradict it.
  const showSignOff =
    clear &&
    (view.behind_classes ?? []).length === 0 &&
    (view.chapter_prompts ?? []).every((p) => dismissals.isHidden(promptKey(p)));

  return (
    <div className="space-y-8">
      {/* Always mounted so the change is announced. A second save alternates a
        trailing space so the same sentence is read again. */}
      <p role="status" className="sr-only">
        {setupSaves > 0 ? `Saved. Setup updated.${setupSaves % 2 ? "" : "\u00a0"}` : ""}
      </p>
      <PageHeader
        eyebrow={dayZone ? longToday(dayZone) : undefined}
        title="This week"
        documentTitle="Today"
        actions={
          <Button variant="secondary" onClick={() => setCreateOpen(true)}>
            <CalendarPlus aria-hidden className="h-4 w-4" />
            Schedule a lesson
          </Button>
        }
      />

      {/* Gated on the rows it renders, not on review_count: the count comes from
        the aggregate and the rows from separate queries, so while those load
        (or resolve empty) a heading over an empty list is the empty panel
        UX-29 forbids. */}
      {attention.isError && (
        <QuietRetry onRetry={() => attention.refetch()}>Couldn't check what needs you.</QuietRetry>
      )}
      {/* Fetches its own data: a lesson starting within 15 minutes, with Review
          and Cancel. Renders nothing the rest of the time. */}
      <LessonReminders dismissals={dismissals} />
      <NeedsYou
        today={dayZone ? dayKeyIn(new Date(), dayZone) : undefined}
        items={attentionItems}
        remarks={remarks}
        behind={view.behind_classes ?? []}
        prompts={view.chapter_prompts ?? []}
        dismissals={dismissals}
      />

      {overview.isError && (
        <QuietRetry onRetry={() => overview.refetch()}>
          Couldn't load this week's lessons.
        </QuietRetry>
      )}
      {/* Nothing at all from a server that does not send the week yet (the two are
          released apart): "no lessons this week" would be a claim (PROD-2). */}
      {overview.data?.week_lessons && dayZone && (
        <WeekGrid
          weekStart={overview.data.week.week_start}
          lessons={overview.data.week_lessons}
          classes={view.classes}
          today={dayKeyIn(new Date(), dayZone)}
          ended={endedToday(overview.data.agenda, overview.dataUpdatedAt)}
        />
      )}

      <SetupChecklist onAcknowledged={() => setSetupSaves((n) => n + 1)} dismissals={dismissals} />

      {overview.data && <WeekGlance week={overview.data.week} />}

      {/* A link into the stored weekly send, not a copy of it (AV-51). */}
      <WeeklySendLink home="/tutor" />

      {showSignOff && <p className="text-sm text-ink-500">That's everything. Enjoy your day.</p>}

      <CreateLessonModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        groups={ctx.groups}
        onCreated={() => {
          showToast("Lesson scheduled.");
        }}
      />
      {toast}
    </div>
  );
}
