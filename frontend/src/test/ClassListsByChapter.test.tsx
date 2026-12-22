import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import HomeworkTab, { handedIn } from "../tutor/tabs/HomeworkTab";

/* T-099: the class's Homework tab as on the once-built board: one big Create,
   then the homework under the chapter it was set in, newest first. */

vi.mock("../tutor/GroupLayout", () => ({
  useGroupContext: () => ({ group: { subject: { id: 3 }, member_count: 6 }, groupId: 5 }),
}));

const slot = (id: number, date: string, chapter: number, provenance = "generated") => ({
  id,
  chapter_id: chapter,
  chapter_code: String(chapter),
  chapter_title: chapter === 2 ? "Inorganic chemistry" : "Physical chemistry",
  scheduled_date: date,
  sequence: id,
  provenance,
  cancelled: false,
  start_time: null,
  lesson_id: null,
  lesson_origin: null,
});

const HOMEWORK = [
  {
    id: 1,
    title: "Lesson 9 homework",
    status: "published",
    due_at: "2027-01-07T17:00:00Z",
    submission_count: 4,
    total_marks: 20,
    question_count: 5,
    group_id: 5,
  },
  {
    id: 2,
    title: "Lesson 2 homework",
    status: "published",
    due_at: "2027-01-14T17:00:00Z",
    submission_count: 5,
    total_marks: 41,
    question_count: 14,
    group_id: 5,
  },
  {
    id: 3,
    title: "Lesson 3 homework",
    status: "review",
    due_at: "2027-01-18T17:00:00Z",
    submission_count: 0,
    total_marks: 41,
    question_count: 12,
    group_id: 5,
  },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (path.endsWith("/plan"))
        return json({
          draft: null,
          accepted: {
            id: 1,
            exam_date: "2027-05-10",
            lesson_minutes: 60,
            breaks: [],
            outcome: null,
            slots: [
              slot(1, "2027-01-04", 2, "confirmed"),
              slot(2, "2027-01-06", 2, "confirmed"),
              slot(3, "2027-01-11", 3, "confirmed"),
              slot(4, "2027-01-13", 3),
              slot(5, "2027-01-18", 3),
            ],
          },
          timetable_defaults: {},
        });
      if (path.endsWith("/me/organization")) return json({ id: 1, name: "Org", timezone: "UTC" });
      if (path.startsWith("/api/v1/assignments/group/")) return json(HOMEWORK);
      return json([]);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HomeworkTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test("homework sits under its chapter, the chapter being taught first, newest first", async () => {
  renderTab();
  const now = await screen.findByRole("heading", { name: /3 Physical chemistry/ });
  expect(now).toHaveTextContent("Teaching now · lesson 2 of 3");
  const done = screen.getByRole("heading", { name: /2 Inorganic chemistry/ });
  expect(done).toHaveTextContent("Done 6 Jan");
  const nowList = within(now.closest("section")!);
  expect(nowList.getAllByRole("link").map((l) => l.textContent)).toEqual([
    "Lesson 3 homework",
    "Lesson 2 homework",
  ]);
  expect(
    within(done.closest("section")!).getByRole("link", { name: "Lesson 9 homework" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Create/ })).toHaveAttribute(
    "href",
    "/tutor/groups/5/new-homework",
  );
});

test("homework students cannot see yet says so, with no handed-in count", async () => {
  renderTab();
  const row = (await screen.findByRole("link", { name: "Lesson 3 homework" })).closest("li")!;
  expect(row).toHaveTextContent("Check the questions · not set yet");
  expect(row).not.toHaveTextContent("handed in");
  const set = screen.getByRole("link", { name: "Lesson 2 homework" }).closest("li")!;
  expect(set).toHaveTextContent("Due Thu 14 Jan");
  expect(set).toHaveTextContent("5/6handed in");
});

test("handed in is a fraction only when it can be true", () => {
  expect(handedIn(5, 6)).toBe("5/6");
  expect(handedIn(7, 6)).toBe("7");
});

test("a plan that fails to load still lets the homework show, without chapters", async () => {
  const ok = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).endsWith("/plan") ? new Response("{}", { status: 500 }) : ok(input, init),
  );
  // Retries left and a long gap between them: the plan stays "loading" unless
  // the tab stops waiting after the first failure.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 3, retryDelay: 60_000 } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <HomeworkTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("link", { name: "Lesson 9 homework" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: /Physical chemistry/ })).not.toBeInTheDocument();
});

test("homework goes by its due day in the tutor's zone, and a due day on a lesson is the lesson before", async () => {
  const ok = vi.mocked(fetch).getMockImplementation()!;
  const due = (id: number, title: string, at: string) => ({
    ...HOMEWORK[0],
    id,
    title,
    due_at: at,
  });
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input), "http://localhost").pathname;
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (path.endsWith("/me/organization"))
      return json({ id: 1, name: "Org", timezone: "Asia/Dubai" });
    if (path.startsWith("/api/v1/assignments/group/"))
      return json([
        // 11 Jan in Dubai, the day chapter 3 starts: set at the lesson before.
        due(1, "Due on the first chapter 3 lesson", "2027-01-11T05:00:00Z"),
        // 11 Jan in UTC but already 12 Jan in Dubai.
        due(2, "Due late on the 11th", "2027-01-11T22:00:00Z"),
      ]);
    return ok(input, init);
  });
  renderTab();
  const done = await screen.findByRole("heading", { name: /2 Inorganic chemistry/ });
  expect(
    within(done.closest("section")!).getByRole("link", {
      name: "Due on the first chapter 3 lesson",
    }),
  ).toBeInTheDocument();
  // Waits: the tutor's zone arrives with the organization, after the first render.
  const now = await screen.findByRole("heading", { name: /3 Physical chemistry/ });
  expect(
    within(now.closest("section")!).getByRole("link", { name: "Due late on the 11th" }),
  ).toBeInTheDocument();
});
