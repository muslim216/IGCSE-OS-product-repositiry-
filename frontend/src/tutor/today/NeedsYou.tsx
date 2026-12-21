import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import type { AssignmentAttention } from "../../api/homework";
import type { RemarkItem } from "../../api/today";
import { attentionHref } from "../../lib/attention";
import { REASON_LABELS } from "../../lib/labels";

const SHOWN = 6;

/** One thing waiting. The whole row opens it, as in any inbox. */
function Row({
  to,
  title,
  detail,
  why,
}: Readonly<{ to: string; title: string; detail: string; why: string }>) {
  return (
    <li className="border-t border-line">
      <Link
        to={to}
        className="flex items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-surface-muted"
      >
        <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-4">
          <span className="block min-w-0">
            <span className="font-medium text-ink-900">{title}</span>
            {detail && <span className="text-ink-500"> · {detail}</span>}
          </span>
          <span className="block text-warn-700 sm:text-right">{why}</span>
        </span>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-500" />
      </Link>
    </li>
  );
}

/**
 * Work waiting on the tutor: re-mark requests, marking, and unreadable
 * homework. Every row says why it is here and links straight to it. A
 * submission a student asked to have re-marked is listed once, as the request
 * (the queue row alone would only say "some marks need your decision").
 * Renders nothing when empty (UX-29).
 */
export default function NeedsYou({
  items,
  remarks,
}: {
  items: AssignmentAttention[];
  remarks: RemarkItem[];
}) {
  const remarked = new Set(remarks.map((r) => r.submission_id));
  const rest = items.filter((i) => !i.submission_id || !remarked.has(i.submission_id));
  const waiting = remarks.length + rest.length;
  if (waiting === 0) return null;
  const shownRemarks = remarks.slice(0, SHOWN);
  const shownRest = rest.slice(0, SHOWN - shownRemarks.length);
  return (
    <section
      aria-labelledby="needs-you-heading"
      className="overflow-hidden rounded-xl border border-line bg-surface"
    >
      <h2
        id="needs-you-heading"
        className="flex items-center gap-2 px-4 py-3 text-sm font-semibold text-ink-900"
      >
        Needs you{" "}
        <span className="rounded-full bg-brand-50 px-2 text-xs font-semibold leading-5 text-brand-700">
          {waiting}
        </span>
      </h2>
      <ul>
        {shownRemarks.map((r) => (
          <Row
            key={`remark-${r.submission_id}`}
            to={`/tutor/submissions/${r.submission_id}`}
            title={r.assignment_title}
            detail={`${r.student_name} · ${r.group_name}`}
            why={r.reason ? `Asked for a re-mark: “${r.reason}”` : "Asked for a re-mark"}
          />
        ))}
        {shownRest.map((item) => (
          // Two students' work on the same homework would otherwise be two
          // identical rows, so the student is always named where there is one.
          <Row
            key={`${item.submission_id ?? "x"}-${item.assignment_id ?? "x"}-${item.past_paper_id ?? "x"}-${item.reason}`}
            to={attentionHref(item)}
            title={item.assignment_title}
            detail={[item.student_name, item.past_paper_id && "past paper"]
              .filter(Boolean)
              .join(" · ")}
            why={REASON_LABELS[item.reason] ?? item.reason}
          />
        ))}
      </ul>
      {waiting > shownRemarks.length + shownRest.length && (
        <Link
          to="/tutor/review"
          className="block border-t border-line px-4 py-3 text-sm font-medium text-brand-600 hover:bg-surface-muted"
        >
          See all {waiting}
        </Link>
      )}
    </section>
  );
}
