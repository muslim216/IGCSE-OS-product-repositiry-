import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import StudentDetailPage from "../tutor/StudentDetailPage";
import { groupColour } from "../lib/groupColour";

// The tutor's own time zone, or none to use the browser's.
const zone = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../auth/AuthContext", async (original) => ({
  ...(await original<typeof import("../auth/AuthContext")>()),
  useMyTimezone: () => zone.value,
}));

/* What a tutor reads on one student's page (T-137): the facts at the top, the
   homework list in the tutor's words, and who can be reached. Anything not
   measured, not set or not loaded says so, and never reads as 0 (PROD-2). */

type Json = Record<string, unknown>;
const NOW = new Date("2026-12-25T09:00:00Z");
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
    verdict: { status: "on_track", reason_topics: [], next_step: "n" },
    averaging_score: 77.6,
    averaging_grade: "7",
    marked_piece_count: 9,
    direction: null,
    month_delta: null,
    topics_with_evidence: 1,
    topic_count: 2,
    homework_assignment_count: 12,
    homework_submitted_count: 11,
    is_updating: false,
    calculation_failed: false,
    topics: [],
    weak_topics: [],
    ...over,
  };
}

let nextId = 1;
function piece(title: string, over: Json = {}): Json {
  return {
    assignment_id: nextId++,
    title,
    status: "published",
    due_at: "2026-12-20T12:00:00Z",
    submission_status: null,
    redo_asked: false,
    total_final: null,
    total_max: 41,
    ...over,
  };
}

const contact = (over: Json = {}) => ({
  id: 1,
  channel: "email",
  address: "sara@example.com",
  confirmed_at: "2026-11-01T00:00:00Z",
  confirmed_by_id: 1,
  suppressed_at: null,
  suppressed_reason: null,
  ...over,
});

type Opts = {
  subjects?: Json[];
  homework?: Json[];
  crm?: () => Response | Promise<Response>;
  contacts?: () => Response;
  roster?: () => Response;
};

function open(o: Opts = {}, entry = "/tutor/students/2") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://localhost");
      if (pathname === "/api/v1/readiness/students/2")
        return json({ student_id: 2, student_name: "Sara Ali", subjects: o.subjects ?? [] });
      if (pathname === "/api/v1/students/2/crm")
        return o.crm ? o.crm() : json({ homework: o.homework ?? [] });
      if (pathname === "/api/v1/students/2/contacts") return o.contacts ? o.contacts() : json([]);
      if (pathname === "/api/v1/students")
        return o.roster ? o.roster() : json({ items: [], limit: 500, truncated: false });
      if (pathname.endsWith("/mistakes")) return json({ analysed_questions: 0 });
      if (pathname.endsWith("/attendance")) return json({ classes: [] });
      return json([]);
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/tutor/students/:studentId" element={<StudentDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  zone.value = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const facts = (name = "Chemistry") => screen.findByTestId(`summary-subject-${name}`);
/** A section of the page, found by its heading. */
const section = async (name: string) =>
  (await screen.findByRole("heading", { name })).closest("section")!;

/* The header */

