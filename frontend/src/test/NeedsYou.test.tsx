import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import NeedsYou from "../tutor/today/NeedsYou";
import type { BehindClass, ChapterPrompt } from "../api/today";
import type { AssignmentAttention } from "../api/homework";
import type { Dismissals } from "../lib/dismissals";

/* T-111: Today's one "Needs you" list, as on the once-built board: lessons to
   record, work to check, and chapters with no homework set yet. */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-08T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const prompt: ChapterPrompt = {
  group_id: 3,
  group_name: "Year 11 Chemistry",
  subject_name: "Chemistry",
  chapter_id: 9,
  chapter_code: "4",
  chapter_title: "Organic chemistry",
  starts_on: "2026-10-01",
  ends_on: "2026-10-20",
  started: true,
};
const behind = (over: Partial<BehindClass> = {}): BehindClass =>
  ({
    group_id: 5,
    group_name: "Year 12 Chemistry",
    missed: 1,
    earliest_missed_date: "2026-10-07",
    chapter_id: 2,
    ...over,
  }) as BehindClass;
const work = (n: number): AssignmentAttention =>
  ({
    assignment_id: n,
    assignment_title: `Homework ${n}`,
    reason: "needs_review",
    detail: null,
    submission_id: n,
    student_name: `Student ${n}`,
  }) as AssignmentAttention;

function renderList(props: Partial<Parameters<typeof NeedsYou>[0]> = {}) {
  return render(
    <MemoryRouter>
      <NeedsYou items={[]} remarks={[]} {...props} />
    </MemoryRouter>,
  );
}

test("lessons to record come first and link to the class plan", () => {
  renderList({ behind: [behind()], items: [work(1)], prompts: [prompt], today: "2026-10-08" });
  const rows = within(screen.getByRole("list")).getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("1 lesson not recorded in the plan");
  expect(rows[0]).toHaveTextContent("Since Wed 7 Oct");
  expect(within(rows[0]).getByRole("link")).toHaveAttribute("href", "/tutor/groups/5/plan");
  expect(rows[1]).toHaveTextContent("Homework 1");
  expect(rows[2]).toHaveTextContent("Upload the classified for Organic chemistry");
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("3");
});

