import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SubmissionReviewPage from "../tutor/SubmissionReviewPage";
import type { MarkRow } from "../api/homework";

/* The marking page while the work under it changes: marks that arrive, pages
   the student replaces, and what Save draft and Return each send. The stub is a
   small server with its own copy of the work, so a request is judged as the API
   would judge it, version included. */

const FIRST_PAGES = "2026-06-01T10:00:00Z";
const NEW_PAGES = "2026-06-01T11:00:00Z";
const CHANGED = "This work has changed since you opened it. Check it again before you return it.";
const NEW_MARKS = "This work changed while you had it open. Check the marks, then return.";
const BUSY = "This work is being changed by something else right now. Try again in a moment.";
const RETURNED = "Marks returned to Sara. They can see them now.";

interface Sent {
  question_id: number;
  final_marks: number | null;
  final_feedback: string | null;
}

interface Work {
  id: number;
  student_name: string;
  submitted_at: string;
  status: string;
  file: string;
  marks: MarkRow[];
  /** Stands in for the server's stamp: any change to the work moves it on. */
  revision: number;
}

let works: Record<number, Work>;
let writes: { verb: string; path: string; version: string | null; body: Sent[] | null }[];
/** Runs once a write is stored and before its answer is sent. */
let afterWrite: (verb: string) => void | Promise<void>;
let sendsVersion: boolean;
/** Another writer holds the work for a moment. */
let busy: boolean;

function mark(overrides: Partial<MarkRow> & { question_id: number }): MarkRow {
  return {
    number: String(overrides.question_id),
    text_summary: "A question",
    max_marks: 5,
    has_mark_scheme: true,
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
    ...overrides,
  };
}

function addWork(id: number, student_name: string, marks: MarkRow[], over: Partial<Work> = {}) {
  works[id] = {
    id,
    student_name,
    submitted_at: FIRST_PAGES,
    status: "needs_review",
    file: `${student_name}-first.pdf`,
    marks,
    revision: 1,
    ...over,
  };
}

/** Something other than this page changes the work. */
function change(id: number, over: Partial<Work>) {
  works[id] = { ...works[id], ...over, revision: works[id].revision + 1 };
}

const versionOf = (w: Work) => `${w.id} v${w.revision}&`;

const detail = (w: Work) => ({
  id: w.id,
  version: sendsVersion ? versionOf(w) : undefined,
  assignment_id: 7,
  past_paper_id: null,
  mock_id: null,
  assignment_title: "HW1",
  student_id: w.id,
  student_name: w.student_name,
  status: w.status,
  ai_error: null,
  submitted_at: w.submitted_at,
  files: [{ id: w.revision, position: 0, name: w.file, mime: "application/pdf" }],
  typed_answer: null,
  subject_id: 3,
  marks: w.marks,
  bare_question_count: 0,
  mistakes_analysed: true,
  can_redo: false,
  can_retry: false,
});

function save(w: Work, rows: Sent[]) {
  change(w.id, {
    marks: w.marks.map((m) => {
      const row = rows.find((r) => r.question_id === m.question_id);
      if (!row) return m;
      return {
        ...m,
        final_marks: row.final_marks,
        final_feedback: row.final_feedback,
        needs_review: row.final_marks === null && m.needs_review,
        remark_requested: false,
      };
    }),
  });
}

function refusal(w: Work, verb: string, version: string | null): [number, string] | null {
  if (busy) return [409, BUSY];
  if (w.status === "finalized") return [409, "This submission is already finalized"];
  if (sendsVersion && version !== versionOf(w)) return [409, CHANGED];
  if (verb !== "POST") return null;
  const missing = w.marks.filter((m) => m.final_marks === null).map((m) => m.number);
  if (missing.length > 0)
    return [422, `Set final marks for every question first (missing: ${missing.join(", ")})`];
  if (w.marks.some((m) => m.remark_requested))
    return [422, "Resolve the open remark requests first"];
  return null;
}

