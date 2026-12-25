import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText } from "lucide-react";
import { mistakeSourceLabel } from "./mistakeSourceLabel";
import { RedoAttempt } from "./RedoAttempt";
import {
  fetchFileUrl,
  finalizeSubmission,
  getSubmission,
  markHistory,
  retryMarking,
  reviewQueue,
  reviseMistake,
  saveMarks,
  submissionFilePath,
  type MarkRow,
  type MarkUpdate,
  type MistakeRow,
  type SubmissionDetail,
  type SubmissionFileInfo,
} from "../api/homework";
import { getMistakeCategories, type MistakeCategoryItem } from "../api/mistakeCategories";
import { ApiError } from "../api/client";
import { friendlyError } from "../lib/errors";
import { Reveal, SectionCard } from "../components/ui";
import { Button, Textarea, inputClasses } from "../components/controls";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton, Skeleton } from "../components/page";
import { formatDate } from "../lib/dates";

/** What the tutor changed on one question. A field that is absent was not
 *  touched and follows the server; a mark of null is one the tutor cleared. */
type Edit = Partial<Pick<MarkRow, "final_marks" | "final_feedback">>;
type Edits = Record<number, Edit>;

/** The state of the work the tutor has in front of them. */
type Seen = Pick<SubmissionDetail, "id" | "submitted_at" | "version">;

const NO_EDITS: Edits = {};

/** Marks belong to one hand-in: classmates share question ids, and new pages
 *  are different work under the same submission. */
const handInKey = (work: Pick<Seen, "id" | "submitted_at">) => `${work.id} ${work.submitted_at}`;

/** What a question's boxes hold: the tutor's change, else the saved mark, else
 *  Avora's suggestion. */
function shownMark(mark: MarkRow, edit: Edit = {}) {
  return {
    final_marks:
      edit.final_marks === undefined ? (mark.final_marks ?? mark.ai_marks) : edit.final_marks,
    final_feedback: edit.final_feedback ?? mark.final_feedback ?? mark.ai_feedback,
  };
}

/** Save draft sends the questions the tutor changed, and nothing the tutor has
 *  not decided: new feedback alone leaves the saved mark as it is. */
function changedMarks(marks: MarkRow[], edits: Edits): MarkUpdate[] {
  return marks.flatMap((m) => {
    const edit = edits[m.question_id];
    if (!edit) return [];
    const { final_marks = m.final_marks } = edit;
    return [{ ...shownMark(m, edit), question_id: m.question_id, final_marks }];
  });
}

/** Return is the tutor's decision on everything in front of them, so it also
 *  sends a suggestion no one has saved yet and any mark the student asked them
 *  to look at again. */
function marksToReturn(marks: MarkRow[], edits: Edits): MarkUpdate[] {
  return marks.flatMap((m) => {
    const edit = edits[m.question_id];
    const suggested = m.final_marks === null && m.ai_marks !== null;
    if (!edit && !suggested && !m.remark_requested) return [];
    return [{ question_id: m.question_id, ...shownMark(m, edit) }];
  });
}

/** Whether leaving would lose something. A cleared mark with none saved is
 *  already how the server has it. */
function losesWork(marks: MarkRow[], edits: Edits): boolean {
  return marks.some((m) => {
    const edit = edits[m.question_id];
    if (!edit) return false;
    if (edit.final_feedback !== undefined) return true;
    return edit.final_marks !== null || m.final_marks !== null;
  });
}

const CONFIDENCE_STYLE: Record<string, string> = {
  high: "bg-ok-100 text-ok-700",
  medium: "bg-ok-100 text-ok-700",
  low: "bg-warn-100 text-warn-700",
  unsure: "text-ink-500",
  tutor_only: "text-ink-500",
};

const CONFIDENCE_LABEL: Record<string, string> = {
  high: "Avora is sure",
  medium: "Avora is fairly sure",
  low: "Not sure: check this one",
  unsure: "No mark scheme: your call",
  tutor_only: "No mark scheme: your call",
};

/** The submission's state, as the header badge says it. */
const STATUS_BADGE: Record<string, { label: string; classes: string }> = {
  submitted: { label: "Waiting to be marked", classes: "text-ink-700" },
  marking: { label: "Being marked", classes: "text-ink-700" },
  ai_marked: { label: "Marked, not returned yet", classes: "bg-warn-100 text-warn-700" },
  ai_failed: { label: "Avora couldn't mark this", classes: "bg-risk-100 text-risk-600" },
  needs_review: { label: "Marks to check", classes: "bg-warn-100 text-warn-700" },
  auto_finalized: { label: "Marked automatically", classes: "bg-ok-100 text-ok-700" },
  finalized: { label: "Returned", classes: "bg-ok-100 text-ok-700" },
};

/** What the tutor can do about work Avora couldn't mark. */
function failedMarkingNextStep({
  marks,
  can_retry,
}: Pick<SubmissionDetail, "marks" | "can_retry">): string {
  if (marks.length === 0) {
    return "No questions have been read for it yet, so check the paper first.";
  }
  if (can_retry) {
    return "Mark each question yourself below, or try again.";
  }
  return "Mark each question yourself below.";
}

/** What the marks still need, above the questions. The tutor's own picks count
 *  at once, as in the total. */
function marksLine(
  { marks, status }: Pick<SubmissionDetail, "marks" | "status">,
  edits: Edits,
): string {
  if (marks.length === 0) return "There are no questions to mark yet";
  const waiting = marks.filter((m) => m.needs_review || m.remark_requested).length;
  if (waiting > 0) return `${waiting} of ${marks.length} marks are waiting for you`;
  const unmarked = marks.filter(
    (m) => shownMark(m, edits[m.question_id]).final_marks === null,
  ).length;
  if (unmarked > 0) return `${unmarked} of ${marks.length} questions not marked yet`;
  if (status === "ai_marked" || status === "ai_failed") return "Marked, not returned yet";
  return "Nothing here is waiting for you";
}

