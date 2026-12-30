import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import LibraryPage from "../tutor/LibraryPage";
import { GroupResourcesPanel } from "../tutor/GroupResourcesPanel";
import { axeViolations } from "./axe";

/* The Library is a record of the tutor's teaching material (9.3b), as one table
   (T-138): classifieds, past papers, tests, files and recordings. What has to
   hold: each kind loads by itself (one failing leaves the others), files open
   through the authenticated helper and recordings only as safe external links,
   and nothing here edits anything. */

const SUBJECTS = [
  { id: 7, exam_board: "Edexcel IGCSE", code: "4CH1", name: "Chemistry", grade_scale: "9-1" },
  { id: 8, exam_board: "Edexcel IGCSE", code: "4PH1", name: "Physics", grade_scale: "9-1" },
];
const CHAPTERS = [
  { id: 21, code: "2", title: "Bonding", position: 1 },
  { id: 22, code: "1", title: "States of matter", position: 2 },
];
const classified = (over: object) => ({
  id: 1,
  subject_id: 7,
  title: "Bonding set",
  file_name: "b.pdf",
  mark_scheme_name: null,
  chapter_id: 21,
  notes: "",
  created_at: "2026-09-20T10:00:00Z",
  used_in: [],
  ...over,
});
// The server sends them newest first, which is not teaching order.
const CLASSIFIEDS = [
  classified({ id: 2, title: "States set", chapter_id: 22 }),
  classified({
    id: 1,
    title: "Bonding set",
    mark_scheme_name: "ms.pdf",
    used_in: [
      { group_id: 1, group_name: "Chem Y10", homework_count: 2 },
      { group_id: 3, group_name: "Chem Y12", homework_count: 1 },
    ],
  }),
  classified({ id: 3, title: "Forces set", subject_id: 8, chapter_id: null }),
];
const resource = (over: object) => ({
  id: 10,
  group_id: 1,
  group_name: "Chem Y10",
  subject_id: 7,
  kind: "file",
  title: "Moles worksheet",
  url: null,
  file_name: "moles.pdf",
  created_at: "2026-09-21T10:00:00Z",
  ...over,
});
const FILES = [
  resource({ id: 10 }),
  resource({ id: 11, group_id: 2, group_name: "Phys Y11", subject_id: 8, title: "Forces sheet" }),
];
const RECORDINGS = [
  resource({
    id: 20,
    kind: "recording",
    title: "Lesson 4",
    url: "https://example.com/rec",
    file_name: null,
  }),
  resource({
    id: 21,
    kind: "recording",
    title: "Sneaky",
    url: "javascript:alert(1)",
    file_name: null,
  }),
];

const paper = (over: object) => ({
  id: 30,
  subject_id: 7,
  title: "Paper 4, June 2024",
  display_title: "Paper 4, June 2024",
  session_label: "June 2024",
  paper_number: "4",
  total_marks: 80,
  duration_minutes: 75,
  paper_name: "p4.pdf",
  mark_scheme_name: "p4-ms.pdf",
  extraction_error: null,
  question_count: 9,
  ...over,
});
const PAPERS = [
  paper({}),
  paper({ id: 31, title: null, paper_name: "scan.pdf", total_marks: null, question_count: 0 }),
  paper({
    id: 32,
    subject_id: 8,
    title: "Blurry",
    display_title: "Blurry",
    question_count: 0,
    mark_scheme_name: null,
    extraction_error: "boom",
  }),
];
const mock = (over: object) => ({
  id: 40,
  subject_id: 7,
  group_id: 1,
  title: "Chapter 2 test",
  type: "test",
  sat_on: null,
  status: "published",
  total_marks: 40,
  duration_minutes: null,
  paper_name: "t.pdf",
  mark_scheme_name: "t-ms.pdf",
  extraction_error: null,
  question_count: 10,
  ...over,
});
const MOCKS = [
  mock({}),
  mock({ id: 41, title: "Winter mock", type: "mock", group_id: null, mark_scheme_name: null }),
];
const GROUPS = [
  { id: 1, name: "Chem Y10", subject: SUBJECTS[0] },
  { id: 2, name: "Phys Y11", subject: SUBJECTS[1] },
];

