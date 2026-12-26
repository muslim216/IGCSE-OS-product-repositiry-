import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";
import { hashTarget } from "../tutor/SectionedPage";
import SubjectSetupPage from "../tutor/SubjectSetupPage";
import { axeViolations } from "./axe";

/* Subjects (9.3a): everything that belongs to a subject, with the subject chosen
   once at the top, and one section open at a time beside the list of them all
   (T-138). */

const state = vi.hoisted(() => ({ broken: false }));
vi.mock("../tutor/MarkingRulesPage", async (importOriginal) => {
  const real = await importOriginal<typeof import("../tutor/MarkingRulesPage")>();
  return {
    default: () => {
      if (state.broken) throw new Error("boom");
      return <real.default />;
    },
  };
});

const SUBJECTS = [
  { id: 7, exam_board: "Edexcel IGCSE", code: "4CH1", name: "Chemistry", grade_scale: "9-1" },
  { id: 8, exam_board: "Edexcel IGCSE", code: "4PH1", name: "Physics", grade_scale: "9-1" },
];

const FACTORS = [
  "topic_mastery",
  "past_paper_performance",
  "homework_performance",
  "assessment_performance",
  "syllabus_coverage",
  "mistake_analysis",
];

let requested: string[] = [];
// What GET /onboarding returns; unset means the stub answers with an invalid body,
// which the app must treat as "no label" rather than a crash.
let onboarding: unknown;
let bodies: { path: string; body: unknown }[] = [];
let ackFails = false;
let subjectsFail = false;
let chapters: unknown[] = [];
// "fail" answers 500.
let groups: unknown[] | "fail" = [];
// The rules a save sends are held here until the test lets them through.
let holdSave: Promise<void> | null = null;
// The list read again after a subject is added.
let holdList: Promise<void> | null = null;

function stub(subjects: unknown[] = SUBJECTS) {
  requested = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const path = url.pathname;
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      requested.push(path + url.search);
      if (path === "/api/v1/onboarding" && onboarding !== undefined) return json(onboarding);
      if (path === "/api/v1/onboarding/acknowledgements") {
        bodies.push({ path, body: JSON.parse(String(init?.body)) });
        if (ackFails) return new Response("{}", { status: 500 });
        return json(onboarding);
      }
      if (path === "/api/v1/auth/me")
        return json({ id: 1, email: "t@example.com", username: null, role: "tutor", name: "T" });
      if (path === "/api/v1/subjects" && subjectsFail) return new Response("{}", { status: 500 });
      if (path === "/api/v1/subjects" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        bodies.push({ path, body });
        const made = { id: 9, ...body };
        subjects = [...subjects, made];
        return json(made);
      }
      if (path === "/api/v1/subjects") {
        if (bodies.length > 0) await holdList;
        return json(subjects);
      }
      if (path === "/api/v1/groups")
        return groups === "fail" ? new Response("{}", { status: 500 }) : json(groups);
      const m = /^\/api\/v1\/subjects\/(\d+)\/(.+)$/.exec(path);
      if (m) {
        const id = Number(m[1]);
        const name = id === 7 ? "Chemistry" : "Physics";
        const base = { subject_id: id, subject_name: name };
        if (m[2] === "grade-boundaries")
          return json({
            ...base,
            grade_scale: "9-1",
            source: "organization",
            boundaries: [
              { grade: "9", min: 90 },
              { grade: "8", min: 80 },
            ],
          });
        if (m[2] === "teaching-guidance") return json({ ...base, uploaded: false });
        if (m[2] === "chapters") return json(id === 7 ? chapters : []);
        if (init?.method === "PUT") await holdSave;
        if (m[2] === "marking-rules")
          return json({ ...base, rules: "", configured: false, summary: null });
        if (m[2] === "mistake-categories")
          return json({ ...base, source: "organization", categories: [] });
      }
      if (path === "/api/v1/readiness/weights")
        return json({
          ...Object.fromEntries(FACTORS.map((f) => [`weight_${f}`, 1])),
          ...Object.fromEntries(FACTORS.map((f) => [`enabled_${f}`, true])),
          half_life_days: 45,
          weak_threshold: 60,
          subject_id: url.searchParams.get("subject_id")
            ? Number(url.searchParams.get("subject_id"))
            : null,
          source: "default",
        });
      return json([]);
    }),
  );
}

