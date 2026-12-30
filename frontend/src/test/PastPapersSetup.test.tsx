import { act, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import App from "../App";
import type { PastPaperPlanBody } from "../api/pastPaperPlan";
import { AuthProvider } from "../auth/AuthContext";
import { axeViolations } from "./axe";
import {
  PLAN_URL,
  SETUP,
  type Answer,
  item,
  json,
  notSetUp,
  open,
  previewOf,
  setUp,
  stubApi,
} from "./pastPaperPlanFixtures";
import { pinTodayToWednesday } from "./planFixtures";

/* T-143: setting up a class's past papers. The server works out every date, so
   these check what is asked of it and that its answers are the ones shown. */

pinTodayToWednesday();
// Each preview waits for a pause in the choices first: leave a slow machine room.
configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });
afterEach(() => localStorage.clear());

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole("radio", { name }));
const tick = (name: string | RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));
const saveButton = () => screen.getByRole("button", { name: "Save" });

/** A preview that behaves like the server's in the ways these screens rely on. */
function answerPreview(body: PastPaperPlanBody, savedMoves = 0): Response {
  if (body.weekdays.length === 0) return json({ detail: "Pick at least one day." }, 422);
  if (body.exam_papers.length === 0) return json({ detail: "Tick at least one exam paper." }, 422);
  const rows = body.weekdays.map((day, i) => {
    const pattern = `2027-02-${String(day + 1).padStart(2, "0")}`;
    const move = body.moves.find((m) => m.pattern_date === pattern);
    return item(
      null,
      pattern,
      body.exam_papers[i % body.exam_papers.length],
      move?.scheduled_date ?? pattern,
    );
  });
  return previewOf(rows, { moves_dropped: savedMoves });
}

function stubSetup(
  plan = notSetUp(),
  preview: (body: PastPaperPlanBody) => Answer = (body) => answerPreview(body),
) {
  return stubApi(
    () => plan,
    ({ method, path, body }) => {
      if (path === `${PLAN_URL}/preview`) return preview(body as PastPaperPlanBody);
      if (method === "PUT") return json(setUp());
      return undefined;
    },
  );
}

/** Opens setup on a class already set up, once its first preview is in. */
async function openSaved(preview?: (body: PastPaperPlanBody) => Answer, plan = setUp()) {
  const api = stubSetup(plan, preview);
  open(SETUP);
  await screen.findByRole("button", { name: /^Mon 1 Feb, move/ });
  return api;
}

test("the first setup shows the server's starts with their dates and assumes no day", async () => {
  const { previews } = stubSetup();
  open(SETUP);
  expect(await screen.findByRole("radio", { name: /Mon 18 Jan.*After Winter break/ }))
    .not //
    .toBeChecked();
  expect(screen.getByRole("radio", { name: /Mon 1 Feb.*6 weeks before revision/ })).toBeVisible();
  expect(screen.getByRole("radio", { name: /Mon 15 Mar.*When revision starts/ })).toBeVisible();
  expect(screen.getByRole("radio", { name: /Pick a date/ })).not.toBeChecked();
  expect(screen.getByRole("radio", { name: "Every week" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Paper 2.*Exam Tue 4 May/ })).toBeChecked();
  expect(screen.getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByText("Choose when past papers start to see the dates.")).toBeInTheDocument();
  expect(saveButton()).toBeDisabled();
  expect(previews()).toEqual([]);
  expect(screen.queryByText(/coming soon/i)).not.toBeInTheDocument();
});

