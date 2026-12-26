import type { ReactNode } from "react";
import type { ReadinessSummary } from "../../api/readiness";
import { DirectionMark, Kpi } from "../../components/ui";
import { NOT_CALCULATED } from "../../components/VerdictLine";
import { measuredBySeverity, wordingFor } from "../../lib/studentVerdict";
import { ABSENT } from "../../lib/labels";

type Subject = ReadinessSummary["subjects"][number];

// The text colours StatusBadge gives each status, so the same status reads the
// same colour wherever it is shown.
const ATTENTION_TONE = {
  at_risk: "text-risk-600",
  needs_attention: "text-warn-700",
} as const;

/* The grade, worded as the subject card words it (SubjectReadinessCard): a
   failed run says so rather than printing a stale grade, an updating one marks
   the value shown, and a score without a grade names the missing boundaries.
   Never a made-up grade (PROD-2). */
function PredictedGrade({ subject: s }: Readonly<{ subject: Subject }>) {
  const label = "Predicted grade";
  let why: ReactNode = null;
  if (s.calculation_failed) why = NOT_CALCULATED;
  else if (s.score === null) why = "No grade yet";
  else if (s.predicted_grade === null) why = "No grade boundaries set";
  return (
    <div className="min-w-0">
      {why === null ? (
        <Kpi
          label={label}
          value={s.predicted_grade}
          suffix={s.is_updating ? ABSENT.updating : ""}
        />
      ) : (
        // The same block as a figure, holding the reason there is none.
        <div className="border-t border-line-strong pt-3">
          <p className="text-xs font-medium text-ink-500">{label}</p>
          <p className="mt-1 text-sm text-ink-700">{why}</p>
        </div>
      )}
      {s.direction !== null && (
        <p className="text-xs text-ink-500">
          Readiness <DirectionMark direction={s.direction} />
        </p>
      )}
    </div>
  );
}

/** One subject's facts. Loose `== null`: an older API leaves the homework counts
 *  out altogether, and a missing count is said as missing, never as 0. */
function SubjectFacts({ subject: s, named }: Readonly<{ subject: Subject; named: boolean }>) {
  const pieces = s.marked_piece_count;
  const counted = s.homework_assignment_count != null && s.homework_submitted_count != null;
  return (
    <div data-testid={`summary-subject-${s.subject_name}`}>
      {/* Not a heading: the subject's own card below is the one to land on. */}
      {named && <p className="mb-2 font-serif text-lg text-ink-900">{s.subject_name}</p>}
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
        <Kpi
          label="Average"
          value={s.averaging_score == null ? null : `${Math.round(s.averaging_score)}%`}
          suffix={`from ${pieces} marked ${pieces === 1 ? "piece" : "pieces"}`}
        />
        <Kpi
          label="Handed in"
          value={counted ? s.homework_submitted_count : null}
          suffix={`of ${s.homework_assignment_count} set`}
        />
        <PredictedGrade subject={s} />
      </div>
    </div>
  );
}

/* The facts at the top of Summary, subject by subject (an average across
   Chemistry and Physics means nothing), then one line per status naming where
   attention is needed, most urgent first. */
export default function StudentFacts({ readiness }: Readonly<{ readiness: ReadinessSummary }>) {
  const subjects = readiness.subjects;
  if (subjects.length === 0) return null;
  const attention = measuredBySeverity(subjects);
  const lines = (["at_risk", "needs_attention"] as const)
    .map((status) => {
      const group = attention.filter((s) => s.verdict.status === status);
      return { status, group, label: group[0] && wordingFor("tutor", group[0].verdict).label };
    })
    .filter((l) => l.group.length > 0);
  return (
    <div data-testid="student-summary" className="space-y-5">
      {subjects.map((s) => (
        <SubjectFacts key={s.subject_id} subject={s} named={subjects.length > 1} />
      ))}
      {lines.length > 0 && (
        <div className="space-y-1 text-sm">
          {lines.map((l) => (
            <p key={l.status} data-testid="summary-attention" className={ATTENTION_TONE[l.status]}>
              {l.label}: {l.group.map((s) => s.subject_name).join(", ")}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
