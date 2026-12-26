import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import HomeworkPage from "../tutor/HomeworkPage";
import StudentsPage from "../tutor/StudentsPage";
import { formatDate } from "../lib/dates";
import { groupColour } from "../lib/groupColour";
import { axeViolations } from "./axe";

/* The cross-class Homework and Students lists (9.3c). What has to hold: a failed
   load never reads as "none yet", absent data is worded rather than shown as 0,
   a cut-off list says so (on the server's word, not a number mirrored here), and
   the student search can tell "no students" from "no match". */

const homework = (over: object) => ({
  id: 1,
  title: "Bonding worksheet",
  status: "published",
  due_at: "2026-10-12T10:00:00Z",
  created_at: "2026-10-01T10:00:00Z",
  group_id: 4,
  group_name: "Chem Y10",
  subject_name: "Chemistry",
  enrolled_count: 5,
  submitted_count: 3,
  marked_count: 2,
  ...over,
});

const inClass = (group_id: number, group_name: string, over: object = {}) => ({
  group_id,
  group_name,
  subject_id: 50 + group_id,
  subject_name: "Chemistry",
  last_homework: null,
  average: null,
  recent: [],
  ...over,
});

const student = (id: number, name: string, classes: string[], over: object = {}) => ({
  id,
  name,
  classes: classes.map((c, i) => inClass(i + 1, c)),
  parent: "none",
  erasure_scheduled_for: null,
  ...over,
});

const list = (items: object[], over: object = {}) => ({
  items,
  truncated: false,
  limit: 200,
  ...over,
});

function serve(path: string, body: unknown, extra: Record<string, unknown> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname in extra)
        return new Response(JSON.stringify(extra[url.pathname]), { status: 200 });
      if (url.pathname !== path) return new Response(JSON.stringify([]), { status: 200 });
      return body === "fail"
        ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function renderPage(page: React.ReactElement, at = "/") {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[at]}>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// --- Homework ----------------------------------------------------------------

test("homework shows a loading state, then its rows linking to the assignment", async () => {
  serve("/api/v1/assignments", list([homework({})]));
  renderPage(<HomeworkPage />);
  expect(screen.getByRole("status", { name: "Loading homework" })).toBeInTheDocument();
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(link).toHaveAttribute("href", "/tutor/assignments/1");
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  const row = within(link);
  expect(row.getByText(/Chem Y10/)).toBeInTheDocument();
  expect(row.getByText("3 of 5 handed in · 2 marked")).toBeInTheDocument();
  // The same words the class homework tab uses.
  expect(row.getByText("Published")).toBeInTheDocument();
});

test("homework with no due date and no students says so instead of printing zeros", async () => {
  serve(
    "/api/v1/assignments",
    list([homework({ due_at: null, enrolled_count: 0, submitted_count: 0, marked_count: 0 })]),
  );
  renderPage(<HomeworkPage />);
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(within(link).getByText(/No due date/)).toBeInTheDocument();
  expect(within(link).getByText("No students yet")).toBeInTheDocument();
  expect(link.textContent).not.toMatch(/0 of 0/);
});

test("a published homework nobody has handed in yet shows a real zero", async () => {
  serve(
    "/api/v1/assignments",
    list([homework({ enrolled_count: 4, submitted_count: 0, marked_count: 0 })]),
  );
  renderPage(<HomeworkPage />);
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(within(link).getByText("0 of 4 handed in · 0 marked")).toBeInTheDocument();
});

test("a draft shows its status, not hand-in counts", async () => {
  serve(
    "/api/v1/assignments",
    list([homework({ status: "review", enrolled_count: 5, submitted_count: 0, marked_count: 0 })]),
  );
  renderPage(<HomeworkPage />);
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(within(link).getByText("Check the questions")).toBeInTheDocument();
  expect(link.textContent).not.toMatch(/handed in/);
});

test("no homework points at Classes, where it is set", async () => {
  serve("/api/v1/assignments", list([]));
  renderPage(<HomeworkPage />);
  expect(await screen.findByText("No homework yet")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Classes" })).toHaveAttribute(
    "href",
    "/tutor/classes",
  );
});

