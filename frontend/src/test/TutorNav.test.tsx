import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";
import { GROUP_PALETTE } from "../lib/groupColour";

/* The tutor's menu (T-092): Today, Students, Library, then the tutor's groups,
   then Subjects and Settings. Everything else the old twelve-item menu held is
   still reachable, from the page it belongs to. */

const EMPTY_TODAY = {
  class_count: 0,
  joined_student_count: 0,
  classes_with_evidence: 0,
  classes: [],
  lessons: [],
  review_count: 0,
  chapter_prompts: [],
  behind_classes: [],
};

const group = (id: number, name: string) => ({
  id,
  name,
  subject: { id: 7, exam_board: "Edexcel IGCSE", code: "4CH1", name: "Chemistry" },
  member_count: 3,
  published_assignment_count: 0,
  awaiting_review_count: 0,
  next_lesson: null,
});

type GroupsReply = "ok" | "empty" | "fail" | "never";

function mockTutor(groups: GroupsReply = "ok") {
  const user = { id: 1, email: "t@example.com", username: null, role: "tutor", name: "Demo Tutor" };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/v1/auth/me")) return new Response(JSON.stringify(user));
    if (url.endsWith("/api/v1/today")) return new Response(JSON.stringify(EMPTY_TODAY));
    if (url.endsWith("/api/v1/groups")) {
      if (groups === "never") return new Promise<Response>(() => {});
      if (groups === "fail") return new Response("{}", { status: 500 });
      const rows =
        groups === "ok" ? [group(4, "Year 10 Chemistry"), group(9, "Year 11 Physics")] : [];
      return new Response(JSON.stringify(rows));
    }
    return new Response(JSON.stringify([]));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderApp(entry: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider>
        <MemoryRouter initialEntries={[entry]}>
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

const sidebar = async () => within(await screen.findByRole("complementary"));
const current = (nav: { queryAllByRole: (role: "link") => HTMLElement[] }) =>
  // The avatar link goes to Settings too, and the router lights it by itself.
  nav
    .queryAllByRole("link")
    .filter(
      (l) =>
        l.getAttribute("aria-current") === "page" &&
        !l.getAttribute("aria-label")?.startsWith("Your account"),
    );

test("the sidebar shows the new menu, with a swatch on each group, and none of the old items", async () => {
  mockTutor();
  renderApp("/tutor");
  const nav = await sidebar();
  const group1 = await nav.findByRole("link", { name: "Year 10 Chemistry" });
  expect(group1).toHaveAttribute("href", "/tutor/groups/4");
  expect(nav.getByRole("link", { name: "Year 11 Physics" })).toHaveAttribute(
    "href",
    "/tutor/groups/9",
  );
  const swatch = group1.querySelector("[data-swatch]") as HTMLElement;
  expect(GROUP_PALETTE).toContain(swatch.dataset.swatch);
  for (const [name, href] of [
    ["Today", "/tutor"],
    ["Students", "/tutor/students"],
    ["Library", "/tutor/library"],
    ["All groups", "/tutor/classes"],
    ["Subjects", "/tutor/subject-setup"],
    ["Settings", "/tutor/settings"],
  ])
    expect(nav.getByRole("link", { name })).toHaveAttribute("href", href);
  for (const old of [
    "Overview",
    "Review",
    "Homework",
    "Classes",
    "Mocks",
    "Past papers",
    "Readiness",
    "Reports",
    "Subject setup",
  ])
    expect(nav.queryByRole("link", { name: old })).not.toBeInTheDocument();
});

test.each([
  ["/tutor", "Today"],
  ["/tutor/today", "Today"],
  ["/tutor/students/9", "Students"],
  ["/tutor/library", "Library"],
  ["/tutor/past-papers", "Library"],
  ["/tutor/booklets", "Library"],
  ["/tutor/mocks", "Library"],
  ["/tutor/mocks/3", "Library"],
  ["/tutor/groups/4/students", "Year 10 Chemistry"],
  ["/tutor/subject-setup", "Subjects"],
  ["/tutor/syllabuses", "Subjects"],
  ["/tutor/settings", "Settings"],
])("%s lights only %s in the sidebar", async (path, label) => {
  mockTutor();
  renderApp(path);
  const nav = await sidebar();
  await nav.findByRole("link", { name: "Year 10 Chemistry" });
  await waitFor(() => expect(current(nav).map((l) => l.textContent)).toEqual([label]));
});

test("a page outside the menu, such as a student's own Students tab, lights nothing it should not", async () => {
  mockTutor();
  renderApp("/tutor/groups/4/students");
  const nav = await sidebar();
  await waitFor(() => expect(current(nav)).toHaveLength(1));
  expect(nav.getByRole("link", { name: "Students" })).not.toHaveAttribute("aria-current");
});

test("while the groups load the sidebar shows three placeholder rows", async () => {
  mockTutor("never");
  renderApp("/tutor");
  const nav = await sidebar();
  const loading = await nav.findByRole("status");
  expect(loading).toHaveTextContent("Loading your groups");
  expect(loading.querySelectorAll(".avora-skeleton")).toHaveLength(3);
});

test("a failed groups request says so and Retry asks again", async () => {
  const fetchMock = mockTutor("fail");
  renderApp("/tutor");
  const nav = await sidebar();
  expect(await nav.findByText("Couldn't load your groups")).toBeInTheDocument();
  const calls = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/groups")).length;
  const before = calls();
  fireEvent.click(nav.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls()).toBeGreaterThan(before));
});

test("a tutor with no groups sees a plain line and a way to make one", async () => {
  mockTutor("empty");
  renderApp("/tutor");
  const nav = await sidebar();
  expect(await nav.findByText("No groups yet")).toBeInTheDocument();
  expect(nav.getByRole("link", { name: "New group" })).toHaveAttribute("href", "/tutor/classes");
});

test("the phone bar has exactly four tabs, and Groups opens a list of links, not a menu", async () => {
  mockTutor();
  renderApp("/tutor");
  const bar = await screen.findByRole("navigation", { name: "Tutor tabs" });
  expect(
    within(bar)
      .getAllByRole("link")
      .map((l) => l.textContent),
  ).toEqual(["Today", "Students", "Library"]);
  const groups = within(bar).getByRole("button", { name: "Groups" });
  expect(within(bar).getAllByRole("link").length + within(bar).getAllByRole("button").length).toBe(
    4,
  );
  expect(groups).toHaveAttribute("aria-expanded", "false");
  expect(groups).not.toHaveAttribute("aria-haspopup");
  fireEvent.click(groups);
  expect(groups).toHaveAttribute("aria-expanded", "true");
  const panel = document.getElementById(
    groups.getAttribute("aria-controls") as string,
  ) as HTMLElement;
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  const list = within(panel);
  expect(await list.findByRole("link", { name: "Year 10 Chemistry" })).toBeInTheDocument();
  expect(list.getAllByRole("link").map((l) => l.textContent)).toEqual([
    "All groups",
    "Year 10 Chemistry",
    "Year 11 Physics",
    "Subjects",
    "Settings",
  ]);
  expect(list.getByRole("link", { name: "All groups" })).toHaveAttribute("href", "/tutor/classes");
  for (const l of list.getAllByRole("link")) expect(l.className).toContain("min-h-11");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(groups).toHaveAttribute("aria-expanded", "false"));
  expect(panel).not.toBeInTheDocument();
  expect(groups).toHaveFocus();
});

