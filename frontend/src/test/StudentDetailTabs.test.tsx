import { useRef } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import StudentDetailPage from "../tutor/StudentDetailPage";

/* One student's page: Summary, All work and Notes, with the account and its
   destructive controls behind a button in the header (T-137). Every control the
   four-tab page offered must still exist, and its links must still land. */

let calls: string[] = [];
type Json = Record<string, unknown>;
type StubOpts = {
  erasure?: () => unknown;
  readinessStatus?: number;
  subjects?: Json[];
  /** Answers POST /observations; omit for an immediate success. */
  postObservation?: () => Promise<Response>;
  postSeed?: () => Promise<Response>;
  redos?: unknown[];
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function subject(over: Json = {}): Json {
  return {
    subject_id: 5,
    subject_name: "Chemistry",
    exam_board: "CIE",
    grade_scale: "9-1",
    score: 60,
    predicted_grade: "5",
    status: "on_track",
    verdict: { status: "needs_attention", headline: "h", reason_topics: [], next_step: "n" },
    averaging_score: null,
    averaging_grade: null,
    marked_piece_count: 3,
    direction: "up",
    month_delta: null,
    topics_with_evidence: 1,
    topic_count: 2,
    homework_assignment_count: null,
    is_updating: false,
    calculation_failed: false,
    topics: [],
    weak_topics: [],
    ...over,
  };
}

const verdict = (status: string) => ({ status, headline: "h", reason_topics: [], next_step: "n" });

function stub(o: StubOpts = {}) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      calls.push(url.pathname);
      const m = init?.method ?? "GET";
      if (url.pathname === "/api/v1/readiness/students/2") {
        if (o.readinessStatus && o.readinessStatus !== 200)
          return json({ detail: "x" }, o.readinessStatus);
        return json({
          student_id: 2,
          student_name: "Sara",
          subjects: o.subjects ?? [subject()],
        });
      }
      if (url.pathname === "/api/v1/readiness/students/3")
        return json({ student_id: 3, student_name: "Omar", subjects: [] });
      if (m === "POST" && url.pathname === "/api/v1/observations")
        return o.postObservation ? o.postObservation() : json({ id: 1 });
      if (m === "POST" && url.pathname.endsWith("/seed-readiness"))
        return o.postSeed ? o.postSeed() : json({ seeded: 1 });
      if (url.pathname.endsWith("/erasure")) return json(o.erasure?.() ?? null);
      if (url.pathname.endsWith("/redos")) return json(o.redos ?? []);
      if (url.pathname.endsWith("/crm")) return json({ homework: [] });
      if (url.pathname === "/api/v1/students") return json({ items: [], limit: 500 });
      if (url.pathname.includes("/mistakes")) return json({ analysed_questions: 0 });
      if (url.pathname.endsWith("/topics"))
        return json([{ id: 9, code: "1.1", title: "Ionic bonding" }]);
      return json([]);
    }),
  );
}

function Where() {
  const l = useLocation();
  const nav = useNavigate();
  // Every distinct history entry the router has visited: arrowing must add none.
  const visits = useRef(new Set<string>());
  visits.current.add(l.key);
  return (
    <>
      <output data-testid="loc">{l.search}</output>
      <output data-testid="visits">{visits.current.size}</output>
      <button onClick={() => nav(-1)}>history back</button>
      <button onClick={() => nav("/tutor/students/3")}>go to Omar</button>
      <button onClick={() => nav(TO_UNDO)}>press the bell line</button>
    </>
  );
}