test("a failed homework load is an error with a retry, not an empty list", async () => {
  serve("/api/v1/assignments", "fail");
  renderPage(<HomeworkPage />);
  expect(await screen.findByText("Couldn't load your homework")).toBeInTheDocument();
  expect(screen.queryByText("No homework yet")).not.toBeInTheDocument();
});

test("a truncated homework list says so, naming the server's cap", async () => {
  serve(
    "/api/v1/assignments",
    list([homework({ id: 1, title: "HW 1" })], { truncated: true, limit: 150 }),
  );
  renderPage(<HomeworkPage />);
  await screen.findByRole("link", { name: /HW 1\b/ });
  expect(screen.getByText(/Showing the 150 most recent/)).toBeInTheDocument();
});

test("a list that is exactly full but not truncated carries no cut-off note", async () => {
  serve("/api/v1/assignments", list([homework({})], { truncated: false, limit: 1 }));
  renderPage(<HomeworkPage />);
  await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(screen.queryByText(/Showing the/)).not.toBeInTheDocument();
});

test("a long unbroken class name wraps instead of overflowing", async () => {
  serve("/api/v1/assignments", list([homework({ group_name: "A".repeat(80) })]));
  renderPage(<HomeworkPage />);
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  expect(within(link).getByText(/AAAA/).className).toContain("break-words");
});

test("the due date is read in the organization's zone, near midnight", async () => {
  // 23:30 UTC on the 12th is already the 13th in Dubai (UTC+4).
  const due = "2026-10-12T23:30:00Z";
  const inDubai = formatDate(due, "Asia/Dubai");
  const inUtc = formatDate(due, "UTC");
  expect(inDubai).not.toEqual(inUtc);
  serve("/api/v1/assignments", list([homework({ due_at: due })]), {
    "/api/v1/me/organization": { id: 1, name: "Org", timezone: "Asia/Dubai" },
  });
  renderPage(<HomeworkPage />);
  const link = await screen.findByRole("link", { name: /Bonding worksheet/ });
  await vi.waitFor(() => expect(link.textContent).toContain(`Due ${inDubai}`));
  expect(link.textContent).not.toContain(`Due ${inUtc}`);
});

// --- Students ----------------------------------------------------------------

const STUDENTS = "/api/v1/students";

/** The one row for a student, or the one of theirs in that group. */
function rowOf(name: string, group?: string): HTMLElement {
  const rows = screen
    .getAllByRole("row")
    .filter((r) => within(r).queryByRole("link", { name }) !== null)
    .filter((r) => !group || within(r).queryByText(group) !== null);
  expect(rows).toHaveLength(1);
  return rows[0];
}

const names = () => screen.getAllByRole("rowheader").map((h) => within(h).getByRole("link"));

/** Ann as the only student, in one class with these facts. */
async function showAnn(facts: object, over: object = {}) {
  serve(
    STUDENTS,
    list([student(7, "Ann", [], { classes: [inClass(1, "Chem A", facts)], ...over })]),
  );
  renderPage(<StudentsPage />);
  await screen.findByRole("link", { name: "Ann" });
  return rowOf("Ann");
}

test("a student has one row for each group, linking to them in that subject", async () => {
  serve(STUDENTS, list([student(7, "Ann", ["Chem A", "Chem B"]), student(9, "Ben", ["Chem A"])]));
  renderPage(<StudentsPage />);
  expect(screen.getByRole("status", { name: "Loading students" })).toBeInTheDocument();
  expect(await screen.findAllByRole("link", { name: "Ann" })).toHaveLength(2);
  expect(names().map((l) => l.getAttribute("href"))).toEqual([
    "/tutor/students/7?group=1&subject=51",
    "/tutor/students/7?group=2&subject=52",
    "/tutor/students/9?group=1&subject=51",
  ]);
  expect(rowOf("Ann", "Chem B").querySelector("[data-swatch]")).toHaveAttribute(
    "data-swatch",
    groupColour(2),
  );
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
    "Student",
    "Group",
    "Last homework",
    "Average",
    "Last 5",
    "Parent",
  ]);
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  expect(screen.getByText("2 students in 2 groups")).toBeInTheDocument();
  expect(
    screen.getByText("Averages count only marks that have been returned."),
  ).toBeInTheDocument();
});

