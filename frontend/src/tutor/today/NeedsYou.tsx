import { useId, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AssignmentAttention } from "../../api/homework";
import type { BehindClass, ChapterPrompt, RemarkItem } from "../../api/today";
import { buttonClasses } from "../../components/controls";
import NotNow from "../../components/NotNow";
import { attentionHref, workKind } from "../../lib/attention";
import { useReportHidden, type Dismissals } from "../../lib/dismissals";
import { shortDay, shortDayYear } from "../../lib/dates";
import { REASON_LABELS } from "../../lib/labels";
import { dayKeyIn } from "../../lib/timezones";

/** Marking rows shown before "See all": the rest wait on the review page. */
const SHOWN = 6;

type Kind = "lesson" | "check" | "upload";

const DOT: Record<Kind, string> = {
  lesson: "bg-brand-600",
  check: "bg-remark-600",
  upload: "bg-ink-500",
};

/** "on chapter 4 now", or "chapter 4 starts Fri 9 Oct". */
function chapterWhere(p: ChapterPrompt): string {
  const chapter = `chapter ${p.chapter_code}`;
  return p.started ? `on ${chapter} now` : `${chapter} starts ${shortDay(p.starts_on)}`;
}

export const promptKey = (p: ChapterPrompt) => `chapter_prompt:${p.group_id}:${p.chapter_id}`;

/** One thing waiting, as on the once-built board: what it is, where it is from,
 *  when, and the one thing to do. The whole row opens it (a stretched link), so
 *  a "Not now" at its end stays a separate button rather than one inside a link. */
function Row({
  kind,
  to,
  title,
  detail,
  when,
  verb,
  aside,
}: Readonly<{
  kind: Kind;
  to: string;
  title: string;
  detail: string;
  when: string;
  verb: string;
  aside?: ReactNode;
}>) {
  // The link wraps only the title, so the class or student and the reason are
  // tied to it: three students' work on one homework must not read as three
  // identical links.
  const id = useId();
  return (
    <li className="relative grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1.5 border-t border-line px-2 py-3 hover:bg-surface-muted lg:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
      <span aria-hidden className={`h-2 w-2 rounded-full ${DOT[kind]}`} />
      <span className="min-w-0">
        <Link
          to={to}
          aria-describedby={detail ? `${id}-detail ${id}-when` : `${id}-when`}
          className="block text-sm font-medium text-ink-900 after:absolute after:inset-0 after:content-['']"
        >
          {title}
        </Link>
        {detail && (
          <span id={`${id}-detail`} className="mt-0.5 block text-[13px] text-ink-500">
            {detail}
          </span>
        )}
      </span>
      <span
        id={`${id}-when`}
        className="col-start-2 line-clamp-3 min-w-0 text-[13px] break-words text-ink-500 lg:col-start-auto lg:max-w-[16rem]"
      >
        {when}
      </span>
      <span className="col-start-2 flex items-center gap-2 lg:col-start-auto">
        <span aria-hidden className={buttonClasses("secondary", "sm")}>
          {verb}
        </span>
        {aside && <span className="relative z-10">{aside}</span>}
      </span>
    </li>
  );
}

/** The plan counts as "missed" both lessons nobody recorded and cancelled ones it
 *  could not fit back in, whatever their date, so the row cannot ask how a
 *  lesson went (it may never have happened); it says what the plan is short of. */
function lessonRow(b: BehindClass, today: string) {
  const title =
    b.missed === 1
      ? "1 lesson not recorded in the plan"
      : `${b.missed} lessons not recorded in the plan`;
  return (
    <Row
      key={`lesson-${b.group_id}`}
      kind="lesson"
      to={`/tutor/groups/${b.group_id}/plan`}
      title={title}
      detail={b.group_name}
      when={`${b.earliest_missed_date <= today ? "Since" : "From"} ${shortDayYear(b.earliest_missed_date)}`}
      verb="Fill in"
    />
  );
}

/**
 * Everything waiting on the tutor, in one list: lessons nobody has said how
 * they went (the plan is only true once they are recorded), work to check
 * (re-mark requests first, then marking and unreadable homework), and chapters
 * under way or starting this week with no homework set. Every row says why it
 * is here and links straight to the fix. A chapter row can be put aside with
 * "Not now" (owner, 2026-10-06); work to check cannot, or a student's work
 * could silently never be marked. Renders nothing when empty (UX-29).
 */
