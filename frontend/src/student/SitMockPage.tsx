import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Timer } from "lucide-react";
import { getMock, mockPaperPath, myMockSubmission, openMock, sitMock } from "../api/mocks";
import { AuthFileLink } from "../components/AuthFile";
import { ApiError } from "../api/client";
import { useMyTimezone } from "../auth/AuthContext";
import { Button, Field, FileInput, Textarea, UploadStatus } from "../components/controls";
import { useFocusSubmitOnFailure, useUpload } from "../lib/photoUpload";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton } from "../components/page";
import { SectionCard } from "../components/ui";
import { formatDateTime } from "../lib/dates";
import { sendProblem, useUnsentWork } from "../lib/unsentWork";

const BACK = { to: "/student/mocks", label: "Mocks" };

/** How often the page re-asks the server how long is left.
 *
 *  The number that matters. Between two answers the page counts down off the
 *  device clock, which a paused tab, a slept laptop or a hand-set clock can all
 *  get wrong — so the window in which a display can drift from the truth is
 *  capped at this. The local tick is a display; the server is the limit
 *  (`AV-116`). */
const CLOCK_REFETCH_MS = 30_000;

function formatLeft(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export default function SitMockPage() {
  const { mockId } = useParams();
  return <SitMock key={mockId} id={Number(mockId)} />;
}

function SitMock({ id }: Readonly<{ id: number }>) {
  const queryClient = useQueryClient();
  const myZone = useMyTimezone();

  const mock = useQuery({ queryKey: ["mock", id], queryFn: () => getMock(id) });
  const submission = useQuery({
    queryKey: ["my-mock-submission", id],
    queryFn: () => myMockSubmission(id),
  });

  // This POST is what starts the clock, so it must fire once — not once per
  // render. A query keyed on the mock does that: React Query dedupes it, and
  // the server is idempotent if a refetch (the interval, or a refocused tab)
  // asks again, which is the point — every answer is the same running clock.
  const clock = useQuery({
    queryKey: ["mock-clock", id],
    queryFn: () => openMock(id),
    // Only while there is a running clock to keep honest: none once the work is
    // handed in, the time is up, or the tutor set no duration. It used to keep
    // asking every 30 s, hidden tab included, for as long as the page was open.
    // A clock that failed to start keeps retrying, as it always did.
    refetchInterval: (query) => {
      if (submission.data) return false;
      const c = query.state.data;
      if (!c) return CLOCK_REFETCH_MS;
      return c.overdue || c.seconds_remaining == null ? false : CLOCK_REFETCH_MS;
    },
    // Both deliberate. React Query stops interval refetches for a hidden tab
    // by default, and a student who switches away for twenty minutes would
    // come back to a local countdown that had drifted — the exact thing the
    // server clock exists to overrule. `"always"` on focus because the answer
    // is time-sensitive by nature: it is never "still fresh".
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
  });

  // A once-a-second heartbeat, and nothing else. Server data stays in the
  // query cache rather than being copied into state (`FE-6`); this is the tick
  // that makes the countdown move between server answers.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const { work, change, clear, unsent, pickerKey, sendAs, sending, failure } = useUnsentWork(
    "mock",
    id,
    () => ({
      files: [] as File[],
      typed: "",
    }),
    submission.data?.submitted_at,
  );

  const up = useUpload();
  const submit = useMutation({
    ...sendAs,
    mutationFn: (sent: typeof work) =>
      up.run(sent.files, (prepared, o) => sitMock(id, prepared, sent.typed, o)),
    onSuccess: () => {
      clear();
      queryClient.invalidateQueries({ queryKey: ["my-mock-submission", id] });
    },
    // It may have arrived even so, when only the answer was lost. Not returned: a
    // send counts as failed only once this settles, and a bad connection may
    // never answer it, which would leave the page sending with nothing said.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ["my-mock-submission", id] });
    },
  });
  const error = sendProblem(failure, "Your answers couldn't be handed in. Try again.");
  useFocusSubmitOnFailure(up, submit.isPending);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (unsent) submit.mutate(work);
  }

  if (mock.isLoading) return <PageSkeleton rows={3} label="Loading your mock" />;
  if (mock.isError && mock.error instanceof ApiError && mock.error.status === 404) {
    return (
      <NotFoundState
        title="We couldn't find that mock"
        body="It may have been removed by your tutor, or the link may be wrong."
        back={{ to: BACK.to, label: "Back to mocks" }}
      />
    );
  }
  // Only when there is nothing to show, or asking again on a bad connection would
  // take the student's work off the screen.
  if (!mock.data) {
    return (
      <div className="max-w-2xl">
        <PageHeader title="Mock" back={BACK} />
        <ErrorState
          title="Couldn't load this mock."
          error={mock.error}
          onRetry={() => void mock.refetch()}
        />
      </div>
    );
  }
  const m = mock.data;
  const sub = submission.data;

  // `null` when the tutor set no duration. There is then no countdown to show —
  // not "0:00", not an empty bar (`PROD-2`, `UX-19`).
  const serverSeconds = clock.data?.seconds_remaining ?? null;
  const secondsLeft =
    serverSeconds === null
      ? null
      : Math.min(
          serverSeconds,
          Math.max(0, serverSeconds - Math.floor((now - clock.dataUpdatedAt) / 1000)),
        );
  const timeUp = clock.data?.overdue === true || secondsLeft === 0;

  // What the paper is, in words: "80 marks · 90 minutes allowed". A missing
  // value is left out rather than shown as 0 (PROD-2).
  const facts = [
    m.total_marks ? `${m.total_marks} marks` : null,
    m.duration_minutes ? `${m.duration_minutes} minutes allowed` : null,
  ].filter(Boolean);

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader
        title={m.title}
        back={BACK}
        description={facts.length > 0 ? facts.join(" · ") : undefined}
        actions={<AuthFileLink path={mockPaperPath(m.id)} label="Open the question paper" />}
      />

      {timeUp && (
        <div
          role="status"
          className="flex gap-3 rounded-xl border border-line bg-warn-100 p-4 text-sm text-warn-700"
        >
          <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <p>Your time is up. You can still hand in, and your tutor will see it came in late.</p>
        </div>
      )}
      {/* Not an `else`: a mock with no duration set has no countdown to show
          either way, so both branches are absent rather than one standing in
          for the other (`PROD-2`, `UX-19`). */}
      {!timeUp && secondsLeft !== null && (
        <SectionCard className="flex items-center gap-4">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-600">
            <Timer aria-hidden className="h-5 w-5" />
          </span>
          <div>
            <div className="text-sm text-ink-500">Time left</div>
            <div className="font-display text-2xl tabular-nums text-ink-900">
              {formatLeft(secondsLeft)}
            </div>
            <p className="mt-0.5 text-xs text-ink-500">
              Closing this page doesn&apos;t stop the clock.
            </p>
          </div>
        </SectionCard>
      )}

      {sub ? (
        <SectionCard>
          <h2 className="flex items-center gap-2 font-display text-lg text-ink-900">
            <CheckCircle2 aria-hidden className="h-5 w-5 text-ok-700" />
            Handed in
          </h2>
          <output className="sr-only">Your answers are handed in.</output>
          <p className="mt-2 text-sm text-ink-700">
            Sent {formatDateTime(sub.submitted_at, myZone)}.
          </p>
          {/* Measured by us from the clock, so it is stated plainly — unlike a
              past paper's self-declared minutes, which carry a caveat
              (`PROD-8`, `UX-20`). Absent stays absent (`PROD-2`). */}
          {sub.measured_minutes !== null && sub.measured_minutes !== undefined && (
            <p className="mt-2 text-sm text-ink-700">You took {sub.measured_minutes} minutes.</p>
          )}
          {sub.submitted_late && (
            <p className="mt-2 text-sm text-warn-700">
              This came in after your time was up, and your tutor can see that. It is still marked
              in full.
            </p>
          )}
          {/* The total is all a student is sent for a mock, and only once it is
              settled. Until then it is absent, never a 0 (PROD-2). */}
          {sub.raw_marks != null && sub.max_marks != null ? (
            <p className="mt-3 text-ink-700">
              You scored{" "}
              <span className="font-display text-2xl tabular-nums text-ink-900">
                {sub.raw_marks}
              </span>{" "}
              out of <span className="tabular-nums">{sub.max_marks}</span> marks
            </p>
          ) : (
            <p className="mt-3 text-sm text-ink-500">
              Your result will show here once it&apos;s marked.
            </p>
          )}
        </SectionCard>
      ) : (
        <SectionCard>
          <form onSubmit={onSubmit} className="space-y-5">
            <div>
              <h2 className="font-display text-lg text-ink-900">Hand in your answers</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                Upload clear photos or a scan of every page, in order, or type your answers below.
              </p>
            </div>
            <Field label="Photos or a scan of your answers">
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

            <Field label="Or type your answers">
              <Textarea
                value={work.typed}
                onChange={(e) => change({ typed: e.target.value })}
                disabled={sending}
                rows={6}
              />
            </Field>

            <UploadStatus up={up} error={error} />
            {clock.isPending && <p className="text-sm text-ink-500">Starting your clock…</p>}
            {clock.isError && (
              <p className="text-sm text-warn-700">
                We couldn&apos;t start your clock, so this one won&apos;t be timed. You can still
                hand in, and your tutor will see it wasn&apos;t timed.
              </p>
            )}
            {/* Disabled while the clock is still starting, never because it has
                run out. Handing in before `/open` has answered would record no
                start time at all — the submission cannot then be timed or flagged
                — but a *failed* open must not block the work: losing a student's
                answers is worse than losing the measurement. And a late hand-in
                is accepted in full and flagged, which is the point of `AV-116`. */}
            <Button
              ref={up.submitRef}
              type="submit"
              loading={sending}
              disabled={clock.isPending || submission.isPending || !unsent}
            >
              Hand in
            </Button>
          </form>
        </SectionCard>
      )}
    </div>
  );
}
