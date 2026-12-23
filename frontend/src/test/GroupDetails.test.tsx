import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import GroupDetails from "../tutor/GroupDetails";
import SettingsTab from "../tutor/tabs/SettingsTab";

/* T-117: a class's details on its Settings tab, as on the once-built board. */

const SUBJECT = { exam_board: "Cambridge IGCSE", name: "Chemistry", code: "0620" };
const slot = (id: number, date: string) => ({
  id,
  chapter_id: 1,
  chapter_code: "1",
  chapter_title: "Atoms",
  scheduled_date: date,
  sequence: id,
  provenance: "generated",
  cancelled: false,
});

function stub(lessons: unknown, plan: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      const body = path.endsWith("/lessons") ? lessons : path.endsWith("/plan") ? plan : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
}

function renderIt() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <GroupDetails groupId={4} subject={SUBJECT} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-01T09:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("days, subject and calendar, with days and dates changed in plan settings", async () => {
  stub(
    [
      { id: 1, weekday: 0, start_time: "17:00:00", duration_min: 90 },
      { id: 2, weekday: 2, start_time: "17:00:00", duration_min: 90 },
    ],
    {
      draft: null,
      accepted: {
        id: 1,
        exam_date: "2027-05-04",
        papers: [
          { name: "Paper 2", exam_date: "2027-05-04" },
          { name: "Paper 4", exam_date: "2027-05-11" },
        ],
        // Its first lesson is not claimed as when the class started: it may be
        // ahead, or later than the real start after a re-plan.
        slots: [slot(1, "2026-11-02"), slot(2, "2026-11-04")],
      },
      timetable_defaults: {},
    },
  );
  renderIt();
  expect(await screen.findByText("Mondays and Wednesdays, 17:00")).toBeInTheDocument();
  expect(screen.getByText("Cambridge IGCSE Chemistry (0620)")).toBeInTheDocument();
  expect(
    await screen.findByText("Paper 2 on 4 May 2027, Paper 4 on 11 May 2027"),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change lessons" })).toHaveAttribute(
    "href",
    "/tutor/groups/4/plan?settings=1",
  );
  expect(screen.getByRole("link", { name: "Dates and holidays" })).toHaveAttribute(
    "href",
    "/tutor/groups/4/plan?settings=1",
  );
});

test("what the class does not have yet is said in words, never left blank", async () => {
  stub([], { draft: null, accepted: null, timetable_defaults: {} });
  renderIt();
  expect(await screen.findByText("No lesson days set yet")).toBeInTheDocument();
  expect(await screen.findByText("No teaching plan yet")).toBeInTheDocument();
});

test("a plan with no papers names its one exam date", async () => {
  stub([], {
    draft: null,
    accepted: { id: 1, exam_date: "2027-05-04", papers: [], slots: [] },
    timetable_defaults: {},
  });
  renderIt();
  expect(await screen.findByText("Exam on 4 May 2027")).toBeInTheDocument();
});

test("a plan drafted and not accepted yet says so, not that there is none", async () => {
  stub([], {
    draft: { id: 2, exam_date: "2027-05-04", papers: [], slots: [slot(1, "2026-11-02")] },
    accepted: null,
    timetable_defaults: {},
  });
  renderIt();
  expect(
    await screen.findByText("Exam on 4 May 2027. Plan drafted, not accepted yet"),
  ).toBeInTheDocument();
});

test("saved plan inputs with no lessons drafted yet are not called a plan", async () => {
  stub([], {
    draft: { id: 2, exam_date: "2027-05-04", papers: [], slots: [] },
    accepted: null,
    timetable_defaults: {},
  });
  renderIt();
  expect(await screen.findByText("Exam on 4 May 2027. No teaching plan yet")).toBeInTheDocument();
});

const paper = (exam_date: string) => ({ name: "Paper 2", exam_date });

test("a drafted plan with new dates only needs accepting", async () => {
  stub([], {
    draft: {
      id: 2,
      exam_date: "2027-05-11",
      papers: [paper("2027-05-11")],
      slots: [slot(1, "2026-11-02")],
    },
    accepted: { id: 1, exam_date: "2027-05-04", papers: [paper("2027-05-04")], slots: [] },
    timetable_defaults: {},
  });
  renderIt();
  expect(
    await screen.findByText(
      "Paper 2 on 4 May 2027. You saved changes: they count once you accept the new plan.",
    ),
  ).toBeInTheDocument();
});

test("new dates waiting in a draft are said beside the dates in use", async () => {
  stub([], {
    draft: { id: 2, exam_date: "2027-05-11", papers: [paper("2027-05-11")], slots: [] },
    accepted: { id: 1, exam_date: "2027-05-04", papers: [paper("2027-05-04")], slots: [] },
    timetable_defaults: {},
  });
  renderIt();
  expect(
    await screen.findByText(
      "Paper 2 on 4 May 2027. You saved changes: they count once you draft and accept a new plan.",
    ),
  ).toBeInTheDocument();
});

test("a draft with the same dates says nothing about new ones", async () => {
  stub([], {
    draft: { id: 2, exam_date: "2027-05-04", papers: [paper("2027-05-04")], slots: [] },
    accepted: { id: 1, exam_date: "2027-05-04", papers: [paper("2027-05-04")], slots: [] },
    timetable_defaults: {},
  });
  renderIt();
  expect(await screen.findByText("Paper 2 on 4 May 2027")).toBeInTheDocument();
});

test("the class's Settings tab shows its details", async () => {
  stub([], { draft: null, accepted: null, timetable_defaults: {} });
  const context = { groupId: 4, group: { id: 4, name: "Chem A", subject: { id: 9, ...SUBJECT } } };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/s"]}>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route path="/s" element={<SettingsTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("heading", { name: "Group details" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change lessons" })).toHaveAttribute(
    "href",
    "/tutor/groups/4/plan?settings=1",
  );
});

test("a failed refresh keeps the details already shown", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 500 })),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["lessons", 4], [{ id: 1, weekday: 0, start_time: "17:00:00" }]);
  client.setQueryData(["plan", 4], {
    draft: null,
    accepted: { id: 1, exam_date: "2027-05-04", papers: [], slots: [] },
    timetable_defaults: {},
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GroupDetails groupId={4} subject={SUBJECT} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // Inside act, so the page re-renders with the failure before it is checked.
  await act(async () => {
    await client.refetchQueries();
    // The query library tells the page on the next tick.
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(client.getQueryState(["plan", 4])?.status).toBe("error");
  expect(screen.getByText("Mondays, 17:00")).toBeInTheDocument();
  expect(screen.getByText("Exam on 4 May 2027")).toBeInTheDocument();
  expect(screen.queryByText(/Couldn't load/)).toBeNull();
});

test("a failed read says so in words", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 500 })),
  );
  renderIt();
  expect(await screen.findByText("Couldn't load the lesson days.")).toBeInTheDocument();
  expect(await screen.findByText("Couldn't load the plan.")).toBeInTheDocument();
});
