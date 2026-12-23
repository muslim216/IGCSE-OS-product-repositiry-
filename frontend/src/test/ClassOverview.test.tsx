import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import ClassOverviewPanel from "../tutor/ClassOverview";
import type { ClassOverview } from "../api/today";
import { ABSENT } from "../lib/labels";
import type { components } from "../api/schema";

// The generated contract, so a fixture missing a field the server sends fails to
// compile (FE-4).
type TutorAnalytics = components["schemas"]["TutorAnalytics"];

const ANALYTICS: TutorAnalytics = {
  weak_students: [],
  weak_topics: [],
  topic_mean_count: 0,
  agreement: { total_marked_questions: 0, ai_agreed: 0, agreement_rate: null },
};
const WEAK_TOPIC = {
  topic_code: "1.3",
  topic_title: "Atomic structure",
  avg_score: 40,
  student_count: 2,
  includes_tutor_estimate: false,
};

function learner(over: Partial<ClassOverview["learners"][number]> = {}) {
  return {
    student_id: 1,
    student_name: "Sara",
    score: 62,
    predicted_grade: "6",
    verdict: { status: "needs_attention" as const, reason_topics: ["Moles"], next_step: "x" },
    direction: "down" as const,
    homework_assignment_count: null,
    homework_submitted_count: null,
    ...over,
  };
}

const BASE: ClassOverview = {
  group_id: 5,
  name: "Chem",
  subject_name: "Chemistry",
  score: 62,
  predicted_grade: "6",
  status: "needs_attention",
  boundaries_missing: false,
  member_count: 11,
  students_with_evidence: 9,
  needs_you: [],
  learners: [],
  weak_topics: [],
};

function stubFetch(
  overview: ClassOverview,
  narrative: string | null | "fail" = null,
  analytics: TutorAnalytics | null = ANALYTICS,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.includes("/narrative")) {
        if (narrative === "fail") return new Response("{}", { status: 500 });
        return json({ text: narrative, generated_at: null, prompt_version: null });
      }
      if (url.includes("/today/classes/")) return json(overview);
      if (url.includes("/analytics/groups/"))
        return analytics ? json(analytics) : new Response("{}", { status: 500 });
      return json([]);
    }),
  );
}

/** Returns the client too, so a test can tell when a mutation has settled. */
function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ClassOverviewPanel groupId={5} subjectId={9} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, unmount: view.unmount };
}

afterEach(() => vi.unstubAllGlobals());

const studentsSection = async () =>
  (await screen.findByRole("heading", { name: "Students" })).closest("section")!;
/** The figure under a label in the row along the top. */
const figure = (label: string) => screen.getByText(label).parentElement!;

test("students who have slipped are named above the list, and listed once", async () => {
  const ali = learner({ student_name: "Ali", direction: "down" });
  const mona = learner({ student_id: 2, student_name: "Mona", direction: "down" });
  stubFetch({ ...BASE, needs_you: [ali, mona], learners: [ali, mona] });
  renderPanel();

  const section = await studentsSection();
  expect(within(section).getByText("Ali and Mona have slipped recently.")).toBeInTheDocument();
  expect(within(section).getAllByRole("img", { name: "Trending down" })).toHaveLength(2);
  expect(screen.getAllByRole("link", { name: "Ali" })).toHaveLength(1);
});

test("a stable low student is listed and not said to have slipped", async () => {
  const steady = learner({
    student_id: 2,
    student_name: "Steady",
    direction: "flat",
    predicted_grade: "4",
    verdict: { status: "at_risk" as const, reason_topics: [], next_step: "x" },
  });
  stubFetch({ ...BASE, needs_you: [], learners: [steady] });
  renderPanel();

  expect(within(await studentsSection()).getByText("Steady")).toBeInTheDocument();
  expect(screen.queryByText(/slipped recently/)).not.toBeInTheDocument();
});

test("a student with no score says so once, and never as 0%", async () => {
  stubFetch({
    ...BASE,
    learners: [
      learner({
        score: null,
        predicted_grade: null,
        direction: null,
        verdict: { status: "not_enough_data", reason_topics: [], next_step: "x" },
      }),
    ],
  });
  renderPanel();

  const row = within(await studentsSection())
    .getByText("Sara")
    .closest("li")!;
  expect(row).toHaveTextContent(/^SaraNot enough data yet$/);
});