test("the choices go to the server as one question, and its dates are shown", async () => {
  const { previews } = stubSetup();
  open(SETUP);
  await screen.findByRole("radio", { name: /Mon 1 Feb/ });
  choose(/Mon 1 Feb/);
  press("Wednesday");
  press("Monday");
  choose("Every 2 weeks");
  tick(/Paper 2/);
  expect(screen.getByRole("button", { name: "Monday" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("2 past papers every 2 weeks, on Monday and Wednesday.")).toBeVisible();

  const line = await screen.findByRole("list", { name: "Past papers and exams to come" });
  expect(line).toHaveTextContent(/Mon 1 Feb.*Paper 4 past paper.*Wed 3 Feb.*Paper 4 past paper/);
  expect(line).not.toHaveTextContent("Paper 2 exam");
  expect(screen.getByText("2 past papers, Mon 1 Feb to Wed 3 Feb.")).toBeInTheDocument();
  expect(previews()).toEqual([
    {
      start_date: "2027-02-01",
      weekdays: [0, 2],
      every_weeks: 2,
      exam_papers: ["Paper 4"],
      moves: [],
    },
  ]);
});

test("the server is asked once the tutor pauses, not at every press", async () => {
  const { previews } = await openSaved();
  expect(previews()).toHaveLength(1);
  // The pause is stepped through, so a slow machine cannot change the answer.
  // Real first: asking for more fakes while the date is faked does nothing.
  const now = Date.now();
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  press("Wednesday");
  await wait(200);
  press("Friday");
  await wait(200);
  expect(previews()).toHaveLength(1);
  await wait(200);
  expect(previews()).toHaveLength(2);
  expect(previews()[1].weekdays).toEqual([0, 2, 4]);
});

test("a start saved before past papers had their own plan is filled in", async () => {
  const { previews } = stubSetup(notSetUp({ start_date: "2027-01-20" }));
  open(SETUP);
  expect(await screen.findByRole("radio", { name: /Pick a date/ })).toBeChecked();
  expect(screen.getByLabelText("First past paper date")).toHaveValue("2027-01-20");
  press("Friday");
  await screen.findByRole("button", { name: /^Fri 5 Feb, move/ });
  expect(previews().at(-1)).toMatchObject({ start_date: "2027-01-20", weekdays: [4] });
});

test("an answer to an earlier choice never replaces a later one, and is cancelled", async () => {
  let answerFirst!: (r: Response) => void;
  const slow = new Promise<Response>((resolve) => (answerFirst = resolve));
  const { calls } = await openSaved((body) =>
    body.every_weeks === 2 ? slow : answerPreview(body),
  );
  choose("Every 2 weeks");
  const asked = () => calls.filter((c) => (c.body as PastPaperPlanBody)?.every_weeks === 2);
  await waitFor(() => expect(asked()).toHaveLength(1));
  // The dates on screen stay while the next ones are worked out, and say so.
  expect(screen.getByRole("button", { name: /^Mon 1 Feb, move/ })).toBeDisabled();
  expect(screen.getByText("Working out the new dates…")).toBeInTheDocument();
  expect(saveButton()).toBeDisabled();

  choose("Every 3 weeks");
  press("Friday");
  expect(await screen.findByRole("button", { name: /^Fri 5 Feb, move/ })).toBeEnabled();
  expect(asked()[0].signal?.aborted).toBe(true);
  answerFirst(previewOf([item(null, "2027-03-01", "Paper 2")]));
  await new Promise((r) => setTimeout(r, 30));
  expect(screen.queryByText(/Mon 1 Mar/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Fri 5 Feb, move/ })).toBeInTheDocument();
});

test("a choice the server refuses shows its sentence, keeps the last dates and cannot be saved", async () => {
  await openSaved();
  tick(/Paper 2/);
  tick(/Paper 4/);
  expect(await screen.findByText(/^Tick at least one exam paper\./)).toHaveTextContent(
    "The dates below are from before that change.",
  );
  expect(screen.getByRole("button", { name: /^Mon 1 Feb, move/ })).toBeDisabled();
  expect(saveButton()).toBeDisabled();
  expect(saveButton()).toHaveAccessibleDescription(/Tick at least one exam paper/);
});

test("a preview that fails says what to do, and can be asked again", async () => {
  let up = false;
  stubSetup(setUp(), (body) => (up ? answerPreview(body) : json({ detail: "boom" }, 500)));
  open(SETUP);
  expect(await screen.findByText(/Something went wrong on our side/)).toBeInTheDocument();
  expect(screen.queryByText("boom")).not.toBeInTheDocument();
  up = true;
  press("Try again");
  expect(await screen.findByRole("button", { name: /^Mon 1 Feb, move/ })).toBeEnabled();
});

test("a date moved in the preview is marked, keeps focus, and is saved with the rest", async () => {
  const { previews, saves } = await openSaved();
  press(/^Mon 1 Feb, move/);
  const field = screen.getByLabelText("New date for this Paper 2 past paper");
  fireEvent.change(field, { target: { value: "2027-02-04" } });
  press("Move");
  const moved = await screen.findByRole("button", { name: /^Thu 4 Feb, move/ });
  await waitFor(() => expect(moved).toHaveFocus());
  expect(moved.closest("li")).toHaveTextContent("You moved this");
  expect(screen.getByText("Not saved yet.")).toBeInTheDocument();
  // Once on opening and once for the move: its answer is the one shown.
  expect(previews()).toHaveLength(2);
  await waitFor(() => expect(saveButton()).toBeEnabled());
  fireEvent.click(saveButton());
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0]).toEqual({
    start_date: "2027-01-11",
    weekdays: [0],
    every_weeks: 1,
    exam_papers: ["Paper 2", "Paper 4"],
    moves: [{ pattern_date: "2027-02-01", scheduled_date: "2027-02-04" }],
  });
});

