import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import RedirectKeepQuery from "../components/RedirectKeepQuery";
import PastPapersTab from "../tutor/tabs/PastPapersTab";
import TestsTab from "../tutor/tabs/TestsTab";
import TeachingPlanView from "../tutor/TeachingPlanView";
import type { Assignment } from "../api/homework";

/* The class page's new tabs (T-090). A list filtered to this class must never
   show another's, and must say what it is when it cannot be that narrow. */

const GROUP = { id: 5, name: "Year 10", subject: { id: 3, name: "Chemistry" } };

function open(tab: React.ReactNode, bodies: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const body = bodies[path];
      return body === undefined
        ? new Response(JSON.stringify({ detail: "down" }), { status: 500 })
        : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={{ group: GROUP, groupId: 5 }} />}>
            <Route path="/" element={tab} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
afterEach(() => vi.unstubAllGlobals());

const mock = (id: number, group_id: number | null, title: string) => ({
  id,
  group_id,
  title,
  status: "published",
  question_count: 2,
  total_marks: 40,
  sat_on: null,
});

test("Tests shows this class's mocks, and says entered marks are the subject's", async () => {
  open(<TestsTab />, {
    "/api/v1/mocks": [mock(1, 5, "Ours"), mock(2, 6, "Another class's"), mock(3, null, "Unopened")],
    "/api/v1/assessments": [
      {
        id: 1,
        subject_id: 3,
        title: "Chapter 2 test",
        type: "test",
        date: "2026-11-11",
        score_count: 6,
      },
      {
        id: 2,
        subject_id: 9,
        title: "Physics test",
        type: "test",
        date: "2026-11-11",
        score_count: 6,
      },
    ],
  });
  expect(await screen.findByRole("link", { name: "Ours" })).toHaveAttribute(
    "href",
    "/tutor/mocks/1",
  );
  expect(screen.queryByText("Another class's")).not.toBeInTheDocument();
  expect(screen.queryByText("Unopened")).not.toBeInTheDocument();
  expect(screen.getByText("Chapter 2 test")).toBeInTheDocument();
  expect(screen.queryByText("Physics test")).not.toBeInTheDocument();
  expect(screen.getByText("From all your Chemistry classes.")).toBeInTheDocument();
});

test("one list failing is said, never shown as no tests", async () => {
  open(<TestsTab />, { "/api/v1/mocks": [] });
  expect(await screen.findByText("Couldn't load this class's tests")).toBeInTheDocument();
  expect(screen.queryByText("No tests yet")).not.toBeInTheDocument();
});

test("Past papers shows this subject's, each opening where it can be fixed", async () => {
  const paper = { question_count: 4, total_marks: 60, extraction_error: null, paper_name: null };
  open(<PastPapersTab />, {
    "/api/v1/past-papers": [
      { ...paper, id: 7, subject_id: 3, title: "Paper 2", display_title: "Paper 2" },
      { ...paper, id: 8, subject_id: 9, title: "Physics 1", display_title: "Physics 1" },
    ],
  });
  expect(await screen.findByRole("link", { name: /Paper 2/ })).toHaveAttribute(
    "href",
    "/tutor/past-papers?subject=3#paper-7",
  );
  expect(screen.queryByText("Physics 1")).not.toBeInTheDocument();
});

function Where() {
  const { pathname, search, hash } = useLocation();
  return <p>{pathname + search + hash}</p>;
}

test.each([
  [
    "/tutor/groups/5/schedule?slot=7&date=2026-10-07",
    "/tutor/groups/5/plan?slot=7&date=2026-10-07",
  ],
  ["/tutor/groups/5/syllabus", "/tutor/groups/5/settings#taught-before"],
  ["/tutor/groups/5/analytics", "/tutor/groups/5/results"],
])("an old address still lands: %s", async (from, to) => {
  render(
    <MemoryRouter initialEntries={[from]}>
      <Routes>
        <Route path="/tutor/groups/:groupId" element={<Outlet />}>
          <Route path="schedule" element={<RedirectKeepQuery to="../plan" />} />
          <Route
            path="syllabus"
            element={<RedirectKeepQuery to="../settings" hash="#taught-before" />}
          />
          <Route path="analytics" element={<RedirectKeepQuery to="../results" />} />
          <Route path="*" element={<Where />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText(to)).toBeInTheDocument();
});

test("the plan offers to record a past lesson, not one still to come today", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
  try {
    const slot = (id: number, scheduled_date: string) => ({
      id,
      scheduled_date,
      chapter_id: 1,
      chapter_code: "1",
      chapter_title: "Atoms",
      sequence: id,
      provenance: "generated",
      cancelled: false,
      start_time: null,
      lesson_id: null,
      lesson_origin: null,
    });
    const due = {
      id: 9,
      title: "Atoms homework",
      status: "published",
      due_at: "2027-01-14T12:00:00Z",
      submission_count: 2,
    };
    open(<TeachingPlanView groupId={5} subjectId={3} homework={[due as Assignment]} />, {
      "/api/v1/groups/5/plan": {
        draft: null,
        accepted: {
          id: 1,
          exam_date: "2027-05-10",
          lesson_minutes: 60,
          breaks: [{ id: 1, start_date: "2027-01-18", end_date: "2027-01-22", label: "Mid-year" }],
          slots: [slot(1, "2027-01-11"), slot(2, "2027-01-13"), slot(3, "2027-01-25")],
          outcome: null,
        },
        timetable_defaults: {},
      },
      "/api/v1/subjects/3/chapters": [],
      "/api/v1/me/organization": { id: 1, name: "Org", timezone: "UTC" },
    });
    const links = await screen.findAllByRole("link", { name: /How did it go/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/tutor/groups/5/plan?slot=1"]);
    expect(screen.getByRole("link", { name: /Atoms homework/ })).toHaveTextContent("2 handed in");
    expect(
      screen.getByText(/Mid-year · Mon 18 Jan to Fri 22 Jan · no lessons/),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
