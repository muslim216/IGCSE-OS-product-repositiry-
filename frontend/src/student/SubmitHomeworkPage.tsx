import { useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock } from "lucide-react";
import {
  MAX_TYPED_ANSWER,
  myAssignments,
  mySubmission,
  requestRemark,
  submitWork,
  type StudentMarkRow,
} from "../api/homework";
import { SentWork } from "./SentWork";
import { ApiError } from "../api/client";
import { useMyTimezone } from "../auth/AuthContext";
import { Button, Field, FileInput, Textarea, UploadStatus } from "../components/controls";
import { useFocusSubmitOnFailure, useUpload } from "../lib/photoUpload";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton } from "../components/page";
import { SectionCard } from "../components/ui";
import { formatDateTime } from "../lib/dates";
import { friendlyError } from "../lib/errors";
import { useMarkingRefetchInterval } from "../lib/markingPoll";
import { sendProblem, useUnsentWork } from "../lib/unsentWork";

const BACK = { to: "/student/homework", label: "Homework" };

export default function SubmitHomeworkPage() {
  const { assignmentId } = useParams();
  // A notification can lead straight from one piece of homework to another, and
  // what was typed for the first must not follow.
  return <SubmitHomework key={assignmentId} id={Number(assignmentId)} />;
}

function SubmitHomework({ id }: Readonly<{ id: number }>) {
  const queryClient = useQueryClient();
  const myZone = useMyTimezone();

  const markingRefetch = useMarkingRefetchInterval(id);
  const view = useQuery({
    queryKey: ["my-submission", id],
    queryFn: () => mySubmission(id),
    refetchInterval: markingRefetch,
  });
  // The submission view carries no title, so "Your marked homework" could not
  // say *which* homework. The student's assignment list — the same cached query
  // the Homework and Home pages read — does, so the title comes from there.
  const assignments = useQuery({ queryKey: ["my-assignments"], queryFn: myAssignments });
  const assignment = assignments.data?.find((a) => a.id === id);
  const title = assignment?.title ?? "Homework";

  const { work, change, clear, unsent, pickerKey, sendAs, sending, failure } = useUnsentWork(
    "homework",
    id,
    () => ({
      files: [] as File[],
      typed: "",
    }),
  );

  const up = useUpload();
  const submit = useMutation({
    ...sendAs,
    mutationFn: (sent: typeof work) =>
      up.run(sent.files, (prepared, o) => submitWork(id, prepared, sent.typed, o)),
    onSuccess: () => {
      clear();
      queryClient.invalidateQueries({ queryKey: ["my-submission", id] });
      queryClient.invalidateQueries({ queryKey: ["my-assignments"] });
    },
    // It may have arrived even so, when only the answer was lost. Not returned: a
    // send counts as failed only once this settles, and a bad connection may
    // never answer it, which would leave the page sending with nothing said.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["my-submission", id] });
    },
  });
  const error = sendProblem(failure, "Your work couldn't be sent. Try again.");
  useFocusSubmitOnFailure(up, submit.isPending);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Either channel, or both (AV-73) — the server enforces the same rule.
    if (unsent) submit.mutate(work);
  }

  if (view.isLoading) return <PageSkeleton rows={3} label="Loading your homework" />;
  if (view.isError && view.error instanceof ApiError && view.error.status === 404) {
    return (
      <NotFoundState
        title="We couldn't find that homework"
        body="It may have been removed by your tutor, or the link may be wrong."
        back={{ to: BACK.to, label: "Back to homework" }}
      />
    );
  }
  // Only when there is nothing to show: asking again after a failed send can fail
  // too, and must not take the student's work and the reason off the screen.
  if (!view.data) {
    return (
      <div className="max-w-2xl">
        <PageHeader title={title} back={BACK} />
        <ErrorState
          title="Couldn't load this homework."
          error={view.error}
          onRetry={() => void view.refetch()}
        />
      </div>
    );
  }
  const v = view.data;
  const subject = assignment?.subject_name;
  const sentAt = v.submitted_at && formatDateTime(v.submitted_at, myZone);

  // Keyed, and a direct child of the page in both layouts below, so it stays open
  // when the marks arrive while the student is looking at their pages.
  const sentWork = v.submission_id !== null && (
    <SentWork key="sent-work" assignmentId={id} sentAt={v.submitted_at} />
  );

  if (v.status === "marked") {
    return (
      <div className="max-w-2xl space-y-6">
        <PageHeader
          title={title}
          back={BACK}
          eyebrow={subject ? `${subject} · Marked` : "Marked"}
        />

        <SectionCard className="flex items-center gap-4">
          <CheckCircle2 aria-hidden className="h-6 w-6 shrink-0 text-ok-700" />
          {/* An absent total is words, never a dash or a zero (PROD-2). */}
          {v.total === null ? (
            <p className="text-ink-700">Your total isn&apos;t ready yet.</p>
          ) : (
            <p className="text-ink-700">
              You scored{" "}
              <span className="font-display text-2xl tabular-nums text-ink-900">{v.total}</span> out
              of <span className="tabular-nums">{v.total_max}</span> marks
            </p>
          )}
        </SectionCard>

        {sentWork}

        <section className="space-y-3">
          <h2 className="avora-label">Question by question</h2>
          {v.marks.map((m) => (
            <MarkedQuestion
              key={m.question_id}
              submissionId={v.submission_id}
              mark={m}
              assignmentId={id}
            />
          ))}
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader
        title={title}
        back={BACK}
        eyebrow={subject}
        description={
          v.status === "being_marked"
            ? undefined
            : "Upload clear photos or a scan of every page, in order, or type your answers. You can do both."
        }
      />

      {v.status === "being_marked" && (
        <div
          aria-live="polite"
          className="flex gap-3 rounded-xl border border-line bg-warn-100 p-4 text-sm text-warn-700"
        >
          <Clock aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            {sentAt && `Sent ${sentAt}. `}Your work is in and is being marked. Your marks and
            feedback will show here when they&apos;re ready. You can leave this page and come back
            later.
          </p>
        </div>
      )}
      {v.status === "submitted" && (
        <output className="flex gap-3 rounded-xl border border-line bg-ok-100 p-4 text-sm text-ok-700">
          <CheckCircle2 aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Submitted{sentAt && ` ${sentAt}`}. You can send it again before it&apos;s marked. That
            replaces everything you sent, so add every page.
          </span>
        </output>
      )}

      {sentWork}

      {v.status !== "being_marked" && (
        <SectionCard>
          <form onSubmit={onSubmit} className="space-y-5">
            <Field label="Photos or a scan of your answers">
              <FileInput
                key={pickerKey}
                multiple
                accept="application/pdf,image/*,.heic,.heif"
                initial={work.files}
                onFiles={(files) => change({ files })}
                disabled={sending}
                prompt="Choose photos or a PDF"
                hint="JPG, PNG, HEIC or PDF. Add every page, in order."
              />
            </Field>
            <Field
              label="Or type your answers"
              hint="You'll see your marks and feedback once they're ready."
            >
              {/* AV-92: marks and feedback appear only after the tutor signs
                    off, and there is deliberately no in-progress feedback here.
                    Saying so is better than a student wondering whether typing
                    more will show them something. */}
              <Textarea
                rows={10}
                maxLength={MAX_TYPED_ANSWER}
                value={work.typed}
                onChange={(e) => change({ typed: e.target.value })}
                disabled={sending}
                placeholder={"1. ...\n2. ..."}
              />
            </Field>
            <UploadStatus up={up} error={error} />
            {/* Channel-neutral: typed-only work uploads nothing (cubic). */}
            <Button ref={up.submitRef} type="submit" loading={sending} disabled={!unsent}>
              Submit work
            </Button>
          </form>
        </SectionCard>
      )}
    </div>
  );
}

