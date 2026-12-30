import { render } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import type { PastPaperPlan, PastPaperPlanBody, PlannedPastPaper } from "../api/pastPaperPlan";
import PastPapersSetup from "../tutor/PastPapersSetup";
import PastPapersTab from "../tutor/tabs/PastPapersTab";

/* T-143: a class on Wednesday 13 January 2027 (`pinTodayToWednesday`), with a
   break behind it and two exams in May. */

export const PLAN_URL = "/api/v1/groups/5/past-paper-plan";
export const TAB = "/tutor/groups/5/past-papers";
export const SETUP = `${TAB}/setup`;

export const EXAMS = [
  { name: "Paper 2", exam_date: "2027-05-04" },
  { name: "Paper 4", exam_date: "2027-05-12" },
];

export function item(
  id: number | null,
  pattern_date: string,
  exam_paper: string,
  scheduled_date = pattern_date,
): PlannedPastPaper {
  return {
    id,
    pattern_date,
    scheduled_date,
    moved: scheduled_date !== pattern_date,
    exam_paper,
    exam_date: EXAMS.find((e) => e.name === exam_paper)?.exam_date ?? null,
    due_date: scheduled_date,
  };
}

/** A class with an accepted teaching plan and past papers not set up. */
export function notSetUp(over: Partial<PastPaperPlan> = {}): PastPaperPlan {
  return {
    has_teaching_plan: true,
    today: "2027-01-13",
    exam_papers: EXAMS,
    start_date: null,
    latest_start_date: "2027-05-04",
    start_options: [
      { kind: "after_break", start_date: "2027-01-18", break_label: "Winter break" },
      { kind: "six_weeks_before_revision", start_date: "2027-02-01", break_label: null },
      { kind: "revision_start", start_date: "2027-03-15", break_label: null },
    ],
    settings: null,
    items: [],
    last_change: null,
    ...over,
  };
}

/** The same class with Mondays planned: one past, two ahead, the last one moved. */
export function setUp(over: Partial<PastPaperPlan> = {}): PastPaperPlan {
  return notSetUp({
    start_date: "2027-01-11",
    settings: { weekdays: [0], every_weeks: 1, exam_papers: ["Paper 2", "Paper 4"] },
    items: [
      item(1, "2027-01-11", "Paper 2"),
      item(2, "2027-01-18", "Paper 4"),
      item(3, "2027-01-25", "Paper 2", "2027-01-28"),
    ],
    ...over,
  });
}

export type Call = { method: string; path: string; body?: unknown; signal?: AbortSignal | null };
export type Answer = Response | Promise<Response> | undefined;

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export const previewOf = (
  items: PlannedPastPaper[],
  over: { moves_dropped?: number; undone_moves?: unknown[] } = {},
) => json({ items, moves_dropped: 0, undone_moves: [], ...over });

/** The plan GET answers `plan()`; everything else is `handle`'s, and a request
 *  nobody answers fails like a server that is down. */
export function stubApi(
  plan: () => PastPaperPlan,
  handle: (call: Call) => Answer = () => undefined,
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        method: (init?.method ?? "GET").toUpperCase(),
        path: new URL(input instanceof Request ? input.url : input, "http://localhost").pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        signal: init?.signal,
      };
      calls.push(call);
      const answer = handle(call);
      if (answer) return answer;
      if (call.method === "GET" && call.path === PLAN_URL) return json(plan());
      if (call.method === "GET" && call.path === "/api/v1/past-papers") return json([]);
      return json({ detail: "down" }, 500);
    }),
  );
  return {
    calls,
    previews: () =>
      calls.filter((c) => c.path === `${PLAN_URL}/preview`).map((c) => c.body as PastPaperPlanBody),
    saves: () => calls.filter((c) => c.method === "PUT").map((c) => c.body as PastPaperPlanBody),
  };
}

const GROUP = { id: 5, name: "Year 10", subject: { id: 3, name: "Chemistry" } };

export function open(path: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/tutor/groups/:groupId"
            element={<Outlet context={{ group: GROUP, groupId: 5 }} />}
          >
            <Route path="past-papers" element={<PastPapersTab />} />
            <Route path="past-papers/setup" element={<PastPapersSetup />} />
            <Route path="plan" element={<p>The plan tab</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