beforeEach(() => {
  works = {};
  writes = [];
  afterWrite = () => {};
  sendsVersion = true;
  busy = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const verb = (init?.method ?? "GET").toUpperCase();
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.pathname === "/api/v1/submissions/review-queue")
        return json(
          Object.values(works).map((w) => ({
            submission_id: w.id,
            student_name: w.student_name,
          })),
        );
      if (url.pathname.endsWith("/mistake-categories"))
        return json({ subject_id: 3, subject_name: "Chemistry", source: "none", categories: [] });
      const [, id, action] =
        /^\/api\/v1\/submissions\/(\d+)(\/marks|\/finalize)?$/.exec(url.pathname) ?? [];
      if (!id) return json({ detail: `unstubbed ${verb} ${url.pathname}` }, 404);
      if (verb === "GET") return json(detail(works[Number(id)]));

      const version = url.searchParams.get("version");
      const body = init?.body ? (JSON.parse(String(init.body)) as Sent[]) : null;
      writes.push({ verb, path: `${id}${action}`, version, body });
      const w = works[Number(id)];
      const no = refusal(w, verb, version);
      if (no) return json({ detail: no[1] }, no[0]);
      if (verb === "PUT") save(w, body ?? []);
      else works[w.id] = { ...w, status: "finalized" };
      const answer = json(detail(works[w.id]));
      await afterWrite(verb);
      return answer;
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

let client: QueryClient;
function renderPage(entry = "/tutor/submissions/1") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Link to="/tutor/submissions/2?queue=review">Omar&apos;s work</Link>
        <Routes>
          <Route path="/tutor/submissions/:submissionId" element={<SubmissionReviewPage />} />
          <Route path="/tutor/review" element={<p>Work to check</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Long enough for an answer that has landed to be drawn. */
const drawn = () => new Promise((settled) => setTimeout(settled, 20));

/** What coming back to the tab does. */
const refetch = (id = 1) =>
  act(async () => {
    await client.refetchQueries({ queryKey: ["submission", id], exact: true });
    await drawn();
  });

const pick = (question: number, marks: number) =>
  screen.getByRole("button", { name: `Question ${question}: ${marks} of 5` });
const feedback = (question = 1) =>
  screen.getAllByLabelText(/^Feedback the student reads/)[question - 1];
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const puts = () => writes.filter((w) => w.verb === "PUT");
const posts = () => writes.filter((w) => w.verb === "POST");
/** Everything announced from here on, however briefly it was up. */
function announced() {
  const said = new Set<string>();
  new MutationObserver(() => {
    for (const alert of screen.queryAllByRole("alert")) said.add(alert.textContent ?? "");
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  return said;
}
const closingAsks = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/* Marks and pages that arrive while the page is open. */

test("marks that arrive while the page is open fill the boxes and say so", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })], { status: "marking" });
  renderPage();
  await screen.findByText(/1 not marked yet\)/);

  change(1, {
    status: "needs_review",
    marks: [mark({ question_id: 1, ai_marks: 4, ai_feedback: "Good", final_marks: 4 })],
  });
  await refetch();

  expect(await screen.findByText("4/5")).toBeInTheDocument();
  expect(pick(1, 4)).toHaveAttribute("aria-pressed", "true");
  expect(feedback()).toHaveValue("Good");
  expect(screen.getByRole("alert")).toHaveTextContent(NEW_MARKS);
  expect(closingAsks()).toBe(false);
  // Only a prompt to look: the marks are on the screen, so Return is on.
  expect(screen.getByRole("button", { name: "Return marks" })).toBeEnabled();
});

test("marks that arrive leave the tutor's own alone, field by field", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 }), mark({ question_id: 2 })]);
  renderPage();
  await screen.findByText(/2 not marked yet\)/);
  fireEvent.click(pick(1, 2));

  const arrived = { ai_marks: 5, ai_feedback: "Good", final_marks: 5, final_feedback: "Good" };
  change(1, {
    marks: [mark({ question_id: 1, ...arrived }), mark({ question_id: 2, ...arrived })],
  });
  await refetch();

  expect(await screen.findByText("7/10")).toBeInTheDocument();
  expect(pick(1, 2)).toHaveAttribute("aria-pressed", "true");
  expect(feedback(1)).toHaveValue("Good"); // not typed in, so it follows the server
  expect(closingAsks()).toBe(true);
});

