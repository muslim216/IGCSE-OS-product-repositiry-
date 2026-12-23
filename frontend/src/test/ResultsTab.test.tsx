import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import ResultsTab from "../tutor/tabs/ResultsTab";

function renderTab() {
  const subject = { id: 9, exam_board: "Edexcel", name: "Chemistry", code: "4CH1" };
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/r"]}>
        <Routes>
          <Route element={<Outlet context={{ groupId: 5, group: { id: 5, subject } }} />}>
            <Route path="/r" element={<ResultsTab />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const expectReportLinks = () => {
  expect(screen.getByRole("link", { name: "Class report" })).toHaveAttribute(
    "href",
    "/tutor/reports/5",
  );
  expect(screen.getByRole("link", { name: "Readiness across classes" })).toHaveAttribute(
    "href",
    "/tutor/readiness",
  );
};

afterEach(() => vi.unstubAllGlobals());

// They are the only way in to either page.
test("the report links are there while the tab loads", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  renderTab();
  expectReportLinks();
});

test("the report links are there when the results fail to load", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 500 })),
  );
  renderTab();
  expect(await screen.findByText("Couldn't load this class's results")).toBeInTheDocument();
  expectReportLinks();
});

test("the syllabus is on the tab even when the results fail to load", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes("/topics")
        ? new Response(
            JSON.stringify([{ id: 1, code: "1.3", title: "Atomic structure", parent_id: null }]),
          )
        : new Response("{}", { status: 500 }),
    ),
  );
  renderTab();
  expect(await screen.findByText("Atomic structure")).toBeInTheDocument();
});

test("results that failed to load are asked for again", async () => {
  const fetch = vi.fn(async (_input: RequestInfo | URL) => new Response("{}", { status: 500 }));
  vi.stubGlobal("fetch", fetch);
  renderTab();
  const alert = (await screen.findByText("Couldn't load this class's results")).closest(
    "[role=alert]",
  ) as HTMLElement;
  const asked = () => fetch.mock.calls.filter(([url]) => String(url).includes("/today/classes/"));
  const before = asked().length;
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(asked()).toHaveLength(before + 1));
});
