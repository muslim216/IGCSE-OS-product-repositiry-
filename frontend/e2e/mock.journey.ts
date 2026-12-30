import { expect, test } from "@playwright/test";
import { answerTo, expectPages, makeClassroom, openToReview, photos, signIn } from "./setup";

test("a mock is set, sat, checked by the tutor and returned with its marks", async ({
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
  ]);

  await test.step("the tutor sets a mock", async () => {
    await tutor.goto("/tutor/mocks");
    await tutor.getByLabel("Subject").selectOption({ label: "Chemistry (Cambridge)" });
    await tutor.getByLabel("Title").fill("Winter mock");
    await tutor.getByLabel("Time allowed, in minutes").fill("60");
    await tutor.getByLabel("Question paper").setInputFiles(paper);
    await tutor.getByLabel("Mark scheme").setInputFiles(scheme);
    await tutor.getByRole("button", { name: "Add mock" }).click();
    const row = tutor.getByRole("listitem").filter({ hasText: "Winter mock" });
    await expect(row).toContainText("2 questions · 7 marks", { timeout: 60_000 });
    await row.getByRole("link", { name: "Winter mock" }).click();
  });

  await test.step("the student sees it only once it is opened to the class", async () => {
    await student.goto("/student/mocks");
    await expect(student.getByText("Your tutor hasn't set you a mock yet.")).toBeVisible();
    await tutor.getByLabel("Class").selectOption({ label: "Year 10 Chemistry" });
    await tutor.getByRole("button", { name: "Open to class" }).click();
    await tutor.getByRole("dialog").getByRole("button", { name: "Open to class" }).click();
    await expect(tutor.getByText("Open to Year 10 Chemistry")).toBeVisible();
    await student.reload();
    await student.getByRole("link", { name: /Winter mock/ }).click();
  });

  await test.step("the student sits it against the clock and hands in", async () => {
    await expect(student.getByText("Time left")).toBeVisible();
    await expect(student.getByText(/^(1:00:00|59:\d\d)$/)).toBeVisible();
    await student.getByLabel("Photos or a scan of your answers").setInputFiles(pages);
    await student.getByRole("button", { name: "Hand in" }).click();
    await expect(student.getByRole("heading", { name: "Handed in" })).toBeVisible();
  });

  await test.step("the work and the suggested marks reach the tutor", async () => {
    // A mock's own page says "Review" from the moment it is handed in, so wait for
    // the marks here: opening it alone would not show they are being held back.
    await expect(async () => {
      await tutor.reload();
      await expect(tutor.getByText("Waiting for your review")).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
    await openToReview(tutor, room.studentName);
    await expectPages(tutor, ["answers-1", "answers-2"]);
    await expect(tutor.getByText("4/7")).toBeVisible();
  });

  await test.step("the student is sent no marks before they are returned", async () => {
    const sent = await answerTo(student, /\/my-submission$/, () => student.reload());
    expect(sent).toMatchObject({ raw_marks: null, max_marks: null });
    await expect(student.getByText("Your result will show here once it's marked.")).toBeVisible();
  });

  await test.step("the tutor changes one mark and returns the mock", async () => {
    await tutor.getByRole("button", { name: "Question 2: 2 of 3" }).click();
    await expect(tutor.getByText("5/7")).toBeVisible();
    await tutor.getByRole("button", { name: /^Return/ }).click();
    await expect(tutor.getByRole("button", { name: /^Return/ })).toHaveCount(0);
  });

  await test.step("the student sees the tutor's marks", async () => {
    await student.goto("/student/mocks");
    await student.getByRole("link", { name: /Winter mock/ }).click();
    await expect(student.getByText("You scored")).toContainText("You scored 5 out of 7 marks");
  });
});
