import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { AuthProvider } from "../auth/AuthContext";

/* The three steps every tutor starts with (T-094). The server is faked as a
   small store, so what matters can be seen: one press makes one class, a failure
   carries on from where it stopped, and nothing holds a tutor here. */

let calls: { method: string; path: string; body: unknown }[];
let groups: { id: number; name: string }[];
let members: { id: number; name: string }[];
let invites: { code: string }[];
let hidden: string[];
let failLessons: number;
let failSyllabus: boolean;
let failOnboarding: boolean;
let failUpload: boolean;
let failList: boolean;
let homework: { id: number; title: string }[];

const OFF = { key: "account_basics", kind: "defaulted", state: "set_by_you" };

const NOTHING_TODAY = {
  classes: [],
  lessons: [],
  review_count: 0,
  class_count: 0,
  joined_student_count: 0,
  classes_with_evidence: 0,
};

function stub() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname.replace("/api/v1", "");
      const method = init?.method ?? "GET";
      const body =
        init?.body instanceof FormData
          ? Object.fromEntries(init.body.entries())
          : init?.body
            ? JSON.parse(String(init.body))
            : undefined;
      if (method !== "GET") calls.push({ method, path, body });
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (path === "/auth/me") return json({ id: 1, email: "t@e.com", role: "tutor", name: "T" });
      if (path === "/onboarding" && failOnboarding) return json({ detail: "Down" }, 500);
      if (path === "/onboarding")
        return json({
          complete: false,
          in_flow: true,
          account: OFF,
          subjects: groups.length
            ? [
                {
                  subject_id: 3,
                  subject_name: "Chemistry",
                  required: [],
                  items: [],
                  reviewed_count: 0,
                  review_total: 0,
                  classes: groups.map((g) => ({ group_id: g.id, group_name: g.name, steps: [] })),
                },
              ]
            : [],
          next_step: null,
        });
      if (path.startsWith("/me/dismissals")) {
        if (method === "PUT") hidden.push(path.split("/dismissals/")[1]);
        return method === "GET" ? json({ keys: hidden }) : new Response(null, { status: 204 });
      }
      if (path === "/subjects" && method === "POST") return json({ id: 3, ...body }, 201);
      if (path === "/groups" && method === "GET")
        return json(
          groups.map((g) => ({
            ...g,
            subject: { id: 3, name: "Chemistry", code: "0620", exam_board: "Cambridge IGCSE" },
            member_count: 0,
            students_with_evidence: 0,
            published_assignment_count: 0,
            awaiting_review_count: 0,
            next_lesson: null,
          })),
        );
      if (path === "/groups" && method === "POST") {
        groups.push({ id: 5, name: body.name });
        return json({ id: 5, name: body.name }, 201);
      }
      if (path === "/groups/5/lessons" && method === "POST") {
        if (failLessons-- > 0) return json({ detail: "Down" }, 500);
        return json({ id: 1 }, 201);
      }
      if (path === "/groups/5/invites") {
        if (method === "POST") {
          invites = [{ code: "ABC" }];
          return json(invites[0], 201);
        }
        return json(invites);
      }
      if (path === "/groups/5")
        return json({ id: 5, name: groups[0]?.name, subject: { id: 3 }, members });
      if (path === "/syllabus-uploads" && failSyllabus) return json({ detail: "Too big" }, 413);
      if (path === "/today") return json({ ...NOTHING_TODAY, class_count: groups.length });
      if (path === "/today/overview") return json({ detail: "Not needed here" }, 500);
      if (path === "/assignments/upload" && failUpload) return json({ detail: "Down" }, 500);
      if (path === "/assignments/upload") {
        homework.push({ id: 9, title: String(body.title) });
        return json({ id: 9 }, 201);
      }
      if (path === "/assignments/group/5" && failList) return json({ detail: "Down" }, 500);
      if (path === "/assignments/group/5") return json(homework);
      return json([]);
    }),
  );
}

/** The browser's own Back button, and its address bar. */
function Browser() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate("/tutor/start")}>Start again</button>
      <output data-testid="address">{pathname + search}</output>
    </>
  );
}
const address = () => screen.getByTestId("address").textContent!;

