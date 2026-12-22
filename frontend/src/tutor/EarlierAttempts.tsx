import { useQuery } from "@tanstack/react-query";
import { studentRedos, type AttemptRedo } from "../api/students";
import { SectionCard } from "../components/ui";
import { ABSENT } from "../lib/labels";
import { formatDate } from "../lib/dates";

/** What an earlier attempt scored, in words. The marks are over the questions
 *  that had a final mark, so a partly marked attempt says how many that was: "2
 *  of 2" on a three-question paper would otherwise read like a full score. When
 *  none had one there is no number to show, and none is invented (`PROD-2`,
 *  `UX-19`). */
function earlierAttemptLine(redo: AttemptRedo): string {
  const { previous_final_marks: got, previous_max_marks: max } = redo;
  if (got === null || max === null) {
    return "Earlier attempt was not fully marked — no longer counts";
  }
  const { previous_questions_marked: marked, previous_question_count: total } = redo;
  if (marked < total) {
    return `Earlier attempt: ${got} of ${max} on the ${marked} of ${total} questions marked — no longer counts`;
  }
  return `Earlier attempt: ${got} of ${max} — no longer counts`;
}

/**
 * The attempts this tutor set aside so the student could hand work in again.
 * Absent when there are none: a student nobody has redone anything for has
 * nothing to explain. A failed load says so rather than vanishing, since a quiet
 * gap here would read as "nothing was ever set aside".
 */
export function EarlierAttempts({ studentId }: Readonly<{ studentId: number }>) {
  const redos = useQuery({
    queryKey: ["student-redos", studentId],
    queryFn: () => studentRedos(studentId),
  });

  if (redos.isError) {
    return (
      <p role="alert" className="text-sm text-risk-600">
        Could not load the attempts you set aside. {ABSENT.loadFailed}
      </p>
    );
  }
  if (!redos.data || redos.data.length === 0) return null;

  return (
    <SectionCard>
      <section aria-labelledby="earlier-attempts">
        <h2 id="earlier-attempts" className="text-lg text-ink-900">
          Attempts set aside
        </h2>
        <p className="mt-1 max-w-prose text-sm text-ink-500">
          Work you let this student hand in again. The earlier marks are kept on record and do not
          count toward readiness.
        </p>
        <ul className="mt-4 divide-y divide-line">
          {redos.data.map((redo) => (
            <li key={redo.id} className="py-3 text-sm">
              <p className="font-medium text-ink-900">{redo.work_title}</p>
              <p className="mt-0.5 text-ink-700">{earlierAttemptLine(redo)}</p>
              <p className="mt-0.5 text-xs text-ink-500">
                {formatDate(redo.created_at)} · allowed by {redo.allowed_by_name}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </SectionCard>
  );
}