test("the figures along the top", async () => {
  stubFetch({ ...BASE, score: 62.4 }, null, {
    ...ANALYTICS,
    // Lowest first, as the server sends them.
    weak_topics: [WEAK_TOPIC, { ...WEAK_TOPIC, topic_code: "2.1", topic_title: "Salts" }],
    topic_mean_count: 4,
    agreement: { total_marked_questions: 210, ai_agreed: 197, agreement_rate: 93.8 },
  });
  renderPanel();

  await screen.findByText("Weakest topic");
  expect(figure("Class average")).toHaveTextContent("62%");
  expect(figure("Weakest topic")).toHaveTextContent("Atomic structure");
  expect(figure("Avora marks you kept")).toHaveTextContent("94%of 210 you checked");
  // How the class is doing, and how much of it that is drawn from.
  const line = screen.getByText("Readiness scores for 9 of 11 students").parentElement!;
  expect(line).toHaveTextContent("Needs attention");
  // The topics below, lowest first, with how many students each is drawn from.
  const topics = within(
    screen.getByRole("heading", { name: "Weakest topics" }).closest("section")!,
  ).getAllByRole("listitem");
  expect(topics.map((t) => t.textContent)).toEqual([
    "Atomic structure1.340% · 2 students",
    "Salts2.140% · 2 students",
  ]);
});

test("a measured zero is shown as a zero, and 100% only when every mark was kept", async () => {
  stubFetch({ ...BASE, score: 0 }, null, {
    ...ANALYTICS,
    agreement: { total_marked_questions: 4, ai_agreed: 0, agreement_rate: 0 },
  });
  const { unmount } = renderPanel();
  await screen.findByText("Weakest topic");
  expect(figure("Class average")).toHaveTextContent("0%");
  expect(figure("Avora marks you kept")).toHaveTextContent("0%of 4 you checked");
  unmount();

  stubFetch(BASE, null, {
    ...ANALYTICS,
    agreement: { total_marked_questions: 200, ai_agreed: 199, agreement_rate: 99.5 },
  });
  renderPanel();
  await screen.findByText("Weakest topic");
  expect(figure("Avora marks you kept")).toHaveTextContent("99%of 200 you checked");
  cleanup();

  stubFetch(BASE, null, {
    ...ANALYTICS,
    agreement: { total_marked_questions: 200, ai_agreed: 200, agreement_rate: 100 },
  });
  renderPanel();
  await screen.findByText("Weakest topic");
  expect(figure("Avora marks you kept")).toHaveTextContent("100%of 200 you checked");
});

test("a weakest topic that leans on a tutor estimate says so in the figures too", async () => {
  stubFetch(BASE, null, {
    ...ANALYTICS,
    weak_topics: [{ ...WEAK_TOPIC, includes_tutor_estimate: true }],
  });
  renderPanel();
  await screen.findByText("Weakest topic");
  expect(figure("Weakest topic")).toHaveTextContent("includes tutor estimate");
});

test("a scored student in a subject with no boundaries is not told there is no data", async () => {
  stubFetch({
    ...BASE,
    status: null,
    predicted_grade: null,
    boundaries_missing: true,
    learners: [
      learner({
        score: 64,
        predicted_grade: null,
        direction: null,
        verdict: { status: "not_enough_data", reason_topics: [], next_step: "x" },
      }),
    ],
  });
  renderPanel();
  const row = within(await studentsSection())
    .getByText("Sara")
    .closest("li")!;
  expect(row).toHaveTextContent("64%");
  expect(row).not.toHaveTextContent("Not enough data yet");
  expect(screen.getByText("no grade boundaries set")).toBeInTheDocument();
});

test("a student opens on this class's subject, with the way back to the class", async () => {
  stubFetch({ ...BASE, learners: [learner()] });
  renderPanel();
  expect(await screen.findByRole("link", { name: "Sara" })).toHaveAttribute(
    "href",
    "/tutor/students/1?group=5&subject=9",
  );
});

test("students keep the server's order, lowest first", async () => {
  stubFetch({
    ...BASE,
    learners: [
      learner({ student_id: 2, student_name: "Lowe", score: 41 }),
      learner({ student_name: "Sara", score: 88 }),
    ],
  });
  renderPanel();
  const links = within(await studentsSection()).getAllByRole("link");
  expect(links.map((a) => a.textContent)).toEqual(["Lowe", "Sara"]);
});