test("a second look at unchanged work says nothing", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  await refetch();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("new pages with nothing entered: Return waits for Got it, then sends none of the old marks", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, ai_marks: 2, final_marks: 2 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");

  change(1, {
    submitted_at: NEW_PAGES,
    file: "Sara-second.pdf",
    marks: [mark({ question_id: 1, ai_marks: 5, final_marks: 5 })],
  });
  await refetch();

  expect(await screen.findByText("Sara-second.pdf")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(/^Sara sent new pages\.$/);
  expect(screen.getByRole("button", { name: "Return marks" })).toBeDisabled();

  press("Got it");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // The button that was pressed has gone; reading goes on at the new pages.
  expect(screen.getByRole("heading", { name: "The student's work" })).toHaveFocus();
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(puts()).toEqual([]);
  expect(works[1].marks[0].final_marks).toBe(5);
});

test("new pages drop the marks entered for the old ones, and say that", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  fireEvent.click(pick(1, 2));
  type(feedback(), "About the old page");

  change(1, { submitted_at: NEW_PAGES, file: "Sara-second.pdf" });
  await refetch();

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Sara sent new pages. The marks you entered were for the old ones.",
  );
  expect(pick(1, 2)).toHaveAttribute("aria-pressed", "false");
  expect(feedback()).toHaveValue("");
  expect(closingAsks()).toBe(false);

  // Marking the new pages starts at once, and does not press Got it for them.
  fireEvent.click(pick(1, 4));
  expect(screen.getByRole("alert")).toHaveTextContent("The marks you entered were for the old");
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBe(4));
  await waitFor(() => expect(closingAsks()).toBe(false));
  expect(screen.getByRole("alert")).toHaveTextContent("Sara sent new pages.");
  expect(screen.getByRole("button", { name: "Return marks" })).toBeDisabled();
});

test("new pages after a saved draft say the saved marks were for the old ones", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  fireEvent.click(pick(1, 2));
  press("Save draft");
  await waitFor(() => expect(closingAsks()).toBe(false));

  change(1, { submitted_at: NEW_PAGES, marks: [mark({ question_id: 1 })] });
  await refetch();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Sara sent new pages. The marks you entered were for the old ones.",
  );

  // Said once: the next new pages took nothing of the tutor's with them.
  press("Got it");
  change(1, { submitted_at: "2026-06-01T12:00:00Z" });
  await refetch();
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Sara sent new pages\.$/);
});

test("a save that lands after moving on says nothing about the next student", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, max_marks: 20, final_marks: 18 })]);
  addWork(2, "Omar", [mark({ question_id: 1 })]);
  vi.stubGlobal("confirm", () => true);
  let land = () => {};
  afterWrite = () => new Promise((done) => (land = done));
  renderPage("/tutor/submissions/1?queue=review");
  type(await screen.findByRole("spinbutton", { name: "Marks" }), "");
  press("Save draft");
  await waitFor(() => expect(puts()).toHaveLength(1));
  fireEvent.click(screen.getByRole("link", { name: "Omar's work" }));
  await screen.findByText("Omar-first.pdf");
  await act(async () => {
    land();
    await drawn();
  });

  change(2, { submitted_at: NEW_PAGES });
  await refetch(2);
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Omar sent new pages\.$/);
});

test("with nothing changed there is no draft to save", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 2 })]);
  renderPage();
  await screen.findByText("2/5");
  expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();
  fireEvent.click(pick(1, 3));
  expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
});

test("marks for the new pages, after Got it, are announced in their turn", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  change(1, { submitted_at: NEW_PAGES });
  await refetch();
  await screen.findByRole("alert");
  press("Got it");

  change(1, { marks: [mark({ question_id: 1, ai_marks: 3 })] });
  await refetch();
  expect(await screen.findByRole("alert")).toHaveTextContent(NEW_MARKS);
});

test("pages replaced twice: each time, only marks entered since are said to be dropped", async () => {
  const later = (hour: number) => ({ submitted_at: `2026-06-01T${hour}:00:00Z` });
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  change(1, later(11));
  await refetch();
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Sara sent new pages\.$/);
  fireEvent.click(pick(1, 4));
  change(1, later(12));
  await refetch();
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("for the old ones."));
  press("Got it");
  change(1, later(13));
  await refetch();
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Sara sent new pages\.$/);
});

/* What each button sends. */

