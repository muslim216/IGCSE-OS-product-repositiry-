import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";
import type { TodayOverview, TodayView } from "../api/today";
import { roughMarkingTime } from "../tutor/today/WeekGlance";
import { longToday } from "../lib/dates";
import { detectedTimezone } from "../lib/timezones";

const TUTOR = {
  id: 1,
  email: "demo-tutor@example.com",
  username: null,
  role: "tutor",
  name: "Amina Rahman",
};

function classRow(over: Partial<TodayView["classes"][number]> = {}) {
  return {
    group_id: 5,
    name: "Physics A",
    subject_name: "Physics",
    score: 48,
    predicted_grade: "4",
    status: "at_risk" as const,
    boundaries_missing: false,
    member_count: 11,
    students_with_evidence: 9,
    awaiting_review_count: 1,
    ...over,
  };
}

const EMPTY_VIEW: TodayView = {
  classes: [],
  lessons: [],
  review_count: 0,
  class_count: 0,
  joined_student_count: 0,
  classes_with_evidence: 0,
};

const EMPTY_OVERVIEW: TodayOverview = {
  week: {
    week_start: "2026-10-05",
    week_end: "2026-10-11",
    lessons_planned: 0,
    lessons_taught: 0,
    marking_waiting: 0,
    auto_marked_questions: 0,
    auto_marked_estimate_minutes: null,
    auto_marked_minutes_per_question: 4,
    attendance_present: 0,
    attendance_absent: 0,
    attendance_not_taken: 0,
    attendance_rate: null,
    readiness_drop_count: 0,
    readiness_compared_count: 0,
    readiness_drop_threshold: 5,
  },
  week_lessons: [],
  agenda: [],
  classes: [],
  remarks: [],
};

function stubFetch(
  view: TodayView,
  narrative: string | null = null,
  attention?: unknown[] | "fail" | "pending",
  overview: TodayOverview | "fail" = EMPTY_OVERVIEW,
  { reminders = [], homeFails = false }: { reminders?: unknown[]; homeFails?: boolean } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.includes("/auth/me")) return json(TUTOR);
      if (url.includes("/narrative")) {
        return json({ text: narrative, generated_at: null, prompt_version: null });
      }
      // Nothing outstanding, so the setup card stays out of these tests.
      if (url.includes("/api/v1/onboarding")) {
        return json({
          complete: true,
          in_flow: false,
          account: { key: "account_basics", kind: "defaulted", state: "set_by_you" },
          subjects: [],
          next_step: null,
        });
      }
      if (url.includes("/api/v1/today/overview")) {
        if (overview === "fail") return new Response("{}", { status: 500 });
        return json(overview);
      }
      if (url.includes("/api/v1/today/reminders")) return json(reminders);
      if (url.includes("/api/v1/today") && homeFails) return new Response("{}", { status: 500 });
      if (url.includes("/api/v1/today")) return json(view);
      if (url.includes("/assignments/attention")) {
        if (attention === "fail") return new Response("{}", { status: 500 });
        if (attention === "pending") return new Promise<Response>(() => {});
        if (attention !== undefined) return json(attention);
        return json([
          {
            assignment_id: 3,
            assignment_title: "Forces worksheet",
            reason: "needs_review",
            detail: null,
            submission_id: 7,
            student_name: "Aya Hassan",
          },
        ]);
      }
      return json([]);
    }),
  );
}

let lastClient: QueryClient;