test("only three names are listed when many have slipped", async () => {
  const many = ["Ali", "Mona", "Omar", "Sara", "Yusuf"].map((student_name, i) =>
    learner({ student_id: i + 1, student_name }),
  );
  stubFetch({ ...BASE, needs_you: many, learners: many });
  const { unmount } = renderPanel();
  expect(
    await screen.findByText("Ali, Mona, Omar and 2 others have slipped recently."),
  ).toBeInTheDocument();
  unmount();

  stubFetch({ ...BASE, needs_you: many.slice(0, 1), learners: many });
  renderPanel();
  expect(await screen.findByText("Ali has slipped recently.")).toBeInTheDocument();
});

test("a summary that failed to load is not called missing", async () => {
  stubFetch({ ...BASE, learners: [learner()] }, "fail");
  renderPanel();
  expect(await screen.findByText(ABSENT.loadFailed)).toBeInTheDocument();
  expect(screen.queryByText(/No summary yet/)).not.toBeInTheDocument();
});

test("a figure nobody has measured is not a zero", async () => {
  stubFetch({ ...BASE, score: null, predicted_grade: null, status: null });
  renderPanel();

  await screen.findByText("Weakest topic");
  for (const label of ["Class average", "Weakest topic", "Avora marks you kept"]) {
    expect(figure(label)).toHaveTextContent("No data yet");
    expect(figure(label)).not.toHaveTextContent("0");
  }
});

test("topics that did not load are said to have failed, not to be missing", async () => {
  stubFetch({ ...BASE, learners: [learner()] }, null, null);
  renderPanel();

  const failed = await screen.findByText("Couldn't load the class's topics");
  // Above the students: on a long list it would be missed below them.
  const students = screen.getByRole("heading", { name: "Students" });
  expect(failed.compareDocumentPosition(students)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.queryByText("Weakest topic")).not.toBeInTheDocument();
  expect(screen.getByText("Sara")).toBeInTheDocument();

  stubFetch({ ...BASE, learners: [learner()] }, null, { ...ANALYTICS, topic_mean_count: 4 });
  fireEvent.click(screen.getByRole("button", { name: /try again/i }));
  expect(await screen.findByText("Weakest topic")).toBeInTheDocument();
});

// The list holds only topics at or below the tutor's threshold, so an empty one
// is a strong class only when there were topic averages to compare (PROD-2).
test("a class with topic averages and none weak is told so", async () => {
  // Said of the topics, whether or not anyone has an overall score.
  stubFetch({ ...BASE, students_with_evidence: 0 }, null, { ...ANALYTICS, topic_mean_count: 4 });
  renderPanel();

  expect(await screen.findByText(/No topic is at or below the weak threshold/)).toBeInTheDocument();
  expect(figure("Weakest topic")).toHaveTextContent("None is weak");
});

test("scored students with no topic averages do not claim no topic is weak", async () => {
  stubFetch(BASE);
  renderPanel();

  expect(await screen.findByText(/Not enough confident topic data yet/)).toBeInTheDocument();
  expect(screen.queryByText(/No topic is at or below/)).not.toBeInTheDocument();
});

test("a class with nothing marked says there are no topic scores yet", async () => {
  stubFetch({ ...BASE, students_with_evidence: 0, score: null });
  renderPanel();

  expect(await screen.findByText(/No topic scores yet/)).toBeInTheDocument();
});

test("a learner with one readiness point renders no arrow", async () => {
  const fresh = learner({ student_name: "New", direction: null });
  stubFetch({ ...BASE, learners: [fresh] });
  renderPanel();

  await screen.findByText("New");
  // "→" would be a claim the data does not support.
  expect(screen.queryByText("→")).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/Trending/)).not.toBeInTheDocument();
});