interface Stub {
  classifieds?: unknown[] | "fail";
  papers?: unknown[] | "fail";
  mocks?: unknown[] | "fail";
  files?: unknown[] | "fail";
  recordings?: unknown[] | "fail";
  subjects?: unknown[] | "fail";
  chapters?: unknown[] | "fail";
  groups?: unknown[] | "fail";
}

function stub(s: Stub = {}) {
  const calls: { method: string; path: string }[] = [];
  const answers: Record<string, unknown[] | "fail"> = {
    "/api/v1/classifieds": s.classifieds ?? CLASSIFIEDS,
    "/api/v1/past-papers": s.papers ?? PAPERS,
    "/api/v1/mocks": s.mocks ?? MOCKS,
    "/api/v1/resources?kind=file": s.files ?? FILES,
    "/api/v1/resources?kind=recording": s.recordings ?? RECORDINGS,
    "/api/v1/subjects": s.subjects ?? SUBJECTS,
    "/api/v1/subjects/7/chapters": s.chapters ?? CHAPTERS,
    "/api/v1/groups": s.groups ?? GROUPS,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname + url.search;
      calls.push({ method: (init?.method ?? "GET").toUpperCase(), path });
      if (/\/(file|mark-scheme)$/.test(path)) return new Response("%PDF", { status: 200 });
      const answer = answers[path] ?? [];
      return answer === "fail"
        ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
        : new Response(JSON.stringify(answer), { status: 200 });
    }),
  );
  return calls;
}

const NOTHING: Stub = { classifieds: [], papers: [], mocks: [], files: [], recordings: [] };

function Where() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
}

function renderPage(entry = "/tutor/library") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <main>
          <LibraryPage />
        </main>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

const CONTROLS = /add|remove|delete|edit|save/i;

const table = () => screen.getByRole("table");
/** The names in the table, top to bottom. */
const names = () =>
  within(table())
    .getAllByRole("rowheader")
    .map((h) => h.querySelector("[data-name]")?.textContent);
const row = (name: string) => within(screen.getByText(name).closest("tr") as HTMLElement);
const kindButton = (name: string) =>
  within(screen.getByRole("group", { name: "Kind" })).getByRole("button", { name });
const subjectMenu = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Subject" });
const where = () => screen.getByTestId("where").textContent;
const everything = async () => {
  await screen.findByText("Bonding set");
  await screen.findByText("Winter mock");
  await screen.findByText("Paper 4, June 2024");
  await screen.findByText("Moles worksheet");
  await screen.findByText("Lesson 4");
};

afterEach(() => vi.unstubAllGlobals());

test("one table holds every kind, classifieds first and in teaching order", async () => {
  stub();
  renderPage();
  await everything();
  await screen.findByText("2 Bonding");

  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(
    within(table())
      .getAllByRole("columnheader")
      .map((h) => h.textContent),
  ).toEqual(["Name", "Subject and chapter", "Questions", "Mark scheme", "Used in"]);
  // "2 Bonding" is taught before "1 States of matter": position, not code order.
  expect(names()).toEqual([
    "Bonding set",
    "States set",
    "Forces set",
    "Paper 4, June 2024",
    "scan.pdf",
    "Blurry",
    "Chapter 2 test",
    "Winter mock",
    "Moles worksheet",
    "Forces sheet",
    "Lesson 4",
    "Sneaky",
  ]);
});