function renderDashboard() {
  lastClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={lastClient}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/tutor"]}>
          <App />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("avora-tokens", JSON.stringify({ access_token: "t", token_type: "bearer" }));
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("a clear day ends with a sentence and renders no empty panels", async () => {
  // Nothing awaiting review means nothing in the attention list either — a
  // fixture with one but not the other is a state the backend cannot produce.
  stubFetch(
    {
      classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
      lessons: [],
      review_count: 0,
      class_count: 1,
      joined_student_count: 11,
      classes_with_evidence: 1,
    },
    null,
    [],
  );
  renderDashboard();

  // The board's heading: the date above it, and "This week", not a verdict.
  expect(await screen.findByRole("heading", { level: 1, name: "This week" })).toBeInTheDocument();
  expect(await screen.findByText("That's everything. Enjoy your day.")).toBeInTheDocument();
  // NEEDS YOU is not rendered at all when nothing needs them (UX-29).
  expect(screen.queryByText("Needs you")).not.toBeInTheDocument();
  // No fabricated zero anywhere.
  expect(screen.queryByText("0%")).not.toBeInTheDocument();
});

test("with no classes the surface offers the one useful action", async () => {
  stubFetch(EMPTY_VIEW);
  renderDashboard();
  // Reached only when the onboarding read says the tutor is out of the flow yet
  // there is no class (or the read failed): one thing to do, and one link.
  expect(
    await screen.findByRole("heading", { name: "Set up your first class" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", "/tutor/start");
});

test("the page is dated in the organization's day, the one its lessons were chosen in", async () => {
  // 10:30 UTC on 2 October is already 3 October in Kiritimati (UTC+14) and
  // still 2 October on any device clock — so a browser-dated eyebrow would sit
  // a day off over the organization's list of lessons.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-02T10:30:00Z") });
  try {
    stubFetch({
      classes: [classRow()],
      lessons: [],
      review_count: 0,
      class_count: 1,
      joined_student_count: 11,
      classes_with_evidence: 1,
    });
    const answer = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/me/organization")
          ? new Response(JSON.stringify({ id: 1, name: "Org", timezone: "Pacific/Kiritimati" }), {
              status: 200,
            })
          : answer(input, init),
      ),
    );
    const label = (timeZone = detectedTimezone() ?? "UTC") => longToday(timeZone);
    expect(label("Pacific/Kiritimati")).not.toBe(label());

    renderDashboard();
    expect(await screen.findByText(label("Pacific/Kiritimati"))).toBeInTheDocument();
    expect(screen.queryByText(label())).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("no student is named outside the review list", async () => {
  // D3, as narrowed: the home never renders an enumerated list of named learners.
  // The class strip names classes; only NEEDS YOU names work, by its title.
  stubFetch({
    classes: [classRow(), classRow({ group_id: 6, name: "Chem B" })],
    lessons: [],
    review_count: 2,
    class_count: 2,
    joined_student_count: 22,
    classes_with_evidence: 2,
  });
  renderDashboard();

  await screen.findByRole("heading", { level: 1, name: "This week" });
  await screen.findByRole("heading", { name: /Needs you/ });
  // Needs you names the work; the student is named only on its own row there.
  const needsYou = screen.getByRole("heading", { name: /Needs you/ }).closest("section")!;
  for (const el of screen.getAllByText(/Aya Hassan/)) expect(needsYou).toContainElement(el);
});

test("an unreadable past paper under NEEDS YOU links to the shelf that fixes it", async () => {
  // Owner decision, 2026-10-02: a paper the AI couldn't read is the tutor's
  // to check and fix, and the fix lives on the past-papers shelf.
  stubFetch(
    {
      classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
      lessons: [],
      review_count: 0,
      class_count: 1,
      joined_student_count: 11,
      classes_with_evidence: 1,
    },
    null,
    [
      {
        assignment_id: null,
        past_paper_id: 9,
        assignment_title: "0620_w26_qp_21.pdf",
        reason: "extraction_failed",
        detail: "No questions were found in the past paper",
        submission_id: null,
        student_name: null,
      },
    ],
  );
  renderDashboard();

  const link = await screen.findByRole("link", { name: /0620_w26_qp_21\.pdf/ });
  expect(link).toHaveAttribute("href", "/tutor/past-papers#paper-9");
  expect(link.closest("li")).toHaveTextContent("past paper");
  expect(screen.getByText("Couldn't read the questions")).toBeInTheDocument();
  // Something needs the tutor, so the day is not called clear.
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

/* ------------------------------------------------------------------------
   Coherence B: week at a glance, today's agenda, class cards, needs-you.
   ------------------------------------------------------------------------ */

const ONE_CLASS: TodayView = {
  classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
  lessons: [],
  review_count: 0,
  class_count: 1,
  joined_student_count: 11,
  classes_with_evidence: 1,
};

function overviewWith(over: Partial<TodayOverview>): TodayOverview {
  return { ...EMPTY_OVERVIEW, ...over };
}

test("the week strip says what each figure was counted from", async () => {
  stubFetch(
    ONE_CLASS,
    null,
    [],
    overviewWith({
      week: {
        ...EMPTY_OVERVIEW.week,
        lessons_planned: 5,
        lessons_taught: 3,
        marking_waiting: 4,
        attendance_present: 9,
        attendance_absent: 1,
        attendance_not_taken: 2,
        attendance_rate: 0.9,
        readiness_drop_count: 1,
        readiness_compared_count: 6,
      },
    }),
  );
  renderDashboard();

  expect(await screen.findByText("3 of 5 taught")).toBeInTheDocument();
  expect(screen.getByText("4 pieces")).toBeInTheDocument();
  expect(screen.getByText("90% present")).toBeInTheDocument();
  // Not-taken is stated as left out of the rate, not silently dropped.
  expect(screen.getByText("9 of 10 marked · 2 not taken, left out")).toBeInTheDocument();
  expect(screen.getByText("1 student dropped")).toBeInTheDocument();
  expect(screen.getByText("5+ points, of 6 compared")).toBeInTheDocument();
});

test("the week strip with nothing behind a figure says so, never 0 or 0%", async () => {
  stubFetch(ONE_CLASS, null, []);
  renderDashboard();

  expect(await screen.findByText("No lessons this week")).toBeInTheDocument();
  expect(screen.getByText("No attendance taken this week")).toBeInTheDocument();
  expect(screen.getByText("No history to compare yet")).toBeInTheDocument();
  expect(screen.getByText("Nothing waiting")).toBeInTheDocument();
  expect(screen.queryByText(/0%/)).not.toBeInTheDocument();
});

test("the good news is a real count and an estimate that says it is one", async () => {
  stubFetch(
    ONE_CLASS,
    null,
    [],
    overviewWith({
      week: {
        ...EMPTY_OVERVIEW.week,
        auto_marked_questions: 47,
        auto_marked_estimate_minutes: 188,
      },
    }),
  );
  renderDashboard();

  const line = await screen.findByText(/47 questions marked for you this week/);
  expect(line).toHaveTextContent("roughly 3 hours of marking");
  expect(line).toHaveTextContent("An estimate, at 4 minutes a question.");
});

test("one question marked is singular", async () => {
  stubFetch(
    ONE_CLASS,
    null,
    [],
    overviewWith({
      week: { ...EMPTY_OVERVIEW.week, auto_marked_questions: 1, auto_marked_estimate_minutes: 4 },
    }),
  );
  renderDashboard();

  const line = await screen.findByText(/1 question marked for you this week/);
  expect(line).toHaveTextContent("roughly 5 minutes of marking");
});

test("with nothing marked for them there is no good-news line, not a zero", async () => {
  stubFetch(ONE_CLASS, null, []);
  renderDashboard();

  await screen.findByText("Nothing waiting");
  expect(screen.queryByText(/marked for you/)).not.toBeInTheDocument();
});

test("the marking estimate always says roughly, in minutes or hours", () => {
  expect(roughMarkingTime(4)).toBe("roughly 5 minutes");
  expect(roughMarkingTime(48)).toBe("roughly 50 minutes");
  expect(roughMarkingTime(56)).toBe("roughly 55 minutes");
  expect(roughMarkingTime(58)).toBe("roughly 1 hour");
  expect(roughMarkingTime(60)).toBe("roughly 1 hour");
  expect(roughMarkingTime(92)).toBe("roughly 1.5 hours");
  expect(roughMarkingTime(188)).toBe("roughly 3 hours");
});

test("if the overview fails to load, the rest of the page stays and Retry is offered", async () => {
  stubFetch(ONE_CLASS, null, [], "fail");
  renderDashboard();

  expect(await screen.findByText(/Couldn't load this week's lessons/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  // The page itself still renders from the home aggregate.
  expect(screen.getByRole("heading", { level: 1, name: "This week" })).toBeInTheDocument();
  // And a failure is not presented as an empty day.
  expect(screen.queryByText("No lessons this week.")).not.toBeInTheDocument();
});

test("Needs you says why: a re-mark request quotes the student, other work its reason", async () => {
  stubFetch(
    { ...ONE_CLASS, review_count: 2 },
    null,
    [
      {
        assignment_id: 3,
        assignment_title: "Forces worksheet",
        reason: "needs_review",
        detail: null,
        submission_id: 7,
        student_name: "Aya Hassan",
      },
      {
        assignment_id: 4,
        assignment_title: "Moles",
        reason: "ai_marked",
        detail: null,
        submission_id: 8,
        student_name: "Omar Ali",
      },
    ],
    overviewWith({
      remarks: [
        {
          submission_id: 7,
          assignment_title: "Forces worksheet",
          student_name: "Aya Hassan",
          group_name: "Physics A",
          reason: "I showed my working",
        },
      ],
    }),
  );
  renderDashboard();

  expect(await screen.findByText("Asked for a re-mark: “I showed my working”")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Forces worksheet/ })).toHaveAttribute(
    "href",
    "/tutor/submissions/7",
  );
  // The remarked submission is listed once, as the request — not again as a
  // generic "some marks need your decision".
  expect(screen.queryByText("Some marks need your decision")).not.toBeInTheDocument();
  expect(screen.getByText("Marked, not returned yet")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Moles/ })).toHaveAttribute(
    "href",
    "/tutor/submissions/8",
  );
});

const SOON = {
  slot_id: 7,
  group_id: 5,
  group_name: "Physics A",
  scheduled_date: "2026-10-13",
  start_time: "17:00:00",
  starts_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  chapter: { id: 1, code: "4", title: "Waves" },
  topics: [],
};

// The only place on Today to cancel a lesson that is about to start.
test("a lesson about to start is on Today, with its way to review it", async () => {
  stubFetch(ONE_CLASS, null, [], EMPTY_OVERVIEW, { reminders: [SOON] });
  renderDashboard();
  expect(
    await screen.findByRole("link", { name: "Review the Physics A lesson" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: "This week" })).toBeInTheDocument();
});

test("a lesson about to start still shows when the rest of Today fails to load", async () => {
  stubFetch(ONE_CLASS, null, [], EMPTY_OVERVIEW, { reminders: [SOON], homeFails: true });
  renderDashboard();
  expect(await screen.findByText("Overview couldn't be loaded")).toBeInTheDocument();
  expect(
    await screen.findByRole("link", { name: "Review the Physics A lesson" }),
  ).toBeInTheDocument();
});

test("a failed overview never prints the sign-off", async () => {
  stubFetch({ ...ONE_CLASS }, null, [], "fail");
  renderDashboard();
  await screen.findByText(/Couldn't load this week's lessons/);
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

test("a failed attention list never prints the sign-off and offers its own retry", async () => {
  stubFetch({ ...ONE_CLASS }, null, "fail");
  renderDashboard();
  expect(await screen.findByText(/Couldn't check what needs you/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

test("the week grid puts each lesson under its day and asks about one nobody recorded", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-07T12:00:00Z"));
  try {
    const lesson = (over: object) => ({
      group_id: 5,
      lesson_date: "2026-10-05",
      start_time: "16:00:00",
      chapter_title: "Bonding",
      slot_id: 1,
      recorded: true,
      ...over,
    });
    stubFetch(
      ONE_CLASS,
      null,
      [],
      overviewWith({
        week: { ...EMPTY_OVERVIEW.week, week_start: "2026-10-05", week_end: "2026-10-11" },
        week_lessons: [
          lesson({}),
          lesson({ lesson_date: "2026-10-06", slot_id: 2, recorded: false }),
          lesson({ lesson_date: "2026-10-09", slot_id: 3, recorded: false, start_time: null }),
          // A class with only a timetable: no plan to fall behind, so never asked.
          lesson({
            group_id: 5,
            lesson_date: "2026-10-05",
            slot_id: null,
            recorded: false,
            start_time: "09:00:00",
          }),
        ],
      }),
    );
    renderDashboard();
    const table = await screen.findByRole("table");
    const cells = within(table).getAllByRole("cell").slice(-7);
    expect(cells[0]).toHaveTextContent("16:00Bondingrecorded");
    // Yesterday's, not recorded: the one thing on the grid to act on.
    expect(within(table).getAllByRole("link", { name: /^How did it go\?/ })).toHaveLength(1);
    expect(within(cells[1]).getByRole("link", { name: /^How did it go\?/ })).toHaveAttribute(
      "href",
      "/tutor/groups/5/plan?slot=2&date=2026-10-06",
    );
    // A lesson with no known time says none, and never midnight.
    expect(cells[4].textContent).toBe("Bonding");
    expect(within(table).getByRole("columnheader", { name: /^Today/ })).toHaveTextContent("7");
  } finally {
    vi.useRealTimers();
  }
});

test("a server that does not send the week yet shows no week, never an empty one", async () => {
  stubFetch(ONE_CLASS, null, [], overviewWith({ week_lessons: undefined }));
  renderDashboard();
  expect(await screen.findByText("This week in numbers")).toBeInTheDocument();
  expect(screen.queryByText("No lessons this week.")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "The week" })).not.toBeInTheDocument();
});

test("what needs the tutor comes before the week, as on the board", async () => {
  stubFetch(ONE_CLASS);
  renderDashboard();
  const order = ["Needs you", "The week", "This week in numbers"];
  const headings = await waitFor(() => {
    const found = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent?.replace(/\s*\d+$/, ""))
      .filter((t) => order.includes(t ?? ""));
    expect(found).toHaveLength(order.length);
    return found;
  });
  expect(headings).toEqual(order);
});

const WAVES_PROMPT = {
  group_id: 5,
  group_name: "Physics A",
  subject_name: "Physics",
  chapter_id: 9,
  chapter_code: "4",
  chapter_title: "Waves",
  starts_on: "2026-10-01",
  ends_on: "2026-10-20",
  started: true,
};
/** One planned lesson on 7 October, 16:00 to 17:00, as today's list sends it... */
const BONDING_TODAY = {
  key: "slot-4",
  group_id: 5,
  group_name: "Physics A",
  subject_name: "Physics",
  slot_id: 4,
  lesson_id: null,
  source: "plan",
  start_time: "16:00:00",
  starts_at: "2026-10-07T16:00:00Z",
  ends_at: "2026-10-07T17:00:00Z",
  duration_min: 60,
  chapter_id: 2,
  chapter_code: "2",
  chapter_title: "Bonding",
  topics: [],
  local_date: "2026-10-07",
  recorded: false,
};
/** ...and as the week's grid does. */
const BONDING_WEEK = {
  group_id: 5,
  lesson_date: "2026-10-07",
  start_time: "16:00:00",
  chapter_title: "Bonding",
  slot_id: 4,
  recorded: false,
};

/** The sign-off waits on both reads, so a check that it is absent means
 *  nothing until both have answered. */
async function bothReadsAnswered() {
  await waitFor(() => {
    expect(lastClient.getQueryState(["assignments-attention"])?.status).toBe("success");
    expect(lastClient.getQueryState(["today-overview"])?.status).toBe("success");
  });
}

test("the sign-off never prints while a lesson or a chapter is still in Needs you (T-115)", async () => {
  const clearDay = {
    ...ONE_CLASS,
    classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
    review_count: 0,
  };
  stubFetch(
    {
      ...clearDay,
      behind_classes: [
        {
          group_id: 5,
          group_name: "Physics A",
          missed: 2,
          earliest_missed_date: "2026-10-01",
          chapter_id: 2,
        },
      ],
    } as TodayView,
    null,
    [],
  );
  const { unmount } = renderDashboard();
  expect(
    await screen.findByRole("link", { name: "2 lessons not recorded in the plan" }),
  ).toBeInTheDocument();
  await bothReadsAnswered();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
  unmount();

  stubFetch(
    {
      ...clearDay,
      chapter_prompts: [WAVES_PROMPT],
    } as TodayView,
    null,
    [],
  );
  renderDashboard();
  expect(
    await screen.findByRole("link", { name: "Upload the classified for Waves" }),
  ).toBeInTheDocument();
  await bothReadsAnswered();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

const CLEAR_VIEW = {
  ...ONE_CLASS,
  classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
  lessons: [],
  review_count: 0,
} as TodayView;

test("an open re-mark request keeps the sign-off back on its own", async () => {
  stubFetch(
    CLEAR_VIEW,
    null,
    [],
    overviewWith({
      remarks: [
        {
          submission_id: 7,
          assignment_title: "Forces worksheet",
          student_name: "Aya Hassan",
          group_name: "Physics A",
          reason: null,
        },
      ],
    }),
  );
  renderDashboard();
  expect(await screen.findByRole("link", { name: "Forces worksheet" })).toBeInTheDocument();
  await bothReadsAnswered();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

test("a past paper waiting to be marked is in Needs you, though no homework is", async () => {
  // The lists name nothing here, as for a colleague's work; the count is the whole organization's.
  stubFetch({ ...CLEAR_VIEW, review_count: 1 }, null, []);
  renderDashboard();
  expect(await screen.findByRole("link", { name: "1 piece of work to check" })).toHaveAttribute(
    "href",
    "/tutor/review",
  );
  await bothReadsAnswered();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

test("the count waits for the list, so work about to be named is not a nameless row first", async () => {
  stubFetch(
    { ...CLEAR_VIEW, review_count: 1, chapter_prompts: [WAVES_PROMPT] } as TodayView,
    null,
    "pending",
  );
  renderDashboard();
  // The list has drawn, so a nameless row would be here by now.
  expect(await screen.findByRole("heading", { name: /Needs you/ })).toHaveTextContent("1");
  expect(screen.queryByRole("link", { name: /to check/ })).not.toBeInTheDocument();
});

test("when the list of work can't be loaded, the count of it still shows", async () => {
  stubFetch({ ...CLEAR_VIEW, review_count: 2 }, null, "fail");
  renderDashboard();
  expect(await screen.findByText("Couldn't check what needs you.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "2 pieces of work to check" })).toBeInTheDocument();
});

test("a lesson still on today keeps the sign-off back, counted from the agenda (T-083)", async () => {
  stubFetch(
    {
      ...ONE_CLASS,
      classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
      review_count: 0,
      lessons: [],
    },
    null,
    [],
    overviewWith({
      agenda: [
        {
          ...BONDING_TODAY,
          starts_at: new Date(Date.now() + 3 * 3_600_000).toISOString(),
          ends_at: new Date(Date.now() + 4 * 3_600_000).toISOString(),
        },
      ] as TodayOverview["agenda"],
    }),
  );
  renderDashboard();
  await screen.findByRole("heading", { level: 1, name: "This week" });
  await screen.findByRole("heading", { name: "The week" });
  await bothReadsAnswered();
  expect(screen.queryByText("That's everything. Enjoy your day.")).not.toBeInTheDocument();
});

test("a lesson that ended earlier today and nobody recorded asks how it went (T-115)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-07T18:00:00Z"));
  try {
    stubFetch(
      ONE_CLASS,
      null,
      [],
      overviewWith({
        week: { ...EMPTY_OVERVIEW.week, week_start: "2026-10-05", week_end: "2026-10-11" },
        week_lessons: [
          BONDING_WEEK,
          // Later today: not over yet, so not asked about.
          { ...BONDING_WEEK, start_time: "19:00:00", slot_id: 5 },
        ],
        agenda: [
          BONDING_TODAY,
          {
            ...BONDING_TODAY,
            key: "slot-5",
            slot_id: 5,
            start_time: "19:00:00",
            starts_at: "2026-10-07T19:00:00Z",
            ends_at: "2026-10-07T20:00:00Z",
          },
        ] as TodayOverview["agenda"],
      }),
    );
    renderDashboard();
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("link", { name: /^How did it go\?/ })).toHaveLength(1);
    // The phone's list of the same week asks too (both layouts are in the page).
    expect(screen.getAllByRole("link", { name: /^How did it go\?/ })).toHaveLength(2);
    expect(within(table).getByRole("link", { name: /^How did it go\?/ })).toHaveAttribute(
      "href",
      "/tutor/groups/5/plan?slot=4&date=2026-10-07",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a lesson that ends while Today is open asks how it went at the next poll (T-115)", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-07T16:30:00Z"));
  try {
    stubFetch(
      ONE_CLASS,
      null,
      [],
      overviewWith({
        week: { ...EMPTY_OVERVIEW.week, week_start: "2026-10-05", week_end: "2026-10-11" },
        week_lessons: [BONDING_WEEK],
        agenda: [BONDING_TODAY] as TodayOverview["agenda"],
      }),
    );
    renderDashboard();
    const table = await screen.findByRole("table");
    // Under way: not asked yet.
    expect(within(table).queryByRole("link", { name: /^How did it go\?/ })).toBeNull();
    // The lesson ends; the next poll brings the very same data.
    vi.setSystemTime(new Date("2026-10-07T17:05:00Z"));
    await lastClient.refetchQueries({ queryKey: ["today-overview"] });
    expect(
      await within(table).findByRole("link", { name: /^How did it go\?/ }),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test("a chapter put aside with Not now lets the day end with its sentence (T-115)", async () => {
  stubFetch(
    {
      ...ONE_CLASS,
      classes: [classRow({ status: "on_track", predicted_grade: "8", score: 82 })],
      review_count: 0,
      chapter_prompts: [WAVES_PROMPT],
    } as TodayView,
    null,
    [],
  );
  const ok = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).includes("/me/dismissals")
      ? new Response(JSON.stringify({ keys: ["chapter_prompt:5:9"] }), { status: 200 })
      : ok(input, init),
  );
  renderDashboard();
  expect(await screen.findByText("That's everything. Enjoy your day.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Upload the classified for Waves" })).toBeNull();
});