test("a class with nobody in it renders the empty room, not a dashboard of absences", async () => {
  stubFetch({
    ...BASE,
    member_count: 0,
    students_with_evidence: 0,
    score: null,
    predicted_grade: null,
    status: null,
  });
  renderPanel();

  expect(await screen.findByText(/No one has joined yet/)).toBeInTheDocument();
  expect(screen.queryByText("Students")).not.toBeInTheDocument();
  expect(screen.queryByText("Weakest topics")).not.toBeInTheDocument();
  // The state changes between visits, and the one thing the tutor can do to
  // change it is share the code again — so that is the only control here.
  expect(screen.getByRole("button", { name: /Share again/ })).toBeInTheDocument();
  expect(await screen.findByText(/Readiness appears once you've marked/)).toBeInTheDocument();
});

test("the parent narrative is read-only with a regenerate, and no review state", async () => {
  stubFetch({ ...BASE, learners: [learner()] }, "Sara is finding bonding hard.");
  renderPanel();

  expect(await screen.findByText("Sara is finding bonding hard.")).toBeInTheDocument();
  // D2: the only control is a correction, never an approval.
  expect(screen.getByRole("button", { name: "Prepare again" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /approve/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /suppress/i })).not.toBeInTheDocument();
});

test("with no summary yet, the control offers to prepare one rather than 'again'", async () => {
  stubFetch({ ...BASE, learners: [learner()] }, null);
  renderPanel();

  // Only said once the narrative has answered — while it loads, neither this
  // nor the button is on screen, so the label below is the resolved state's.
  expect(await screen.findByText(/No summary yet/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Prepare summary" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Prepare again" })).not.toBeInTheDocument();
});

test("a class with no evidence is not offered a summary that cannot be written", async () => {
  // POST /brief answers "not enough evidence" without queueing anything, so a
  // button here polled for a minute for a summary that was never coming.
  stubFetch(
    {
      ...BASE,
      score: null,
      predicted_grade: null,
      status: null,
      students_with_evidence: 0,
      learners: [
        learner({
          score: null,
          predicted_grade: null,
          verdict: { status: "not_enough_data", reason_topics: [], next_step: "x" },
          direction: null,
        }),
      ],
    },
    null,
  );
  renderPanel();

  expect(
    await screen.findByText("No summary yet. One is written once work is marked."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Prepare/ })).not.toBeInTheDocument();
});

test("the control stays busy while the new summary is written, not only while the request is out", async () => {
  stubFetch({ ...BASE, learners: [learner()] }, "Sara is finding bonding hard.");
  const { client } = renderPanel();
  fireEvent.click(await screen.findByRole("button", { name: "Prepare again" }));

  // The request has answered and the panel is waiting on the background job…
  expect(await screen.findByText(ABSENT.updating)).toBeInTheDocument();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  await act(async () => {});
  // …so a second press now would only queue a second forced regeneration.
  expect(screen.getByRole("button", { name: "Prepare again" })).toBeDisabled();
});

test("a student reads grade, percentage and status in one row", async () => {
  stubFetch({ ...BASE, learners: [learner({ predicted_grade: "6" })] });
  renderPanel();

  const row = within(await studentsSection())
    .getByText("Sara")
    .closest("li")!;
  expect(row).toHaveTextContent("Grade 6");
  expect(row).toHaveTextContent("62%");
  expect(row).toHaveTextContent("Needs attention");
});

test("a subject with no boundaries offers the action that fixes it", async () => {
  stubFetch({ ...BASE, status: null, predicted_grade: null, boundaries_missing: true });
  renderPanel();
  expect(await screen.findByText("no grade boundaries set")).toBeInTheDocument();
  expect(screen.getByText("Set them →")).toBeInTheDocument();
});

test("a learner's homework completion is shown as a fact beside their score", async () => {
  const done = learner({ homework_assignment_count: 5, homework_submitted_count: 4 });
  stubFetch({ ...BASE, learners: [done] });
  renderPanel();

  expect(await screen.findByText("4 of 5 handed in")).toBeInTheDocument();
});

test("no homework row renders no completion line, never 0 of 0", async () => {
  stubFetch({ ...BASE, learners: [learner()] });
  renderPanel();

  await screen.findByText("Sara");
  expect(screen.queryByText(/handed in/)).not.toBeInTheDocument();
});

test("a weak topic that leans on a tutor estimate is labelled, with what the averages count", async () => {
  stubFetch(BASE, null, {
    ...ANALYTICS,
    weak_topics: [{ ...WEAK_TOPIC, includes_tutor_estimate: true }],
  });
  renderPanel();

  // On the figure and in the list.
  expect(await screen.findAllByText("includes tutor estimate")).toHaveLength(2);
  expect(screen.getByText(CONFIDENCE_NOTE)).toBeInTheDocument();
});

test("a weak topic from marked work alone carries no estimate label", async () => {
  stubFetch(BASE, null, { ...ANALYTICS, weak_topics: [WEAK_TOPIC] });
  renderPanel();

  expect(await screen.findByText("1.3")).toBeInTheDocument();
  expect(screen.queryByText("includes tutor estimate")).not.toBeInTheDocument();
});

const CONFIDENCE_NOTE = "Class averages count medium- and high-confidence marks only.";

test("no weak-topic list renders no note about it", async () => {
  stubFetch({ ...BASE, learners: [learner()] });
  renderPanel();

  await screen.findByText(/Not enough confident topic data yet/);
  expect(screen.queryByText(CONFIDENCE_NOTE)).not.toBeInTheDocument();
});