/** Asks to move Monday 1 February to the 4th, and holds the server's answer. */
async function moveHeld(...alsoOn: string[]) {
  let answerNow!: () => void;
  await openSaved((body) =>
    body.moves.length > 0
      ? new Promise<Response>((give) => (answerNow = () => give(answerPreview(body))))
      : answerPreview(body),
  );
  for (const day of alsoOn) {
    press(day);
    await screen.findByRole("button", { name: new RegExp(`^${day.slice(0, 3)} .*, move`) });
  }
  press(/^Mon 1 Feb, move/);
  fireEvent.change(screen.getByLabelText("New date for this Paper 2 past paper"), {
    target: { value: "2027-02-04" },
  });
  press("Move");
  await waitFor(() => expect(answerNow).toBeDefined());
  return () => act(async () => answerNow());
}

test("Save waits for a move the server has not answered yet, or it would be lost", async () => {
  const answerNow = await moveHeld();
  expect(saveButton()).toBeDisabled();
  await answerNow();
  expect(await screen.findByRole("button", { name: /^Thu 4 Feb, move/ })).toBeInTheDocument();
  await waitFor(() => expect(saveButton()).toBeEnabled());
});

test("a second date waits for the first, or it would be worked out without it", async () => {
  const answerNow = await moveHeld("Friday");
  const friday = () => screen.getByRole("button", { name: /^Fri 5 Feb, move/ });
  expect(friday()).toBeDisabled();
  await answerNow();
  await waitFor(() => expect(friday()).toBeEnabled());
});

test("a move is dropped when a choice changed meanwhile, even one put back since", async () => {
  const answerNow = await moveHeld();
  choose("Every 2 weeks");
  choose("Every week");
  await answerNow();
  await new Promise((r) => setTimeout(r, 30));
  expect(await screen.findByRole("button", { name: /^Mon 1 Feb, move/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Thu 4 Feb, move/ })).not.toBeInTheDocument();
  // Nothing is left unsaved, so nothing says a date went back.
  expect(screen.queryByText(/goes back to the new days/)).not.toBeInTheDocument();
});