function open(at = "/tutor", before: string[] = []) {
  localStorage.setItem("avora-tokens", JSON.stringify({ access_token: "t", token_type: "bearer" }));
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider>
        <MemoryRouter initialEntries={[...before, at]}>
          <App />
          <Browser />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls = [];
  groups = [];
  members = [];
  invites = [];
  hidden = [];
  failLessons = 0;
  failSyllabus = false;
  failOnboarding = false;
  failUpload = false;
  failList = false;
  homework = [];
  stub();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const made = (path: string) => calls.filter((c) => c.method === "POST" && c.path === path);

async function fillClass() {
  fireEvent.change(await screen.findByLabelText("Class name"), { target: { value: "Year 10" } });
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "new-0620" } });
  fireEvent.click(screen.getByRole("button", { name: "Monday" }));
  fireEvent.click(screen.getByRole("button", { name: "Wednesday" }));
}
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continue" }));

test("a new tutor lands on the first step and goes from nothing to a first homework", async () => {
  open();
  expect(await screen.findByRole("heading", { level: 1, name: "Your class" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await fillClass();
  next();

  expect(
    await screen.findByRole("heading", { level: 1, name: "Add your students" }),
  ).toBeInTheDocument();
  expect(made("/subjects")[0].body).toEqual({
    name: "Chemistry",
    code: "0620",
    exam_board: "Cambridge IGCSE",
    level: "igcse",
    grade_scale: "A*-G",
  });
  expect(made("/groups/5/lessons").map((c) => (c.body as { weekday: number }).weekday)).toEqual([
    0, 2,
  ]);
  // One link is made, and only because there was none.
  expect(await screen.findByText(/\/join\/ABC$/)).toBeInTheDocument();
  expect(made("/groups/5/invites")).toHaveLength(1);
  expect(screen.getByText(/Nobody yet/)).toBeInTheDocument();
  next();

  expect(
    await screen.findByRole("heading", { level: 1, name: "Set the first homework" }),
  ).toBeInTheDocument();
  const picker = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
  fireEvent.change(picker, { target: { files: [new File(["x"], "energetics_A.pdf")] } });
  expect(screen.getByLabelText("Title")).toHaveValue("energetics A");
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  expect(await screen.findByRole("heading", { name: "Year 10 is ready" })).toBeInTheDocument();
  // And the way out is Today, not step 1 again: "no class yet" is old news.
  fireEvent.click(screen.getByRole("link", { name: "Go to Today" }));
  expect(await screen.findByRole("button", { name: "Schedule a lesson" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Your class" })).not.toBeInTheDocument();
  expect(made("/assignments/upload")[0].body).toMatchObject({
    group_id: "5",
    title: "energetics A",
  });
});

test("after a failure part way, trying again carries on and never makes a second class", async () => {
  failLessons = 1;
  open("/tutor/start");
  await fillClass();
  next();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  next();
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  expect(made("/subjects")).toHaveLength(1);
  expect(made("/groups")).toHaveLength(1);
});

test("a lesson day already made stays ticked after a failure part way", async () => {
  open("/tutor/start");
  await fillClass();
  // Monday's lesson goes through; Wednesday's fails.
  let first = true;
  const original = globalThis.fetch as typeof fetch;
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const url = String(args[0]);
    if (url.includes("/groups/5/lessons") && !first)
      return new Response(JSON.stringify({ detail: "Down" }), { status: 500 });
    if (url.includes("/groups/5/lessons")) first = false;
    return original(...args);
  });
  next();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Monday" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Wednesday" })).toBeEnabled();
  expect(screen.getByLabelText("Time")).toBeDisabled();
});

test("what a failed press already made is locked, so a change to it is never ignored", async () => {
  failLessons = 1;
  open("/tutor/start");
  await fillClass();
  next();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  // The subject and class exist and a lesson may too: pressing again carries on
  // from there, so they can no longer be changed here.
  expect(screen.getByLabelText("Subject")).toBeDisabled();
  expect(screen.getByLabelText("Class name")).toBeDisabled();
});

test("each new step's title takes focus, as a new page would", async () => {
  open("/tutor/start");
  await fillClass();
  next();
  const title = await screen.findByRole("heading", { level: 1, name: "Add your students" });
  await waitFor(() => expect(title).toHaveFocus());
});

test("a syllabus that fails to upload does not hold the tutor back, and is said", async () => {
  failSyllabus = true;
  open("/tutor/start");
  await fillClass();
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(picker, { target: { files: [new File(["x"], "0620.pdf")] } });
  next();
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  expect(screen.getByText(/the syllabus didn't upload/)).toBeInTheDocument();
});

test("a subject not on the list is typed in, and nothing is assumed about its grades", async () => {
  open("/tutor/start");
  await fillClass();
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "other" } });
  fireEvent.change(screen.getByLabelText("Subject name"), { target: { value: "Geography" } });
  fireEvent.change(screen.getByLabelText("Exam board"), { target: { value: "Cambridge IGCSE" } });
  fireEvent.change(screen.getByLabelText(/^Syllabus code/), { target: { value: "0460" } });
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Grades"), { target: { value: "9-1" } });
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});