test("choosing a group closes the phone panel, and the Groups button names the group and is barred", async () => {
  mockTutor();
  renderApp("/tutor/groups/9/homework");
  const bar = await screen.findByRole("navigation", { name: "Tutor tabs" });
  const groups = await within(bar).findByRole("button", {
    name: /^Groups\s*,\s*current page: Year 11 Physics$/,
  });
  // Colour is not the only cue: a bar sits on the button too.
  expect(groups.querySelector("span[aria-hidden]")).not.toBeNull();
  fireEvent.click(groups);
  const panel = document.getElementById(
    groups.getAttribute("aria-controls") as string,
  ) as HTMLElement;
  fireEvent.click(await within(panel).findByRole("link", { name: "Year 10 Chemistry" }));
  await waitFor(() => expect(groups).toHaveAttribute("aria-expanded", "false"));
});

test("the Groups button names Settings when the page is Settings, and nothing on Today", async () => {
  mockTutor();
  const first = renderApp("/tutor/settings");
  const bar = await screen.findByRole("navigation", { name: "Tutor tabs" });
  expect(
    within(bar).getByRole("button", { name: /^Groups\s*,\s*current page: Settings$/ }),
  ).toBeInTheDocument();
  first.unmount();
  mockTutor();
  renderApp("/tutor");
  expect(
    within(await screen.findByRole("navigation", { name: "Tutor tabs" })).getByRole("button", {
      name: "Groups",
    }),
  ).toBeInTheDocument();
});

test("the current group row and the All link carry a marker beyond colour", async () => {
  mockTutor();
  renderApp("/tutor/classes");
  const nav = await sidebar();
  const all = await nav.findByRole("link", { name: "All groups" });
  expect(all).toHaveAttribute("aria-current", "page");
  // The All link is static; the group row waits for the groups query.
  const row = await nav.findByRole("link", { name: "Year 10 Chemistry" });
  expect(row.className).toContain("border-transparent");
});

test("the Library page links to Past papers, Booklets and Mocks", async () => {
  mockTutor();
  renderApp("/tutor/library");
  const main = within(await screen.findByRole("main"));
  fireEvent.click(main.getByRole("button", { name: "Upload" }));
  expect(main.getByRole("link", { name: /^A past paper/ })).toHaveAttribute(
    "href",
    "/tutor/past-papers",
  );
  expect(main.getByRole("link", { name: /^A booklet/ })).toHaveAttribute("href", "/tutor/booklets");
  expect(main.getByRole("link", { name: /^A mock/ })).toHaveAttribute("href", "/tutor/mocks");
});