test("a row says its kind, subject and chapter, questions, mark scheme and classes", async () => {
  stub();
  renderPage();
  await everything();
  await screen.findByText("2 Bonding");
  await waitFor(() => expect(row("Bonding set").getByText("Chemistry")).toBeInTheDocument());

  const bonding = row("Bonding set");
  expect(bonding.getByText(/^Classified · Added 20 Sep/)).toBeInTheDocument();
  // Avora does not know how many questions a classified holds: words, not 0.
  expect(bonding.getByText("Does not apply")).toBeInTheDocument();
  expect(bonding.getByRole("button", { name: /^Attached/ })).toBeInTheDocument();
  expect(bonding.getByRole("link", { name: "Chem Y10" })).toHaveAttribute(
    "href",
    "/tutor/groups/1/homework",
  );
  expect(bonding.getByText(/2 pieces of homework/)).toBeInTheDocument();
  expect(bonding.getByText(/1 piece of homework/)).toBeInTheDocument();

  const states = row("States set");
  // Its answers may be in the same file, so it is not called missing.
  expect(states.getByText("No separate file")).toBeInTheDocument();
  expect(states.queryByText("Missing")).not.toBeInTheDocument();
  expect(states.getByText("Not used in your classes")).toBeInTheDocument();

  const read = row("Paper 4, June 2024");
  expect(read.getByText("9 · 80 marks")).toBeInTheDocument();
  await waitFor(() =>
    expect(read.getByRole("link", { name: "Chem Y10" })).toHaveAttribute(
      "href",
      "/tutor/groups/1/past-papers",
    ),
  );
  expect(row("scan.pdf").getByText("Still being read")).toBeInTheDocument();
  expect(row("Blurry").getByText("Couldn't be read")).toBeInTheDocument();
  expect(row("Blurry").getByText("Missing")).toBeInTheDocument();
  // Every class doing the subject can sit it, which is not the same as having used it.
  expect(row("Blurry").getAllByText("· open to the class", { exact: false })).not.toHaveLength(0);

  expect(row("Chapter 2 test").getByText("Class test")).toBeInTheDocument();
  expect(row("Chapter 2 test").getByText("10 · 40 marks")).toBeInTheDocument();
  expect(row("Winter mock").getByText("Mock")).toBeInTheDocument();
  expect(row("Winter mock").getByText("Not open to a class yet")).toBeInTheDocument();

  const file = row("Moles worksheet");
  expect(file.getByText(/^File · Shared 21 Sep/)).toBeInTheDocument();
  expect(file.getAllByText("Does not apply")).toHaveLength(2);
  expect(file.getByRole("link", { name: "Chem Y10" })).toHaveAttribute(
    "href",
    "/tutor/groups/1/materials",
  );
  // Nothing that is missing is ever a nought.
  for (const cell of within(table()).getAllByRole("cell"))
    expect(cell.textContent).not.toMatch(/(^|\s)0(\s|%|$)/);
});

test("papers and tests open their own pages", async () => {
  stub();
  renderPage();
  await everything();
  expect(screen.getByRole("link", { name: "Paper 4, June 2024" })).toHaveAttribute(
    "href",
    "/tutor/past-papers#paper-30",
  );
  expect(screen.getByRole("link", { name: "Winter mock" })).toHaveAttribute(
    "href",
    "/tutor/mocks/41",
  );
});

test("names and mark schemes open through the authenticated fetch, never a raw link", async () => {
  const calls = stub();
  const open = vi.fn();
  vi.stubGlobal("open", open);
  URL.createObjectURL = vi.fn(() => "blob:x");
  renderPage();
  await everything();

  const press = async (name: string, path: string) => {
    open.mockClear();
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(open).toHaveBeenCalledWith("blob:x", "_blank"));
    expect(calls.map((c) => c.path)).toContain(path);
  };
  await press("Open Moles worksheet", "/api/v1/resources/10/file");
  await press("Open questions for Bonding set", "/api/v1/classifieds/1/file");
  await press("Attached, open mark scheme for Bonding set", "/api/v1/classifieds/1/mark-scheme");
  await press(
    "Attached, open mark scheme for Paper 4, June 2024",
    "/api/v1/past-papers/30/mark-scheme",
  );
  await press("Attached, open mark scheme for Chapter 2 test", "/api/v1/mocks/40/mark-scheme");
  expect(document.querySelector('a[href*="/api/"]')).toBeNull();
});

test("a recording is a safe external link and an unsafe URL gets none", async () => {
  stub();
  renderPage();
  const watch = await screen.findByRole("link", { name: "Watch Lesson 4" });
  expect(watch).toHaveAttribute("href", "https://example.com/rec");
  expect(watch).toHaveAttribute("target", "_blank");
  expect(watch).toHaveAttribute("rel", "noreferrer noopener");
  // An unsafe URL is said to be unavailable, not silently dropped.
  expect(row("Sneaky").getByText(/Link not available/)).toBeInTheDocument();
  expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
});

