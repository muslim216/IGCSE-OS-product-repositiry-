import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import type { MarkRow } from "../api/homework";
import SubmissionReviewPage from "../tutor/SubmissionReviewPage";

/* "Try marking again" on work the AI couldn't mark. Before it, a failed
   marking had one way out: the tutor marking every question by hand. */

function body(status: string, aiError: string | null, id = 1, canRetry = status === "ai_failed") {
  return {
    id,
    assignment_id: 7,
    past_paper_id: null,
    mock_id: null,
    assignment_title: "HW1",
    student_id: 2,
    student_name: "Sara",
    status,
    ai_error: aiError,
    submitted_at: "2026-06-01T10:00:00Z",
    files: [],
    typed_answer: null,
    subject_id: 3,
    marks: [],
    bare_question_count: 0,
    mistakes_analysed: true,
    can_redo: false,
    can_retry: canRetry,
  };
}

const UNMARKED: MarkRow = {
  question_id: 1,
  number: "1",
  text_summary: "Name the bond",
  max_marks: 2,
  has_mark_scheme: false,
  ai_transcription: null,
  ai_marks: null,
  ai_feedback: null,
  ai_confidence: null,
  final_marks: null,
  final_feedback: null,
  overridden: false,
  scheme_conflict: null,
  needs_review: false,
  auto_finalized: false,
  remark_requested: false,
  remark_reason: null,
  mistakes: [],
};

const posts: string[] = [];

function stub(
  retryAnswer: { status: number; body: unknown },
  { canRetry = true, marks = [] as MarkRow[] } = {},
) {
  posts.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (method === "GET" && path === "/api/v1/submissions/1")
        return json({ ...body("ai_failed", "AI is not configured", 1, canRetry), marks });
      // The next item in the queue: waiting to be marked, never retried here.
      if (method === "GET" && path === "/api/v1/submissions/2")
        return json(body("submitted", null, 2));
      if (method === "GET" && path === "/api/v1/submissions/review-queue") return json([]);
      if (method === "GET" && /^\/api\/v1\/subjects\/\d+\/mistake-categories$/.test(path))
        return json({ subject_id: 3, subject_name: "Chemistry", source: "none", categories: [] });
      if (method === "POST" && path === "/api/v1/submissions/1/retry-marking") {
        posts.push(path);
        return json(retryAnswer.body, retryAnswer.status);
      }
      return json({ detail: `unstubbed ${method} ${path}` }, 404);
    }),
  );
}

/** Stands in for the review queue moving the same page on to the next item. */
function GoToNext() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/tutor/submissions/2")}>
      next item
    </button>
  );
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/tutor/submissions/1"]}>
        <Routes>
          <Route
            path="/tutor/submissions/:submissionId"
            element={
              <>
                <SubmissionReviewPage />
                <GoToNext />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

test("work the AI couldn't mark can be sent back to it", async () => {
  stub({ status: 200, body: body("submitted", null) });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Try marking again" }));

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Sent back to the AI"));
  // The button that was pressed has gone, so focus lands on the confirmation.
  await waitFor(() => expect(screen.getByRole("status")).toHaveFocus());
  expect(posts).toEqual(["/api/v1/submissions/1/retry-marking"]);
  // The failure panel goes with the error: the work is queued again.
  expect(screen.queryByText("The AI couldn't mark this work.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try marking again" })).not.toBeInTheDocument();
});

test("a colleague who may only open the work is not offered a retry the server would refuse", async () => {
  stub(
    { status: 404, body: { detail: "Submission not found" } },
    { canRetry: false, marks: [UNMARKED] },
  );
  renderPage();

  const failed = await screen.findByText("The AI couldn't mark this work.");
  expect(failed.closest("p")).toHaveTextContent(/Mark each question yourself below\.$/);
  expect(screen.queryByRole("button", { name: "Try marking again" })).not.toBeInTheDocument();
});

test("a tutor who may retry is told both ways out", async () => {
  stub({ status: 200, body: body("submitted", null) }, { marks: [UNMARKED] });
  renderPage();

  const failed = await screen.findByText("The AI couldn't mark this work.");
  expect(failed.closest("p")).toHaveTextContent(
    "Mark each question yourself below, or send it back to the AI to try again.",
  );
  expect(screen.getByRole("button", { name: "Try marking again" })).toBeInTheDocument();
});

test("work whose questions were never read does not ask for them to be marked", async () => {
  stub({ status: 200, body: body("submitted", null) });
  renderPage();

  const failed = await screen.findByText("The AI couldn't mark this work.");
  expect(failed.closest("p")).toHaveTextContent("so check the paper first.");
  expect(screen.queryByText(/yourself below/)).not.toBeInTheDocument();
  expect(screen.getByText("There are no questions to mark yet")).toBeInTheDocument();
  // The server refuses it: the student would be told the work is marked.
  expect(screen.getByRole("button", { name: "Return marks" })).toBeDisabled();
  expect(screen.queryByText("Nothing here is waiting for you")).not.toBeInTheDocument();
});

test("a refusal is shown in the server's words and nothing pretends it worked", async () => {
  stub({
    status: 409,
    body: { detail: "The AI is marking this right now. Check back in a few minutes." },
  });
  renderPage();

  fireEvent.click(await screen.findByRole("button", { name: "Try marking again" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The AI is marking this right now. Check back in a few minutes.",
  );
  // The live region is always there (so it can announce); it stays empty.
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  await waitFor(() => expect(posts).toHaveLength(1));
});

test("what one submission's retry said does not follow the tutor to the next", async () => {
  stub({ status: 200, body: body("submitted", null) });
  renderPage();
  fireEvent.click(await screen.findByRole("button", { name: "Try marking again" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Sent back to the AI"));

  fireEvent.click(screen.getByRole("button", { name: "next item" }));

  await screen.findByText("Waiting to be marked");
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});
