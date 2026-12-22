import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { listLessons } from "../api/groups";
import { getPlan, type PlanOverview } from "../api/teachingPlan";
import { formatCalendarDate } from "../lib/dates";
import { lessonDaysText } from "../lib/schedule";

type Plan = NonNullable<PlanOverview["accepted"]>;

/** "Started 7 Sep · Paper 2 on 4 May, Paper 4 on 11 May": the plan's first
 *  lesson and its exam papers, or the one exam date when it names no papers. */
export function calendarLine(plan: Plan): string {
  const first = plan.slots
    ?.filter((s) => !s.cancelled)
    .map((s) => s.scheduled_date)
    .sort()[0];
  const exams =
    plan.papers.length > 0
      ? plan.papers.map((p) => `${p.name} on ${formatCalendarDate(p.exam_date)}`).join(", ")
      : `Exam on ${formatCalendarDate(plan.exam_date)}`;
  return first ? `Started ${formatCalendarDate(first)} · ${exams}` : exams;
}

function Row({
  label,
  value,
  action,
}: Readonly<{ label: string; value: string; action?: { to: string; text: string } }>) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-0.5 border-t border-line py-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto] sm:items-baseline">
      <dt className="text-[13px] text-ink-500">{label}</dt>
      <dd className="text-sm text-ink-900">{value}</dd>
      {action && (
        <dd>
          <Link to={action.to} className="text-sm font-medium text-brand-600 hover:underline">
            {action.text}
            <span className="sr-only"> {label.toLowerCase()}</span>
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

  let days = "Loading…";
  if (lessons.isError) days = "Couldn't load the lesson days.";
  else if (lessons.data) days = lessonDaysText(lessons.data) ?? "No lesson days set yet";

  let calendar = "Loading…";
  if (plan.isError) calendar = "Couldn't load the plan.";
  else if (plan.data) {
    const accepted = plan.data.accepted;
    calendar = accepted ? calendarLine(accepted) : "No teaching plan yet";
  }

  return (
    <section aria-labelledby="group-details-heading">
      <h2 id="group-details-heading" className="mb-2 text-lg text-ink-900">
        Group details
      </h2>
      <dl className="border-b border-line">
        <Row label="Lessons" value={days} action={{ to: settings, text: "Change" }} />
        <Row
          label="Subject"
          value={`${subject.exam_board} ${subject.name}${subject.code ? ` (${subject.code})` : ""}`}
        />
        <Row label="Academic calendar" value={calendar} action={{ to: settings, text: "Open" }} />
      </dl>
    </section>
  );
}
