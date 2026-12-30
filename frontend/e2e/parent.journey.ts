import { expect, test, type Page, type Response } from "@playwright/test";
import { HANDED_IN, join, makeClassroom, openToReview, photos, signIn } from "./setup";

/** Opens the parent's page and gives back everything the server sent for it, by
 *  address. Left first, so a late answer to the last visit is not counted here. */
async function openAsParent(parent: Page): Promise<Record<string, unknown>> {
  await parent.goto("about:blank");
  const answers: Response[] = [];
  const keep = (response: Response) => {
    const json = response.headers()["content-type"]?.includes("application/json");
    if (json && response.url().includes("/api/v1/")) answers.push(response);
  };
  parent.on("response", keep);
  await parent.goto("/parent", { waitUntil: "networkidle" });
  parent.off("response", keep);
  return Object.fromEntries(await Promise.all(answers.map(async (r) => [r.url(), await r.json()])));
}

test("a parent joins, and hears of a mark only once the tutor returns it", async ({
  browser,
  request,
}) => {
  const room = await makeClassroom(request);
  const tutor = await signIn(browser, room.tutorEmail, /\/tutor/);
  const student = await signIn(browser, room.studentEmail, /\/student/);
  const [paper, scheme, answers] = await photos(browser, [
    "question-paper",
    "mark-scheme",
    "answers-1",
  ]);

  const parent = await test.step("the parent joins with the tutor's link", async () => {
    await tutor.goto(`/tutor/groups/${room.groupId}/students`);
    await tutor.getByRole("button", { name: "Parent link" }).click();
    const link = await tutor.getByText(/\/parent-join\/\S+$/).innerText();
    const joining = await join(browser, link, "Huda Journey", "Create parent account");
    await expect(joining).toHaveURL(/\/parent$/);
    await expect(joining.getByText("No marked work yet")).toBeVisible();
    return joining;
  });

  const beforeAnyWork = await openAsParent(parent);
  expect(Object.values(beforeAnyWork)).toContainEqual(
    expect.objectContaining({
      student_name: room.studentName,
      subjects: [expect.objectContaining({ averaging_score: null, marked_piece_count: 0 })],
    }),
  );

  await test.step("the child's homework is handed in and marked, but not returned", async () => {
    await tutor.goto(`/tutor/groups/${room.groupId}/new-homework`);
    await tutor.locator("input[type=file]").first().setInputFiles(paper);
    await tutor.getByLabel("Title").fill("Atomic structure");
    // With a mark scheme Avora fills the marks in itself, so there is one to leak.
    await tutor.getByRole("button", { name: "Optional details" }).click();
    await tutor.getByLabel("Mark scheme").setInputFiles(scheme);
    await tutor.getByRole("button", { name: "Set homework" }).click();
    await expect(tutor.getByText("Explain what an isotope is")).toBeVisible({ timeout: 60_000 });
    await student.goto("/student/homework");
    await student.getByRole("link", { name: /Atomic structure/ }).click();
    await student.getByLabel("Photos or a scan of your answers").setInputFiles(answers);
    await student.getByRole("button", { name: "Submit work" }).click();
    await expect(student.getByText(HANDED_IN)).toBeVisible();
    await openToReview(tutor, room.studentName);
    await expect(tutor.getByText("4/7")).toBeVisible();
  });

  await test.step("no mark reaches the parent", async () => {
    // Not only what the page shows: a parent can read an answer the page hides.
    // Nothing the page asks for has changed since before there was any work.
    expect(await openAsParent(parent)).toEqual(beforeAnyWork);
    await expect(parent.getByText("No marked work yet")).toBeVisible();
  });

  await test.step("the tutor changes one mark and returns the work", async () => {
    await tutor.getByRole("button", { name: "Question 2: 2 of 3" }).click();
    await expect(tutor.getByText("5/7")).toBeVisible();
    await tutor.getByRole("button", { name: /^Return/ }).click();
    await expect(tutor.getByRole("button", { name: /^Return/ })).toHaveCount(0);
  });

  await test.step("the returned work counts for the parent, at the tutor's mark", async () => {
    // 5 out of 7, not the 4 that Avora suggested. The page itself says how much
    // is marked; a grade needs the tutor's grade boundaries.
    expect(Object.values(await openAsParent(parent))).toContainEqual(
      expect.objectContaining({
        student_name: room.studentName,
        subjects: [expect.objectContaining({ averaging_score: 71.4, marked_piece_count: 1 })],
      }),
    );
    await expect(parent.getByText("Based on 1 marked piece of work")).toBeVisible();
  });
});