function MarkedQuestion({
  submissionId,
  assignmentId,
  mark,
}: {
  submissionId: number | null;
  assignmentId: number;
  mark: StudentMarkRow;
}) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const ask = useMutation({
    mutationFn: () => requestRemark(submissionId!, mark.question_id!, reason),
    onSuccess: () => {
      setAsking(false);
      queryClient.invalidateQueries({ queryKey: ["my-submission", assignmentId] });
    },
    onError: (err) => setError(friendlyError(err, "Your request couldn't be sent. Try again.")),
  });

  // A question with no mark has nothing to contest: the server refuses the
  // request with a 409, so offering it would only ever end in an error.
  const canAsk =
    submissionId !== null &&
    mark.question_id !== null &&
    mark.final_marks !== null &&
    mark.remark_status === null;

  return (
    <SectionCard>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-medium text-ink-900">Question {mark.number}</p>
          {mark.text_summary && <p className="mt-0.5 text-sm text-ink-500">{mark.text_summary}</p>}
        </div>
        {/* A question with no mark says so; it is never shown as 0 (PROD-2). */}
        <span className="shrink-0 text-sm font-medium tabular-nums text-ink-900">
          {mark.final_marks === null
            ? "Not marked"
            : `${mark.final_marks} / ${mark.max_marks} ${mark.max_marks === 1 ? "mark" : "marks"}`}
        </span>
      </div>

      {mark.final_feedback && (
        <p className="mt-3 border-l-2 border-line pl-3 text-sm leading-relaxed text-ink-700">
          {mark.final_feedback}
        </p>
      )}

      {mark.remark_status === "open" && (
        <p className="mt-3 text-sm text-remark-600">
          Your tutor has been asked to look at this one again.
        </p>
      )}
      {mark.remark_status === "resolved" && (
        <p className="mt-3 text-sm text-ink-500">Your tutor has looked at this one again.</p>
      )}

      {canAsk &&
        (asking ? (
          <div className="mt-4 space-y-3 border-t border-line pt-4">
            <Field
              label="Why do you think this mark should change?"
              optional
              hint="Your tutor decides. You can only ask once for each question."
            >
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-risk-600">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <Button size="sm" loading={ask.isPending} onClick={() => ask.mutate()}>
                Send to my tutor
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-3">
            <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
              Ask for a re-mark
            </Button>
          </div>
        ))}
    </SectionCard>
  );
}