function renderPage(entry = "/tutor/students/2") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Where />
        <Routes>
          <Route path="/tutor/students/:studentId" element={<StudentDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
const tab = (name: string) => screen.findByRole("tab", { name });
const selected = () => screen.getByRole("tab", { selected: true }).textContent;
const openAccount = () => fireEvent.click(screen.getByRole("link", { name: "Account and data" }));
const backToSara = () => fireEvent.click(screen.getByRole("link", { name: "Back to Sara" }));

test("three tabs, and Summary is the default", async () => {
  stub();
  renderPage();
  expect((await screen.findAllByRole("tab")).map((t) => t.textContent)).toEqual([
    "Summary",
    "All work",
    "Notes",
  ]);
  expect(selected()).toBe("Summary");
  expect(screen.getByText("Needs attention: Chemistry")).toBeInTheDocument();
  expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Summary");
});

test.each([
  ["progress", "Summary"],
  ["summary", "Summary"],
  ["work", "All work"],
  ["notes", "Notes"],
  ["junk", "Summary"],
])("a link to ?tab=%s opens %s", async (id, label) => {
  stub();
  renderPage(`/tutor/students/2?tab=${id}&group=3`);
  await tab("Summary");
  expect(selected()).toBe(label);
});

test("?tab=about opens Account and data, with the way back to the student", async () => {
  stub();
  renderPage("/tutor/students/2?tab=about&group=3");
  expect(await screen.findByRole("heading", { name: "Account and data" })).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Account and data" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  backToSara();
  expect(selected()).toBe("Summary");
  expect(screen.getByTestId("loc")).toHaveTextContent("group=3");
  // The link that was pressed is gone: focus is on the name, not on "Back to class",
  // where a second Enter would leave the student.
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

const asked = {
  id: 1,
  status: "pending",
  scheduled_for: "2027-01-12T12:00:00Z",
  requested_role: "parent",
  created_at: "2026-12-29T12:00:00Z",
};
const TO_UNDO = "/tutor/students/2?tab=about#delete-data";

test("the bell's link lands on Undo, and again when it is pressed again", async () => {
  stub({ erasure: () => asked });
  renderPage(TO_UNDO);
  const undo = await screen.findByRole("button", { name: "Undo" });
  const place = screen.getByRole("region", { name: "Delete this student's data" });
  await waitFor(() => expect(place).toHaveFocus());
  expect(place).toContainElement(undo);
  place.blur();
  fireEvent.click(screen.getByRole("button", { name: "press the bell line" }));
  expect(place).toHaveFocus();
});

test("the bell's link shows a request made since the page was opened", async () => {
  let request: typeof asked | null = null;
  stub({ erasure: () => request });
  renderPage();
  await tab("Summary");
  openAccount();
  await screen.findByRole("button", { name: "Delete this student's data" });
  request = asked;
  fireEvent.click(screen.getByRole("button", { name: "press the bell line" }));
  expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Delete this student's data" })).toHaveFocus();
});

test("arrow keys, Home and End only move focus; Enter or a click opens the tab", async () => {
  stub();
  renderPage();
  const summaryTab = await tab("Summary");
  summaryTab.focus();
  key("ArrowRight");
  expect(screen.getByRole("tab", { name: "All work" })).toHaveFocus();
  expect(selected()).toBe("Summary");
  key("End");
  expect(screen.getByRole("tab", { name: "Notes" })).toHaveFocus();
  key("ArrowRight");
  expect(summaryTab).toHaveFocus();
  key("ArrowLeft");
  expect(screen.getByRole("tab", { name: "Notes" })).toHaveFocus();
  key("Home");
  expect(summaryTab).toHaveFocus();
  expect(selected()).toBe("Summary");
  // Opening is a click, which is what Enter and Space send to a button.
  key("ArrowRight");
  fireEvent.click(document.activeElement!);
  expect(selected()).toBe("All work");
  expect(screen.getByRole("tab", { name: "All work" })).toHaveAttribute("tabindex", "0");
  expect(summaryTab).toHaveAttribute("tabindex", "-1");
});

test("arrowing across the tabs mounts nothing and adds no history entry", async () => {
  stub();
  renderPage();
  const summaryTab = await tab("Summary");
  await waitFor(() => expect(calls.some((c) => c.includes("/mistakes"))).toBe(true));
  const before = calls.length;
  summaryTab.focus();
  key("ArrowRight");
  key("ArrowRight");
  key("ArrowRight");
  key("Home");
  expect(screen.getByTestId("visits")).toHaveTextContent("1");
  expect(screen.getByTestId("loc")).toHaveTextContent("");
  expect(screen.getByTestId("loc").textContent).toBe("");
  expect(calls).toHaveLength(before);
  expect(screen.queryByText(/Starting estimate/)).not.toBeInTheDocument();
});

test("clicking the open tab, or Summary on a bare URL, adds no history entry", async () => {
  stub();
  renderPage();
  fireEvent.click(await tab("Summary"));
  expect(screen.getByTestId("visits")).toHaveTextContent("1");
  expect(screen.getByTestId("loc").textContent).toBe("");
  fireEvent.click(screen.getByRole("tab", { name: "All work" }));
  fireEvent.click(screen.getByRole("tab", { name: "All work" }));
  expect(screen.getByTestId("visits")).toHaveTextContent("2");
});

test("only the selected tab points at a panel, because the others are not rendered", async () => {
  stub();
  renderPage();
  await tab("Summary");
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute(
    "aria-controls",
    "student-panel-summary",
  );
  for (const n of ["All work", "Notes"])
    expect(screen.getByRole("tab", { name: n })).not.toHaveAttribute("aria-controls");
});

test("switching tabs changes the URL and Back restores the previous tab", async () => {
  stub();
  renderPage("/tutor/students/2?group=3");
  fireEvent.click(await tab("Notes"));
  expect(screen.getByTestId("loc")).toHaveTextContent("tab=notes");
  expect(screen.getByTestId("loc")).toHaveTextContent("group=3");
  fireEvent.click(screen.getByRole("button", { name: "history back" }));
  expect(selected()).toBe("Summary");
});

test("an unsaved note survives a switch to another tab and back", async () => {
  stub();
  renderPage("/tutor/students/2?tab=notes");
  fireEvent.change(await screen.findByLabelText(/What did you notice/), {
    target: { value: "needs more practice" },
  });
  openAccount();
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(screen.getByLabelText(/What did you notice/)).toHaveValue("needs more practice");
});

const DELETE = /delete/i;

test("delete lives only in Account and data, and everything the old page offered is reachable", async () => {
  stub({
    redos: [
      {
        id: 1,
        work_title: "Bonding quiz",
        previous_final_marks: 3,
        previous_max_marks: 5,
        previous_questions_marked: 2,
        previous_question_count: 2,
        created_at: "2026-11-01T00:00:00Z",
        allowed_by_name: "Tutor",
      },
    ],
  });
  renderPage();
  await tab("Summary");
  // One heading or label per section the old page offered, per tab.
  const where: Record<string, RegExp[]> = {
    Summary: [
      /^Chemistry$/,
      /^Recent work$/,
      /^Contact$/,
      /^Scored by the tutor$/,
      /^Attendance$/,
      /Mistakes in Chemistry/,
    ],
    "All work": [/^Homework$/, /Attempts set aside/, /^Reports$/],
    Notes: [/Starting estimate/, /^Observations$/, /Save estimate/, /Save observation/],
  };
  const holds = async (area: HTMLElement, patterns: RegExp[], name: string) => {
    for (const p of patterns)
      expect(
        (await within(area).findAllByText(p, {}, { timeout: 2000 })).length,
        `${name}: ${p}`,
      ).toBeGreaterThan(0);
  };
  for (const [name, patterns] of Object.entries(where)) {
    fireEvent.click(screen.getByRole("tab", { name }));
    await holds(screen.getByRole("tabpanel"), patterns, name);
    expect(screen.queryAllByRole("button", { name: DELETE }), name).toHaveLength(0);
    // A real link, so it is a tab stop and Enter opens it, on every tab.
    const account = screen.getByRole("link", { name: "Account and data" });
    account.focus();
    expect(account, name).toHaveFocus();
    fireEvent.click(account);
    const area = screen.getByRole("region", { name: "Account and data" });
    await holds(
      area,
      [/^Name$/, /Download this student/, /^Messages$/, /^Linked parents$/],
      "Account and data",
    );
    expect(
      (await within(area).findAllByRole("button", { name: DELETE })).length,
      name,
    ).toBeGreaterThan(0);
    backToSara();
  }
});

test("a student that does not exist still says so", async () => {
  stub({ readinessStatus: 404 });
  renderPage();
  expect(await screen.findByText("We couldn't find that student")).toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
});

test("a closed tab asks for nothing", async () => {
  stub();
  renderPage();
  await tab("Summary");
  await waitFor(() => expect(calls.some((c) => c.includes("/mistakes"))).toBe(true));
  for (const closed of ["/reports", "/redos", "/observations", "/topics", "/erasure"])
    expect(
      calls.some((c) => c.includes(closed)),
      closed,
    ).toBe(false);
  expect(calls.some((c) => c.endsWith("/parents"))).toBe(false);
});

test("a starting estimate typed in Notes survives a trip to Account and data and back", async () => {
  stub();
  renderPage("/tutor/students/2?tab=notes");
  const topic = await screen.findByLabelText(/Topic to estimate/);
  await screen.findAllByRole("option", { name: /Ionic bonding/ });
  fireEvent.change(topic, { target: { value: "9" } });
  fireEvent.change(screen.getByLabelText(/Estimated percentage/), { target: { value: "70" } });
  openAccount();
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(screen.getByLabelText(/Estimated percentage/)).toHaveValue(70);
  await screen.findAllByRole("option", { name: /Ionic bonding/ });
  expect(screen.getByLabelText(/Topic to estimate/)).toHaveValue("9");
});

function deferred() {
  let resolve!: (r: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

test("a slow observation save is still pending after a tab switch, so it cannot be sent twice", async () => {
  const d = deferred();
  stub({ postObservation: () => d.promise });
  renderPage("/tutor/students/2?tab=notes");
  fireEvent.change(await screen.findByLabelText(/What did you notice/), {
    target: { value: "needs more practice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save observation" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Save observation/ })).toBeDisabled(),
  );
  openAccount();
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(screen.getByRole("button", { name: /Save observation/ })).toBeDisabled();
  d.resolve(json({ id: 1 }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Save observation/ })).toBeEnabled(),
  );
  expect(screen.getByLabelText(/What did you notice/)).toHaveValue("");
});

test("a failed observation save keeps its error for when the tutor comes back", async () => {
  stub({ postObservation: async () => json({ detail: "no" }, 500) });
  renderPage("/tutor/students/2?tab=notes");
  fireEvent.change(await screen.findByLabelText(/What did you notice/), {
    target: { value: "needs more practice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save observation" }));
  await screen.findByText("Could not save the observation.");
  openAccount();
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(screen.getByText("Could not save the observation.")).toBeInTheDocument();
  expect(screen.getByLabelText(/What did you notice/)).toHaveValue("needs more practice");
});

test("a slow estimate save stays pending across a tab switch, then says it saved", async () => {
  const d = deferred();
  stub({ postSeed: () => d.promise });
  renderPage("/tutor/students/2?tab=notes");
  await screen.findAllByRole("option", { name: /Ionic bonding/ });
  fireEvent.change(screen.getByLabelText(/Topic to estimate/), { target: { value: "9" } });
  fireEvent.change(screen.getByLabelText(/Estimated percentage/), { target: { value: "70" } });
  fireEvent.click(screen.getByRole("button", { name: "Save estimate" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Save estimate/ })).toBeDisabled());
  openAccount();
  d.resolve(json({ seeded: 1 }));
  await waitFor(() => expect(calls.filter((c) => c.endsWith("/seed-readiness"))).toHaveLength(1));
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(await screen.findByText("Estimate saved.")).toBeInTheDocument();
});

test("a failed estimate save is still reported after a tab switch", async () => {
  stub({ postSeed: async () => json({ detail: "no" }, 500) });
  renderPage("/tutor/students/2?tab=notes");
  await screen.findAllByRole("option", { name: /Ionic bonding/ });
  fireEvent.change(screen.getByLabelText(/Topic to estimate/), { target: { value: "9" } });
  fireEvent.change(screen.getByLabelText(/Estimated percentage/), { target: { value: "70" } });
  fireEvent.click(screen.getByRole("button", { name: "Save estimate" }));
  await screen.findByText("Could not save the estimate.");
  openAccount();
  backToSara();
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(screen.getByText("Could not save the estimate.")).toBeInTheDocument();
});

test("moving to another student starts with empty drafts", async () => {
  stub();
  renderPage("/tutor/students/2?tab=notes");
  fireEvent.change(await screen.findByLabelText(/What did you notice/), {
    target: { value: "about Sara" },
  });
  fireEvent.click(screen.getByRole("button", { name: "go to Omar" }));
  await screen.findByRole("heading", { name: "Omar" });
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  expect(await screen.findByLabelText(/What did you notice/)).toHaveValue("");
});

/* The facts speak the shared readiness vocabulary (StatusBadge, the subject
   card's grade rules, DirectionMark), never words of their own. */
const summary = () => screen.getByTestId("student-summary");

test("summary keeps at risk apart from needs attention, most urgent first", async () => {
  stub({
    subjects: [
      subject({ subject_id: 5, subject_name: "Chemistry", verdict: verdict("needs_attention") }),
      subject({ subject_id: 6, subject_name: "Physics", verdict: verdict("at_risk") }),
      subject({ subject_id: 7, subject_name: "Maths", verdict: verdict("on_track") }),
    ],
  });
  renderPage();
  await tab("Summary");
  const lines = within(summary())
    .getAllByTestId("summary-attention")
    .map((e) => e.textContent);
  expect(lines).toEqual(["At risk: Physics", "Needs attention: Chemistry"]);
  expect(within(summary()).getByText("At risk: Physics")).toHaveClass("text-risk-600");
  expect(within(summary()).getByText("Needs attention: Chemistry")).toHaveClass("text-warn-700");
  expect(
    within(summary()).queryByText(/Maths$/, { selector: "[data-testid=summary-attention]" }),
  ).toBeNull();
});

test("summary grade follows the subject card: failed, updating, no boundaries, no score", async () => {
  stub({
    subjects: [
      subject({ subject_id: 1, subject_name: "Failed", calculation_failed: true }),
      subject({ subject_id: 2, subject_name: "Busy", is_updating: true }),
      subject({ subject_id: 3, subject_name: "Unbounded", predicted_grade: null }),
      subject({ subject_id: 4, subject_name: "Empty", score: null, predicted_grade: null }),
      subject({ subject_id: 8, subject_name: "Fine" }),
    ],
  });
  renderPage();
  await tab("Summary");
  const line = (n: string) => within(summary()).getByTestId(`summary-subject-${n}`).textContent;
  expect(line("Failed")).toContain("Couldn't be calculated right now");
  expect(line("Failed")).not.toContain("grade5");
  expect(line("Busy")).toContain("grade5");
  expect(line("Busy")).toContain("Updating…");
  expect(line("Unbounded")).toContain("No grade boundaries set");
  expect(line("Unbounded")).not.toContain("No grade yet");
  expect(line("Empty")).toContain("No grade yet");
  expect(line("Fine")).toContain("grade5");
  expect(line("Fine")).not.toContain("Updating");
});

test("summary direction is the shared mark, and absent when there is no trend", async () => {
  stub({
    subjects: [
      subject({ subject_id: 1, subject_name: "Up", direction: "up" }),
      subject({ subject_id: 2, subject_name: "Flat", direction: "flat" }),
      subject({ subject_id: 3, subject_name: "None", direction: null }),
    ],
  });
  renderPage();
  await tab("Summary");
  const s = within(summary());
  expect(within(s.getByTestId("summary-subject-Up")).getByRole("img")).toHaveAccessibleName(
    "Trending up",
  );
  expect(within(s.getByTestId("summary-subject-Flat")).getByRole("img")).toHaveAccessibleName(
    "Trending flat",
  );
  expect(within(s.getByTestId("summary-subject-None")).queryByRole("img")).toBeNull();
  expect(summary().textContent).not.toMatch(/going up|steady|going down/);
});

test("the way back from a student opened from Students is Students", async () => {
  stub();
  renderPage();
  expect(await screen.findByRole("link", { name: "Students" })).toHaveAttribute(
    "href",
    "/tutor/students",
  );
});