describe("last homework, on Saturday 26 December", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T10:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const late = (due: string) => ({ state: "not_handed_in", due_at: due });
  test.each([
    [null, "No homework yet"],
    [{ state: "returned", awarded: 36, available: 41 }, "Returned · 36/41"],
    [{ state: "returned", awarded: 0, available: 41 }, "Returned · 0/41"],
    [{ state: "returned" }, "Returned"],
    [{ state: "to_check" }, "Handed in · ready for you to check"],
    [{ state: "marking" }, "Handed in · being marked"],
    [{ state: "redo", due_at: "2026-12-01T10:00:00Z" }, "Asked to redo"],
    [{ state: "not_handed_in" }, "Not handed in yet"],
    [late("2026-12-28T10:00:00Z"), "Due Mon 28 Dec"],
    [late("2027-01-04T10:00:00Z"), "Due Mon 4 Jan 2027"],
    [late("2026-12-26T18:00:00Z"), "Due today"],
    [late("2026-12-26T08:00:00Z"), "Due today"],
    [late("2026-12-25T23:00:00Z"), "Not handed in · 1 day late"],
    [late("2026-12-24T10:00:00Z"), "Not handed in · 2 days late"],
  ])("%j reads %s", async (homework, words) => {
    const last_homework = homework && { due_at: null, awarded: null, available: null, ...homework };
    const row = await showAnn({ last_homework });
    const said = await within(row).findByText(words);
    // Only late work is in red.
    expect(said.classList.contains("text-risk-600")).toBe(/ late$/.test(words));
  });

  test("the day is the tutor's own, not the browser's", async () => {
    serve(
      STUDENTS,
      list([
        student(7, "Ann", [], {
          classes: [
            inClass(1, "Chem A", {
              last_homework: {
                ...late("2026-12-27T20:30:00Z"),
                awarded: null,
                available: null,
              },
            }),
          ],
        }),
      ]),
      { "/api/v1/me/organization": { timezone: "Asia/Dubai" } },
    );
    renderPage(<StudentsPage />);
    // Half past midnight on Monday in Dubai.
    expect(await screen.findByText("Due Mon 28 Dec")).toBeInTheDocument();
  });
});

test("the average and the last five are figures, a bar for each mark", async () => {
  const row = await showAnn({ average: 76.2, recent: [70, 74.4, 81, 0, 80] });
  expect(within(row).getByText("76%")).toBeInTheDocument();
  const bars = within(row).getByRole("img", {
    name: "Last 5 marks: 70, 74, 81, 0 and 80 percent",
  });
  expect(bars.children).toHaveLength(5);
  // A real nought is still there to be seen.
  expect(bars.children[3]).toHaveStyle({ height: "2px" });
});

test("fewer than five marks draws only those", async () => {
  const row = await showAnn({ average: 50, recent: [50] });
  const bars = within(row).getByRole("img", { name: "Last mark: 50 percent" });
  expect(bars.children).toHaveLength(1);
});

test("no returned work says so and never shows a nought or a bar", async () => {
  const row = await showAnn({});
  expect(within(row).getAllByText("No marks yet").length).toBeGreaterThan(0);
  expect(within(row).queryByRole("img")).not.toBeInTheDocument();
  expect(row.textContent).not.toMatch(/0/);
});

test.each([
  ["linked", "Linked"],
  ["invited", "Invite sent"],
  ["none", "Not invited"],
  [null, "Not shown"],
])("parent %s reads %s", async (parent, words) => {
  const row = await showAnn({}, { parent });
  expect(within(row).getByText(words)).toBeInTheDocument();
});

test("a student waiting to be deleted says when, and nothing about their work", async () => {
  const when = "2027-01-07T11:00:00Z";
  serve(
    STUDENTS,
    list([
      student(7, "Ann", ["Chem A"], { erasure_scheduled_for: when, parent: null }),
      student(9, "Ben", ["Chem A"]),
    ]),
  );
  renderPage(<StudentsPage />);
  // The way to the undo, so the name stays a link.
  expect(await screen.findByRole("link", { name: "Ann" })).toHaveAttribute(
    "href",
    "/tutor/students/7?group=1&subject=51",
  );
  const ann = rowOf("Ann");
  expect(within(ann).getByText(`To be deleted on ${formatDate(when)}`)).toBeInTheDocument();
  expect(within(ann).getByText("Chem A")).toBeInTheDocument();
  // Blank, which is not the same as having no homework or no marks.
  expect(within(ann).getAllByText("Not shown")).toHaveLength(4);
  expect(ann).not.toHaveTextContent(/No marks yet|No homework yet|Not invited/);
  expect(screen.getAllByText(/To be deleted/)).toHaveLength(1);
});