export default function NeedsYou({
  items,
  remarks,
  reviewCount = 0,
  behind = [],
  prompts = [],
  dismissals,
  today = dayKeyIn(new Date()),
}: Readonly<{
  items: AssignmentAttention[];
  remarks: RemarkItem[];
  /** How many pieces the review page lists, of every kind. The lists above name
      the tutor's own; a colleague's homework or mock, and anything while a list
      has failed to load, is known here by this number alone. */
  reviewCount?: number;
  behind?: BehindClass[];
  prompts?: ChapterPrompt[];
  dismissals?: Dismissals;
  /** The tutor's today, to tell a lesson already gone from a cancelled one ahead. */
  today?: string;
}>) {
  const shownPrompts = prompts.filter((p) => !dismissals?.isHidden(promptKey(p)));
  useReportHidden(
    dismissals,
    "chapter-prompts",
    prompts.filter((p) => dismissals?.isHidden(promptKey(p))).map(promptKey),
  );
  // A submission a student asked to have re-marked is listed once, as the
  // request: the queue row alone would only say "some marks need your decision".
  const remarked = new Set(remarks.map((r) => r.submission_id));
  const rest = items.filter((i) => !i.submission_id || !remarked.has(i.submission_id));
  const listed = remarks.length + rest.filter((i) => i.reason === "needs_review").length;
  const unlisted = Math.max(0, reviewCount - listed);
  const marking = remarks.length + rest.length + unlisted;
  const waiting = behind.length + marking + shownPrompts.length;
  if (waiting === 0) return null;
  const shownRemarks = remarks.slice(0, SHOWN);
  const shownRest = rest.slice(0, SHOWN - shownRemarks.length);
  return (
    <section aria-labelledby="needs-you-heading" className="border-t border-line-strong pt-5">
      <h2 id="needs-you-heading" className="mb-3 flex items-baseline gap-2 text-xl text-ink-900">
        Needs you{" "}
        <span className="font-sans text-[15px] font-medium text-ink-500 tabular-nums">
          {waiting}
        </span>
      </h2>
      <ul>
        {behind.map((b) => lessonRow(b, today))}
        {shownRemarks.map((r) => (
          <Row
            key={`remark-${r.submission_id}`}
            kind="check"
            to={`/tutor/submissions/${r.submission_id}`}
            title={r.assignment_title}
            detail={`${r.student_name} · ${r.group_name}`}
            when={r.reason ? `Asked for a re-mark: “${r.reason}”` : "Asked for a re-mark"}
            verb="Check"
          />
        ))}
        {shownRest.map((item) => (
          // Two students' work on the same homework would otherwise be two
          // identical rows, so the student is always named where there is one.
          <Row
            key={`${item.submission_id ?? "x"}-${item.assignment_id ?? "x"}-${item.past_paper_id ?? "x"}-${item.reason}`}
            kind="check"
            to={attentionHref(item)}
            title={item.assignment_title}
            detail={[item.student_name, workKind(item)?.toLowerCase()].filter(Boolean).join(" · ")}
            when={REASON_LABELS[item.reason] ?? item.reason}
            verb="Check"
          />
        ))}
        {/* With named rows above it, "See all" carries the rest. */}
        {unlisted > 0 && marking === unlisted && (
          <Row
            kind="check"
            to="/tutor/review"
            title={
              unlisted === 1 ? "1 piece of work to check" : `${unlisted} pieces of work to check`
            }
            detail=""
            when="Waiting for you"
            verb="Check"
          />
        )}
        {shownPrompts.map((p) => (
          <Row
            key={`prompt-${p.group_id}-${p.chapter_id}`}
            kind="upload"
            to={`/tutor/groups/${p.group_id}/new-homework?chapter=${p.chapter_id}`}
            title={`Upload the classified for ${p.chapter_title}`}
            detail={[p.group_name, chapterWhere(p), "no homework for it yet"].join(" · ")}
            when={p.started ? "Chapter started" : `Needed by ${shortDayYear(p.starts_on)}`}
            verb="Upload"
            aside={
              dismissals && (
                <NotNow
                  what={`${p.group_name}, Chapter ${p.chapter_code}`}
                  dismissals={dismissals}
                  hideKey={promptKey(p)}
                />
              )
            }
          />
        ))}
      </ul>
      {marking > unlisted && marking > shownRemarks.length + shownRest.length && (
        <Link
          to="/tutor/review"
          className="block border-t border-line px-2 py-3 text-sm font-medium text-brand-600 hover:bg-surface-muted"
        >
          See all {marking} to check
        </Link>
      )}
    </section>
  );
}
