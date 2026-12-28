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

/** The picture a person is looking at, so two pages can be told apart. */
export function pictureBytes(picture: Locator): Promise<string> {
  return picture.evaluate(async (img: HTMLImageElement) => {
    const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
    return bytes.join();
  });
}
