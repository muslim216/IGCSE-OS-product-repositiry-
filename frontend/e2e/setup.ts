import {
  expect,
  type APIRequestContext,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";

export const PASSWORD = "journey-password-1";

/** What the student's page says of work that has arrived: still waiting, or being
    marked. When it was sent is said beside it, so neither is at the start. */
export const HANDED_IN = /Submitted \d|Your work is in/;

export interface Classroom {
  groupId: number;
  tutorEmail: string;
  studentEmail: string;
  studentName: string;
}

async function post<T>(
  request: APIRequestContext,
  path: string,
  data: object,
  token?: string,
): Promise<T> {
  const response = await request.post(`/api/v1${path}`, {
    data,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  expect(response.ok(), `${path} answered ${response.status()}`).toBe(true);
  return response.json() as Promise<T>;
}

/** A tutor with one class and one student in it, made through the API. Signing
 *  up on screen is a journey of its own; the others start from here. */
export async function makeClassroom(request: APIRequestContext): Promise<Classroom> {
  const id = crypto.randomUUID().slice(0, 8);
  const tutorEmail = `tutor-${id}@example.com`;
  const studentEmail = `student-${id}@example.com`;
  const studentName = "Sara Journey";
  const tutor = await post<{ tokens: { access_token: string } }>(request, "/auth/register/tutor", {
    name: "Layla Journey",
    email: tutorEmail,
    password: PASSWORD,
    timezone: "Asia/Qatar",
  });
  const token = tutor.tokens.access_token;
  const subject = await post<{ id: number }>(
    request,
    "/subjects",
    {
      name: "Chemistry",
      exam_board: "Cambridge",
      code: "0620",
      level: "igcse",
      grade_scale: "A*-G",
    },
    token,
  );
  const group = await post<{ id: number }>(
    request,
    "/groups",
    { name: "Year 10 Chemistry", subject_id: subject.id },
    token,
  );
  const invite = await post<{ code: string }>(request, `/groups/${group.id}/invites`, {}, token);
  await post(request, "/auth/register/student", {
    invite_code: invite.code,
    name: studentName,
    email: studentEmail,
    password: PASSWORD,
  });
  return { groupId: group.id, tutorEmail, studentEmail, studentName };
}

/** Signs in on the real sign-in page, in a browser session of its own. */
export async function signIn(browser: Browser, email: string, home: RegExp): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email or username").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(home);
  return page;
}

/** Opens an invite link as somebody new and makes their account on that page. */
export async function join(
  browser: Browser,
  link: string,
  name: string,
  button: string,
): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(`joined-${crypto.randomUUID().slice(0, 8)}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: button }).click();
  return page;
}

/** A different real picture for each page, as a phone's camera would give. */
export async function photos(browser: Browser, names: string[]) {
  const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
  const files = [];
  for (const name of names) {
    await page.setContent(`<h1>${name}</h1><p>Answers written on ${name}.</p>`);
    files.push({
      name: `${name}.jpg`,
      mimeType: "image/jpeg",
      buffer: await page.screenshot({ type: "jpeg" }),
    });
  }
  await page.close();
  return files;
}

/** What the server sent for one request the page makes while `act` runs. */
export async function answerTo(
  page: Page,
  path: RegExp,
  act: () => Promise<unknown>,
): Promise<unknown> {
  const [response] = await Promise.all([
    page.waitForResponse((r) => path.test(new URL(r.url()).pathname) && r.ok()),
    act(),
  ]);
  return response.json();
}

/** Opens the student's work from the homework page the tutor is on. It says
 *  "Review" only once it is marked and waiting for the tutor. If marks went out
 *  on their own it would say "View", and this fails. */
export async function openToReview(tutor: Page, studentName: string): Promise<void> {
  const review = tutor.getByRole("link", { name: `Review ${studentName}'s work` });
  await expect(async () => {
    await tutor.reload();
    await expect(review).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 60_000 });
  await review.click();
}

/** The tutor sees exactly these pages, in this order, and every one opens. */
export async function expectPages(tutor: Page, names: string[]): Promise<void> {
  const pictures = new Set<string>();
  for (const [i, name] of names.entries()) {
    const page = tutor.getByRole("figure").nth(i);
    await expect(page).toContainText(name);
    const picture = page.getByRole("img", {
      name: `Page ${i + 1} of ${names.length} of the student's work`,
    });
    await expect(picture).toHaveJSProperty("complete", true);
    await expect(picture).not.toHaveJSProperty("naturalWidth", 0);
    pictures.add(await pictureBytes(picture));
  }
  // Different pages, not one page shown again under another name.
  expect(pictures.size).toBe(names.length);
  await expect(tutor.getByRole("figure")).toHaveCount(names.length);
}

/** The picture a person is looking at, so two pages can be told apart. */
function pictureBytes(picture: Locator): Promise<string> {
  return picture.evaluate(async (img: HTMLImageElement) => {
    const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
    return bytes.join();
  });
}
