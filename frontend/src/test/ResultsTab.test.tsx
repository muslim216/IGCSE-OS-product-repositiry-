import { render, screen } from "@testing-library/react";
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