test("Return sends the mark on screen for a question Avora was not sure of", async () => {
  addWork(1, "Sara", [
    mark({ question_id: 1, ai_marks: 3, ai_feedback: "Units?", ai_confidence: "low" }),
    mark({ question_id: 2, ai_marks: 5, final_marks: 5 }),
  ]);
  renderPage();
  await screen.findByText("8/10");
  press("Return marks");

  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(puts()).toEqual([
    {
      verb: "PUT",
      path: "1/marks",
      version: "1 v1&",
      body: [{ question_id: 1, final_marks: 3, final_feedback: "Units?" }],
    },
  ]);
  // Signed off against the work as the save left it.
  expect(posts()).toEqual([{ verb: "POST", path: "1/finalize", version: "1 v2&", body: null }]);
  expect(works[1].status).toBe("finalized");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("Return with every mark already stored only signs the work off", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, ai_marks: 3, final_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(writes.map((w) => w.verb)).toEqual(["POST"]);
});

test("Save draft on new feedback alone does not turn Avora's suggestion into the mark", async () => {
  addWork(1, "Sara", [
    mark({ question_id: 1, ai_marks: 3, ai_confidence: "low" }),
    mark({ question_id: 2, ai_marks: 4, final_marks: 2 }),
  ]);
  renderPage();
  await screen.findByText("5/10");
  type(feedback(1), "Show your working");
  type(feedback(2), "Better");
  press("Save draft");
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0].body).toEqual([
    { question_id: 1, final_marks: null, final_feedback: "Show your working" },
    { question_id: 2, final_marks: 2, final_feedback: "Better" },
  ]);
  await waitFor(() => expect(closingAsks()).toBe(false));
  expect(feedback(1)).toHaveValue("Show your working");

  // Returning is the decision on it: the suggestion shown is what goes back.
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(works[1].marks[0]).toMatchObject({ final_marks: 3, final_feedback: "Show your working" });
});

test("a mark the tutor cleared is not put back by a save, and holds up Return", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, max_marks: 20, ai_marks: 18, final_marks: 18 })]);
  renderPage();
  const box = await screen.findByRole("spinbutton", { name: "Marks" });
  expect(box).toHaveValue(18);
  type(box, "");
  expect(closingAsks()).toBe(true);
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBeNull());
  await waitFor(() => expect(box).toBeEnabled());
  expect(box).toHaveValue(null);
  expect(closingAsks()).toBe(false);

  press("Return marks");
  expect(await screen.findByRole("alert")).toHaveTextContent("missing: 1");
  expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
  expect(box).toHaveValue(null);
  expect(works[1].status).toBe("needs_review");
});

test("feedback the tutor cleared stays cleared", async () => {
  addWork(1, "Sara", [
    mark({ question_id: 1, ai_marks: 3, ai_feedback: "Units?", final_marks: 3 }),
  ]);
  renderPage();
  await screen.findByText("3/5");
  type(feedback(), "");
  press("Save draft");
  await waitFor(() => expect(puts()).toHaveLength(1));
  await waitFor(() => expect(feedback()).toBeEnabled());
  expect(feedback()).toHaveValue("");
  expect(works[1].marks[0].final_feedback).toBe("");
});

test("Save draft sends only what was changed and leaves a request to look again open", async () => {
  addWork(1, "Sara", [
    mark({ question_id: 1, ai_marks: 3, final_marks: 3, remark_requested: true }),
    mark({ question_id: 2, ai_marks: 4, final_marks: 4 }),
    mark({ question_id: 3, ai_marks: 1 }),
  ]);
  renderPage();
  await screen.findByText("8/15");
  // Nothing changed, so there is nothing to save.
  press("Save draft");
  fireEvent.click(pick(2, 5));
  press("Save draft");
  await waitFor(() => expect(works[1].marks[1].final_marks).toBe(5));
  expect(puts().map((w) => w.body)).toEqual([
    [{ question_id: 2, final_marks: 5, final_feedback: null }],
  ]);
  expect(works[1].marks[0].remark_requested).toBe(true);
  await waitFor(() => expect(closingAsks()).toBe(false));

  // Returning the work is the answer to the request.
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(puts()[1].body).toEqual([
    { question_id: 1, final_marks: 3, final_feedback: null },
    { question_id: 3, final_marks: 1, final_feedback: null },
  ]);
  expect(works[1].marks[0].remark_requested).toBe(false);
});

test("the tutor's own save is not announced as new marks", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  const said = announced();
  fireEvent.click(pick(1, 5));
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBe(5));
  await waitFor(() => expect(screen.getByRole("button", { name: "Return marks" })).toBeEnabled());
  await refetch();
  expect([...said]).toEqual([]);
  expect(screen.getByText("5/5")).toBeInTheDocument();
});

