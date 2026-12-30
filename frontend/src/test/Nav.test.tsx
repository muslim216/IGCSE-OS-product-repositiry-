import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";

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

function mockAuthedFetch(role: "student" | "tutor") {
  const user = { id: 1, email: "demo@example.com", username: null, role, name: "Demo User" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/auth/me")) {
        return new Response(JSON.stringify(user), { status: 200 });
      }
      if (url.endsWith("/api/v1/today")) {
        // The empty-account shape: Today renders without crashing (the onboarding
        // read below answers with a list, so it falls back to the plain empty state).
        return new Response(JSON.stringify(EMPTY_TODAY), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );
}

function renderApp(entry: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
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

test("a student's menu is four destinations, and all four fit the phone bar", async () => {
  mockAuthedFetch("student");
  renderApp("/student");
  const bar = await screen.findByRole("navigation", { name: "Student tabs" });
  // "Progress", not "Readiness": the destination is named for what the reader
  // gets, not for the engine behind one of its numbers.
  expect(
    within(bar)
      .getAllByRole("link")
      .map((l) => [l.textContent, l.getAttribute("href")]),
  ).toEqual([
    ["Home", "/student"],
    ["Work", "/student/homework"],
    ["Progress", "/student/progress"],
    ["Materials", "/student/files"],
  ]);
  expect(within(bar).queryByRole("button", { name: /More/ })).not.toBeInTheDocument();
});

test.each([
  ["Work", "/student/homework", ["Homework", "Past papers", "Mocks", "Exams"]],
  ["Work", "/student/past-papers", ["Homework", "Past papers", "Mocks", "Exams"]],
  ["Work", "/student/mocks", ["Homework", "Past papers", "Mocks", "Exams"]],
  ["Work", "/student/exams", ["Homework", "Past papers", "Mocks", "Exams"]],
  ["Materials", "/student/files", ["Files", "Recordings"]],
  ["Materials", "/student/recordings", ["Files", "Recordings"]],
])("%s stays lit on %s, with its tabs above the page", async (item, path, tabs) => {
  mockAuthedFetch("student");
  renderApp(path);
  const section = await screen.findByRole("navigation", { name: item });
  expect(
    within(section)
      .getAllByRole("link")
      .map((l) => l.textContent),
  ).toEqual(tabs);
  expect(within(section).getByRole("link", { current: "page" })).toHaveAttribute("href", path);
  const bar = screen.getByRole("navigation", { name: "Student tabs" });
  expect(within(bar).getByRole("link", { current: "page" })).toHaveTextContent(item);
  // The page itself is the one the tab names.
  const tab = within(section).getByRole("link", { current: "page" }).textContent!;
  expect(await screen.findByRole("heading", { level: 1, name: tab })).toBeInTheDocument();
});

// Doing one piece of work, there is nothing above it that leads away.
test.each(["/student/homework/3", "/student/past-papers/5", "/student/mocks/7"])(
  "%s keeps Work lit and shows no tabs",
  async (path) => {
    mockAuthedFetch("student");
    renderApp(path);
    const bar = await screen.findByRole("navigation", { name: "Student tabs" });
    expect(within(bar).getByRole("link", { current: "page" })).toHaveTextContent("Work");
    expect(screen.queryByRole("navigation", { name: "Work" })).not.toBeInTheDocument();
  },
);

// The server is what refuses the data (SEC-10); this keeps each role in its own app.
test.each([
  ["student", "/tutor/students", "Student tabs"],
  ["tutor", "/student/homework", "Tutor tabs"],
] as const)("a %s who opens %s lands in their own app", async (role, path, ownBar) => {
  mockAuthedFetch(role);
  renderApp(path);
  const bar = await screen.findByRole("navigation", { name: ownBar });
  expect(within(bar).getByRole("link", { current: "page" })).toHaveAttribute("href", `/${role}`);
});

test("the old Readiness URL still lands, on Progress", async () => {
  const user = { id: 1, email: "d@e.com", username: null, role: "student", name: "Demo" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/v1/auth/me"))
        return new Response(JSON.stringify(user), { status: 200 });
      if (url.includes("/api/v1/readiness/me")) {
        return new Response(JSON.stringify({ student_id: 1, student_name: "Demo", subjects: [] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );
  renderApp("/student/readiness");
  // A renamed destination must not 404 a bookmark: the route redirects rather
  // than disappearing (edge case 20). Landing on Progress's own empty state is
  // the proof — the old URL rendered a page, not the marketing site.
  expect(await screen.findByText("No progress to show yet.")).toBeInTheDocument();
});

test("the retired Papers & mocks hub URL lands on Past papers", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/papers");
  expect(await screen.findByRole("heading", { level: 1, name: "Past papers" })).toBeInTheDocument();
  const main = screen.getByRole("main");
  expect(within(main).queryByText("Papers & mocks")).not.toBeInTheDocument();
});

test("Booklets and Mocks are top-level pages: no back link to the retired hub", async () => {
  mockAuthedFetch("tutor");
  const view = renderApp("/tutor/booklets");
  await screen.findByRole("heading", { level: 1 });
  const main = screen.getByRole("main");
  expect(within(main).getByRole("link", { name: /Past papers/ })).toHaveAttribute(
    "href",
    "/tutor/past-papers",
  );
  view.unmount();

  mockAuthedFetch("tutor");
  renderApp("/tutor/mocks");
  await screen.findByRole("heading", { level: 1 });
  expect(within(screen.getByRole("main")).queryByText("Papers & mocks")).not.toBeInTheDocument();
});

test("the Library lists only teaching material, not setup or readiness", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/library");
  // Its kinds, and a pointer to where syllabuses went — not a card.
  const kinds = within(await screen.findByRole("group", { name: "Kind" }));
  expect(kinds.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Everything",
    "Classifieds",
    "Past papers",
    "Tests",
    "Files",
    "Recordings",
  ]);
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Subjects" })).toHaveAttribute(
    "href",
    "/tutor/subject-setup#syllabus",
  );
  const main = screen.getByRole("main");
  for (const label of ["Class readiness", "Preferences", "Grade boundaries", "Teaching guidance"]) {
    expect(within(main).queryByText(label)).not.toBeInTheDocument();
  }
});

test("Settings keeps only the messages and the account", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/settings");
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  // One open at a time; the other is in the page, hidden.
  expect(screen.getAllByRole("region").map((r) => r.id)).toEqual(["messages"]);
  expect(screen.getAllByRole("region", { hidden: true }).map((r) => r.id)).toEqual([
    "messages",
    "account",
  ]);
  const index = screen.getByRole("navigation", { name: "Settings sections" });
  expect(within(index).getAllByRole("link")).toHaveLength(2);
});

test("the old Syllabuses URL lands on Subjects at its Syllabus section", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/syllabuses");
  expect(await screen.findByRole("heading", { level: 1, name: "Subjects" })).toBeInTheDocument();
  await waitFor(() => expect(document.activeElement?.id).toBe("syllabus"));
});

test("the Past papers page links to Booklets", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/past-papers");
  const link = await screen.findByRole("link", { name: "Split it with Booklets" });
  expect(link).toHaveAttribute("href", "/tutor/booklets");
});

test("the list of sections opens the one it names and moves focus there", async () => {
  mockAuthedFetch("tutor");
  renderApp("/tutor/settings");
  const index = await screen.findByRole("navigation", { name: "Settings sections" });
  fireEvent.click(within(index).getByRole("link", { name: "Account and integrations" }));
  await waitFor(() => expect(document.activeElement?.id).toBe("account"));
  expect(screen.getAllByRole("region").map((r) => r.id)).toEqual(["account"]);
});