const threeGroups = () =>
  list([student(7, "Ann", ["Chem A", "Chem B"]), student(9, "Ben", ["Chem A"])]);

/** What the browser's address bar and Back button would be. */
function Address() {
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="address">{useLocation().search}</span>
      <button onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
}

test("a group filters the rows and sits in the address, so Back undoes it", async () => {
  serve(STUDENTS, threeGroups());
  renderPage(
    <>
      <StudentsPage />
      <Address />
    </>,
  );
  const address = () => screen.getByTestId("address").textContent;
  await screen.findAllByRole("link", { name: "Ann" });
  const filter = within(screen.getByRole("group", { name: "Group" }));
  expect(filter.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "All groups",
    "Chem A",
    "Chem B",
  ]);
  const asked = vi.mocked(fetch).mock.calls.length;
  fireEvent.click(filter.getByRole("button", { name: "Chem B" }));
  expect(address()).toBe("?group=2");
  expect(filter.getByRole("button", { name: "Chem B" })).toHaveAttribute("aria-pressed", "true");
  expect(names()).toHaveLength(1);
  expect(rowOf("Ann", "Chem B")).toBeInTheDocument();
  expect(liveText()).toBe("1 student");
  // Choosing it again adds no step for Back.
  fireEvent.click(filter.getByRole("button", { name: "Chem B" }));
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  expect(address()).toBe("");
  expect(names()).toHaveLength(3);
  fireEvent.click(filter.getByRole("button", { name: "Chem A" }));
  fireEvent.click(filter.getByRole("button", { name: "All groups" }));
  expect(address()).toBe("");
  expect(names()).toHaveLength(3);
  // Only ever the rows already here: the server is asked nothing.
  expect(vi.mocked(fetch).mock.calls).toHaveLength(asked);
});

