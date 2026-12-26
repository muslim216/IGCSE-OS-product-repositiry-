import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SitMockPage from "../student/SitMockPage";
import MocksPage from "../student/MocksPage";
import { stubXhr } from "./fakeXhr";

// Nobody's own clock is at this offset by chance: the time shown is the zone in
// the student's account, not the browser's.
vi.mock("../auth/AuthContext", async (original) => ({
  ...(await original<typeof import("../auth/AuthContext")>()),
  useMyTimezone: () => "Asia/Kathmandu",
}));

const mock = {
  id: 7,
  subject_id: 1,
  group_id: 2,
  title: "Chemistry Mock — Paper 2",
  type: "mock",
  sat_on: null,
  status: "published",
  total_marks: 80,
  duration_minutes: 90,
  paper_name: "paper.pdf",
  mark_scheme_name: null,
  extraction_error: null,
  question_count: 12,
  questions: [],
};

const lateSubmission = {
  submission_id: 31,
  mock_id: 7,
  title: mock.title,
  subject_name: "Chemistry",
  status: "being_marked",
  submitted_at: "2026-09-14T10:00:00Z",
  measured_minutes: 97,
  submitted_late: true,
  raw_marks: null,
  max_marks: null,
};

/** Counts the calls to POST /open so a test can assert the clock is started
 *  once, not once per render — starting it twice is what the server's
 *  idempotency protects against, and the page must not lean on that. */
let openCalls = 0;

function mockFetch(clock: unknown, submission: unknown = null) {
  openCalls = 0;
  let current = submission;
  // Hand-ins go out by XMLHttpRequest (upload progress), not fetch.
  stubXhr(() => {
    current = lateSubmission;
    return { status: 200, body: lateSubmission };
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      // Most specific first — "/mocks/7" is a substring of every other path.
      if (url.includes("/open")) {
        openCalls += 1;
        return new Response(JSON.stringify(clock), { status: 200 });
      }
      if (url.includes("/my-submission")) {
        return new Response(JSON.stringify(current), { status: 200 });
      }
      if (url.includes("/mocks/7")) {
        return new Response(JSON.stringify(mock), { status: 200 });
      }
      return new Response(JSON.stringify(null), { status: 200 });
    }),
  );
}

function renderSit() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/student/mocks/7"]}>
        <Routes>
          <Route path="/student/mocks/:mockId" element={<SitMockPage />} />
        </Routes>
      </MemoryRouter>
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

test("opening a mock starts the clock exactly once", async () => {
  mockFetch({
    opened_at: "2026-09-14T09:00:00Z",
    due_at: "2026-09-14T10:30:00Z",
    seconds_remaining: 5400,
    overdue: false,
  });
  renderSit();
  expect(await screen.findByText("Chemistry Mock — Paper 2")).toBeInTheDocument();
  await waitFor(() => expect(openCalls).toBe(1));
  expect(openCalls).toBe(1);
});

test("a running clock shows how long is left", async () => {
  mockFetch({
    opened_at: "2026-09-14T09:00:00Z",
    due_at: "2026-09-14T10:30:00Z",
    seconds_remaining: 3725,
    overdue: false,
  });
  renderSit();
  expect(await screen.findByText("Time left")).toBeInTheDocument();
  expect(screen.getByText(/^1:0[12]:0\d$/)).toBeInTheDocument();
});

test("a mock with no duration shows no countdown rather than a zero", async () => {
  // `seconds_remaining` is null when the tutor set no time limit. A "0:00" or
  // an empty bar would be an invented measurement (PROD-2, UX-19).
  mockFetch({
    opened_at: "2026-09-14T09:00:00Z",
    due_at: null,
    seconds_remaining: null,
    overdue: false,
  });
  renderSit();
  expect(await screen.findByText("Chemistry Mock — Paper 2")).toBeInTheDocument();
  expect(screen.queryByText("Time left")).not.toBeInTheDocument();
  expect(screen.queryByText(/0:00/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Your time is up/)).not.toBeInTheDocument();
});

test("when the time is up the student is told and can still hand in", async () => {
  mockFetch({
    opened_at: "2026-09-14T09:00:00Z",
    due_at: "2026-09-14T10:30:00Z",
    seconds_remaining: 0,
    overdue: true,
  });
  renderSit();
  expect(await screen.findByText(/Your time is up/)).toBeInTheDocument();
  expect(screen.getByText(/You can still hand in/)).toBeInTheDocument();
  // The whole point of the feature: a late hand-in is accepted, never blocked.
  const button = screen.getByRole("button", { name: "Hand in" });
  fireEvent.change(screen.getByLabelText(/Or type your answers/), {
    target: { value: "my answers" },
  });
  expect(button).toBeEnabled();
});

test.each([
  ["before it is marked", {}, null],
  ["once it is marked", { status: "marked", raw_marks: 41, max_marks: 60 }, "41 out of 60"],
  // A real zero is a result (PROD-2).
  ["when it scored nothing", { status: "marked", raw_marks: 0, max_marks: 60 }, "0 out of 60"],
])("a handed-in mock says where its result is %s", async (_when, over, result) => {
  mockFetch(null, { ...lateSubmission, ...over });
  renderSit();
  expect(await screen.findByText("You took 97 minutes.")).toBeInTheDocument();
  const waiting = screen.queryByText("Your result will show here once it's marked.");
  if (result === null) {
    expect(waiting).toBeInTheDocument();
    expect(screen.queryByText(/You scored/)).not.toBeInTheDocument();
  } else {
    expect(waiting).not.toBeInTheDocument();
    expect(screen.getByText(/You scored/)).toHaveTextContent(`You scored ${result} marks`);
  }
});