function Where() {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{pathname + search + hash}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
}

function renderPage(
  entry = "/tutor/subject-setup",
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SubjectSetupPage />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderApp(entry: string) {
  localStorage.setItem("avora-tokens", JSON.stringify({ access_token: "t", token_type: "bearer" }));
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

const subjectPicker = () => screen.getByRole("combobox", { name: "Subject" });
const sectionList = () =>
  within(screen.getByRole("navigation", { name: "Subject sections" })).getAllByRole("link");
/** Opens a section from the list and returns it. */
function openSection(name: string) {
  fireEvent.click(sectionList().find((l) => l.textContent?.startsWith(name))!);
  return screen.getByRole("region", { name });
}
/** The sections on screen: the others stay in the page, hidden. */
const shownSections = () => screen.getAllByRole("region").map((r) => r.id);

beforeEach(() => {
  onboarding = undefined;
  bodies = [];
  ackFails = false;
  subjectsFail = false;
  chapters = [];
  groups = [];
  holdSave = null;
  holdList = null;
  state.broken = false;
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const SECTIONS = [
  ["Syllabus", "syllabus"],
  ["Grade boundaries", "boundaries"],
  ["Teaching guidance", "teaching-guidance"],
  ["How you mark", "marking-rules"],
  ["Types of mistake", "mistake-categories"],
  ["Preferences", "preferences"],
];

test("the six sections are listed in order and one is open at a time", async () => {
  stub();
  renderPage();
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  await waitFor(() =>
    expect(sectionList().map((l) => l.getAttribute("href"))).toEqual(
      SECTIONS.map(([, id]) => `/tutor/subject-setup?subject=7#${id}`),
    ),
  );
  // The first is open until one is chosen.
  expect(shownSections()).toEqual(["syllabus"]);
  for (const [name, id] of SECTIONS) {
    openSection(name);
    expect(shownSections()).toEqual([id]);
    expect(await screen.findByRole("heading", { level: 2, name })).toBeInTheDocument();
    expect(sectionList().filter((l) => l.getAttribute("aria-current") === "true")).toEqual([
      sectionList().find((l) => l.textContent?.startsWith(name)),
    ]);
    // A keyboard or screen reader lands in what was opened.
    expect(document.activeElement?.id).toBe(id);
  }
});

test("the open section is in the address, and Back returns to the one before", async () => {
  stub();
  renderPage("/tutor/subject-setup?subject=8#boundaries");
  await screen.findByRole("heading", { level: 1, name: "Physics (4PH1)" });
  openSection("Preferences");
  expect(screen.getByTestId("where")).toHaveTextContent(
    "/tutor/subject-setup?subject=8#preferences",
  );
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(shownSections()).toEqual(["boundaries"]));
  expect(document.activeElement?.id).toBe("boundaries");
});

test("arriving with no section named moves no focus; pressing the open one goes to it", async () => {
  stub();
  renderPage();
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  expect(document.activeElement).toBe(document.body);
  openSection("Syllabus");
  expect(document.activeElement?.id).toBe("syllabus");
});

test("a section below the fold is scrolled to; one already in sight is not", async () => {
  stub();
  renderPage();
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  openSection("Preferences");
  expect(scroll).not.toHaveBeenCalled();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: -900 } as DOMRect);
  openSection("Grade boundaries");
  expect(scroll).toHaveBeenCalledTimes(1);
});

test("the heading names the subject and the classes that use it", async () => {
  groups = [
    { id: 1, name: "Year 10 Chemistry", subject: SUBJECTS[0] },
    { id: 2, name: "Year 11 Physics", subject: SUBJECTS[1] },
    { id: 3, name: "Year 12 Chemistry", subject: SUBJECTS[0] },
  ];
  stub([...SUBJECTS, { ...SUBJECTS[1], id: 10, name: "Biology", code: "4BI1" }]);
  renderPage();
  expect(
    await screen.findByText("Used by Year 10 Chemistry and Year 12 Chemistry"),
  ).toBeInTheDocument();
  fireEvent.change(subjectPicker(), { target: { value: "8" } });
  expect(await screen.findByText("Used by Year 11 Physics")).toBeInTheDocument();
  fireEvent.change(subjectPicker(), { target: { value: "10" } });
  expect(await screen.findByText("Not used by any of your classes yet")).toBeInTheDocument();
});

test("classes that did not load are not called none", async () => {
  groups = "fail";
  stub();
  renderPage();
  expect(await screen.findByText("The classes that use it didn't load.")).toBeInTheDocument();
  expect(screen.queryByText(/Not used by any/)).toBeNull();
});

test("unsaved text survives opening another section of the same subject", async () => {
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  const box = await screen.findByLabelText(/How you mark Chemistry/);
  fireEvent.change(box, { target: { value: "Always show units" } });
  openSection("Grade boundaries");
  fireEvent.change(await screen.findByLabelText("Minimum percentage for grade 9"), {
    target: { value: "55" },
  });
  openSection("How you mark");
  expect(screen.getByLabelText<HTMLTextAreaElement>(/How you mark Chemistry/).value).toBe(
    "Always show units",
  );
  openSection("Grade boundaries");
  expect(screen.getByLabelText<HTMLInputElement>("Minimum percentage for grade 9").value).toBe(
    "55",
  );
});

test("a save in flight locks the subject, whichever section is open", async () => {
  let release = () => {};
  holdSave = new Promise((done) => (release = done));
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  const box = await screen.findByLabelText(/How you mark Chemistry/);
  fireEvent.change(box, { target: { value: "Always show units" } });
  fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
  openSection("Preferences");
  await waitFor(() => expect(subjectPicker()).toBeDisabled());
  const add = screen.getByRole("button", { name: "Add a subject" });
  expect(add).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(add);
  expect(screen.queryByRole("dialog")).toBeNull();
  release();
  await waitFor(() => expect(subjectPicker()).toBeEnabled());
  expect(add).not.toHaveAttribute("aria-disabled");
});

test("each section's state is beside its name when it is known", async () => {
  onboarding = ONBOARDING;
  chapters = [
    { id: 1, code: "1", title: "Atoms", position: 1 },
    { id: 2, code: "2", title: "Bonding", position: 2 },
  ];
  stub();
  renderPage();
  const states = () => sectionList().map((l) => l.textContent);
  await waitFor(() =>
    expect(states()).toEqual([
      "Syllabus 2 chapters",
      "Grade boundaries Not set",
      "Teaching guidance Not set",
      "How you mark Standard",
      "Types of mistake Standard",
      // One of its settings is known, not all of them, so nothing is claimed.
      "Preferences",
    ]),
  );
  fireEvent.change(subjectPicker(), { target: { value: "8" } });
  await waitFor(() =>
    expect(states()).toEqual([
      "Syllabus No chapters yet",
      "Grade boundaries Set by you",
      "Teaching guidance Set by you",
      "How you mark Set by you",
      "Types of mistake Standard",
      "Preferences",
    ]),
  );
});

test("a subject is added by name from here, and opened", async () => {
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  fireEvent.click(screen.getByRole("button", { name: "Add a subject" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a subject" }));
  const choice = dialog.getByRole("combobox", { name: "Subject" });
  // One they already have is not offered again.
  expect(within(choice).queryByRole("option", { name: "Chemistry (4CH1)" })).toBeNull();
  expect(dialog.getByRole("button", { name: "Add subject" })).toBeDisabled();
  fireEvent.change(choice, { target: { value: "new-0610" } });
  // Opened at once, not when the list has been read again.
  let release = () => {};
  holdList = new Promise((done) => (release = done));
  fireEvent.click(dialog.getByRole("button", { name: "Add subject" }));

  expect(await screen.findByRole("heading", { level: 1, name: "Biology (0610)" })).toBeVisible();
  expect(bodies).toEqual([
    {
      path: "/api/v1/subjects",
      body: {
        name: "Biology",
        code: "0610",
        exam_board: "Cambridge IGCSE",
        level: "igcse",
        grade_scale: "A*-G",
      },
    },
  ]);
  expect(screen.getByTestId("where")).toHaveTextContent(
    "/tutor/subject-setup?subject=9#marking-rules",
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  release();
});

test("a subject not on the list is typed in, and the syllabus is offered instead", async () => {
  stub([]);
  renderPage();
  await screen.findByText("No subjects yet.");
  fireEvent.click(screen.getByRole("button", { name: "Add a subject" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox", { name: "Subject" }), {
    target: { value: "other" },
  });
  const type = (label: string, value: string) =>
    fireEvent.change(dialog.getByLabelText(label), { target: { value } });
  type("Subject name", "Geography");
  type("Exam board", "Cambridge IGCSE");
  type("Syllabus code", "0460");
  expect(dialog.getByRole("button", { name: "Add subject" })).toBeDisabled();
  type("Grades", "A*-G");
  expect(dialog.getByRole("button", { name: "Add subject" })).toBeEnabled();

  fireEvent.click(dialog.getByRole("button", { name: "Upload its syllabus instead" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement?.id).toBe("syllabus"));
  expect(bodies).toEqual([]);
});

test("a subject that is not added says so, and stays ready to try again", async () => {
  stub();
  renderPage();
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  fireEvent.click(screen.getByRole("button", { name: "Add a subject" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox", { name: "Subject" }), {
    target: { value: "new-0610" },
  });
  subjectsFail = true;
  fireEvent.click(dialog.getByRole("button", { name: "Add subject" }));
  expect(await dialog.findByRole("alert")).toBeInTheDocument();
  expect(dialog.getByRole("button", { name: "Add subject" })).toBeEnabled();
  expect(dialog.getByRole<HTMLSelectElement>("combobox", { name: "Subject" }).value).toBe(
    "new-0610",
  );
});

test("a refresh of the subjects that fails keeps the page and what is typed in it", async () => {
  stub();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderPage("/tutor/subject-setup#marking-rules", client);
  const box = await screen.findByLabelText<HTMLTextAreaElement>(/How you mark Chemistry/);
  fireEvent.change(box, { target: { value: "Always show units" } });
  const refresh = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: ["subjects"] });
      // The query library tells the page on the next tick.
      await new Promise((r) => setTimeout(r, 10));
    });
  subjectsFail = true;
  await refresh();
  expect(client.getQueryState(["subjects"])?.status).toBe("error");
  expect(screen.getByRole("heading", { level: 1, name: "Chemistry (4CH1)" })).toBeInTheDocument();
  expect(sectionList()).toHaveLength(6);
  subjectsFail = false;
  await refresh();
  expect(screen.getByLabelText<HTMLTextAreaElement>(/How you mark Chemistry/).value).toBe(
    "Always show units",
  );
});

test.each([
  ["/tutor/syllabuses", "syllabus"],
  ["/tutor/boundaries", "boundaries"],
  ["/tutor/teaching-guidance", "teaching-guidance"],
  ["/tutor/marking-rules", "marking-rules"],
  ["/tutor/mistake-categories", "mistake-categories"],
  ["/tutor/preferences", "preferences"],
  ["/tutor/settings#boundaries", "boundaries"],
  ["/tutor/subject-setup#mistake-categories", "mistake-categories"],
])("%s opens its section, on the subject asked for, with focus", async (address, id) => {
  stub();
  const [path, hash] = address.split("#");
  renderApp(`${path}?subject=8${hash ? `#${hash}` : ""}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Physics (4PH1)" })).toBeVisible();
  expect(shownSections()).toEqual([id]);
  await waitFor(() => expect(document.activeElement?.id).toBe(id));
});

test("no accessibility violations, with the dialog closed and open", async () => {
  onboarding = ONBOARDING;
  stub();
  const { container } = render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <main>
          <SubjectSetupPage />
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(sectionList()[1]).toHaveTextContent("Not set"));
  for (const [name] of SECTIONS) {
    openSection(name);
    expect(await axeViolations(container)).toEqual([]);
  }
  fireEvent.click(screen.getByRole("button", { name: "Add a subject" }));
  expect(await axeViolations(screen.getByRole("dialog"))).toEqual([]);
});

test("there is one Subject picker, at the top, and none inside the sections", async () => {
  stub();
  renderPage();
  await screen.findByLabelText("Minimum percentage for grade 9");
  expect(screen.getAllByRole("combobox", { name: "Subject", hidden: true })).toHaveLength(1);
  for (const name of ["Grade boundaries", "Teaching guidance", "How you mark", "Preferences"]) {
    expect(within(openSection(name)).queryByRole("combobox")).toBeNull();
  }
});

test("choosing a subject updates ?subject= and every section asks for that subject", async () => {
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  await screen.findByLabelText("Minimum percentage for grade 9");
  expect(requested).toContain("/api/v1/subjects/7/grade-boundaries");

  fireEvent.change(subjectPicker(), { target: { value: "8" } });

  await waitFor(() =>
    expect(screen.getByTestId("where")).toHaveTextContent(
      "/tutor/subject-setup?subject=8#marking-rules",
    ),
  );
  await waitFor(() => {
    for (const section of [
      "grade-boundaries",
      "teaching-guidance",
      "marking-rules",
      "mistake-categories",
    ])
      expect(requested).toContain(`/api/v1/subjects/8/${section}`);
    expect(requested).toContain("/api/v1/readiness/weights?subject_id=8");
  });
});

test("an unsaved draft is not carried from one subject to the next", async () => {
  stub();
  renderPage();
  const nine = await screen.findByLabelText("Minimum percentage for grade 9");
  fireEvent.change(nine, { target: { value: "55" } });
  expect(screen.getByLabelText<HTMLInputElement>("Minimum percentage for grade 9").value).toBe(
    "55",
  );

  fireEvent.change(subjectPicker(), { target: { value: "8" } });
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>("Minimum percentage for grade 9").value).toBe(
      "90",
    ),
  );
});

test("?subject=<id> selects that subject, and an unknown id falls back to the first", async () => {
  stub();
  const first = renderPage("/tutor/subject-setup?subject=8");
  await screen.findByLabelText("Minimum percentage for grade 9");
  expect((subjectPicker() as HTMLSelectElement).value).toBe("8");
  expect(requested).toContain("/api/v1/subjects/8/grade-boundaries");
  first.unmount();

  stub();
  renderPage("/tutor/subject-setup?subject=999");
  await screen.findByLabelText("Minimum percentage for grade 9");
  expect((subjectPicker() as HTMLSelectElement).value).toBe("7");
  expect(requested).not.toContain("/api/v1/subjects/999/grade-boundaries");
  // The resolved subject is written back, so the URL never names one that is
  // not showing.
  await waitFor(() =>
    expect(screen.getByTestId("where")).toHaveTextContent("/tutor/subject-setup?subject=7"),
  );
});

test("with no ?subject= the first subject is pinned in the URL, keeping the hash", async () => {
  // Left implicit, "the first" moves when a new syllabus sorts ahead of it.
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  await waitFor(() =>
    expect(screen.getByTestId("where")).toHaveTextContent(
      "/tutor/subject-setup?subject=7#marking-rules",
    ),
  );
});

test("the page says which subject its sections show", async () => {
  stub();
  renderPage("/tutor/subject-setup?subject=8");
  await screen.findByLabelText("Minimum percentage for grade 9");
  expect(screen.getByText("Showing Physics (Edexcel IGCSE 4PH1)")).toHaveAttribute(
    "role",
    "status",
  );
});

test("a malformed hash names no section instead of blanking the page", () => {
  expect(hashTarget("#%E0%A4%A")).toBe("");
  expect(hashTarget("#marking-rules")).toBe("marking-rules");
  expect(hashTarget("")).toBe("");
});

test("the account-wide readiness settings stay reachable without a second picker", async () => {
  stub();
  renderPage();
  // Wait for the subject's own settings: the section remounts once the subject
  // list resolves, and a click on the earlier button would land on a dead node.
  await screen.findByText(/Using the standard choice/);
  const prefs = openSection("Preferences");
  fireEvent.click(
    within(prefs).getByRole("button", { name: "Edit the settings for all subjects" }),
  );
  await waitFor(() => expect(requested).toContain("/api/v1/readiness/weights"));
  fireEvent.click(await within(prefs).findByRole("button", { name: "Back to this subject" }));
  expect(within(prefs).getByText("this subject")).toBeInTheDocument();
});

test("with no subjects there is one empty state, and the Syllabus section still renders", async () => {
  stub([]);
  renderPage();
  expect(await screen.findAllByText("No subjects yet.")).toHaveLength(1);
  expect(screen.getByRole("region", { name: "Syllabus" })).toBeInTheDocument();
  expect(document.getElementById("boundaries")).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Subject" })).not.toBeInTheDocument();
});

test("a moved Settings hash keeps ?subject= when it is forwarded", async () => {
  stub();
  renderApp("/tutor/settings?subject=8#preferences");
  await screen.findByRole("heading", { level: 1, name: "Physics (4PH1)" });
  expect((subjectPicker() as HTMLSelectElement).value).toBe("8");
});

test("Settings holds only Messages and Account and integrations", async () => {
  stub();
  renderApp("/tutor/settings");
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  expect(screen.getAllByRole("region", { hidden: true }).map((r) => r.id)).toEqual([
    "messages",
    "account",
  ]);
});

test("one section throwing does not take the others down, and retries alone", async () => {
  stub();
  vi.spyOn(console, "error").mockImplementation(() => {});
  state.broken = true;
  renderPage("/tutor/subject-setup#marking-rules");
  await screen.findByLabelText("Minimum percentage for grade 9");
  let broken = screen.getByRole("region", { name: "How you mark" });
  expect(within(broken).getByText("This section didn't load")).toBeInTheDocument();
  expect(
    within(openSection("Grade boundaries")).getByLabelText("Minimum percentage for grade 9"),
  ).toBeInTheDocument();
  broken = openSection("How you mark");

  state.broken = false;
  fireEvent.click(within(broken).getByRole("button", { name: /Try again/ }));
  expect(await within(broken).findByLabelText(/How you mark Chemistry/)).toBeInTheDocument();
});

const item = (key: string, state: string, kind = "defaulted") => ({ key, kind, state });

function subjectStatus(id: number, name: string, items: ReturnType<typeof item>[]) {
  return {
    subject_id: id,
    subject_name: name,
    required: [{ key: "syllabus", done: true }],
    items,
    reviewed_count: 0,
    review_total: 4,
    classes: [],
  };
}

const ONBOARDING = {
  complete: false,
  in_flow: false,
  account: item("account_basics", "set_by_you"),
  subjects: [
    subjectStatus(7, "Chemistry", [
      item("boundaries", "not_set"),
      item("marking_rules", "default"),
      item("mistake_categories", "reviewed"),
      item("weak_threshold", "set_by_you"),
      item("teaching_guidance", "not_set", "optional"),
    ]),
    subjectStatus(8, "Physics", [
      item("boundaries", "set_by_you"),
      item("marking_rules", "set_by_you"),
      item("mistake_categories", "default"),
      item("weak_threshold", "default"),
      item("teaching_guidance", "set_by_you", "optional"),
    ]),
  ],
  next_step: null,
};

test("each section says whether its value is the default, for the selected subject", async () => {
  onboarding = ONBOARDING;
  stub();
  renderPage();
  const says = async (name: string, words: string) =>
    expect(await within(openSection(name)).findByText(words)).toBeInTheDocument();
  await screen.findByRole("heading", { level: 1, name: "Chemistry (4CH1)" });
  await says("Grade boundaries", "Not set, so no predicted grades yet");
  await says("How you mark", "The standard choice, not checked yet");
  await says("Types of mistake", "The standard choice, kept by you");
  await says("Preferences", "When a topic counts as weak: Set by you");
  await says("Teaching guidance", "Not set (optional)");

  // Switching subject switches the labels.
  fireEvent.change(subjectPicker(), { target: { value: "8" } });
  await says("How you mark", "Set by you");
  await says("Types of mistake", "The standard choice, not checked yet");
});

test("no label shows when the onboarding read has not answered with a valid state", async () => {
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  await screen.findByLabelText(/How you mark Chemistry/);
  const marking = screen.getByRole("region", { name: "How you mark" });
  expect(
    within(marking).queryByText("The standard choice, not checked yet"),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Keep the default/ })).not.toBeInTheDocument();
});

