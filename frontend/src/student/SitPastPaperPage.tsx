import { type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Clock } from "lucide-react";
import {
  getPastPaper,
  logAttempt,
  myAttempt,
  pastPaperPaperPath,
  type PastPaperAttempt,
} from "../api/pastPapers";
import { AuthFileLink } from "../components/AuthFile";
import { ApiError } from "../api/client";
import { useMyTimezone } from "../auth/AuthContext";
import { Button, Field, FileInput, Input, UploadStatus } from "../components/controls";
import { useFocusSubmitOnFailure, useUpload } from "../lib/photoUpload";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton } from "../components/page";
import { SectionCard } from "../components/ui";
import { sendProblem, useUnsentWork } from "../lib/unsentWork";
import { useMarkingRefetchInterval } from "../lib/markingPoll";
import { formatCalendarDate, formatDateTime } from "../lib/dates";

const BACK = { to: "/student/past-papers", label: "Past papers" };

export default function SitPastPaperPage() {
  const { pastPaperId } = useParams();
  return <SitPastPaper key={pastPaperId} id={Number(pastPaperId)} />;
}

function SitPastPaper({ id }: Readonly<{ id: number }>) {
  const queryClient = useQueryClient();
  const myZone = useMyTimezone();

  const paper = useQuery({ queryKey: ["past-paper", id], queryFn: () => getPastPaper(id) });
  const markingRefetch = useMarkingRefetchInterval(id);
  const attempt = useQuery({
    queryKey: ["past-paper-attempt", id],
    queryFn: () => myAttempt(id),
    refetchInterval: markingRefetch,
  });

  // The date, the tick and the minutes are kept with the files: coming back to
  // the pages but not to what was said about them would send the wrong answer.
  const { work, change, clear, unsent, pickerKey, sendAs, sending, failure } = useUnsentWork(
    "past-paper",
    id,
    () => ({
      files: [] as File[],
      attemptedAt: new Date().toISOString().slice(0, 10),
      timed: true,
      minutes: "",
    }),
    attempt.data?.submitted_at,
  );

  const up = useUpload();
  const submit = useMutation({
    ...sendAs,
    mutationFn: (sent: typeof work) =>
      up.run(sent.files, (prepared, o) =>
        logAttempt(
          id,
          {
            files: prepared,
            attempted_at: sent.attemptedAt,
            timed: sent.timed,
            time_taken_minutes: sent.minutes ? Number(sent.minutes) : null,
          },
          o,
        ),
      ),
    onSuccess: () => {
      clear();
      queryClient.invalidateQueries({ queryKey: ["past-paper-attempt", id] });
    },
    // It may have arrived even so, when only the answer was lost. Not returned: a
    // send counts as failed only once this settles, and a bad connection may
    // never answer it, which would leave the page sending with nothing said.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["past-paper-attempt", id] });
    },
  });
  const error = sendProblem(failure, "Your answers couldn't be uploaded. Try again.");
  useFocusSubmitOnFailure(up, submit.isPending);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (unsent) submit.mutate(work);
  }

  if (paper.isLoading) return <PageSkeleton rows={3} label="Loading the past paper" />;
  if (paper.isError && paper.error instanceof ApiError && paper.error.status === 404) {
    return (
      <NotFoundState
        title="We couldn't find that past paper"
        body="It may have been removed, or the link may be wrong."
        back={{ to: BACK.to, label: "Back to past papers" }}
      />
    );
  }
  // Only when there is nothing to show, or asking again on a bad connection would
  // take the student's work off the screen.
  if (!paper.data) {
    return (
      <div className="max-w-2xl">
        <PageHeader title="Past paper" back={BACK} />
        <ErrorState
          title="Couldn't load this past paper."
          error={paper.error}
          onRetry={() => void paper.refetch()}
        />
      </div>
    );
  }
  const p = paper.data;
  const a = attempt.data;

  // "80 marks · 90 minutes allowed" — a missing value is left out, never 0.
  const facts = [
    p.total_marks ? `${p.total_marks} marks` : null,
    p.duration_minutes ? `${p.duration_minutes} minutes allowed` : null,
  ].filter(Boolean);

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader
        title={p.display_title}
        back={BACK}
        description={facts.length > 0 ? facts.join(" · ") : undefined}
        actions={<AuthFileLink path={pastPaperPaperPath(p.id)} label="Open the question paper" />}
      />

      {a?.status === "marked" ? (
        <PaperResult attempt={a} />
      ) : a?.status === "being_marked" ? (
        <output className="flex gap-3 rounded-xl border border-line bg-warn-100 p-4 text-sm text-warn-700">
          <Clock aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Sent {formatDateTime(a.submitted_at, myZone)}. Your answers are being marked. Your
            result will show here when it&apos;s ready. You can leave this page and come back later.
          </span>
        </output>
      ) : (
        <SectionCard>
          <form onSubmit={onSubmit} className="space-y-5">
            <div>
              <h2 className="font-display text-lg text-ink-900">Hand in your answers</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                Sit the paper first, then upload clear photos or a scan of every page, in order.
              </p>
            </div>
            <Field label="Your answers">
              <FileInput
                key={pickerKey}
                multiple
                accept="application/pdf,image/*"
                initial={work.files}
                onFiles={(files) => change({ files })}
                disabled={sending}
                prompt="Choose photos or a PDF"
                hint="JPG, PNG or PDF. Add every page, in order."
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="When did you sit it?">
                <Input
                  type="date"
                  value={work.attemptedAt}
                  onChange={(e) => change({ attemptedAt: e.target.value })}
                  disabled={sending}
                />
              </Field>
              <Field label="How long did it take? (minutes)" optional>
                <Input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  value={work.minutes}
                  onChange={(e) => change({ minutes: e.target.value })}
                  disabled={sending}
                />
              </Field>
            </div>

            <div>
              <label className="flex items-center gap-2 text-sm text-ink-900">
                <input
                  type="checkbox"
                  checked={work.timed}
                  onChange={(e) => change({ timed: e.target.checked })}
                  disabled={sending}
                  className="h-4 w-4 accent-brand-600"
                />
                I timed myself, like in the exam
              </label>
              <p className="mt-1.5 text-xs text-ink-500">
                We take your word for this, so be honest. It can affect your readiness score.
              </p>
            </div>

            <UploadStatus up={up} error={error} />
            <Button ref={up.submitRef} type="submit" loading={sending} disabled={!unsent}>
              Hand in
            </Button>
          </form>
        </SectionCard>
      )}
    </div>
  );
}

