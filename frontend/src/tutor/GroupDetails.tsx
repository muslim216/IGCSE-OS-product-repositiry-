import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listLessons } from "../api/groups";
import { getPlan, type PlanOverview } from "../api/teachingPlan";
import { formatCalendarDate } from "../lib/dates";
import { lessonDaysText } from "../lib/schedule";

type Plan = NonNullable<PlanOverview["accepted"]>;

/** "Paper 2 on 4 May, Paper 4 on 11 May": the plan's exam papers. Not when the
 *  class started: the plan's first lesson may still be ahead, and a re-plan
 *  drops past lessons nobody recorded, so its first date is not that. */
function calendarLine(plan: Plan): string {
  if (plan.papers.length === 0) return `Exam on ${formatCalendarDate(plan.exam_date)}`;
  return plan.papers.map((p) => `${p.name} on ${formatCalendarDate(p.exam_date)}`).join(", ");
}

/** The dates the class is being taught to. New dates are saved to a draft and
 *  reach the plan only when the tutor accepts it, so dates that are waiting are
 *  said beside the ones in use: otherwise a save looks lost. */
function calendarText({ accepted, draft }: PlanOverview): string {
  if (accepted) {
    const inUse = calendarLine(accepted);
    if (!draft || calendarLine(draft) === inUse) return inUse;
    // Saving the dates empties the draft; drafting fills it with lessons.
    const next = draft.slots.length ? "accept the new plan" : "draft and accept a new plan";
    return `${inUse}. You saved changes: they count once you ${next}.`;
  }
  if (!draft) return "No teaching plan yet";
  // Saving the plan's inputs makes a draft with no lessons: only one with
  // lessons is a plan waiting to be accepted.
  return `${calendarLine(draft)}. ${
    draft.slots.length ? "Plan drafted, not accepted yet" : "No teaching plan yet"
  }`;
}

function Row({
  label,
  value,
  action,
}: Readonly<{
  label: string;
  value: string;
  action?: { to: string; text: string; hint?: string };
}>) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 border-t border-line py-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-baseline">
      <dt className="text-[13px] text-ink-500">{label}</dt>
      <dd className="text-sm text-ink-900">{value}</dd>
      {action && (
        <dd>
          <Link to={action.to} className="text-sm font-medium text-brand-600 hover:underline">
            {action.text}
            {action.hint && <span className="sr-only"> {action.hint}</span>}
          </Link>
        </dd>
      )}
    </div>
  );
}

/** The class's own facts, as on the once-built Settings board: when it meets,
 *  what it studies, and its calendar. Days, times and exam dates are changed in
 *  plan settings, where they shape the plan. A fact Avora does not have yet is
 *  said in words, never left blank (PROD-2). */
export default function GroupDetails({
  groupId,
  subject,
}: Readonly<{ groupId: number; subject: { exam_board: string; name: string; code: string } }>) {
  // Both are the Plan tab's own queries, so usually already loaded.
  const lessons = useQuery({ queryKey: ["lessons", groupId], queryFn: () => listLessons(groupId) });
  const plan = useQuery({ queryKey: ["plan", groupId], queryFn: () => getPlan(groupId) });
  const settings = `/tutor/groups/${groupId}/plan?settings=1`;

  // Data first: a background refetch that fails keeps what was already shown.
  let days = "Loading…";
  if (lessons.data) days = lessonDaysText(lessons.data) ?? "No lesson days set yet";
  else if (lessons.isError) days = "Couldn't load the lesson days.";

  let calendar = "Loading…";
  if (plan.data) calendar = calendarText(plan.data);
  else if (plan.isError) calendar = "Couldn't load the plan.";

  return (
    <section aria-labelledby="group-details-heading">
      <h2 id="group-details-heading" className="mb-2 text-xl text-ink-900">
        Group details
      </h2>
      <dl>
        <Row
          label="Lessons"
          value={days}
          action={{ to: settings, text: "Change", hint: "lessons" }}
        />
        <Row
          label="Subject"
          value={[subject.exam_board, subject.name, subject.code && `(${subject.code})`]
            .filter(Boolean)
            .join(" ")}
        />
        <Row
          label="Academic calendar"
          value={calendar}
          action={{ to: settings, text: "Dates and holidays" }}
        />
      </dl>
    </section>
  );
}