test.each([
  ["Classifieds", "classifieds", ["Bonding set", "States set", "Forces set"]],
  ["Past papers", "past-papers", ["Paper 4, June 2024", "scan.pdf", "Blurry"]],
  ["Tests", "tests", ["Chapter 2 test", "Winter mock"]],
  ["Files", "files", ["Moles worksheet", "Forces sheet"]],
  ["Recordings", "recordings", ["Lesson 4", "Sneaky"]],
])(
  "%s shows that kind alone, in the address, and Back undoes it",
  async (label, kind, expected) => {
    stub();
    renderPage();
    await everything();
    expect(kindButton("Everything")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(kindButton(label));
    expect(where()).toBe(`/tutor/library?kind=${kind}`);
    expect(kindButton(label)).toHaveAttribute("aria-pressed", "true");
    expect(kindButton("Everything")).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(names()).toEqual(expected));

    // Pressing the one already shown adds nothing for Back to step through.
    fireEvent.click(kindButton(label));
    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    await waitFor(() => expect(where()).toBe("/tutor/library"));
    expect(names()).toHaveLength(12);
  },
);

test("a subject filters every kind, keeps the kind chosen, and Back undoes it", async () => {
  stub();
  renderPage("/tutor/library?kind=files");
  await screen.findByText("Moles worksheet");
  await waitFor(() => expect(subjectMenu()).toBeEnabled());

  fireEvent.change(subjectMenu(), { target: { value: "8" } });
  expect(where()).toBe("/tutor/library?kind=files&subject=8");
  expect(names()).toEqual(["Forces sheet"]);
  expect(screen.getByText("1 item shown")).toBeInTheDocument();

  fireEvent.click(kindButton("Everything"));
  expect(where()).toBe("/tutor/library?subject=8");
  await waitFor(() => expect(names()).toEqual(["Forces set", "Blurry", "Forces sheet"]));

  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(where()).toBe("/tutor/library?kind=files"));
  expect(subjectMenu().value).toBe("");
  expect(names()).toEqual(["Moles worksheet", "Forces sheet"]);
});

test("an address naming no kind or subject of the tutor's shows everything", async () => {
  stub();
  renderPage("/tutor/library?kind=constructor&subject=999");
  await everything();
  await waitFor(() => expect(names()).toHaveLength(12));
  expect(kindButton("Everything")).toHaveAttribute("aria-pressed", "true");
  expect(subjectMenu().value).toBe("");
});

test("each empty kind says so and points to where it is added", async () => {
  stub(NOTHING);
  renderPage();
  expect(await screen.findByText("Nothing in your Library yet.")).toBeInTheDocument();
  expect(screen.queryByRole("table")).toBeNull();

  for (const [kind, title, hint, link, href] of [
    [
      "Classifieds",
      "No classifieds yet.",
      /set homework from a class/,
      /homework/,
      "/tutor/classes",
    ],
    [
      "Past papers",
      "No past papers yet.",
      /every student/,
      /Add a past paper/,
      "/tutor/past-papers",
    ],
    ["Tests", "No tests yet.", /marks what your students hand in/, /Add a mock/, "/tutor/mocks"],
    ["Files", "No files shared yet.", /Materials tab/, /Choose a class/, "/tutor/classes"],
    [
      "Recordings",
      "No recordings shared yet.",
      /Materials tab/,
      /Choose a class/,
      "/tutor/classes",
    ],
  ] as const) {
    fireEvent.click(kindButton(kind));
    const empty = within(screen.getByText(title).parentElement as HTMLElement);
    expect(empty.getByText(hint)).toBeInTheDocument();
    expect(empty.getByRole("link", { name: link })).toHaveAttribute("href", href);
  }
});

test("a filter that matches nothing says so and offers the way back", async () => {
  stub({ recordings: RECORDINGS });
  renderPage("/tutor/library?kind=recordings&subject=8");
  expect(await screen.findByText("No recordings for Physics.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all subjects" }));
  expect(where()).toBe("/tutor/library?kind=recordings");
  expect(names()).toEqual(["Lesson 4", "Sneaky"]);
});

