import { expect, test } from "@playwright/test";
import { expectPages, HANDED_IN, makeClassroom, openToReview, photos, signIn } from "./setup";

test("a student who leaves before handing in finds their work where they left it", async ({
  browser,
  request,
}) => {
  const room = await makeClassroom(request);
  const tutor = await signIn(browser, room.tutorEmail, /\/tutor/);
  const student = await signIn(browser, room.studentEmail, /\/student/);
  const [paper, one, two] = await photos(browser, ["question-paper", "answers-1", "answers-2"]);
  await tutor.goto(`/tutor/groups/${room.groupId}/new-homework`);
  await tutor.locator("input[type=file]").first().setInputFiles(paper);
  await tutor.getByLabel("Title").fill("Atomic structure");
  await tutor.getByRole("button", { name: "Set homework" }).click();
  await expect(tutor.getByText("Explain what an isotope is")).toBeVisible({ timeout: 60_000 });

  await student.goto("/student/homework");
  await student.getByRole("link", { name: /Atomic structure/ }).click();
  const picker = student.getByLabel("Photos or a scan of your answers");
  await picker.setInputFiles(one);
  await picker.setInputFiles(two);
  const answer = student.getByLabel("Or type your answers");
  await answer.pressSequentially("Isotopes are atoms");

  await student.goBack();
  await student.getByRole("link", { name: "Progress", exact: true }).first().click();
  await expect(answer).toBeHidden();
  await student.getByRole("link", { name: "Work", exact: true }).first().click();
  await student.getByRole("link", { name: /Atomic structure/ }).click();

  await expect(answer).toHaveValue("Isotopes are atoms");
  await expect(student.getByText("2 files added")).toBeVisible();
  await student.getByRole("button", { name: "Submit work" }).click();
  await expect(student.getByText(HANDED_IN)).toBeVisible();

  // Kept on the page is not enough: the photos and the words are what was sent.
  await openToReview(tutor, room.studentName);
  await expectPages(tutor, ["answers-1", "answers-2"]);
  await expect(tutor.getByText("Isotopes are atoms")).toBeVisible();
});
