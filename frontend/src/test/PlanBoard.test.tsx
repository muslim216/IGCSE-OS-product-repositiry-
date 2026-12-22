import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { expect, test, vi } from "vitest";
import type { Assignment } from "../api/homework";
import RecordedLessons from "../tutor/RecordedLessons";
import {
  overviewWith,
  pinTodayToWednesday,
  plan,
  renderView,
  slot,
  stubPlanApi,
} from "./planFixtures";

/* T-098: the Plan tab as on the once-built board. Today is Wed 13 Jan 2027. */

pinTodayToWednesday();

const hw = (id: number, due_at: string | null, title = `Homework ${id}`) =>
  ({ id, title, status: "published", due_at, submission_count: 2 }) as unknown as Assignment;

test("homework the plan cannot place is listed, never dropped", async () => {
  stubPlanApi(() =>
    overviewWith({ accepted: plan([slot(1, "2027-01-11"), slot(2, "2027-01-14")]) }),
  );
  renderView({ homework: [hw(1, null, "No date"), hw(2, "2027-01-11T17:00:00Z", "On day one")] });
  const box = within(
    (await screen.findByRole("heading", { name: "Homework not under a lesson" })).closest(
      "section",
    )!,
  );
  expect(box.getByRole("link", { name: /No date/ })).toBeInTheDocument();
  expect(box.getByRole("link", { name: /On day one/ })).toBeInTheDocument();
  expect(box.getByText(/on or before the plan's first lesson/)).toBeInTheDocument();
});

test("a lesson recorded in the last week still offers homework; an older one says None", async () => {
  stubPlanApi(() =>
    overviewWith({
      accepted: plan([
        slot(1, "2027-01-05", { provenance: "confirmed" }),
        slot(2, "2027-01-06", { provenance: "confirmed" }),
        slot(3, "2027-01-11", { provenance: "confirmed" }),
      ]),
    }),
  );
  renderView({ homework: [] });
  fireEvent.click(await screen.findByText(/Earlier:/));
  // 13 Jan less 7 days is 6 Jan: that day still counts, the 5th does not.
  expect(
    await screen.findByRole("link", { name: "+ Add homework after Monday 11 Jan" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "+ Add homework after Wednesday 6 Jan" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "+ Add homework after Tuesday 5 Jan" })).toBeNull();
  expect(screen.getAllByText("None")).toHaveLength(1);
});

test("each homework says which lesson it follows; a cancelled lesson says nothing", async () => {
  stubPlanApi(() =>
    overviewWith({
      accepted: plan([slot(1, "2027-01-11"), slot(2, "2027-01-14", { cancelled: true })]),
    }),
  );
  renderView({ homework: [hw(1, "2027-01-12T17:00:00Z", "Atoms practice")] });
  expect(await screen.findByText("After Monday 11 Jan")).toBeInTheDocument();
  expect(screen.queryByText("After Thursday 14 Jan")).toBeNull();
});

test("only the chapter being taught opens out, into the weeks that teach it", async () => {
  const two = { chapter_id: 2, chapter_code: "C2", chapter_title: "Bonding" };
  stubPlanApi(() =>
    overviewWith({
      accepted: plan([
        slot(1, "2027-01-04", { provenance: "confirmed" }),
        slot(2, "2027-01-11"),
        slot(3, "2027-01-18", two),
        slot(4, "2027-02-01"),
      ]),
    }),
  );
  renderView({ homework: [] });
  const year = within(await screen.findByRole("complementary", { name: "The year" }));
  // Chapter C1 is taught in weeks 1, 2 and 4; week 3 is chapter C2. Weeks count only weeks with lessons.
  const weeks = year.getAllByText(/^Week \d/).map((w) => w.textContent);
  expect(weeks).toEqual(["Week 1", "Week 2 · this week", "Week 4"]);
  expect(year.getByText(/C2 Bonding/)).toBeInTheDocument();
});

test("Lesson overview brings its lesson into view every time it is pressed", async () => {
  const lessons = [5, 4, 3, 2, 1].map((id) => ({
    id,
    group_id: 7,
    date: `2026-10-0${id}`,
    duration_min: 60,
    notes: null,
    schedule_slot_id: null,
    mode: "in_person",
    start_time: null,
    origin: "tutor",
    topics: [],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes("/attendance") ? [] : lessons;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  const scrolled: string[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
  try {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Overview() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate({ pathname: "/plan", hash: "#lesson-2" })}>
          Lesson overview
        </button>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/plan"]}>
          <Overview />
          <RecordedLessons groupId={7} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: /older lesson/ });
    fireEvent.click(screen.getByRole("button", { name: "Lesson overview" }));
    await waitFor(() => expect(scrolled).toContain("lesson-2"));
    const first = scrolled.length;
    // The same link pressed again is a new navigation to the same address.
    fireEvent.click(screen.getByRole("button", { name: "Lesson overview" }));
    await waitFor(() => expect(scrolled.length).toBeGreaterThan(first));
    expect(screen.getByRole("article", { name: "2026-10-02" })).toBeInTheDocument();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test("a week in the year outline scrolls to its card and takes focus, with no history step", async () => {
  stubPlanApi(() =>
    overviewWith({ accepted: plan([slot(1, "2027-01-11"), slot(2, "2027-01-18")]) }),
  );
  const scrolled: string[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.id);
  };
  try {
    renderView({ homework: [] });
    const year = within(await screen.findByRole("complementary", { name: "The year" }));
    const link = year.getByRole("link", { name: "Week 2" });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(scrolled).toContain("plan-week-2"));
    expect(document.getElementById("plan-week-2")).toHaveFocus();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});