test.each([
  ["classifieds", "Your classifieds didn't load.", "Classifieds"],
  ["papers", "Your past papers didn't load.", "Past papers"],
  ["mocks", "Your tests didn't load.", "Tests"],
  ["files", "Your files didn't load.", "Files"],
  ["recordings", "Your recordings didn't load.", "Recordings"],
] as const)("%s failing says which and leaves the rest on screen", async (key, words, label) => {
  stub({ [key]: "fail" });
  renderPage();
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(words);
  await waitFor(() => expect(names().length).toBeGreaterThanOrEqual(9));

  // On its own it is still a failure, never "none yet".
  fireEvent.click(kindButton(label));
  expect(screen.getByRole("alert")).toHaveTextContent(words);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText(/ yet\.$/)).toBeNull();

  stub();
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: /Try again/ }));
  await waitFor(() => expect(names().length).toBeGreaterThan(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("it is a record: no create, edit or delete controls, and syllabuses point to Subjects", async () => {
  stub();
  renderPage();
  await everything();
  expect(screen.queryByRole("button", { name: CONTROLS })).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(screen.getByRole("link", { name: "Subjects" })).toHaveAttribute(
    "href",
    "/tutor/subject-setup#syllabus",
  );
});

test("Upload opens links to the places that already add things, by keyboard too", async () => {
  stub();
  renderPage();
  const button = screen.getByRole("button", { name: "Upload" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("link", { name: /Booklet/ })).toBeNull();

  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  const panel = within(document.getElementById(button.getAttribute("aria-controls")!)!);
  expect(panel.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual([
    "/tutor/classes",
    "/tutor/past-papers",
    "/tutor/booklets",
    "/tutor/mocks",
    "/tutor/classes",
  ]);

  panel.getAllByRole("link")[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(button).toHaveFocus();

  fireEvent.click(button);
  fireEvent.mouseDown(document.body);
  expect(button).toHaveAttribute("aria-expanded", "false");
});

test("Past papers and Tests each link to the page where theirs are looked after", async () => {
  stub();
  renderPage("/tutor/library?kind=past-papers");
  await screen.findByText("Blurry");
  expect(screen.getByRole("link", { name: "Go to Past papers" })).toHaveAttribute(
    "href",
    "/tutor/past-papers",
  );
  fireEvent.click(kindButton("Tests"));
  expect(screen.getByRole("link", { name: "Go to Mocks and tests" })).toHaveAttribute(
    "href",
    "/tutor/mocks",
  );
});

test("the controls pattern can match: the class Resources panel does render its add control", async () => {
  stub();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GroupResourcesPanel groupId={1} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("button", { name: CONTROLS })).toBeInTheDocument();
});

test("a chapters request failing lists the classifieds unfiled with a line saying so", async () => {
  stub({ chapters: "fail" });
  renderPage();
  expect(await screen.findByText("Bonding set")).toBeInTheDocument();
  expect(screen.getByText("States set")).toBeInTheDocument();
  expect(screen.getByText(/chapters didn't load/)).toBeInTheDocument();
  expect(screen.queryByText("No chapter set")).toBeNull();
  // It is about classifieds only.
  fireEvent.click(kindButton("Files"));
  expect(screen.queryByText(/chapters didn't load/)).toBeNull();
});

test("a classified in no chapter says so beside ones that are filed", async () => {
  stub({
    classifieds: [
      classified({ id: 5, title: "Loose set", chapter_id: null }),
      classified({ id: 1, title: "Bonding set" }),
    ],
  });
  renderPage("/tutor/library?kind=classifieds");
  await screen.findByText("2 Bonding");
  expect(names()).toEqual(["Bonding set", "Loose set"]);
  expect(row("Loose set").getByText("No chapter set")).toBeInTheDocument();
});

test("a subjects request failing says so with a retry, and no row is given a made-up subject", async () => {
  stub({ subjects: "fail" });
  renderPage("/tutor/library?subject=8");
  await everything();
  expect(await screen.findByRole("alert")).toHaveTextContent("Your subjects didn't load");
  expect(row("Bonding set").getByText("Subject not loaded")).toBeInTheDocument();
  // The menu cannot undo a filter it has no names for, so none is applied.
  expect(subjectMenu()).toBeDisabled();
  expect(names()).toHaveLength(12);

  stub();
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: /Try again/ }));
  await waitFor(() => expect(names()).toEqual(["Forces set", "Blurry", "Forces sheet"]));
});

test("a classified whose subject is not in the list is said to be in another subject", async () => {
  stub({ classifieds: [classified({ id: 9, title: "Orphan set", subject_id: 99 })] });
  renderPage();
  await screen.findByText("Orphan set");
  await waitFor(() => expect(row("Orphan set").getByText("Another subject")).toBeInTheDocument());
});

test("a failed refetch keeps the list the tutor is reading", async () => {
  stub();
  const client = renderPage();
  await screen.findByText("Moles worksheet");
  stub({ files: "fail" });
  // Inside act, so the page re-renders with the failure before it is checked.
  await act(async () => {
    await client.refetchQueries({ queryKey: ["resources", "library", "file"] });
    // The query library tells the page on the next tick.
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(client.getQueryState(["resources", "library", "file"])?.status).toBe("error");
  expect(screen.getByText("Moles worksheet")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the cap line shows at exactly 200 rows and not at 199", async () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => resource({ id: 100 + i, title: `File ${i}` }));
  stub({ ...NOTHING, files: many(199) });
  const first = renderPage();
  await screen.findByText("File 0");
  expect(screen.queryByText(/most recent/)).toBeNull();
  first.clear();
  cleanup();
  stub({ ...NOTHING, files: many(200) });
  renderPage();
  await screen.findByText("File 0");
  expect(
    screen.getByText(
      /Showing the 200 most recent files\. Older ones are in each class.s Materials tab\./,
    ),
  ).toBeInTheDocument();
});

test("a subject with no file among the newest 200 does not say there are none at all", async () => {
  const files = Array.from({ length: 200 }, (_, i) =>
    resource({ id: 100 + i, title: `File ${i}` }),
  );
  stub({ ...NOTHING, files });
  renderPage("/tutor/library?kind=files&subject=8");
  expect(await screen.findByText(/^No files for /)).toBeInTheDocument();
  expect(
    screen.getByText("Among the 200 most recent. There may be older ones."),
  ).toBeInTheDocument();
});

test("it asks once for each kind, once for the subjects and once for the chapters", async () => {
  const calls = stub();
  renderPage();
  await everything();
  await screen.findByText("2 Bonding");
  fireEvent.click(kindButton("Files"));
  fireEvent.click(kindButton("Everything"));
  // The class list is the menu's own, already loaded in the app.
  expect(calls.map((c) => c.path).sort()).toEqual([
    "/api/v1/classifieds",
    "/api/v1/groups",
    "/api/v1/mocks",
    "/api/v1/past-papers",
    "/api/v1/resources?kind=file",
    "/api/v1/resources?kind=recording",
    "/api/v1/subjects",
    "/api/v1/subjects/7/chapters",
  ]);
});

test("on a phone every fact in a row carries its own label", async () => {
  stub();
  renderPage();
  await everything();
  const bonding = screen.getByText("Bonding set").closest("tr") as HTMLElement;
  expect(bonding.className).toContain("max-lg:grid");
  const cells = within(bonding).getAllByRole("cell");
  expect(cells.map((c) => c.firstElementChild?.textContent)).toEqual([
    "Subject and chapter",
    "Questions",
    "Mark scheme",
    "Used in",
  ]);
  for (const c of cells) expect(c.firstElementChild?.className).toContain("lg:hidden");
  // A fact that does not apply is not a label with nothing beside it.
  const file = screen.getByText("Moles worksheet").closest("tr") as HTMLElement;
  const blank = within(file)
    .getAllByText("Does not apply")
    .map((e) => e.closest("td")?.className);
  for (const c of blank) expect(c).toContain("max-lg:hidden");
});

test("no accessibility violations, with the Upload menu open and with a failure", async () => {
  stub({ mocks: "fail" });
  renderPage();
  await screen.findByText("2 Bonding");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Upload" }));
  expect(await axeViolations(document.body)).toEqual([]);
});