test("a day a paper cannot be on is refused beside it and never becomes part of the plan", async () => {
  const { previews, saves } = await openSaved((body) =>
    body.moves.length > 0
      ? json({ detail: "Paper 2 is on 4 May. Pick a day before it." }, 422)
      : answerPreview(body),
  );
  press(/^Mon 1 Feb, move/);
  fireEvent.change(screen.getByLabelText("New date for this Paper 2 past paper"), {
    target: { value: "2027-05-04" },
  });
  press("Move");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Paper 2 is on 4 May. Pick a day before it.",
  );
  press("Cancel");
  expect(screen.getByRole("button", { name: /^Mon 1 Feb, move/ })).toBeEnabled();
  expect(previews().at(-1)?.moves).toHaveLength(1);
  fireEvent.click(saveButton());
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0].moves).toEqual([]);
});

test("new days take moved dates back, and it says how many before the save", async () => {
  // One date moved here and one moved and saved before, which the server counts.
  const { saves } = await openSaved((body) => answerPreview(body, body.every_weeks === 2 ? 1 : 0));
  press(/^Mon 1 Feb, move/);
  fireEvent.change(screen.getByLabelText("New date for this Paper 2 past paper"), {
    target: { value: "2027-02-04" },
  });
  press("Move");
  await screen.findByRole("button", { name: /^Thu 4 Feb, move/ });
  expect(screen.queryByText(/back to the new days/)).not.toBeInTheDocument();

  choose("Every 2 weeks");
  expect(await screen.findByText("2 dates you moved go back to the new days.")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: /^Mon 1 Feb, move/ })).toBeInTheDocument();
  await waitFor(() => expect(saveButton()).toBeEnabled());
  fireEvent.click(saveButton());
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0]).toMatchObject({ every_weeks: 2, moves: [] });
});

test("one date moved and saved before is counted once, even when moved again here", async () => {
  const plan = setUp({ items: [item(3, "2027-02-01", "Paper 2", "2027-02-02")] });
  await openSaved((body) => answerPreview(body, body.every_weeks === 2 ? 1 : 0), plan);
  press(/^Mon 1 Feb, move/);
  fireEvent.change(screen.getByLabelText("New date for this Paper 2 past paper"), {
    target: { value: "2027-02-04" },
  });
  press("Move");
  await screen.findByRole("button", { name: /^Thu 4 Feb, move/ });
  choose("Every 2 weeks");
  // Counted once the server's own count is in.
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(screen.getByText("1 date you moved goes back to the new days.")).toBeInTheDocument();
});

test("ticking papers keeps a moved date, and one that no longer fits can be put back", async () => {
  const { previews } = await openSaved((body) =>
    body.moves.length > 0 && body.exam_papers.length === 1
      ? json({ detail: "Paper 4 is on 12 May. Pick a day before it." }, 422)
      : answerPreview(body),
  );
  press(/^Mon 1 Feb, move/);
  fireEvent.change(screen.getByLabelText("New date for this Paper 2 past paper"), {
    target: { value: "2027-02-04" },
  });
  press("Move");
  await screen.findByRole("button", { name: /^Thu 4 Feb, move/ });
  tick(/Paper 2/);
  fireEvent.click(await screen.findByRole("button", { name: "Put back the dates you moved" }));
  expect(await screen.findByRole("button", { name: /^Mon 1 Feb, move Paper 4/ })).toBeEnabled();
  // The button has gone, so focus waits at the top of the dates it changed.
  expect(screen.getByRole("heading", { name: "Your past paper plan" })).toHaveFocus();
  expect(previews().at(-2)?.moves).toHaveLength(1);
  expect(previews().at(-1)?.moves).toEqual([]);
});

test("a moved date an exam no longer allows is named before the save", async () => {
  const undone = { exam_paper: "Paper 4", moved_date: "2027-05-10", new_date: "2027-05-03" };
  await openSaved((body) =>
    body.exam_papers.length === 1
      ? previewOf([item(1, "2027-02-01", "Paper 2")], { undone_moves: [undone] })
      : answerPreview(body),
  );
  tick(/Paper 4/);
  expect(await screen.findByText(/^You had moved Paper 4 to Mon 10 May/)).toHaveTextContent(
    "That date is back on Mon 3 May.",
  );
});

