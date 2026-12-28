import { expect, test } from "@playwright/test";
import { answerTo, makeClassroom, photos, pictureBytes, signIn } from "./setup";

/** What the student's page says of work that has arrived: still waiting, or being
    marked. When it was sent is said beside it, so neither is at the start. */
const HANDED_IN = /Submitted \d|Your work is in/;

test("homework goes out, comes back in, and is returned with the tutor's marks", async ({
  browser,
  request,
}) => {
  const room = await makeClassroom(request);
  const tutor = await signIn(browser, room.tutorEmail, /\/tutor/);
  const student = await signIn(browser, room.studentEmail, /\/student/);
  const [paper, scheme, ...pages] = await photos(browser, [
    "question-paper",
    "mark-scheme",
    "answers-1",
    "answers-2",
    "answers-3",
  ]);

  await test.step("the tutor sets homework", async () => {
    await tutor.goto(`/tutor/groups/${room.groupId}/new-homework`);
    await tutor.locator("input[type=file]").first().setInputFiles(paper);
    await tutor.getByLabel("Title").fill("Atomic structure");
    await tutor.getByRole("button", { name: "Optional details" }).click();
    await tutor.getByLabel("Mark scheme").setInputFiles(scheme);
    await tutor.getByRole("button", { name: "Set homework" }).click();
    await expect(tutor).toHaveURL(/\/tutor\/assignments\/\d+/);
    // Both questions read off the paper, and out to the class.
    await expect(tutor.getByText("Explain what an isotope is")).toBeVisible({ timeout: 60_000 });
    await expect(tutor.getByRole("heading", { name: "Submissions" })).toBeVisible();
  });

  await test.step("the student sees it and hands in three pages", async () => {
    await student.goto("/student/homework");
    const row = student.getByRole("link", { name: /Atomic structure/ });
    await expect(row).toContainText("2 questions · 7 marks");
    await row.click();
    await student.getByLabel("Photos or a scan of your answers").setInputFiles(pages);
    await expect(student.getByText("3 files added")).toBeVisible();
    await student.getByRole("button", { name: "Submit work" }).click();
    await expect(student.getByText(HANDED_IN)).toBeVisible();
  });

  await test.step("all three pages and the suggested marks reach the tutor", async () => {
    // "Review" only once it is marked and waiting for the tutor. If marks went
    // out on their own it would say "View", and this fails.
    const review = tutor.getByRole("link", { name: `Review ${room.studentName}'s work` });
    await expect(async () => {
      await tutor.reload();
      await expect(review).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 60_000 });
    await review.click();
    const pictures = new Set<string>();
    for (const n of [1, 2, 3]) {
      const page = tutor.getByRole("figure").nth(n - 1);
      await expect(page).toContainText(`answers-${n}`);
      const picture = page.getByRole("img", { name: `Page ${n} of 3 of the student's work` });
      await expect(picture).toHaveJSProperty("complete", true);
      await expect(picture).not.toHaveJSProperty("naturalWidth", 0);
      pictures.add(await pictureBytes(picture));
    }
    // Three different pages, not one page shown three times.
    expect(pictures.size).toBe(3);
    await expect(tutor.getByRole("figure")).toHaveCount(3);
    // What the AI was sent: the paper, the mark scheme and the three pages.
    await expect(tutor.getByText("Read from 5 different pictures")).toHaveCount(2);
    await expect(tutor.getByRole("button", { name: "Question 1: 3 of 4" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  await test.step("the student is shown no marks before they are returned", async () => {
    // The page hides marks until the work is returned, so what matters is that
    // the server has not sent them: a student can read an answer it hides.
    const sent = await answerTo(student, /\/my-submission$/, () => student.reload());
    expect(sent).toMatchObject({ marks: [], total: null });
    await expect(student.getByText(HANDED_IN)).toBeVisible();
    await expect(student.getByText("You scored")).toHaveCount(0);
    await expect(student.getByText("Right method, wrong total.")).toHaveCount(0);
    const listed = await answerTo(student, /\/me\/assignments$/, () =>
      student.goto("/student/homework"),
    );
    expect(listed).toMatchObject([{ my_total: null }]);
    const row = student.getByRole("link", { name: /Atomic structure/ });
    await expect(row).toContainText(/Submitted|Being marked/);
    await expect(row).not.toContainText("/7");
  });

  await test.step("the tutor changes one mark and returns the work", async () => {
    await tutor.getByRole("button", { name: "Question 2: 2 of 3" }).click();
    await expect(tutor.getByText("5/7")).toBeVisible();
    await tutor.getByRole("button", { name: /^Return/ }).click();
    await expect(tutor.getByRole("button", { name: /^Return/ })).toHaveCount(0);
  });

  await test.step("the student sees the tutor's marks", async () => {
    await student.goto("/student/homework");
    const row = student.getByRole("link", { name: /Atomic structure/ });
    await expect(row).toContainText("5/7 marks");
    await row.click();
    await expect(student.getByText("You scored")).toContainText("You scored 5 out of 7 marks");
    await expect(student.getByText("3 / 4 marks")).toBeVisible();
    await expect(student.getByText("2 / 3 marks")).toBeVisible();
    await expect(student.getByText("Right method, wrong total.")).toBeVisible();
  });
});