/**
 * One uploaded page of the student's work, fetched with the tutor's token.
 *
 * An image renders inline so the tutor marks with the work in view. A PDF
 * cannot: the CSP allows `blob:` for images only (no frame or object source),
 * so it gets a clear button that opens it in a new tab instead of a link that
 * reads like a file name.
 */
function WorkFile({
  path,
  file,
  label,
}: {
  path: string;
  file: SubmissionFileInfo;
  label: string;
}) {
  const isPdf = file.mime === "application/pdf";
  const [attempt, setAttempt] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (isPdf) return;
    let created: string | null = null;
    let cancelled = false;
    fetchFileUrl(path)
      .then((u) => {
        if (cancelled) {
          URL.revokeObjectURL(u);
          return;
        }
        created = u;
        setUrl(u);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [path, isPdf, attempt]);

  async function openPdf() {
    setOpening(true);
    setFailed(false);
    try {
      window.open(await fetchFileUrl(path), "_blank");
    } catch {
      // Tutor material can redirect to the object store since task 1.2, so a
      // network or bucket CORS failure lands here rather than as a status.
      setFailed(true);
    } finally {
      setOpening(false);
    }
  }

  if (isPdf) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4">
        <span className="flex min-w-0 items-center gap-3">
          <FileText aria-hidden className="h-5 w-5 shrink-0 text-brand-600" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-ink-900">{file.name}</span>
            <span className="block text-xs text-ink-500">
              {failed ? "That didn't open. Try again." : `${label} · PDF, opens in a new tab`}
            </span>
          </span>
        </span>
        <Button variant="secondary" size="sm" loading={opening} onClick={openPdf}>
          <ExternalLink aria-hidden className="h-4 w-4" />
          Open PDF
        </Button>
      </div>
    );
  }

  return (
    <figure className="overflow-hidden rounded-xl border border-line bg-surface">
      {url ? (
        <img src={url} alt={`${label} of the student's work`} className="block w-full" />
      ) : failed ? (
        <div role="alert" className="flex flex-col items-center gap-3 px-4 py-10 text-center">
          <p className="text-sm text-ink-500">This page didn't load.</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : (
        <Skeleton className="h-72 w-full" />
      )}
      <figcaption className="flex items-center justify-between gap-3 border-t border-line px-3 py-2 text-xs text-ink-500">
        <span className="truncate">
          {label} · {file.name}
        </span>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex shrink-0 items-center gap-1 font-medium text-brand-600 hover:text-brand-700"
          >
            Full size
            <ExternalLink aria-hidden className="h-3 w-3" />
          </a>
        )}
      </figcaption>
    </figure>
  );
}