test("Finish later goes to Today at once and is remembered", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: "Finish later" }));
  expect(
    await screen.findByRole("heading", { level: 1, name: "Set up your first class" }),
  ).toBeInTheDocument();
  expect(document.title).toMatch(/^Today/);
  await waitFor(() => expect(hidden).toEqual(["setup_guide"]));
  expect(screen.getByRole("link", { name: "Start" })).toHaveAttribute("href", "/tutor/start");
});

test("a refresh on step 2 stays there, with the students who have joined", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  members = [{ id: 8, name: "Nour Hassan" }];
  invites = [{ code: "LIVE" }];
  open("/tutor/start?class=5&step=2");
  expect(await screen.findByText("Nour Hassan")).toBeInTheDocument();
  expect(await screen.findByText(/\/join\/LIVE$/)).toBeInTheDocument();
  // Making another would switch off the link already sent to the class.
  expect(made("/groups/5/invites")).toHaveLength(0);
});

test("the tour says it is a sample, walks every stop, and can be left at any point", async () => {
  open("/tutor/tour");
  expect(await screen.findByText(/This is a sample/)).toBeInTheDocument();
  for (let i = 1; i < 9; i += 1) {
    expect(screen.getByText(`${i} of 9`)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "End tour" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "See how it fits together" }));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("How Avora fits together");
  // Motion is off here, so every caption is simply there to read.
  expect(screen.getByText(/Avora never sets it for you/)).toBeInTheDocument();
});

test("Back after the class is made leaves the steps, and never offers a blank form again", async () => {
  open("/tutor/start", ["/tutor/tour"]);
  await fillClass();
  next();
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(address()).toBe("/tutor/tour"));
  expect(screen.queryByLabelText("Class name")).not.toBeInTheDocument();
});

