import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import ActivityMenu from "../components/ActivityMenu";

const SUMMARY = {
  count: 1,
  items: [
    {
      kind: "homework_marked",
      label: "Algebra homework marked",
      sublabel: "Maths",
      link: "/student/homework/3",
      occurred_at: "2026-09-30T10:00:00Z",
    },
  ],
};

const ok = () => new Response(JSON.stringify(SUMMARY), { status: 200 });
const failure = () => new Response(JSON.stringify({ detail: "boom" }), { status: 500 });

/** Each call takes the next response; the last one repeats. */
function stubFetch(...responses: (() => Response)[]) {
  const fetchMock = vi.fn(async () => (responses.length > 1 ? responses.shift()! : responses[0])());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderMenu() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        {/* Stands in for the desktop sidebar: its own scroll container. */}
        <aside data-testid="sidebar" style={{ overflowY: "auto" }}>
          <ActivityMenu />
        </aside>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

test("a failed load offers a retry rather than waiting out the poll", async () => {
  const fetchMock = stubFetch(failure, ok);
  renderMenu();
  fireEvent.click(screen.getByRole("button", { name: "Activity" }));
  expect(await screen.findByText("Activity couldn't be loaded.")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Algebra homework marked")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test("the bell discloses the panel it controls, and does not announce a menu", async () => {
  stubFetch(ok);
  renderMenu();
  const bell = await screen.findByRole("button", { name: "Activity, 1 waiting" });
  expect(bell).not.toHaveAttribute("aria-haspopup");
  expect(bell).not.toHaveAttribute("aria-controls");

  fireEvent.click(bell);
  expect(bell).toHaveAttribute("aria-expanded", "true");
  const panel = document.getElementById(bell.getAttribute("aria-controls")!);
  expect(panel).toHaveTextContent("Algebra homework marked");
});

test("scrolling what the bell sits in closes the panel; scrolling the panel does not", async () => {
  // The panel is fixed-position, placed from where the bell was on open. When
  // the sidebar scrolls, the bell moves and the panel would be left behind.
  stubFetch(ok);
  renderMenu();
  fireEvent.click(await screen.findByRole("button", { name: "Activity, 1 waiting" }));
  expect(await screen.findByText("Algebra homework marked")).toBeInTheDocument();

  fireEvent.scroll(screen.getByRole("list"));
  // A page scroll leaves the sticky bell where it was — and it is what an
  // over-scroll of the panel's own list turns into.
  fireEvent.scroll(document);
  expect(screen.getByText("Algebra homework marked")).toBeInTheDocument();

  fireEvent.scroll(screen.getByTestId("sidebar"));
  await waitFor(() =>
    expect(screen.queryByText("Algebra homework marked")).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "Activity, 1 waiting" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test.each([
  // [screen width, where the bell sits, the panel's own width, its offset from the right]
  ["a phone, with the avatar beside the bell", 375, 300, 343, 16],
  ["a narrow phone", 320, 250, 288, 16],
  ["a tablet, with room to line up with the bell", 800, 700, 352, 68],
])("the panel stays on %s", async (_, screenWidth, bellLeft, width, right) => {
  stubFetch(ok);
  vi.stubGlobal("innerWidth", screenWidth);
  renderMenu();
  const bell = await screen.findByRole("button", { name: "Activity, 1 waiting" });
  bell.getBoundingClientRect = () => new DOMRect(bellLeft, 10, 32, 32);

  fireEvent.click(bell);

  const panel = document.getElementById(bell.getAttribute("aria-controls")!)!;
  expect(panel.style.width).toBe(`${width}px`);
  expect(panel.style.right).toBe(`${right}px`);
  expect(width + right).toBeLessThanOrEqual(screenWidth - 16);
});

test("a parent's request to delete a student has its own icon and leads to the undo", async () => {
  stubFetch(
    () =>
      new Response(
        JSON.stringify({
          count: 1,
          items: [
            {
              kind: "deletion_requested",
              label: "Mona Hassan asked to delete Sara Hassan's data",
              sublabel: "Will be deleted on Tue 12 Jan",
              link: "/tutor/students/7?tab=about#delete-data",
              occurred_at: "2026-12-29T10:00:00Z",
            },
          ],
        }),
        { status: 200 },
      ),
  );
  renderMenu();
  fireEvent.click(await screen.findByRole("button", { name: "Activity, 1 waiting" }));
  const line = await screen.findByRole("link", { name: /Mona Hassan asked to delete/ });
  expect(line).toHaveAttribute("href", "/tutor/students/7?tab=about#delete-data");
  expect(line).toHaveTextContent("Will be deleted on Tue 12 Jan");
  expect(line.querySelector("svg")).toHaveClass("lucide-user-x");
});