test("a read that shows the tutor's save before its answer arrives is not news either", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  let answer: () => void = () => {};
  afterWrite = () => new Promise<void>((resolve) => (answer = resolve));
  const said = announced();
  fireEvent.click(pick(1, 5));
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBe(5));
  await refetch();
  answer();
  await waitFor(() => expect(screen.getByRole("button", { name: "Return marks" })).toBeEnabled());
  expect([...said]).toEqual([]);
});

test("a slow read that began before the save does not undo it on screen", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  const real = globalThis.fetch;
  let land: () => void = () => {};
  const old = new Response(JSON.stringify(detail(works[1])));
  vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) =>
    (args[1]?.method ?? "GET") === "GET"
      ? new Promise<Response>((resolve) => (land = () => resolve(old)))
      : real(...args),
  );
  act(() => void client.refetchQueries({ queryKey: ["submission", 1] }));
  fireEvent.click(pick(1, 5));
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBe(5));
  await waitFor(() => expect(screen.getByRole("button", { name: "Return marks" })).toBeEnabled());
  await act(async () => {
    land();
    await drawn();
  });
  expect(screen.getByText("5/5")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

/* The review queue: classmates answer the same questions, by the same ids. */

test("walking the queue, one student's marks never reach a classmate's work", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 }), mark({ question_id: 2, final_marks: 2 })]);
  addWork(2, "Omar", [mark({ question_id: 1, ai_marks: 1 }), mark({ question_id: 2 })]);
  renderPage("/tutor/submissions/1?queue=review");
  await screen.findByText("Reviewing 1 of 2");
  fireEvent.click(pick(1, 5));
  type(feedback(1), "For Sara");
  press("Return and next");

  await screen.findByText("Reviewing 2 of 2");
  await screen.findByText("Omar-first.pdf");
  expect(screen.getByText(RETURNED)).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(pick(1, 1)).toHaveAttribute("aria-pressed", "true");
  expect(feedback(1)).toHaveValue("");
  fireEvent.click(pick(2, 3));
  press("Return and finish");
  await screen.findByText("Work to check");
  expect(writes.map((w) => [w.path, w.body])).toEqual([
    ["1/marks", [{ question_id: 1, final_marks: 5, final_feedback: "For Sara" }]],
    ["1/finalize", null],
    [
      "2/marks",
      [
        { question_id: 1, final_marks: 1, final_feedback: null },
        { question_id: 2, final_marks: 3, final_feedback: null },
      ],
    ],
    ["2/finalize", null],
  ]);
});

test("marks left behind on purpose with Skip do not follow the tutor", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  addWork(2, "Omar", [mark({ question_id: 1 })]);
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  renderPage("/tutor/submissions/1?queue=review");
  await screen.findByText("Reviewing 1 of 2");
  fireEvent.click(pick(1, 5));
  press("Skip");
  await screen.findByText("Omar-first.pdf");
  expect(pick(1, 5)).toHaveAttribute("aria-pressed", "false");
  expect(closingAsks()).toBe(false);

  // Nothing was entered for Omar, so nothing of his was dropped.
  change(2, { submitted_at: NEW_PAGES });
  await refetch(2);
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Omar sent new pages\.$/);
});

test("a notice about the next piece takes the place of whose marks went back", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 2 })]);
  addWork(2, "Omar", [mark({ question_id: 1, final_marks: 2 })]);
  renderPage("/tutor/submissions/1?queue=review");
  await screen.findByText("Reviewing 1 of 2");
  press("Return and next");
  await screen.findByText("Omar-first.pdf");
  expect(screen.getByText(RETURNED)).toBeInTheDocument();

  change(2, { submitted_at: NEW_PAGES });
  await refetch(2);
  expect(await screen.findByRole("alert")).toHaveTextContent("Omar sent new pages.");
  expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
  press("Got it");
  expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
});

/* Refused because the work changed first. */

