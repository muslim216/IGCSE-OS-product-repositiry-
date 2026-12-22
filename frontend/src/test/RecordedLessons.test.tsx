import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import RecordedLessons from "../tutor/RecordedLessons";

/* Each register is its own request, so only the latest lessons load one on open. */

// Newest first, as the group endpoint returns them.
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

afterEach(() => vi.unstubAllGlobals());

test("only the latest three lessons fetch a register until older ones are asked for", async () => {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const body = url.includes("/attendance") ? [] : lessons;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RecordedLessons groupId={7} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const more = await screen.findByRole("button", { name: "Show 2 older lessons" });
  await screen.findAllByText("No students in this class yet.");
  const loaded = () =>
    urls
      .filter((u) => u.includes("/attendance"))
      .map((u) => Number(u.match(/lessons\/(\d+)\/attendance/)?.[1]))
      .sort();
  // The three most recent, never the oldest.
  expect(loaded()).toEqual([3, 4, 5]);

  fireEvent.click(more);
  await waitFor(() =>
    expect(screen.getAllByText("No students in this class yet.")).toHaveLength(5),
  );
  expect(loaded()).toEqual([1, 2, 3, 4, 5]);
});

/* T-098: the plan's "Lesson overview" links here as #lesson-N. An older lesson
   is not on screen until the list opens out, so the link opens it and brings
   that lesson into view. */
test("a link to an older lesson opens the full list and brings that lesson into view", async () => {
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

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/plan#lesson-1"]}>
        <RecordedLessons groupId={7} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(document.getElementById("lesson-1")).not.toBeNull());
  await waitFor(() => expect(scrolled).toContain("lesson-1"));
  expect(document.getElementById("lesson-1")).toHaveFocus();
  Element.prototype.scrollIntoView = original;
});