test("Back after the homework is set goes to the students, not to a blank homework", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  invites = [{ code: "LIVE" }];
  open("/tutor/start?class=5&step=2");
  await screen.findByText(/\/join\/LIVE$/);
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  const picker = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
  fireEvent.change(picker, { target: { files: [new File(["x"], "energetics_A.pdf")] } });
  fireEvent.change(screen.getByLabelText(/^Due/), { target: { value: "2026-12-24T17:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await screen.findByRole("heading", { name: "Year 10 is ready" });
  expect(made("/assignments/upload")[0].body).toMatchObject({
    due_at: new Date("2026-12-24T17:00").toISOString(),
  });
  expect(address()).toContain("homework=set");
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  expect(
    await screen.findByRole("heading", { level: 1, name: "Add your students" }),
  ).toBeInTheDocument();
});

test("a refresh on the last page still says the homework was set, or that it was not", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  open("/tutor/start?class=5&step=4&homework=set");
  expect(await screen.findByText(/The first homework is set/)).toBeInTheDocument();
  cleanup();
  open("/tutor/start?class=5&step=4");
  expect(await screen.findByText(/You can set homework whenever you like/)).toBeInTheDocument();
});

test("a class whose lessons failed is in the address, so a refresh does not start over", async () => {
  failLessons = 1;
  open("/tutor/start");
  await fillClass();
  next();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  // Still on the first step, to try again from where it stopped.
  expect(screen.getByLabelText("Class name")).toHaveValue("Year 10");
  await waitFor(() => expect(address()).toContain("class=5"));
  const refreshed = address();
  cleanup();
  open(refreshed);
  expect(
    await screen.findByRole("heading", { level: 1, name: "Add your students" }),
  ).toBeInTheDocument();
  expect(made("/groups")).toHaveLength(1);
});

test("a homework still uploading can't be left by a button, and doesn't pull a tutor back", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  open("/tutor/start?class=5&step=3", ["/tutor/tour"]);
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  let finish = () => {};
  const original = globalThis.fetch as typeof fetch;
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).includes("/assignments/upload"))
      await new Promise<void>((done) => (finish = done));
    return original(...args);
  });
  const picker = document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0];
  fireEvent.change(picker, { target: { files: [new File(["x"], "energetics_A.pdf")] } });
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeDisabled());
  expect(screen.getByRole("button", { name: "Skip for now" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Finish later" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(address()).toBe("/tutor/tour"));
  finish();
  await waitFor(() => expect(made("/assignments/upload")).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 50));
  expect(address()).toBe("/tutor/tour");
});

test("a syllabus that uploads says it still needs checking, and where", async () => {
  open("/tutor/start");
  await fillClass();
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(picker, { target: { files: [new File(["x"], "0620.pdf")] } });
  next();
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  const note = screen.getByText(/Avora is reading your syllabus/);
  expect(note.querySelector("a")).toHaveAttribute("href", "/tutor/subject-setup");
});

/** Holds back every request `wanted` picks out, until the returned call lets them
 *  go; `held` counts them, so a second one can't go unseen. */
function hold(wanted: (path: string, method: string) => boolean) {
  const waiting: (() => void)[] = [];
  const state = { held: 0, release: () => waiting.splice(0).forEach((go) => go()) };
  const original = globalThis.fetch as typeof fetch;
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    if (wanted(String(args[0]), args[1]?.method ?? "GET")) {
      state.held++;
      await new Promise<void>((done) => waiting.push(done));
    }
    return original(...args);
  });
  return state;
}

test("a homework left uploading by going back can't be set twice, and is named once it is in", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  invites = [{ code: "LIVE" }];
  open("/tutor/start?class=5&step=2");
  await screen.findByText(/\/join\/LIVE$/);
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  let finish = () => {};
  const original = globalThis.fetch as typeof fetch;
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]).includes("/assignments/upload"))
      await new Promise<void>((done) => (finish = done));
    return original(...args);
  });
  const choose = () =>
    fireEvent.change(document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0], {
      target: { files: [new File(["x"], "energetics_A.pdf")] },
    });
  choose();
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeDisabled());
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  choose();
  fireEvent.submit(document.querySelector("form")!);
  expect(screen.getByRole("button", { name: "Skip for now" })).toBeDisabled();
  finish();
  expect(await screen.findByText(/Already set for this class: energetics A/)).toBeInTheDocument();
  expect(made("/assignments/upload")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Carry on" }));
  expect(await screen.findByText(/The first homework is set/)).toBeInTheDocument();
});

test("when Today can't check again, a tutor is not sent back to make the class twice", async () => {
  open();
  await fillClass();
  // From here the server can't say, so "no class yet" is all Today still holds.
  failOnboarding = true;
  next();
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Skip for now" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  fireEvent.click(await screen.findByRole("link", { name: "Go to Today" }));
  expect(await screen.findByRole("button", { name: "Schedule a lesson" })).toBeInTheDocument();
  expect(screen.queryByLabelText("Class name")).not.toBeInTheDocument();
});