export default function SubmissionReviewPage() {
  const { submissionId } = useParams();
  const id = Number(submissionId);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  // Traversal is opt-in via ?queue=review, so arriving from an assignment page
  // or a bookmark still behaves exactly as it did — the queue controls only
  // appear when the tutor actually came from the queue.
  const inQueue = params.get("queue") === "review";

  const submission = useQuery({
    queryKey: ["submission", id],
    queryFn: () => getSubmission(id),
  });

  const queue = useQuery({
    queryKey: ["review-queue"],
    queryFn: reviewQueue,
    enabled: inQueue,
    // The queue is the traversal order for this sitting: refetching mid-review
    // would renumber "1 of 6" under the tutor as items leave it.
    staleTime: Infinity,
  });

  /* The tutor's own words for what went wrong (4.1), for the revision picker.
     Only saved categories: a `source === "none"` reply is a published starting
     point nobody has confirmed, and offering one here would write a category
     the tutor never chose (PROD-8). */
  const subjectId = submission.data?.subject_id;
  const categories = useQuery({
    queryKey: ["mistake-categories", subjectId],
    queryFn: () => getMistakeCategories(subjectId!),
    enabled: subjectId !== undefined,
  });
  /* Three different facts, and an empty list cannot tell them apart: the
     query is still running, it failed, or the tutor genuinely has none saved.
     Rendered as one they all read as "you have not set these up", which is a
     false statement about the tutor's own configuration on two of the three
     (PROD-2 applied to a control rather than a metric) — and it is what makes
     a live category render as "(archived)" for the length of a round trip. */
  const liveCategories: MistakeCategoryItem[] =
    categories.data?.source === "organization" ? categories.data.categories : [];
  const categoryState = categories.isPending
    ? "loading"
    : categories.isError
      ? "error"
      : liveCategories.length > 0
        ? "ready"
        : "none";

  const queueItems = queue.data ?? [];
  const position = queueItems.findIndex((item) => item.submission_id === id);
  const next = position >= 0 ? queueItems[position + 1] : undefined;

  /** `returned` is the student whose marks have just gone back, for the list to
      say when there is no next piece to say it above. */
  const goNext = (returned?: string) => {
    if (next) navigate(`/tutor/submissions/${next.submission_id}?queue=review`);
    else navigate("/tutor/review", { state: { returnedTo: returned } });
  };

  const work = submission.data;
  const finalized = work?.status === "finalized";

  /* The boxes read the server's marks with the tutor's changes laid over them,
     so a refetch fills in what arrived and never touches what was typed. Only
     the changes are held here, by hand-in: new pages start with none, and the
     old ones stay long enough to say they were dropped. */
  const [allEdits, setAllEdits] = useState<Record<string, Edits>>({});
  // Returned work is settled: it shows what the student was sent.
  const edits = (work && !finalized && allEdits[handInKey(work)]) || NO_EDITS;

  /* The work as the tutor last knew it. It moves on with the tutor's own saves
     and when they press "Got it"; anything else that moves the work on is what
     the notice below the marks tells them about. */
  const [seen, setSeen] = useState<Seen | null>(null);
  if (work && seen?.id !== work.id) {
    setSeen(work);
    setAllEdits({});
  }

  // The hand-in the tutor's marks were last saved on, so that new pages can say
  // what became of them.
  const [savedOn, setSavedOn] = useState<string | null>(null);

  const [error, setError] = useState<{ text: string; changed: boolean } | null>(null);
  // Marks chosen here and not stored yet. Leaving would lose them without a word,
  // so the tutor is asked first, as any form would: the browser asks on closing
  // the tab, and a link inside the app asks here.
  const unsaved = work !== undefined && losesWork(work.marks, edits);
  // Who the last marks went back to. Kept while the queue moves on to the next
  // piece, since that is when the tutor would otherwise wonder.
  const [returnedTo, setReturnedTo] = useState<string | null>(null);
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture on the document runs before the router's own click handler, so a
    // "Stay" stops the link before it navigates.
    const onLink = (e: MouseEvent) => {
      // A new tab or a download leaves this page where it is: nothing to ask.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const link = (e.target as Element | null)?.closest?.("a[href]");
      if (!link || link.getAttribute("target") === "_blank" || link.hasAttribute("download"))
        return;
      if (!window.confirm(LEAVE_QUESTION)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", ask);
    document.addEventListener("click", onLink, true);
    return () => {
      window.removeEventListener("beforeunload", ask);
      document.removeEventListener("click", onLink, true);
    };
  }, [unsaved]);
  const skip = () => {
    setReturnedTo(null);
    if (unsaved && !window.confirm(LEAVE_QUESTION)) return;
    goNext();
  };

  /** Stores marks and takes the server's answer as the work now in front of the
      tutor, so what follows is judged against it. */
  const store = async (from: Seen, rows: MarkUpdate[]) => {
    const updated = await saveMarks(from.id, rows, from.version);
    setSavedOn(handInKey(from));
    await showAnswer(updated);
    setSeen((prev) => (prev?.id === updated.id ? { ...prev, version: updated.version } : prev));
    // What was sent is saved now. A cleared mark is kept: with none saved the
    // box would fill with Avora's suggestion again, which the tutor took out.
    setAllEdits((prev) => {
      const cleared = Object.entries(prev[handInKey(from)] ?? {})
        .filter(([, edit]) => edit.final_marks === null)
        .map(([questionId]) => [questionId, { final_marks: null }]);
      return { ...prev, [handInKey(from)]: Object.fromEntries(cleared) };
    });
    return updated;
  };

  const showAnswer = async (updated: SubmissionDetail) => {
    // A refetch already in flight (a window focus) read the work as it was and
    // would land on top of this answer.
    await queryClient.cancelQueries({ queryKey: ["submission", updated.id] });
    queryClient.setQueryData(["submission", updated.id], updated);
  };

  const refused = async (err: unknown, from: Seen) => {
    let changed = false;
    if (err instanceof ApiError && err.status === 409) {
      const key = ["submission", from.id];
      await queryClient.invalidateQueries({ queryKey: key });
      // Work that is only busy for a moment is refused too, and has not changed:
      // the notice would say nothing about it, so the server's words must.
      changed = queryClient.getQueryData<SubmissionDetail>(key)?.version !== from.version;
    }
    if (from.id === id) setError({ text: friendlyError(err), changed });
  };

  const save = useMutation({
    mutationKey: MARKS_ON_THEIR_WAY,
    mutationFn: ({ from, rows }: { from: Seen; rows: MarkUpdate[] }) => store(from, rows),
    onError: (err, { from }) => refused(err, from),
  });

  /* Finalizing always saves first, and that save is what writes the append-only
     MarkOverrideAudit row for any mark the tutor changed (PROD-7, AI-12).
     "Return and next" reuses this same mutation rather than taking a shortcut to
     the finalize endpoint — a faster path that skipped the save would silently
     drop both the tutor's edits and the audit trail of them. With nothing to
     save, there is nothing to audit either. */
  const finalize = useMutation({
    mutationKey: MARKS_ON_THEIR_WAY,
    mutationFn: async ({
      from,
      rows,
    }: {
      from: Seen;
      rows: MarkUpdate[];
      advance: boolean;
      student: string;
    }) => {
      const { version } = rows.length > 0 ? await store(from, rows) : from;
      await showAnswer(await finalizeSubmission(from.id, version));
    },
    onSuccess: (_, { advance, student }) => {
      // The name goes with the request: the queue may have moved to someone
      // else's work by the time the answer lands.
      setReturnedTo(student);
      if (advance) goNext(student);
    },
    onError: (err, { from }) => refused(err, from),
  });
  /** Clears what the last press said. False while one is still on its way: a
      second press can land before the buttons are drawn as off. */
  const startSending = () => {
    if (queryClient.isMutating({ mutationKey: MARKS_ON_THEIR_WAY }) > 0) return false;
    setError(null);
    setReturnedTo(null);
    return true;
  };
  // While a save is on its way the marks hold still: a tap now would miss the
  // save and then be marked as saved, or be returned without it.
  const busy = save.isPending || finalize.isPending;

  /* Sends work the AI couldn't mark back to it. The answer is the submission
     as it now stands (`submitted`, no error), so it replaces the cached copy
     rather than waiting on a refetch. */
  /* Called with the submission it is for: the queue can move the page on while
     the request is out, and its answer must land on that submission's cache,
     not on whichever one the tutor is now looking at. */
  const retry = useMutation({
    mutationFn: (submissionId: number) => retryMarking(submissionId),
    onSuccess: async (updated, submissionId) => {
      // A refetch already in flight (a window focus) read the old `ai_failed`
      // row and would land on top of this answer.
      await queryClient.cancelQueries({ queryKey: ["submission", submissionId] });
      queryClient.setQueryData(["submission", submissionId], updated);
      queryClient.invalidateQueries({ queryKey: ["review-queue"] });
      if (submissionId === id) setError(null);
    },
    onError: (err, submissionId) => {
      if (submissionId === id) setError({ text: friendlyError(err), changed: false });
    },
  });
  const retryStatus = useRef<HTMLOutputElement>(null);
  /* This page stays mounted while the review queue walks from one submission
     to the next, so what one submission's retry said must not follow the
     tutor onto the next. */
  const { reset: resetRetry } = retry;
  useEffect(() => {
    resetRetry();
    setError(null);
  }, [id, resetRetry]);
  // After the confirmation has rendered: the button that was pressed is gone,
  // and focus would otherwise fall back to the page itself.
  const retriedThis =
    retry.data !== undefined &&
    retry.data.id === submission.data?.id &&
    submission.data.status === "submitted";
  useEffect(() => {
    if (retriedThis) retryStatus.current?.focus();
  }, [retriedThis]);

  /* An unmarked question contributes nothing to either side of the total, and
     the count of them is shown beside it. Adding its max to the denominator
     while its blank mark counted 0 in the numerator — which is what `?? 0` did
     — showed the tutor a total the student had not scored, and it fell as they
     worked rather than climbing (PROD-2, UX-19). */
  const totals = useMemo(() => {
    if (!work) return { got: 0, max: 0, unmarked: 0 };
    let got = 0;
    let max = 0;
    let unmarked = 0;
    for (const m of work.marks) {
      const marks = shownMark(m, edits[m.question_id]).final_marks;
      if (marks === null) {
        unmarked += 1;
        continue;
      }
      got += marks;
      max += m.max_marks;
    }
    return { got, max, unmarked };
  }, [work, edits]);

  /* What changed without the tutor. New pages hold Return back until they say
     they have seen them; new marks are already in the boxes. A save of the
     tutor's own is not news, so nothing is said about marks while one lands. */
  const newPages = work && seen?.id === work.id && seen.submitted_at !== work.submitted_at;
  const newMarks =
    work && !newPages && !busy && !finalized && seen?.version && seen.version !== work.version;
  const dropped =
    newPages &&
    (savedOn === handInKey(seen) ||
      Object.entries(allEdits).some(
        ([key, old]) => key !== handInKey(work) && Object.keys(old).length > 0,
      ));
  let notice: string | null = null;
  if (newPages) {
    notice = `${work.student_name} sent new pages.`;
    if (dropped) notice += " The marks you entered were for the old ones.";
  } else if (newMarks)
    notice = "This work changed while you had it open. Check the marks, then return.";

  // A refusal the notice explains is said once, by the notice, and focus goes to
  // it: the button that was pressed may be off now.
  const explained = notice !== null && error?.changed === true;
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (explained) noticeRef.current?.focus();
  }, [explained]);
  const pagesRef = useRef<HTMLHeadingElement>(null);

  if (submission.isLoading) return <PageSkeleton label="Loading the submission" />;
  if (
    submission.isError &&
    submission.error instanceof ApiError &&
    submission.error.status === 404
  ) {
    return (
      <NotFoundState
        title="We couldn't find that submission"
        body="It may have been removed, or the link may be wrong."
        back={{ to: "/tutor/review", label: "Work to check" }}
      />
    );
  }
  if (submission.isError || !submission.data) {
    return (
      <ErrorState
        title="This submission didn't load"
        error={submission.error}
        onRetry={() => submission.refetch()}
      />
    );
  }
  const s = submission.data;
  const toSave = changedMarks(s.marks, edits);
  const status = STATUS_BADGE[s.status];

  /* In a queue the way back returns to the queue, not the assignment: six
     submissions used to cost six round trips back out through their parent
     assignment to find the next one. All three arms outside it, not two: a
     mock carries `mock_id`, never `assignment_id`, and an
     `assignment_id ? … : past-papers` test sent every mock to the past-papers
     library (API-20, one layer up). */
  const back = inQueue
    ? { to: "/tutor/review", label: "Work to check" }
    : s.assignment_id
      ? { to: `/tutor/assignments/${s.assignment_id}`, label: s.assignment_title }
      : s.mock_id
        ? { to: "/tutor/mocks", label: "Mocks" }
        : { to: "/tutor/past-papers", label: "Past papers" };

  return (
    <div>
      <PageHeader
        title={`${s.student_name}'s work`}
        back={back}
        description={s.assignment_title}
        meta={
          <>
            {status && (
              <span className={`py-0.5 text-xs font-medium ${status.classes}`}>{status.label}</span>
            )}
            {inQueue && position >= 0 && (
              <span className="text-ink-500">
                Reviewing {position + 1} of {queueItems.length}
              </span>
            )}
          </>
        }
        actions={
          // Offered only when the server says the attempt is locked. The
          // submission is gone afterwards, so the way out is back to where the
          // tutor came from, not on to the next in the queue.
          s.can_redo && (
            <RedoAttempt
              submissionId={s.id}
              studentName={s.student_name}
              onDone={() => navigate(back.to)}
            />
          )
        }
      />

      {/* Notices sit between the header and the work, and take no space when
          there are none. */}
      <div className="mb-6 space-y-4 empty:hidden">
        {/* A zero here is not a finding — render nothing at all (UX-19). */}
        {s.bare_question_count > 0 && (
          <div className="rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm text-ink-700">
            {s.bare_question_count === 1
              ? "1 question isn't linked to a syllabus topic."
              : `${s.bare_question_count} questions aren't linked to a syllabus topic.`}{" "}
            {/* All three arms, not two. A mock carries `mock_id`, never
                `assignment_id`, so an `assignment_id ? … : past-papers` test sends
                every mock to the past-papers library — the same silent narrowing
                to two arms that `API-20` exists to stop, one layer up. */}
            <Link
              to={
                s.assignment_id
                  ? `/tutor/assignments/${s.assignment_id}`
                  : s.mock_id
                    ? `/tutor/mocks/${s.mock_id}`
                    : "/tutor/past-papers"
              }
              className="font-medium text-brand-600 hover:text-brand-700"
            >
              {/* A mock's questions can't be edited, so "Fix this" would promise
                  an edit that doesn't exist. */}
              {s.mock_id ? "See the mock's questions" : "Fix this"}
            </Link>
          </div>
        )}

        {/* The minutes are measured by the server's clock, not self-declared. A
            mock whose student never opened a clock has none, and then says
            nothing about timing beyond a late flag. */}
        {s.mock_id && (s.measured_minutes != null || s.submitted_late) && (
          <p className="text-sm text-ink-700">
            {s.measured_minutes != null &&
              `Handed in ${s.measured_minutes} ${s.measured_minutes === 1 ? "minute" : "minutes"} after starting`}
            {s.submitted_late && (
              <span className="ml-2 rounded-full bg-warn-100 px-2 py-0.5 text-xs font-medium text-warn-700">
                Late
              </span>
            )}
          </p>
        )}

        {s.ai_error && (
          <div className="rounded-xl border border-line bg-warn-100 px-4 py-3 text-sm text-ink-900">
            <p>
              <span className="font-medium">Avora couldn't mark this work.</span>{" "}
              {failedMarkingNextStep(s)}
            </p>
            {/* The server's call: a colleague may open this work and mark it,
                but only a tutor who teaches the student may send it back. */}
            {s.can_retry && (
              <Button
                variant="secondary"
                size="sm"
                className="mt-2"
                loading={retry.isPending}
                onClick={() => retry.mutate(id)}
              >
                Try marking again
              </Button>
            )}
            {/* The job's own reason, folded away for whoever has to fix it —
                a raw exception string is not a message for a tutor. */}
            <details className="mt-2 text-xs text-ink-500">
              <summary className="cursor-pointer">Technical details</summary>
              <p className="mt-1 break-words font-mono">{s.ai_error}</p>
            </details>
          </div>
        )}
        {error && !busy && !explained && (
          <p role="alert" className="rounded-md bg-risk-100 px-3 py-2 text-sm text-risk-600">
            {error.text}
          </p>
        )}
      </div>

      {/* Hidden while empty. Focus moves here once the confirmation renders
          (the button that was pressed has gone), and that is what reads it out:
          a region that appears from `display: none` is not reliably announced
          on its own. */}
      <output ref={retryStatus} tabIndex={-1} className="block empty:hidden">
        {retriedThis && (
          <span className="block rounded-md bg-ok-100 px-3 py-2 text-sm text-ok-700">
            Trying again. It usually takes a few minutes. Reload this page then to see the marks.
          </span>
        )}
      </output>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Left: the student's work. Sticky on wide screens, so the page being
            marked stays in view while the tutor works down the questions —
            and scrollable on its own, or a multi-page upload taller than the
            window would hide its later pages until the marks ran out. */}
        <section
          aria-labelledby="student-work"
          className="space-y-3 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:self-start lg:overflow-y-auto lg:pr-1"
        >
          <h2 id="student-work" ref={pagesRef} tabIndex={-1} className="text-lg text-ink-900">
            The student's work
          </h2>
          {s.typed_answer && (
            <SectionCard>
              {s.typed_answer.flag_reason && (
                // AV-93's scan fired. Every mark here is waiting on the tutor
                // regardless of how confident the AI was, so say why — a queue
                // with no explanation trains people to clear it.
                <p className="mb-3 rounded-md border border-warn-700 bg-warn-100 p-2 text-sm text-ink-900">
                  <span className="font-medium">
                    This typed answer contains text addressed to the marker.
                  </span>{" "}
                  Nothing here was marked automatically. Matched: {s.typed_answer.flag_reason}
                </p>
              )}
              <h3 className="text-sm font-medium text-ink-700">What the student typed</h3>
              <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap font-sans text-sm text-ink-900">
                {s.typed_answer.text}
              </pre>
            </SectionCard>
          )}
          {s.files.map((f, i) => (
            <WorkFile
              key={f.id}
              path={submissionFilePath(s.id, f.id)}
              file={f}
              label={s.files.length > 1 ? `Page ${i + 1} of ${s.files.length}` : "Upload"}
            />
          ))}
          {s.files.length === 0 && !s.typed_answer && (
            <p className="rounded-xl border border-line bg-surface px-4 py-6 text-center text-sm text-ink-500">
              No pages were uploaded with this submission.
            </p>
          )}
        </section>

        {/* Right: AI reading + tutor's editable marks, question by question */}
        <section aria-labelledby="marks-heading" className="space-y-3">
          <h2 id="marks-heading" className="text-lg text-ink-900">
            Marks
          </h2>
          <p className="text-sm text-ink-500">{marksLine(s, edits)}</p>
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <legend className="sr-only">Marks for each question</legend>
            {s.marks.map((m) => (
              <QuestionCard
                key={m.question_id}
                submissionId={id}
                mark={m}
                shown={shownMark(m, edits[m.question_id])}
                readOnly={finalized}
                categories={liveCategories}
                categoryState={categoryState}
                mistakesAnalysed={s.mistakes_analysed}
                onChange={(patch) => {
                  setReturnedTo(null);
                  setAllEdits((prev) => {
                    const mine = prev[handInKey(s)];
                    const edit = { ...mine?.[m.question_id], ...patch };
                    return { ...prev, [handInKey(s)]: { ...mine, [m.question_id]: edit } };
                  });
                }}
              />
            ))}
          </fieldset>
        </section>
      </div>

      {/* Always in reach, with the total beside it: the marks run longer than the
          screen, and what finishes the work belongs where the work ends. On a
          phone it sits above the menu bar. */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-canvas px-4 py-3 max-md:bottom-[calc(3.5rem+env(safe-area-inset-bottom))] md:-mx-10 md:px-10 print:hidden">
        {/* Here and not at the top: it is about Return, and on a long piece of
            work the top is off the screen. */}
        {notice && (
          <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-md bg-warn-100 px-3 py-2">
            <p ref={noticeRef} tabIndex={-1} role="alert" className="text-sm text-ink-900">
              {notice}
            </p>
            {newPages && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSeen(s);
                  setAllEdits({ [handInKey(s)]: edits });
                  setError(null);
                  setReturnedTo(null);
                  // This button goes, and the new pages are what to read next.
                  pagesRef.current?.focus();
                }}
              >
                Got it
              </Button>
            )}
          </div>
        )}
        <p className="text-sm text-ink-700">
          Total{" "}
          <span className="text-base font-semibold tabular-nums text-ink-900">
            {totals.got}/{totals.max}
          </span>
          {totals.unmarked > 0 && (
            <span className="ml-1.5 text-ink-500">({totals.unmarked} not marked yet)</span>
          )}
        </p>
        <p aria-live="polite" className="text-sm text-ok-700 empty:sr-only">
          {returnedTo && !notice && `Marks returned to ${returnedTo}. They can see them now.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {finalized ? (
            inQueue && (
              <Button
                variant="secondary"
                onClick={() => {
                  setReturnedTo(null);
                  goNext();
                }}
              >
                {next ? "Next" : "Back to the list"}
              </Button>
            )
          ) : (
            <>
              {inQueue && (
                // Skip leaves the marks exactly as they are: it is "not now",
                // never a decision, so it must not write anything.
                <Button variant="ghost" disabled={busy} onClick={skip}>
                  Skip
                </Button>
              )}
              <Button
                variant="secondary"
                loading={save.isPending}
                disabled={busy || toSave.length === 0}
                onClick={() => {
                  if (startSending()) save.mutate({ from: s, rows: toSave });
                }}
              >
                Save draft
              </Button>
              <Button
                loading={finalize.isPending}
                disabled={busy || newPages || s.marks.length === 0}
                onClick={() => {
                  if (!startSending()) return;
                  finalize.mutate({
                    from: s,
                    rows: marksToReturn(s.marks, edits),
                    advance: inQueue,
                    student: s.student_name,
                  });
                }}
              >
                {inQueue ? (next ? "Return and next" : "Return and finish") : "Return marks"}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Saving and returning, as one thing: only one of them may be out at a time. */
const MARKS_ON_THEIR_WAY = ["marks"];

const LEAVE_QUESTION = "Leave without saving the marks you changed?";

/** A typed mark held to what the question can give: a whole number from 0 to its
 *  worth, or none while the box is empty. */
function typedMark(raw: string, max: number): number | null {
  if (raw.trim() === "") return null;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(0, n));
}

/** The most a question can be worth and still be marked by tapping. Past it the
 *  buttons would wrap into a grid that is slower to read than typing a number. */
const MARKS_AS_BUTTONS = 10;

/** The mark itself. One tap for a question worth up to ten, with the AI's own
 *  mark pointed out, and a number box for anything longer. */
function MarkPicker({
  mark,
  value,
  disabled,
  onPick,
}: Readonly<{
  mark: MarkRow;
  value: number | null;
  disabled: boolean;
  onPick: (marks: number | null) => void;
}>) {
  const id = useId();
  if (mark.max_marks > MARKS_AS_BUTTONS)
    return (
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label htmlFor={id} className="text-sm font-medium text-ink-900">
          Marks
        </label>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={0}
          max={mark.max_marks}
          disabled={disabled}
          className={`${inputClasses.replace("w-full", "")} w-20 tabular-nums`}
          value={value ?? ""}
          onChange={(e) => onPick(typedMark(e.target.value, mark.max_marks))}
        />
        <span className="text-sm text-ink-500">/ {mark.max_marks}</span>
        {mark.ai_marks !== null && value !== mark.ai_marks && !disabled && (
          <Button variant="secondary" size="sm" onClick={() => onPick(mark.ai_marks)}>
            Use Avora's mark ({mark.ai_marks}/{mark.max_marks})
          </Button>
        )}
      </div>
    );
  return (
    <fieldset className="mt-3" disabled={disabled}>
      <legend className="text-sm font-medium text-ink-900">
        <span className="sr-only">Question {mark.number}: </span>
        Marks out of {mark.max_marks}
        {mark.ai_marks !== null && (
          <span className="font-normal text-ink-500"> · Avora gave {mark.ai_marks}</span>
        )}
      </legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {Array.from({ length: mark.max_marks + 1 }, (_, n) => {
          const on = value === n;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={on}
              aria-label={`Question ${mark.number}: ${n} of ${mark.max_marks}`}
              onClick={() => onPick(n)}
              className={`min-h-11 min-w-11 rounded-lg border text-base font-semibold tabular-nums transition ${
                on
                  ? "border-brand-600 bg-brand-600 text-white"
                  : n === mark.ai_marks
                    ? "border-brand-600 text-brand-700"
                    : "border-line-control text-ink-900 enabled:hover:border-brand-600"
              } disabled:opacity-60`}
            >
              {n}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/* One tagged mistake, with the two things a tutor may change about it
   (`AV-38`). Its own component, and its own mutation, because a question can
   carry several tags and a revision to one must not disable the others. */
function MistakeTag({
  submissionId,
  mistake,
  categories,
  categoryState,
}: {
  submissionId: number;
  mistake: MistakeRow;
  categories: MistakeCategoryItem[];
  categoryState: "loading" | "error" | "ready" | "none";
}) {
  const queryClient = useQueryClient();
  /* Revising a tag is not part of saving marks: it works on a finalized
     submission, it writes its own audit row, and nothing waits on it (AV-38).
     So it is its own mutation, fired on change rather than collected into the
     page's draft — there is no "finalize mistakes" step for it to wait for. */
  const revise = useMutation({
    mutationFn: (revision: { category_id: number; severity: number }) =>
      reviseMistake(submissionId, mistake.id, revision),
    /* Only this tag is taken from the response, merged into whatever is
       cached now. The response is the whole submission, and writing all of it
       would make two tags edited before either request returned overwrite each
       other: the later response carries the *other* tag as it was before its
       edit, so a saved decision would silently revert and the next change to
       it would send the reverted value.

       Merged rather than invalidated for the same reason the write is not
       just dropped: a refetch that fails after a successful PATCH leaves the
       controls re-enabled over the old tag, and the next change re-sends the
       stale counterpart. */
    onSuccess: (data) => {
      const revised = data.marks.flatMap((m) => m.mistakes ?? []).find((x) => x.id === mistake.id);
      if (!revised) return;
      queryClient.setQueryData(
        ["submission", submissionId],
        (prev: SubmissionDetail | undefined) =>
          prev && {
            ...prev,
            marks: prev.marks.map((m) => ({
              ...m,
              mistakes: (m.mistakes ?? []).map((x) => (x.id === revised.id ? revised : x)),
            })),
          },
      );
    },
    // A rejected category is usually one archived in another tab since this
    // list was cached, which is permanent, not the transient failure the
    // message suggests — so drop the stale list rather than inviting a retry
    // that cannot succeed.
    onError: () => queryClient.invalidateQueries({ queryKey: ["mistake-categories"] }),
  });

  // The category picker needs the list; severity does not — it re-sends the
  // category the mistake already has, which the API accepts even when that
  // category has since been archived. So the two controls are disabled
  // independently, and the message below says which one is unavailable rather
  // than claiming nothing can be changed while severity plainly still can.
  const canPickCategory = categoryState === "ready";

  return (
    <div className="mt-3 rounded border border-line bg-surface-muted p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink-700">Mistake</span>
        {/* `avora-control`, not `border-line-control`: the unlayered `.border`
            rule in index.css beats that layered utility and drew these at the
            hairline, under the 3:1 a control's edge needs. */}
        <select
          className="avora-control rounded border bg-surface px-2 py-1 text-sm disabled:opacity-50"
          aria-label="Type of mistake"
          value={mistake.category_id}
          disabled={revise.isPending || !canPickCategory}
          onChange={(e) =>
            revise.mutate({ category_id: Number(e.target.value), severity: mistake.severity })
          }
        >
          {/* A category the tutor has since archived stays on the mistake it
              was tagged with and keeps counting — archiving is not deletion —
              but it is not in `categories`. Without an option for it the
              select falls back to its first one and shows a category nobody
              chose. (It could not *write* that category: both handlers read
              `mistake`, never the DOM. The damage is that the tutor is told
              the wrong thing.)

              Only once the list has actually loaded, though: while it is still
              empty every live category fails this test too, and the tutor
              would be told a category they are still using had been
              archived. */}
          {!canPickCategory ? (
            <option value={mistake.category_id}>{mistake.category_name}</option>
          ) : (
            !categories.some((c) => c.id === mistake.category_id) && (
              <option value={mistake.category_id}>{mistake.category_name} (archived)</option>
            )
          )}
          {categories.map((c) => (
            <option key={c.id} value={c.id!}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          className="avora-control rounded border bg-surface px-2 py-1 text-sm disabled:opacity-50"
          aria-label="Severity"
          value={mistake.severity}
          disabled={revise.isPending}
          onChange={(e) =>
            revise.mutate({ category_id: mistake.category_id, severity: Number(e.target.value) })
          }
        >
          <option value={1}>Minor</option>
          <option value={2}>Moderate</option>
          <option value={3}>Major</option>
        </select>
        <span className="text-xs text-ink-500">{mistakeSourceLabel(mistake.source)}</span>
      </div>
      {mistake.note && (
        // SEC-20's flag-rather-than-obey half: the job saw something on the
        // page or in a category that read like an instruction. Nothing
        // downstream reads this, so if the tutor is not shown it, nobody ever
        // sees it.
        <p className="mt-2 rounded border border-warn-700 bg-warn-100 p-2 text-sm text-ink-900">
          <span className="font-medium">Check this one.</span> {mistake.note}
        </p>
      )}
      {categoryState === "none" && (
        <p className="mt-2 text-xs text-ink-500">
          Set up your types of mistake for this subject to change this.
        </p>
      )}
      {categoryState === "error" && (
        // Not the same as having none: saying so would be a false claim about
        // the tutor's own setup, and would send them to fix something that is
        // not broken.
        <p className="mt-2 text-xs text-ink-500">
          Your types of mistake didn't load, so this can't be changed right now.
        </p>
      )}
      {revise.isError && (
        <p role="alert" className="mt-2 text-sm text-risk-600">
          That change did not save. Try again.
        </p>
      )}
    </div>
  );
}

function QuestionCard({
  submissionId,
  mark,
  shown,
  readOnly,
  categories,
  categoryState,
  mistakesAnalysed,
  onChange,
}: {
  submissionId: number;
  mark: MarkRow;
  shown: ReturnType<typeof shownMark>;
  readOnly: boolean;
  categories: MistakeCategoryItem[];
  categoryState: "loading" | "error" | "ready" | "none";
  mistakesAnalysed: boolean;
  onChange: (patch: Edit) => void;
}) {
  const confidence = mark.ai_confidence ?? "unsure";
  const [showHistory, setShowHistory] = useState(false);
  const history = useQuery({
    queryKey: ["mark-history", submissionId, mark.question_id],
    queryFn: () => markHistory(submissionId, mark.question_id),
    enabled: showHistory,
  });

  return (
    <div
      className={`rounded-xl border bg-surface p-4 shadow-[0_1px_2px_rgba(24,24,27,0.05)] ${
        mark.remark_requested
          ? "border-brand-600"
          : mark.needs_review
            ? "border-warn-700"
            : "border-line"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 font-medium text-ink-900">
          Q{mark.number}{" "}
          <span className="font-normal text-ink-500">
            — {mark.text_summary} ({mark.max_marks} {mark.max_marks === 1 ? "mark" : "marks"})
          </span>
        </span>
        <div className="flex shrink-0 gap-4">
          {/* An AI mark still waiting for the tutor's sign-off has not counted
              yet, even though it is pre-filled (marking_auto_finalize off). */}
          {mark.auto_finalized && !mark.needs_review && (
            <span className="rounded-full bg-ok-100 px-2 py-0.5 text-xs text-ok-700">Counted</span>
          )}
          {/* How sure Avora was is a prompt to look. Once the marks are back
              with the student, "check this one" asks for something already done. */}
          {!readOnly && (
            <span className={`py-0.5 text-xs ${CONFIDENCE_STYLE[confidence]}`}>
              {CONFIDENCE_LABEL[confidence]}
            </span>
          )}
        </div>
      </div>

      {mark.remark_requested && (
        <div className="mt-2 rounded border border-brand-500 bg-brand-50 p-2 text-sm text-ink-900">
          <span className="font-medium">The student asked you to look again.</span>
          {mark.remark_reason && <span> “{mark.remark_reason}”</span>}
        </div>
      )}

      {mark.scheme_conflict && (
        // The tutor's rule beat the official mark scheme here (AV-76, as the
        // owner revised it). The mark stands and counts — this is not a review
        // prompt — but a tutor who never sees this has no way to learn that a
        // rule they wrote is quietly marking their students differently from
        // the exam they will actually sit. Shown, never blocking.
        <div className="mt-2 rounded border border-warn-700 bg-warn-100 p-2 text-sm text-ink-900">
          <span className="font-medium">Marked by your rule, not the mark scheme.</span>{" "}
          {mark.scheme_conflict}
        </div>
      )}

      {mark.ai_transcription && (
        <div className="mt-2 rounded bg-surface-muted p-2 text-sm text-ink-700">
          <span className="font-medium text-ink-500">Avora read:</span> {mark.ai_transcription}
        </div>
      )}

      <MarkPicker
        mark={mark}
        value={shown.final_marks}
        disabled={readOnly}
        onPick={(final_marks) => onChange({ final_marks })}
      />

      <label className="mt-3 block">
        <span className="mb-1 block text-sm text-ink-500">
          Feedback the student reads <span className="sr-only">on question {mark.number}</span>
        </span>
        <Textarea
          disabled={readOnly}
          rows={2}
          value={shown.final_feedback ?? ""}
          onChange={(e) => onChange({ final_feedback: e.target.value })}
        />
      </label>

      {/* What went wrong, and the tutor's chance to disagree with it (AV-38).
          One block per tag, rendered only where there is one: a question that
          lost no marks has nothing to categorise, and an empty picker on every
          card would read as a demand to fill it in — which is exactly the
          prompt AV-38 says the tutor is never given. */}
      {(mark.mistakes ?? []).map((mistake) => (
        <MistakeTag
          key={mistake.id}
          submissionId={submissionId}
          mistake={mistake}
          categories={categories}
          categoryState={categoryState}
        />
      ))}

      {/* Absent is shown as absent (PROD-2): with no tag and nothing having
          looked, the honest statement is that nobody has looked — not silence,
          which reads as a clean question. */}
      {(mark.mistakes ?? []).length === 0 && !mistakesAnalysed && shown.final_marks !== null && (
        <p className="mt-3 text-xs text-ink-500">Not examined for mistakes yet.</p>
      )}

      <button
        type="button"
        aria-expanded={showHistory}
        onClick={() => setShowHistory((v) => !v)}
        className="mt-2 rounded text-xs font-medium text-ink-500 hover:text-ink-900"
      >
        {showHistory ? "Hide" : "Show"} mark history
      </button>
      <Reveal open={showHistory}>
        <ul className="space-y-1 pt-1 text-xs text-ink-700">
          {history.data?.map((h, i) => (
            <li key={i}>
              {h.old_marks} → {h.new_marks} by {h.changed_by_name} on {formatDate(h.created_at)}
              {h.reason === "remark_request" && " (remark request)"}
            </li>
          ))}
          {history.data?.length === 0 && (
            <li className="text-ink-500">This mark has never been changed.</li>
          )}
        </ul>
      </Reveal>
    </div>
  );
}