test("a default offers Keep the default, which acknowledges that item for that subject", async () => {
  onboarding = ONBOARDING;
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  const keep = await screen.findByRole("button", {
    name: "Keep the default for How you mark, Chemistry",
  });
  // Boundaries are not_set: there is no default in force to keep.
  expect(screen.getAllByRole("button", { name: /Keep the default/, hidden: true })).toHaveLength(1);
  fireEvent.click(keep);
  await waitFor(() =>
    expect(bodies).toEqual([
      {
        path: "/api/v1/onboarding/acknowledgements",
        body: { item: "marking_rules", subject_id: 7 },
      },
    ]),
  );
});

test("saving marking rules refetches the onboarding state", async () => {
  onboarding = ONBOARDING;
  stub();
  renderPage("/tutor/subject-setup#marking-rules");
  const marking = await screen.findByRole("region", { name: "How you mark" });
  const box = await within(marking).findByLabelText(/How you mark Chemistry/);
  await within(marking).findByText("The standard choice, not checked yet");
  const reads = () => requested.filter((r) => r === "/api/v1/onboarding").length;
  // Let the labels' own mount-time reads settle, so only the save moves the count.
  await new Promise((r) => setTimeout(r, 50));
  const before = reads();
  fireEvent.change(box, { target: { value: "Always show units" } });
  fireEvent.click(within(marking).getByRole("button", { name: /^Save/ }));
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
});

test("a failed Keep the default shows its error on the pressed label only", async () => {
  onboarding = ONBOARDING;
  ackFails = true;
  stub();
  renderPage("/tutor/subject-setup?subject=8#mistake-categories");
  // Physics has two defaults: mistake categories and the weak-topic threshold.
  fireEvent.click(
    await screen.findByRole("button", { name: "Keep the default for Types of mistake, Physics" }),
  );
  const mistakes = screen.getByRole("region", { name: "Types of mistake" });
  expect(await within(mistakes).findByRole("alert")).toHaveTextContent(/went wrong/i);
  expect(within(openSection("Preferences")).queryByRole("alert")).not.toBeInTheDocument();
  openSection("Types of mistake");
  // The button stays in the tab order and usable for a retry.
  expect(
    screen.getByRole("button", { name: "Keep the default for Types of mistake, Physics" }),
  ).not.toBeDisabled();
});