async function homeworkLeftUploading() {
  groups = [{ id: 5, name: "Year 10" }];
  invites = [{ code: "LIVE" }];
  open("/tutor/start?class=5&step=2");
  await screen.findByText(/\/join\/LIVE$/);
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  const upload = hold((path) => path.includes("/assignments/upload"));
  fireEvent.change(document.querySelectorAll<HTMLInputElement>('input[type="file"]')[0], {
    target: { files: [new File(["x"], "energetics_A.pdf")] },
  });
  fireEvent.click(screen.getByRole("button", { name: "Set homework" }));
  await waitFor(() => expect(upload.held).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await screen.findByRole("heading", { level: 1, name: "Add your students" });
  next();
  await screen.findByRole("heading", { level: 1, name: "Set the first homework" });
  return upload;
}

test("the homework form stays shut until the list knows about the one just uploaded", async () => {
  const upload = await homeworkLeftUploading();
  const list = hold((path) => path.endsWith("/assignments/group/5"));
  upload.release();
  await waitFor(() => expect(list.held).toBe(1));
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  list.release();
  expect(await screen.findByText(/Already set for this class/)).toBeInTheDocument();
  expect(upload.held).toBe(1);
});

test("a homework that fails after the tutor went back is still said", async () => {
  failUpload = true;
  const upload = await homeworkLeftUploading();
  upload.release();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText(/Already set for this class/)).not.toBeInTheDocument();
});

test("a list of homework that didn't load is said, and doesn't hold the tutor", async () => {
  groups = [{ id: 5, name: "Year 10" }];
  failList = true;
  open("/tutor/start?class=5&step=3");
  expect(await screen.findByText(/couldn't check whether this class already has/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Skip for now" })).toBeEnabled();
});

test("a refresh while a class is still saving finds that class, not a blank form", async () => {
  open("/tutor/start");
  await fillClass();
  const lessons = hold((path) => path.endsWith("/groups/5/lessons"));
  next();
  await waitFor(() => expect(lessons.held).toBe(1));
  // Still on the first step, saving, with the class already in the address.
  expect(screen.getByLabelText("Class name")).toHaveValue("Year 10");
  await waitFor(() => expect(address()).toContain("class=5"));
  const refreshed = address();
  cleanup();
  open(refreshed);
  expect(
    await screen.findByRole("heading", { level: 1, name: "Add your students" }),
  ).toBeInTheDocument();
});

test("a class left saving can't be made twice, and is there to carry on with", async () => {
  open("/tutor/start", ["/tutor/tour"]);
  await fillClass();
  const lessons = hold((path) => path.endsWith("/groups/5/lessons"));
  next();
  await waitFor(() => expect(lessons.held).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(address()).toBe("/tutor/tour"));
  fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  // A new form, shut while the first one is still saving.
  expect(await screen.findByLabelText("Class name")).toBeDisabled();
  // Monday's lesson, then Wednesday's.
  lessons.release();
  await waitFor(() => expect(lessons.held).toBe(2));
  // And shut until the list of classes knows about it, or it could be made again.
  const list = hold((path, method) => path.endsWith("/groups") && method === "GET");
  lessons.release();
  await waitFor(() => expect(list.held).toBe(1));
  expect(screen.getByLabelText("Class name")).toBeDisabled();
  list.release();
  // The form's own link, not the menu's.
  const already = await screen.findByText(/^You already have/);
  fireEvent.click(within(already).getByRole("link", { name: "Year 10" }));
  expect(
    await screen.findByRole("heading", { level: 1, name: "Add your students" }),
  ).toBeInTheDocument();
  expect(made("/groups")).toHaveLength(1);
});

test("a tutor who leaves before the class exists is not pulled back when it does", async () => {
  open("/tutor/start", ["/tutor/tour"]);
  await fillClass();
  const creating = hold((path, method) => path.endsWith("/groups") && method === "POST");
  next();
  await waitFor(() => expect(creating.held).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() => expect(address()).toBe("/tutor/tour"));
  creating.release();
  // Both lessons are saved after the class, so by now it has had its chance.
  await waitFor(() => expect(made("/groups/5/lessons")).toHaveLength(2));
  expect(address()).toBe("/tutor/tour");
});
