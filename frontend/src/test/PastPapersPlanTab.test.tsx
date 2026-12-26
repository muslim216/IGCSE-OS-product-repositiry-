import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { PastPaperPlan } from "../api/pastPaperPlan";
import { axeViolations } from "./axe";
import {
  EXAMS,
  PLAN_URL,
  SETUP,
  TAB,
  item,
  json,
  notSetUp,
  open,
  setUp,
  stubApi,
} from "./pastPaperPlanFixtures";
import { pinTodayToWednesday } from "./planFixtures";

/* T-143: the class's past paper plan on its tab, above the uploaded papers. */

pinTodayToWednesday();

const UPLOADED = {
  id: 7,
  subject_id: 3,
  title: "Paper 2, June 2024",
  display_title: "Paper 2, June 2024",
  question_count: 4,
  total_marks: 60,
  extraction_error: null,
  paper_name: null,
};

const dates = () =>
  within(screen.getByRole("list", { name: "Past papers and exams to come" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

test("with no teaching plan in use, it asks for the exam papers and links to Plan settings", async () => {
  stubApi(() =>
    notSetUp({
      has_teaching_plan: false,
      exam_papers: [],
      start_options: [],
      latest_start_date: null,
    }),
  );
  open(TAB);
  expect(await screen.findByText("Add your exam papers first")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Plan settings" })).toHaveAttribute(
    "href",
    "/tutor/groups/5/plan?settings=1",
  );
  expect(screen.queryByRole("link", { name: "Plan past papers" })).not.toBeInTheDocument();
});

test("a class with no past paper plan gets one clear way into setup", async () => {
  stubApi(() => notSetUp());
  open(TAB);
  expect(await screen.findByRole("link", { name: "Plan past papers" })).toHaveAttribute(
    "href",
    SETUP,
  );
  expect(document.body.textContent).not.toMatch(/\b0\b/);
});

test("every past paper is listed with its date, up to the exams, and a moved one says so", async () => {
  stubApi(() => setUp());
  open(TAB);
  expect(await screen.findByText(/^One past paper a week, on Monday/)).toBeInTheDocument();
  const [first, second, ...exams] = dates();
  expect(first).toMatch(/Mon 18 Jan.*Paper 4 past paper/);
  expect(first).not.toContain("You moved this");
  expect(second).toMatch(/Thu 28 Jan.*Paper 2 past paper.*You moved this/);
  expect(exams).toEqual([
    expect.stringMatching(/Tue 4 May.*Paper 2 exam/),
    expect.stringMatching(/Wed 12 May.*Paper 4 exam/),
  ]);
  // The one already past is still there, out of the way.
  expect(screen.getByText("Earlier: 1 past paper")).toBeInTheDocument();
  expect(screen.getByText(/Mon 11 Jan/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change the plan" })).toHaveAttribute("href", SETUP);
  expect(screen.queryByText(/changed on/)).not.toBeInTheDocument();
});

test("only the exams of papers they practise are on the line", async () => {
  stubApi(() =>
    setUp({ settings: { weekdays: [0, 2], every_weeks: 2, exam_papers: ["Paper 4"] } }),
  );
  open(TAB);
  expect(
    await screen.findByText(/^2 past papers every 2 weeks, on Monday and Wednesday/),
  ).toBeInTheDocument();
  expect(dates().filter((d) => d?.includes("exam"))).toHaveLength(1);
});

test("what a new teaching plan did to the dates is said, and nothing that did not happen", async () => {
  const last_change = {
    at: "2027-01-12T09:00:00Z",
    dates_added: 0,
    dates_removed: 2,
    undone_moves: [
      { exam_paper: "Paper 4", moved_date: "2027-05-10", new_date: "2027-05-03" },
      { exam_paper: "Paper 2", moved_date: "2027-05-06", new_date: null },
    ],
    papers_gone: ["Paper 6"],
    capped: false,
  };
  stubApi(() => setUp({ last_change }));
  open(TAB);
  const note = (await screen.findByText(/new teaching plan on 12 Jan/)).closest("div")!;
  expect(note).toHaveTextContent("2 past papers taken out.");
  expect(note).toHaveTextContent(
    "You had moved Paper 4 to Mon 10 May, which is too late now. That date is back on Mon 3 May.",
  );
  expect(note).toHaveTextContent(
    "You had moved Paper 2 to Thu 6 May, which is too late now. That date was taken out.",
  );
  expect(note).toHaveTextContent("Paper 6 is no longer in your academic calendar.");
  expect(note).not.toHaveTextContent(/added|0 past papers|more past papers than/);
});

test("a plan cut short says what to do, and with nothing ahead it says that too", async () => {
  const last_change = {
    at: "2027-01-12T09:00:00Z",
    dates_added: 1,
    dates_removed: 0,
    undone_moves: [],
    papers_gone: [],
    capped: true,
  };
  stubApi(() => setUp({ last_change, items: [item(1, "2027-01-11", "Paper 2")] }));
  open(TAB);
  expect(await screen.findByText(/the last ones were left out\. Pick fewer days/)).toBeVisible();
  expect(screen.getByText("1 past paper added.")).toBeInTheDocument();
  expect(screen.getByText("No more past papers before the exams.")).toBeInTheDocument();
  expect(screen.queryByText("Click a date to move it.")).not.toBeInTheDocument();
});

test("today's past paper counts as still to come, and says it is today", async () => {
  stubApi(() => setUp({ items: [item(1, "2027-01-13", "Paper 2")] }));
  open(TAB);
  await screen.findByText(/^One past paper a week/);
  expect(dates()[0]).toMatch(/Wed 13 Jan.*Paper 2 past paper.*Today/);
  expect(screen.queryByText(/^Earlier/)).not.toBeInTheDocument();
});

test("when none of the exam papers they practised is left, it asks which to practise", async () => {
  stubApi(() => setUp({ items: [], settings: { weekdays: [0], every_weeks: 1, exam_papers: [] } }));
  open(TAB);
  expect(await screen.findByText(/choose which exam papers to practise/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change the plan" })).toBeInTheDocument();
});

test("moving one date saves that date alone, says so, and keeps the reader's place", async () => {
  let plan: PastPaperPlan = setUp();
  const { calls } = stubApi(
    () => plan,
    ({ method, path, body }) => {
      if (method !== "PATCH" || path !== `${PLAN_URL}/items/1`) return undefined;
      const { scheduled_date } = body as { scheduled_date: string };
      plan = setUp({
        items: [plan.items[1], item(1, "2027-01-11", "Paper 2", scheduled_date), plan.items[2]],
      });
      return json(plan);
    },
  );
  open(TAB);
  // From the folded, earlier part of the list to the part still to come.
  fireEvent.click(
    await screen.findByRole("button", { name: "Mon 11 Jan, move Paper 2 past paper" }),
  );
  const field = screen.getByLabelText("New date for this Paper 2 past paper");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("2027-01-11");
  fireEvent.change(field, { target: { value: "2027-01-20" } });
  fireEvent.click(screen.getByRole("button", { name: "Move" }));

  const moved = await screen.findByRole("button", { name: "Wed 20 Jan, move Paper 2 past paper" });
  await waitFor(() => expect(moved).toHaveFocus());
  expect(screen.getByText("Paper 2 past paper moved to Wed 20 Jan.")).toBeInTheDocument();
  expect(calls.filter((c) => c.method !== "GET")).toEqual([
    expect.objectContaining({ method: "PATCH", body: { scheduled_date: "2027-01-20" } }),
  ]);
});

test("a day the server refuses is explained beside the date, and nothing moves", async () => {
  stubApi(
    () => setUp(),
    ({ method }) =>
      method === "PATCH"
        ? json({ detail: "Paper 4 is on 12 May. Pick a day before it." }, 422)
        : undefined,
  );
  open(TAB);
  fireEvent.click(await screen.findByRole("button", { name: /^Mon 18 Jan, move/ }));
  const field = screen.getByLabelText("New date for this Paper 4 past paper");
  fireEvent.change(field, { target: { value: "2027-05-12" } });
  // As a real press does: focus leaves the date for the button.
  const moveButton = screen.getByRole("button", { name: "Move" });
  moveButton.focus();
  fireEvent.click(moveButton);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Paper 4 is on 12 May. Pick a day before it.",
  );
  expect(field).toHaveAccessibleDescription("Paper 4 is on 12 May. Pick a day before it.");
  await waitFor(() => expect(field).toHaveFocus());
  // Escape gives up, and focus goes back to the date.
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^Mon 18 Jan, move/ })).toHaveFocus(),
  );
});

test("the uploaded papers stay below, and each half can fail without the other", async () => {
  let planUp = false;
  stubApi(
    () => setUp(),
    ({ path }) => {
      if (path === "/api/v1/past-papers") return json([UPLOADED]);
      if (path === PLAN_URL && !planUp) return json({ detail: "down" }, 500);
      return undefined;
    },
  );
  open(TAB);
  expect(await screen.findByRole("link", { name: /Paper 2, June 2024/ })).toBeInTheDocument();
  expect(await screen.findByText("Couldn't load the past paper plan")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Plan past papers" })).not.toBeInTheDocument();
  planUp = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  const plan = await screen.findByRole("heading", { name: "Past paper plan" });
  await screen.findByText(/^One past paper a week/);
  const papers = screen.getByRole("heading", { name: "Uploaded past papers" });
  expect(plan.compareDocumentPosition(papers)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test("while the plan loads the page says so", async () => {
  stubApi(
    () => setUp(),
    ({ path }) => (path === PLAN_URL ? new Promise(() => {}) : undefined),
  );
  open(TAB);
  expect(screen.getByRole("status", { name: "Loading the past paper plan" })).toBeInTheDocument();
});

test("the tab has no accessibility violations", async () => {
  stubApi(() => setUp({ exam_papers: EXAMS }));
  const { container } = open(TAB);
  fireEvent.click(await screen.findByRole("button", { name: /^Mon 18 Jan, move/ }));
  expect(await axeViolations(container)).toEqual([]);
});