test.each(["Save draft", "Return marks"])(
  "%s on pages the student has since replaced writes nothing and says why",
  async (button) => {
    addWork(1, "Sara", [mark({ question_id: 1 })]);
    renderPage();
    await screen.findByText("Sara-first.pdf");
    fireEvent.click(pick(1, 5));
    change(1, { submitted_at: NEW_PAGES, file: "Sara-second.pdf" });
    press(button);

    const said = await screen.findByText(
      "Sara sent new pages. The marks you entered were for the old ones.",
    );
    // One message, and the keyboard is on it: the button pressed is now off.
    expect(screen.getAllByRole("alert")).toEqual([said]);
    await waitFor(() => expect(said).toHaveFocus());
    expect(screen.getByText("Sara-second.pdf")).toBeInTheDocument();
    expect(posts()).toEqual([]);
    expect(works[1].marks[0].final_marks).toBeNull();
    expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Return marks" })).toBeDisabled();

    press("Got it");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

test("marks that land between the save and the return are shown before anything goes back", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 }), mark({ question_id: 2, final_marks: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  fireEvent.click(pick(1, 5));
  afterWrite = (verb) => {
    if (verb !== "PUT") return;
    afterWrite = () => {};
    change(1, { marks: [works[1].marks[0], { ...works[1].marks[1], final_marks: 4 }] });
  };
  press("Return marks");

  expect(await screen.findByText(NEW_MARKS)).toBeInTheDocument();
  expect(works[1].status).toBe("needs_review");
  expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
  expect(screen.getByText("9/10")).toBeInTheDocument();

  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(screen.queryByText(NEW_MARKS)).not.toBeInTheDocument();
});

test("a refused save keeps the tutor's marks when only Avora's came in", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 }), mark({ question_id: 2 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  fireEvent.click(pick(1, 5));
  change(1, { marks: [works[1].marks[0], mark({ question_id: 2, ai_marks: 2 })] });
  const said = announced();
  press("Save draft");
  const notice = await screen.findByText(NEW_MARKS);
  await waitFor(() => expect(notice).toHaveFocus());
  expect([...said]).toEqual([NEW_MARKS]);
  expect(screen.getByText("7/10")).toBeInTheDocument();
  expect(closingAsks()).toBe(true);
  press("Save draft");
  await waitFor(() => expect(works[1].marks[0].final_marks).toBe(5));
});

test("work that is only busy is said in the server's words, whatever else is up", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 2 })]);
  renderPage();
  await screen.findByText("2/5");
  change(1, { marks: [mark({ question_id: 1, final_marks: 3 })] });
  await refetch();
  await screen.findByText(NEW_MARKS);
  busy = true;
  press("Return marks");
  expect(await screen.findByText(BUSY)).toBeInTheDocument();
  expect(works[1].status).toBe("needs_review");
});

test("a refusal the page cannot explain is shown in the server's words", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, final_marks: 2 })]);
  renderPage();
  await screen.findByText("2/5");
  works[1] = { ...works[1], status: "finalized" }; // a colleague returned it
  press("Return marks");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This submission is already finalized",
  );
  expect(screen.getByText("Returned")).toBeInTheDocument();
});

test("work a colleague returned shows their marks, not the ones entered here", async () => {
  addWork(1, "Sara", [mark({ question_id: 1 })]);
  renderPage();
  await screen.findByText("Sara-first.pdf");
  fireEvent.click(pick(1, 5));
  change(1, { status: "finalized", marks: [mark({ question_id: 1, final_marks: 2 })] });
  await refetch();
  expect(await screen.findByText("2/5")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(closingAsks()).toBe(false);
});

test("pressing Return twice returns the work once", async () => {
  addWork(1, "Sara", [mark({ question_id: 1, ai_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  const button = screen.getByRole("button", { name: "Return marks" });
  act(() => {
    button.click();
    button.click();
  });
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(writes.map((w) => w.verb)).toEqual(["PUT", "POST"]);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a server that sends no version yet is asked without one", async () => {
  sendsVersion = false;
  addWork(1, "Sara", [mark({ question_id: 1, ai_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
  expect(writes.map((w) => w.version)).toEqual([null, null]);
});

test("a page opened before versions began is refused once, then carries on", async () => {
  sendsVersion = false;
  addWork(1, "Sara", [mark({ question_id: 1, ai_marks: 3 })]);
  renderPage();
  await screen.findByText("3/5");
  sendsVersion = true;
  press("Return marks");
  expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED);
  expect(works[1].marks[0].final_marks).toBeNull();
  press("Return marks");
  expect(await screen.findByText(RETURNED)).toBeInTheDocument();
});