test("several unrecorded lessons in one class are one row with the count", () => {
  renderList({ behind: [behind({ missed: 3, earliest_missed_date: "2026-10-01" })] });
  expect(
    screen.getByRole("link", { name: "3 lessons not recorded in the plan" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Since Thu 1 Oct")).toBeInTheDocument();
});

test("a cancelled lesson still ahead is never asked about as if it happened", () => {
  // The plan counts a cancelled lesson it could not fit back in, whatever its date.
  renderList({ behind: [behind({ earliest_missed_date: "2026-10-15" })], today: "2026-10-08" });
  const row = screen.getByRole("listitem");
  expect(row).not.toHaveTextContent(/how .* went/);
  expect(row).toHaveTextContent("From Thu 15 Oct");
});

test("each link is told apart by its class or student and its reason", () => {
  renderList({
    items: [work(1), { ...work(2), assignment_id: 1, assignment_title: "Homework 1" }],
  });
  const [first, second] = screen.getAllByRole("link", { name: "Homework 1" });
  expect(first).toHaveAccessibleDescription(/Student 1/);
  expect(second).toHaveAccessibleDescription(/Student 2/);
});

test("a chapter already under way says so", () => {
  renderList({ prompts: [prompt] });
  const row = screen.getByRole("listitem");
  expect(row).toHaveTextContent("on chapter 4 now");
  expect(row).toHaveTextContent("Chapter started");
});

test("a chapter row names the class and chapter and links to setting homework", () => {
  renderList({ prompts: [{ ...prompt, started: false, starts_on: "2026-10-09" }] });
  const row = screen.getByRole("listitem");
  expect(row).toHaveTextContent(
    "Year 11 Chemistry · chapter 4 starts Fri 9 Oct · no homework for it yet",
  );
  expect(row).toHaveTextContent("Needed by Fri 9 Oct");
  expect(within(row).getByRole("link")).toHaveAttribute(
    "href",
    `/tutor/groups/3/new-homework?chapter=${prompt.chapter_id}`,
  );
});

test("marking past six waits behind See all, and the count still includes it", () => {
  renderList({ items: [1, 2, 3, 4, 5, 6, 7, 8].map(work), behind: [behind()] });
  expect(screen.getAllByRole("listitem")).toHaveLength(7);
  expect(screen.getByRole("link", { name: "See all 8 to check" })).toHaveAttribute(
    "href",
    "/tutor/review",
  );
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("9");
});

test("re-marks count towards the six shown and towards See all", () => {
  const remark = (n: number) => ({
    submission_id: 100 + n,
    assignment_title: `Re-mark ${n}`,
    student_name: `Student ${n}`,
    group_name: "Year 10",
    reason: null,
  });
  renderList({ items: [1, 2, 3, 4, 5, 6].map(work), remarks: [1, 2].map(remark) });
  expect(screen.getAllByRole("listitem")).toHaveLength(6);
  expect(screen.getByRole("link", { name: "See all 8 to check" })).toBeInTheDocument();
});

test("nothing waiting renders nothing at all", () => {
  const { container } = renderList();
  expect(container).toBeEmptyDOMElement();
});

test("a long re-mark reason wraps rather than pushing the row out of sight", () => {
  const reason = "I think question 3 was marked wrong because I showed the working. ".repeat(4);
  renderList({
    remarks: [
      {
        submission_id: 9,
        assignment_title: "Homework 9",
        student_name: "Student 9",
        group_name: "Year 10",
        reason,
      },
    ],
  });
  const when = screen.getByText(/Asked for a re-mark/);
  // jsdom cannot measure layout: the classes are what let it wrap and cap it.
  expect(when).not.toHaveClass("whitespace-nowrap");
  expect(when).toHaveClass("break-words", "min-w-0");
  expect(screen.getByRole("link", { name: "Homework 9" })).toBeInTheDocument();
});

test("a past paper or mock waiting to be marked shows, though no list names it", () => {
  renderList({ reviewCount: 1 });
  expect(screen.getByRole("link", { name: "1 piece of work to check" })).toHaveAttribute(
    "href",
    "/tutor/review",
  );
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("1");
  expect(screen.queryByText(/See all/)).not.toBeInTheDocument();
});

test("work the lists already name is not counted again", () => {
  renderList({ items: [work(1)], reviewCount: 1 });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("1");
  expect(screen.queryByText(/See all/)).not.toBeInTheDocument();
});

test("a re-mark request the count already holds is one row, not two", () => {
  const remark = {
    submission_id: 9,
    assignment_title: "Homework 9",
    student_name: "Student 9",
    group_name: "Year 10",
    reason: null,
  };
  renderList({ remarks: [remark], reviewCount: 1 });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("1");
  expect(screen.queryByText(/See all/)).not.toBeInTheDocument();
});

test("beside named homework, the rest waits behind See all", () => {
  // Marking that failed is not in the review page's count, so it does not hide
  // a past paper that is.
  const failed = { ...work(2), reason: "ai_failed" };
  renderList({ items: [work(1), failed], reviewCount: 3 });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("link", { name: "See all 4 to check" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /Needs you/ })).toHaveTextContent("4");
});

test("a past paper and a mock whose marking failed are named, with what they are", () => {
  const failed = { ...work(1), assignment_id: null, reason: "ai_failed" };
  renderList({
    items: [
      { ...failed, submission_id: 21, past_paper_id: 9, assignment_title: "Paper 2, June 2024" },
      { ...failed, submission_id: 22, mock_id: 4, assignment_title: "January mock" },
    ],
  });
  const rows = screen.getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("Student 1 · past paper");
  expect(rows[1]).toHaveTextContent("Student 1 · mock");
  for (const row of rows) expect(row).toHaveTextContent("Avora couldn't mark this");
  expect(within(rows[1]).getByRole("link")).toHaveAttribute("href", "/tutor/submissions/22");
});

test("only a chapter row can be put aside", () => {
  const dismissals = { isHidden: () => false } as unknown as Dismissals;
  renderList({ behind: [behind()], items: [work(1)], prompts: [prompt], dismissals });
  const rows = screen.getAllByRole("listitem");
  expect(within(rows[0]).queryByRole("button")).not.toBeInTheDocument();
  expect(within(rows[1]).queryByRole("button")).not.toBeInTheDocument();
  expect(within(rows[2]).getByRole("button", { name: /Not now/ })).toBeInTheDocument();
});