function PaperResult({ attempt }: Readonly<{ attempt: PastPaperAttempt }>) {
  return (
    <SectionCard>
      <h2 className="flex items-center gap-2 font-display text-lg text-ink-900">
        <CheckCircle2 aria-hidden className="h-5 w-5 text-ok-700" />
        Your result
      </h2>
      {/* An absent total is words, never "null / null" or a zero (PROD-2). */}
      {attempt.raw_marks != null && attempt.max_marks != null ? (
        <p className="mt-2 text-ink-700">
          <span className="font-display text-2xl tabular-nums text-ink-900">
            {attempt.raw_marks}
          </span>{" "}
          out of <span className="tabular-nums">{attempt.max_marks}</span> marks
        </p>
      ) : (
        <p className="mt-2 text-sm text-ink-500">Your total isn&apos;t ready yet.</p>
      )}
      {/* Everything on this line is the student's own account — the
          platform did not observe the date, the conditions or the time
          taken — so it is labelled as theirs (PROD-8, UX-20). */}
      <p className="mt-2 text-sm text-ink-500">
        What you told us:{" "}
        {attempt.attempted_at ? `sat ${formatCalendarDate(attempt.attempted_at)}, ` : ""}
        {attempt.timed ? "under timed conditions" : "untimed"}
        {attempt.time_taken_minutes ? `, took ${attempt.time_taken_minutes} minutes` : ""}.
      </p>
      {/* Where the result goes, not where its detail is: a student has no
          per-question view of a past paper — the attempt carries only its
          total — and Progress shows grades and topics, not marks. The
          result does feed Progress: the averaging grade, and the
          prediction's past-paper factor. */}
      <p className="mt-3 text-sm text-ink-500">
        This result counts towards your{" "}
        <Link to="/student/progress" className="font-medium text-brand-600 hover:text-brand-700">
          progress
        </Link>
        .
      </p>
    </SectionCard>
  );
}