test("a late hand-in tells the student their tutor can see it was late", async () => {
  mockFetch({
    opened_at: "2026-09-14T09:00:00Z",
    due_at: "2026-09-14T10:30:00Z",
    seconds_remaining: 0,
    overdue: true,
  });
  renderSit();
  fireEvent.change(await screen.findByLabelText(/Or type your answers/), {
    target: { value: "my answers" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Hand in" }));

  expect(await screen.findByText(/your tutor can see that/)).toBeInTheDocument();
  expect(screen.getByText("You took 97 minutes.")).toBeInTheDocument();
  expect(screen.getByText(/still\s+marked in full/)).toBeInTheDocument();
});

test("the countdown is the server's answer, not the browser's own tick", async () => {
  // The distinction this proves: a page that asks once and then counts down
  // locally forever would pass every other test here. It would also let a
  // student gain time by sleeping the laptop or moving the device clock, which
  // is the whole reason `AV-116` puts the clock on the server.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    // The server's second answer says less time is left than a local tick
    // would have counted — 10 minutes, not the ~89 the first answer implies.
    let answers = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/open")) {
          answers += 1;
          return new Response(
            JSON.stringify({
              opened_at: "2026-09-14T09:00:00Z",
              due_at: "2026-09-14T10:30:00Z",
              seconds_remaining: answers === 1 ? 5400 : 600,
              overdue: false,
            }),
            { status: 200 },
          );
        }
        if (url.includes("/my-submission")) {
          return new Response(JSON.stringify(null), { status: 200 });
        }
        if (url.includes("/mocks/7")) {
          return new Response(JSON.stringify(mock), { status: 200 });
        }
        return new Response(JSON.stringify(null), { status: 200 });
      }),
    );

    renderSit();
    expect(await screen.findByText(/90:00|1:30:00|89:5\d/)).toBeInTheDocument();

    // Past the re-ask interval.
    await vi.advanceTimersByTimeAsync(31_000);

    // The server's newer, smaller number wins over the local tick.
    await waitFor(() => expect(answers).toBeGreaterThan(1));
    await waitFor(() => expect(screen.getByText(/10:00|9:5\d/)).toBeInTheDocument());
  } finally {
    vi.useRealTimers();
  }
});

test("hand in waits for the clock to have started, but never for it to run out", async () => {
  // Submitting before `/open` answers records no start time at all: the server
  // then cannot measure the sitting or flag it late, silently. Submitting after
  // it has *run out* is fine and must stay fine — that is the whole feature.
  let releaseOpen: ((value: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/open")) {
        return new Promise<Response>((resolve) => {
          releaseOpen = resolve;
        });
      }
      if (url.includes("/my-submission")) {
        return new Response(JSON.stringify(null), { status: 200 });
      }
      if (url.includes("/mocks/7")) {
        return new Response(JSON.stringify(mock), { status: 200 });
      }
      return new Response(JSON.stringify(null), { status: 200 });
    }),
  );

  renderSit();
  const typed = await screen.findByLabelText(/type/i);
  fireEvent.change(typed, { target: { value: "my answers" } });

  // The clock has not answered yet.
  expect(screen.getByRole("button", { name: /Hand in/ })).toBeDisabled();

  releaseOpen?.(
    new Response(
      JSON.stringify({
        opened_at: "2026-09-14T09:00:00Z",
        due_at: "2026-09-14T09:30:00Z",
        // Already out of time — and the button must come back anyway.
        seconds_remaining: 0,
        overdue: true,
      }),
      { status: 200 },
    ),
  );

  await waitFor(() => expect(screen.getByRole("button", { name: /Hand in/ })).toBeEnabled());
});

test("a list that failed to load says so rather than looking empty", async () => {
  // "Your tutor hasn't set you a mock yet" is the one thing a student must not
  // be told when the truth is that we could not ask.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("nope", { status: 500 })),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <MocksPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/couldn't load your mocks/i)).toBeInTheDocument();
  expect(screen.queryByText(/hasn't set you a mock yet/i)).not.toBeInTheDocument();
});

test("the clock stops asking once the mock is handed in", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockFetch(
      {
        opened_at: "2026-09-14T09:00:00Z",
        due_at: "2026-09-14T10:30:00Z",
        seconds_remaining: 5400,
        overdue: false,
      },
      lateSubmission,
    );
    renderSit();
    await waitFor(() => expect(openCalls).toBe(1));
    await screen.findByText(/You took 97 minutes/);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(openCalls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("and never asks again when the tutor set no time limit", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockFetch({
      opened_at: "2026-09-14T09:00:00Z",
      due_at: null,
      seconds_remaining: null,
      overdue: false,
    });
    renderSit();
    await waitFor(() => expect(openCalls).toBe(1));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(openCalls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("and stops once the server says the time is up", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    mockFetch({
      opened_at: "2026-09-14T09:00:00Z",
      due_at: "2026-09-14T10:30:00Z",
      seconds_remaining: 0,
      overdue: true,
    });
    renderSit();
    await waitFor(() => expect(openCalls).toBe(1));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(openCalls).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a mock handed in says when it was sent, in the student's own time zone", async () => {
  mockFetch(
    {
      opened_at: "2026-09-14T09:00:00Z",
      due_at: null,
      seconds_remaining: null,
      overdue: false,
    },
    lateSubmission,
  );
  renderSit();
  expect(await screen.findByText(/^Sent 14 Sept?( 2026)? at 15:45\.$/)).toBeInTheDocument();
});