test.each(["999", "abc", ""])("group %j is none of theirs, so every group shows", async (id) => {
  serve(STUDENTS, threeGroups());
  renderPage(<StudentsPage />, `/tutor/students?group=${id}`);
  await screen.findAllByRole("link", { name: "Ann" });
  expect(names()).toHaveLength(3);
  expect(screen.getByRole("button", { name: "All groups" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
  expect(urls.filter((u) => /group=|groups\/\w/.test(u))).toEqual([]);
});

const liveText = () =>
  screen.getAllByRole("status").find((s) => s.getAttribute("aria-live") === "polite")?.textContent;

test("search filters by name and counts students, not rows", async () => {
  serve(STUDENTS, threeGroups());
  renderPage(<StudentsPage />);
  await screen.findAllByRole("link", { name: "Ann" });
  fireEvent.change(screen.getByLabelText("Find a student"), { target: { value: "  aNN " } });
  expect(screen.queryByRole("link", { name: "Ben" })).not.toBeInTheDocument();
  expect(names()).toHaveLength(2);
  expect(liveText()).toBe("1 student matches");
  // Only spaces is not a search: everyone stays listed.
  fireEvent.change(screen.getByLabelText("Find a student"), { target: { value: "   " } });
  expect(names()).toHaveLength(3);
});

test("search and group narrow together, and no match keeps the box", async () => {
  serve(STUDENTS, threeGroups());
  renderPage(<StudentsPage />, "/tutor/students?group=2");
  await screen.findByRole("link", { name: "Ann" });
  fireEvent.change(screen.getByLabelText("Find a student"), { target: { value: "ben" } });
  expect(screen.getByText("No students match that name")).toBeInTheDocument();
  expect(screen.getByText(/look in all groups/)).toBeInTheDocument();
  expect(screen.queryByText("No students yet")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Find a student")).toBeInTheDocument();
});

test("no students points at Classes, where invites are made", async () => {
  serve(STUDENTS, list([]));
  renderPage(<StudentsPage />);
  expect(await screen.findByText("No students yet")).toBeInTheDocument();
  expect(screen.getByText(/join through a class invite/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Go to Classes" })).toHaveAttribute(
    "href",
    "/tutor/classes",
  );
  expect(screen.queryByLabelText("Find a student")).not.toBeInTheDocument();
  expect(screen.queryByText(/0 students/)).not.toBeInTheDocument();
});

test("a failed students load is an error, not an empty list", async () => {
  serve(STUDENTS, "fail");
  renderPage(<StudentsPage />);
  expect(await screen.findByText("Couldn't load your students")).toBeInTheDocument();
  expect(screen.queryByText("No students yet")).not.toBeInTheDocument();
});

test("Add students opens the only class, and Classes when there are more", async () => {
  // Counted from the classes, not the rows: an empty second class counts too.
  serve(STUDENTS, list([student(7, "Ann", ["Chem A"])]), {
    "/api/v1/groups": [{ id: 4 }],
  });
  renderPage(<StudentsPage />);
  const add = () => screen.getByRole("link", { name: "Add students" });
  await vi.waitFor(() => expect(add()).toHaveAttribute("href", "/tutor/groups/4/students"));
  expect(screen.getByRole("link", { name: "Parent updates" })).toHaveAttribute(
    "href",
    "/tutor/settings#messages",
  );
  cleanup();
  serve(STUDENTS, list([student(7, "Ann", ["Chem A"])]), {
    "/api/v1/groups": [{ id: 4 }, { id: 5 }],
  });
  renderPage(<StudentsPage />);
  await screen.findByRole("link", { name: "Ann" });
  expect(add()).toHaveAttribute("href", "/tutor/classes");
});

test("a truncated students list says so and does not call the cap the total", async () => {
  serve(STUDENTS, list([student(1, "Student 1", ["Chem A"])], { truncated: true, limit: 300 }));
  renderPage(<StudentsPage />);
  await screen.findByRole("link", { name: "Student 1" });
  expect(screen.getByText(/Showing the first 300 students/)).toBeInTheDocument();
  expect(screen.getByText("More than 1 students")).toBeInTheDocument();
  expect(screen.queryByText(/in 1 group/)).not.toBeInTheDocument();
});

test("a full but untruncated students list has no note", async () => {
  serve(STUDENTS, list([student(1, "Student 1", ["Chem A"])], { limit: 1 }));
  renderPage(<StudentsPage />);
  await screen.findByRole("link", { name: "Student 1" });
  expect(screen.getByText("1 student in 1 group")).toBeInTheDocument();
  expect(screen.queryByText(/Showing the first/)).not.toBeInTheDocument();
});

test("on a phone each row stacks, with every fact labelled and nothing to scroll sideways", async () => {
  const row = await showAnn({ average: 50, recent: [50] });
  // jsdom applies no styles, so the classes are the check.
  expect(row).toHaveClass("max-lg:grid");
  const labels = within(row)
    .getAllByRole("cell")
    .map((cell) => cell.firstElementChild);
  expect(labels.map((l) => l?.textContent)).toEqual([
    "Group",
    "Last homework",
    "Average",
    "Last 5",
    "Parent",
  ]);
  for (const label of labels) expect(label).toHaveClass("lg:hidden");
  expect(row.closest(".overflow-x-auto")).toBeNull();
});

test("what was typed in the search is still there after a refresh that failed", async () => {
  const people = list([student(7, "Ann", [], { classes: [inClass(1, "Chem A", {})] })]);
  serve(STUDENTS, people);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StudentsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("link", { name: "Ann" });
  fireEvent.change(screen.getByLabelText("Find a student"), { target: { value: "ann" } });
  serve(STUDENTS, "fail");
  await act(() => client.refetchQueries({ queryKey: ["students", "mine"] }));
  serve(STUDENTS, people);
  fireEvent.click(await screen.findByRole("button", { name: /try again/i }));
  expect(await screen.findByLabelText("Find a student")).toHaveValue("ann");
});

test("the students table has no axe violations", async () => {
  serve(STUDENTS, threeGroups());
  renderPage(<StudentsPage />);
  await screen.findAllByRole("link", { name: "Ann" });
  // The landmarks around it belong to the app's shell, which is not drawn here.
  expect(await axeViolations(document.body, ["region"])).toEqual([]);
});