test("the header names the student, their classes in the class colours, and the way back", async () => {
  const { container } = open({
    roster: () =>
      json({
        items: [
          { id: 9, name: "Someone else", classes: [{ group_id: 8, group_name: "Year 9 Science" }] },
          {
            id: 2,
            name: "Sara Ali",
            classes: [
              { group_id: 4, group_name: "Year 10 Chemistry" },
              { group_id: 7, group_name: "Year 11 Physics" },
            ],
          },
        ],
        limit: 500,
        truncated: false,
      }),
  });
  expect(await screen.findByRole("heading", { level: 1, name: "Sara Ali" })).toHaveTextContent(
    "SA",
  );
  for (const [id, name] of [
    [4, "Year 10 Chemistry"],
    [7, "Year 11 Physics"],
  ] as const) {
    expect(await screen.findByText(name)).toBeInTheDocument();
    expect(container.querySelector(`[data-swatch="${groupColour(id)}"]`)).not.toBeNull();
  }
  expect(screen.queryByText("Year 9 Science")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Students" })).toHaveAttribute("href", "/tutor/students");
  expect(screen.getByRole("link", { name: "Parent updates" })).toHaveAttribute(
    "href",
    "/tutor/settings#messages",
  );
});

test("a tutor who came from a class goes back to that class", async () => {
  open({}, "/tutor/students/2?group=4");
  expect(await screen.findByRole("link", { name: "Back to class" })).toHaveAttribute(
    "href",
    "/tutor/groups/4/students",
  );
});

/* The facts */

test("the average says how many pieces it rests on, and handed in says out of how many", async () => {
  open({ subjects: [subject()] });
  const row = await facts();
  expect(row).toHaveTextContent("Average78%from 9 marked pieces");
  expect(row).toHaveTextContent("Handed in11of 12 set");
  expect(row).toHaveTextContent("Predicted grade5");
  // The data doesn't say when work came in, so there is no "on time" to show.
  expect(screen.queryByText(/on time/i)).not.toBeInTheDocument();
});

test("one marked piece is one piece, and everything handed in is all of it", async () => {
  open({
    subjects: [
      subject({ marked_piece_count: 1, homework_assignment_count: 4, homework_submitted_count: 4 }),
    ],
  });
  const row = await facts();
  expect(row).toHaveTextContent("from 1 marked piece");
  expect(row).not.toHaveTextContent("pieces");
  expect(row).toHaveTextContent("Handed in4of 4 set");
});

test.each([[null], [undefined]])("nothing marked or set (%s) is no data, never 0", async (none) => {
  open({
    subjects: [
      subject({
        score: null,
        predicted_grade: null,
        averaging_score: none,
        marked_piece_count: 0,
        homework_assignment_count: none,
        homework_submitted_count: none,
      }),
    ],
  });
  const row = await facts();
  expect(row).toHaveTextContent(/Average– No data yetHanded in– No data yet/);
  expect(row).toHaveTextContent("No grade yet");
  expect(row.textContent).not.toMatch(/\d/);
});

test("a real 0 is shown as 0: homework was set and none came in", async () => {
  open({
    subjects: [
      subject({
        averaging_score: 0,
        marked_piece_count: 1,
        homework_assignment_count: 3,
        homework_submitted_count: 0,
      }),
    ],
  });
  const row = await facts();
  expect(row).toHaveTextContent("Average0%from 1 marked piece");
  expect(row).toHaveTextContent("Handed in0of 3 set");
});

test("two subjects each keep their own facts, named", async () => {
  open({
    subjects: [
      subject(),
      subject({
        subject_id: 6,
        subject_name: "Physics",
        averaging_score: 41,
        predicted_grade: "3",
      }),
    ],
  });
  expect(await facts("Chemistry")).toHaveTextContent("ChemistryAverage78%");
  expect(await facts("Physics")).toHaveTextContent("PhysicsAverage41%");
});

/* The homework list */

const STATES: [string, Json, string, string][] = [
  ["signed off", { submission_status: "finalized", total_final: 31 }, "Returned", "31/41"],
  ["marked alone", { submission_status: "auto_finalized", total_final: 0 }, "Returned", "0/41"],
  ["just in", { submission_status: "submitted" }, "Being marked", "No mark yet"],
  ["marking", { submission_status: "marking" }, "Being marked", "No mark yet"],
  // A draft total must never show, even if one were sent.
  [
    "draft",
    { submission_status: "ai_marked", total_final: 30 },
    "Ready for you to check",
    "No mark yet",
  ],
  [
    "review",
    { submission_status: "needs_review", total_final: 9 },
    "Ready for you to check",
    "No mark yet",
  ],
  ["failed", { submission_status: "ai_failed" }, "Avora couldn't mark this", "No mark yet"],
  ["redo", { redo_asked: true }, "Asked to redo", "No mark yet"],
  ["overdue", {}, "Not handed in", "No mark yet"],
  ["later", { due_at: "2026-12-28T12:00:00Z" }, "Due Mon 28 Dec", "No mark yet"],
  ["closed", { due_at: "2026-12-28T12:00:00Z", status: "closed" }, "Not handed in", "No mark yet"],
  ["no date", { due_at: null }, "Not handed in yet", "No mark yet"],
  [
    "no paper",
    { submission_status: "finalized", total_final: 0, total_max: 0 },
    "Returned",
    "No mark yet",
  ],
];

test.each(STATES)("homework that is %s says so", async (title, over, state, mark) => {
  open({ homework: [piece(title, over)] }, "/tutor/students/2?tab=work");
  const row = (await screen.findByRole("link", { name: title })).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(cells.map((c) => c.textContent).slice(1)).toEqual([state, mark]);
});

test("a due day is the tutor's own, not the browser's", async () => {
  zone.value = "Asia/Kathmandu";
  open(
    { homework: [piece("Late at night", { due_at: "2026-12-27T19:00:00Z" })] },
    "/tutor/students/2?tab=work",
  );
  const row = (await screen.findByRole("link", { name: "Late at night" })).closest("tr")!;
  // 00:45 on the 28th there.
  expect(row).toHaveTextContent("Due Mon 28 Dec");
});

test("the list is headed Homework, says how far back it goes, and links each piece", async () => {
  open(
    { homework: [piece("Lesson 2", { assignment_id: 77 }), piece("Undated", { due_at: null })] },
    "/tutor/students/2?tab=work",
  );
  const area = await section("Homework");
  const link = await within(area).findByRole("link", { name: "Lesson 2" });
  expect(within(area).getByText(/last 20/)).toBeInTheDocument();
  expect(
    within(area)
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Work", "Due", "State", "Mark"]);
  expect(link).toHaveAttribute("href", "/tutor/assignments/77");
  expect(link.closest("tr")).toHaveTextContent("Sun 20 Dec");
  expect(within(area).getByText("No due date")).toBeInTheDocument();
});

test("on a phone the table wraps instead of scrolling sideways", async () => {
  open(
    { homework: [piece("Averyveryverylongfilename_without_a_space")] },
    "/tutor/students/2?tab=work",
  );
  const table = await screen.findByRole("table");
  expect(table.className).not.toMatch(/min-w/);
  expect(table.closest("[class*='overflow-x']")).toBeNull();
  // The title alone breaks anywhere: "31/41" and "Returned" stay whole.
  const title = within(table).getByRole("rowheader");
  expect(title.className).toContain("[overflow-wrap:anywhere]");
  expect(table.className).not.toContain("overflow-wrap");
});

test("recent work is the first three of that list, with a way to the rest", async () => {
  open({
    homework: [
      piece("One", { submission_status: "finalized", total_final: 31 }),
      piece("Two", { submission_status: "submitted" }),
      piece("Three"),
      piece("Four"),
    ],
  });
  const area = await section("Recent work");
  expect(await within(area).findByRole("link", { name: "One" })).toBeInTheDocument();
  expect(area).toHaveTextContent("31/41");
  expect(area).toHaveTextContent("Being marked");
  expect(within(area).getByRole("link", { name: "Three" })).toBeInTheDocument();
  expect(within(area).queryByText("Four")).not.toBeInTheDocument();
  fireEvent.click(within(area).getByRole("link", { name: "All work" }));
  // The link went with the tab it was in: focus is on what it opened.
  const opened = screen.getByRole("tab", { selected: true });
  expect(opened).toHaveTextContent("All work");
  expect(opened).toHaveFocus();
});

test.each([
  ["/tutor/students/2", "Recent work"],
  ["/tutor/students/2?tab=work", "Homework"],
])("%s: no homework says none, and a failed load never does", async (entry, heading) => {
  const first = open({}, entry);
  expect(
    await within(await section(heading)).findByText("No homework set yet."),
  ).toBeInTheDocument();
  first.unmount();

  // Including a 200 that isn't the record.
  for (const broken of [() => json({ detail: "x" }, 500), () => json([])]) {
    let fails = true;
    const page = open(
      { crm: () => (fails ? broken() : json({ homework: [piece("Back")] })) },
      entry,
    );
    const area = await section(heading);
    expect(await within(area).findByRole("alert")).toHaveTextContent("The homework didn't load.");
    expect(within(area).queryByText("No homework set yet.")).not.toBeInTheDocument();
    fails = false;
    fireEvent.click(within(area).getByRole("button", { name: "Try again" }));
    expect(await within(area).findByRole("link", { name: "Back" })).toBeInTheDocument();
    page.unmount();
  }
});

test("homework still loading says so rather than showing none", async () => {
  open({ crm: () => new Promise<Response>(() => {}) });
  const area = await section("Recent work");
  expect(within(area).getByRole("status", { name: "Loading homework" })).toBeInTheDocument();
  expect(within(area).queryByText("No homework set yet.")).not.toBeInTheDocument();
});

/* Contact */

test("the contact box shows each address and whether it is confirmed, and the linked parents", async () => {
  open({
    contacts: () =>
      json([
        {
          user_id: 2,
          name: "Sara Ali",
          role: "student",
          contacts: [
            contact(),
            contact({ id: 2, channel: "whatsapp", address: "+97450000000", confirmed_at: null }),
          ],
        },
        {
          user_id: 30,
          name: "Mona Ali",
          role: "parent",
          contacts: [
            contact({
              id: 3,
              address: "mona@example.com",
              suppressed_at: "2026-12-01T00:00:00Z",
              suppressed_reason: "bounced",
            }),
          ],
        },
        { user_id: 31, name: "Omar Ali", role: "parent", contacts: [] },
      ]),
  });
  const area = await section("Contact");
  const row = async (t: string) => (await within(area).findByText(t)).closest("li")!;
  expect(await row("sara@example.com")).toHaveTextContent(/Confirmed$/);
  expect(await row("+97450000000")).toHaveTextContent(/Not confirmed yet$/);
  expect(await row("mona@example.com")).toHaveTextContent("Not arriving: the address doesn't work");
  expect(await row("mona@example.com")).not.toHaveTextContent("Confirmed");
  expect(within(area).getByText("Omar Ali").parentElement).toHaveTextContent("Parent");
  expect(within(area).getByText("No number or email yet.")).toBeInTheDocument();
  expect(within(area).queryByText("No parent is linked.")).not.toBeInTheDocument();
  const change = within(area).getByRole("link", { name: "Change contact details" });
  change.focus();
  fireEvent.click(change);
  expect(await screen.findByRole("region", { name: "Account and data" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Account and data" })).toHaveFocus();
});

test("no linked parent is said, and a failed contact load never says it", async () => {
  const me = [{ user_id: 2, name: "Sara Ali", role: "student", contacts: [] }];
  const first = open({ contacts: () => json(me) });
  expect(await within(await section("Contact")).findByText("No parent is linked.")).toBeVisible();
  first.unmount();

  // A 200 that isn't the list is a failed load too.
  const odd = open({ contacts: () => json({ detail: "x" }) });
  expect(await within(await section("Contact")).findByRole("alert")).toBeInTheDocument();
  odd.unmount();

  let fails = true;
  open({ contacts: () => (fails ? json({ detail: "x" }, 500) : json(me)) });
  const area = await section("Contact");
  expect(await within(area).findByRole("alert")).toHaveTextContent(
    "The contact details didn't load.",
  );
  expect(within(area).queryByText("No parent is linked.")).not.toBeInTheDocument();
  fails = false;
  fireEvent.click(within(area).getByRole("button", { name: "Try again" }));
  expect(await within(area).findByText("No parent is linked.")).toBeInTheDocument();
});
