import { expect, test } from "@playwright/test";
import { join, PASSWORD, photos } from "./setup";

test("a new tutor makes a class, and a student joins it with the invite", async ({
  browser,
  page: tutor,
}) => {
  const [paper] = await photos(browser, ["question-paper"]);

  await test.step("the tutor signs up", async () => {
    await tutor.goto("/signup");
    await tutor.getByLabel("Full name").fill("Layla Journey");
    await tutor.getByLabel("Email").fill(`tutor-${crypto.randomUUID().slice(0, 8)}@example.com`);
    await tutor.getByLabel("Password").fill(PASSWORD);
    await tutor.getByRole("button", { name: "Create account" }).click();
    // Nobody sends them here: a tutor with no class starts on the three steps.
    await expect(tutor).toHaveURL(/\/tutor\/start$/);
  });

  await test.step("step 1: the class", async () => {
    await tutor.getByLabel("Class name").fill("Year 10 Chemistry");
    await tutor.getByLabel("Subject").selectOption({ label: "Chemistry (0620)" });
    await tutor.getByRole("button", { name: "Sunday" }).click();
    await tutor.getByRole("button", { name: "Continue" }).click();
    await expect(tutor.getByRole("heading", { name: "Add your students" })).toBeVisible();
    await expect(tutor.getByText("Nobody yet.")).toBeVisible();
  });

  const student = await test.step("step 2: a student joins with the link", async () => {
    const link = await tutor.getByText(/\/join\/\S+$/).innerText();
    const joining = await join(browser, link, "Sara Journey", "Create account & join");
    await expect(joining.getByRole("heading", { name: "Welcome, Sara." })).toBeVisible();
    await joining.getByRole("link", { name: "Open avora" }).click();
    await expect(joining).toHaveURL(/\/student$/);
    // The tutor's page is not reloaded: students appear on it as they join.
    await expect(tutor.getByRole("heading", { name: "Joined so far (1)" })).toBeVisible();
    await expect(tutor.getByRole("listitem").filter({ hasText: "Sara Journey" })).toBeVisible();
    return joining;
  });

  await test.step("step 3: the first homework", async () => {
    await tutor.getByRole("button", { name: "Continue" }).click();
    await tutor.locator("input[type=file]").first().setInputFiles(paper);
    await tutor.getByLabel("Title").fill("Atomic structure");
    await tutor.getByRole("button", { name: "Set homework" }).click();
    await expect(tutor.getByRole("heading", { name: "Year 10 Chemistry is ready" })).toBeVisible();
  });

  await test.step("the student is in that class: its homework is theirs", async () => {
    const row = student.getByRole("link", { name: /Atomic structure/ });
    await expect(async () => {
      await student.goto("/student/homework");
      await expect(row).toContainText("2 questions · 7 marks", { timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
  });

  await test.step("the tutor finds the student in the class", async () => {
    await tutor.getByRole("link", { name: "Go to Today" }).click();
    await expect(tutor).toHaveURL(/\/tutor$/);
    await tutor.goto("/tutor/classes");
    const main = tutor.getByRole("main");
    await main.getByRole("link", { name: /Year 10 Chemistry/ }).click();
    const sections = main.getByRole("navigation", { name: "Class sections" });
    await sections.getByRole("link", { name: "Students" }).click();
    await expect(tutor.getByText("1 student in this class")).toBeVisible();
    await expect(main.getByRole("link", { name: "Sara Journey" })).toBeVisible();
  });
});
