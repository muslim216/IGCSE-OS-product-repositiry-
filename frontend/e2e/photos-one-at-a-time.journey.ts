import { expect, test } from "@playwright/test";
import { HANDED_IN, makeClassroom, photos, signIn } from "./setup";

// How a phone's camera hands photos over: one at a time.
test("three photos added one at a time all reach the tutor", async ({ browser, request }) => {
  const room = await makeClassroom(request);
  const tutor = await signIn(browser, room.tutorEmail, /\/tutor/);
  const student = await signIn(browser, room.studentEmail, /\/student/);
  const [paper, ...pages] = await photos(browser, [
    "question-paper",
    "answers-1",
    "wrong-page",
    "answers-2",
    "answers-3",
  ]);

  await tutor.goto(`/tutor/groups/${room.groupId}/new-homework`);
  await tutor.locator("input[type=file]").first().setInputFiles(paper);
  await tutor.getByLabel("Title").fill("Atomic structure");
  await tutor.getByRole("button", { name: "Set homework" }).click();
  await expect(tutor.getByText("Explain what an isotope is")).toBeVisible({ timeout: 60_000 });

  await student.goto("/student/homework");
  await student.getByRole("link", { name: /Atomic structure/ }).click();
  for (const page of pages) {
    await student.getByLabel("Photos or a scan of your answers").setInputFiles(page);
  }
  await student.getByRole("button", { name: "Remove file 2, wrong-page.jpg" }).click();
  await expect(student.getByText("3 files added")).toBeVisible();
  await student.getByRole("button", { name: "Submit work" }).click();
  await expect(student.getByText(HANDED_IN)).toBeVisible();

  const review = tutor.getByRole("link", { name: `Review ${room.studentName}'s work` });
  await expect(async () => {
    await tutor.reload();
    await expect(review).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await review.click();
  // The page added by mistake was taken out; the rest are all there, in order.
  await expect(tutor.getByRole("figure")).toHaveCount(3);
  for (const n of [1, 2, 3]) {
    await expect(tutor.getByRole("figure").nth(n - 1)).toContainText(`answers-${n}`);
  }
});