test("saving goes to the plan, with focus on the words that say it is saved", async () => {
  stubSetup(setUp());
  open(SETUP);
  await screen.findByRole("button", { name: /^Mon 1 Feb, move/ });
  fireEvent.click(saveButton());
  const saved = await screen.findByText("Your past paper plan is saved.");
  await waitFor(() => expect(saved).toHaveFocus());
  expect(screen.getByRole("heading", { name: "Past paper plan" })).toBeInTheDocument();
});

test("a save that fails keeps every choice and says so", async () => {
  const { calls } = stubApi(
    () => setUp(),
    ({ method, path, body }) => {
      if (path === `${PLAN_URL}/preview`) return answerPreview(body as PastPaperPlanBody);
      return method === "PUT" ? json({ detail: "boom" }, 500) : undefined;
    },
  );
  open(SETUP);
  await screen.findByRole("button", { name: /^Mon 1 Feb, move/ });
  choose("Every 4 weeks");
  await waitFor(() => expect(saveButton()).toBeEnabled());
  fireEvent.click(saveButton());
  expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong on our side");
  expect(calls.some((c) => c.method === "PUT")).toBe(true);
  expect(screen.getByRole("radio", { name: "Every 4 weeks" })).toBeChecked();
  expect(saveButton()).toBeEnabled();
  expect(saveButton()).toHaveFocus();
});

test("the browser asks before unsaved choices are lost, and only then", async () => {
  await openSaved();
  const leaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leaving()).toBe(false);
  choose("Every 2 weeks");
  expect(leaving()).toBe(true);
  choose("Every week");
  expect(leaving()).toBe(false);
});

test("with no teaching plan in use, setup asks for the exam papers instead", async () => {
  stubSetup(notSetUp({ has_teaching_plan: false, exam_papers: [], start_options: [] }));
  open(SETUP);
  expect(await screen.findByText("Add your exam papers first")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
});

test("setup says when it is loading and when it could not load", async () => {
  let fail!: (r: Response) => void;
  stubApi(notSetUp, () => new Promise<Response>((resolve) => (fail = resolve)));
  open(SETUP);
  expect(screen.getByRole("status", { name: "Loading past papers" })).toBeInTheDocument();
  await waitFor(() => expect(fail).toBeDefined());
  fail(json({ detail: "down" }, 500));
  expect(await screen.findByText("Couldn't load the past paper plan")).toBeInTheDocument();
});

test("setup has no accessibility violations, with a date open to move", async () => {
  await openSaved();
  press(/^Mon 1 Feb, move/);
  const field = screen.getByLabelText("New date for this Paper 2 past paper");
  expect(within(field.closest("li")!).getByRole("button", { name: "Move" })).toBeVisible();
  expect(await axeViolations(document.body, ["region", "page-has-heading-one"])).toEqual([]);
});

test("the setup page is at its own address inside the class", async () => {
  localStorage.setItem("avora-tokens", JSON.stringify({ access_token: "t", token_type: "bearer" }));
  const tutor = { id: 1, email: "t@example.com", username: null, role: "tutor", name: "Amina" };
  stubApi(notSetUp, ({ path }) => {
    if (path === "/api/v1/auth/me") return json(tutor);
    if (path === "/api/v1/groups/5")
      return json({
        id: 5,
        name: "Year 10",
        member_count: 2,
        awaiting_review_count: 0,
        subject: { id: 3, name: "Chemistry", exam_board: "Cambridge", code: "0620" },
      });
    if (path.startsWith(PLAN_URL)) return undefined;
    return json([]);
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>
        <MemoryRouter initialEntries={[SETUP]}>
          <App />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("radio", { name: /Pick a date/ })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Past papers" })).toHaveAttribute("aria-current", "page");
});
