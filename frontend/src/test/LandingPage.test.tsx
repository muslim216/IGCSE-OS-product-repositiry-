import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";

/* The public landing page's promises (T-097): the teaching plan leads, avora is
   never pitched as a marking app, missing work is never a number, the sample
   plan behaves as it says, and a contact question exists only once there is a
   monitored inbox to send people to. */

const site = vi.hoisted(() => ({
  SITE: {
    name: "avora",
    legalName: "avora",
    contactEmail: null as string | null,
    privacyEmail: null as string | null,
    copyrightYear: 2026,
  },
}));
vi.mock("../lib/site", () => site);

import LandingPage from "../marketing/LandingPage";

function renderPage() {
  return render(
    <MemoryRouter>
      <LandingPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  site.SITE.contactEmail = null;
});

function section(name: RegExp) {
  const found = screen.getByRole("heading", { level: 2, name }).closest("section");
  if (!found) throw new Error(`No section for ${name}`);
  return within(found);
}

test("the headline and lead pitch the whole practice, around the teaching plan", () => {
  renderPage();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Everything your practice needs, in one place",
  );
  expect(screen.getByText(/^avora drafts your teaching plan from your syllabus/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Your teaching plan/ })).toBeTruthy();
});

test("every start button goes to sign up, and the menu is on the page", () => {
  renderPage();
  const signups = screen.getAllByRole("link", { name: "Start as a tutor" });
  expect(signups).toHaveLength(2);
  for (const a of signups) expect(a.getAttribute("href")).toBe("/signup");
  const menu = within(screen.getByRole("navigation", { name: "Site" }));
  expect(menu.getByRole("link", { name: "How it works" }).getAttribute("href")).toBe("/#plan");
  expect(menu.getByRole("link", { name: "Pricing" }).getAttribute("href")).toBe("/#pricing");
  expect(menu.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/login");
});

test("menu links and the page's old addresses all land on something", () => {
  const { container } = renderPage();
  for (const id of ["plan", "pricing", "how-it-works", "faq"]) {
    expect(container.querySelector(`#${id}`)).not.toBeNull();
  }
});

test("a menu link goes to its section every time, and so does a shared address", () => {
  const went: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    went.push(this.id);
  };
  try {
    render(
      <MemoryRouter initialEntries={["/#pricing"]}>
        <LandingPage />
      </MemoryRouter>,
    );
    expect(went).toEqual(["pricing"]);
    const menu = within(screen.getByRole("navigation", { name: "Site" }));
    fireEvent.click(menu.getByRole("link", { name: "How it works" }));
    fireEvent.click(menu.getByRole("link", { name: "Pricing" }));
    fireEvent.click(menu.getByRole("link", { name: "Pricing" }));
    expect(went).toEqual(["pricing", "plan", "pricing", "pricing"]);
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

test("the page never glides, which would cut the app's own jumps short", () => {
  // Gliding left /#pricing at the top on a fresh load, and /privacy part way down.
  const css = readFileSync(resolve(__dirname, "../marketing/landing.css"), "utf8");
  expect(css).not.toMatch(/scroll-behavior/);
});

test("picking a name in the opening picture shows it as the one picked", () => {
  renderPage();
  const plan = screen.getByRole("button", { name: /^Your teaching plan/ });
  const lessons = screen.getByRole("button", { name: /^Lessons/ });
  expect(plan.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(lessons);
  expect(lessons.getAttribute("aria-pressed")).toBe("true");
  expect(plan.getAttribute("aria-pressed")).toBe("false");
});

test("cancelling the sample lesson moves the later ones along, and putting it back restores them", () => {
  renderPage();
  const plan = section(/It starts with your teaching plan/);
  const lessons = () => plan.getAllByRole("listitem").map((li) => li.textContent);
  const before = [
    "Mon 11 Jan Acids and bases",
    "Thu 14 Jan Acids and bases",
    "Mon 18 Jan Rates of reaction",
    "Thu 21 Jan Rates of reaction",
    "Mon 25 Jan Energetics",
    "Wed 12 May The exam",
  ];
  expect(lessons()).toEqual(before);

  fireEvent.click(plan.getByRole("button", { name: "Cancel Thursday 14 January" }));
  expect(lessons()).toEqual([
    "Mon 11 Jan Acids and bases",
    "Thu 14 Jan Cancelled",
    "Mon 18 Jan Acids and bases",
    "Thu 21 Jan Rates of reaction",
    "Mon 25 Jan Rates of reaction",
    "Wed 12 May The exam",
  ]);
  expect(plan.getByRole("status").textContent).toMatch(/Energetics is now on Thu 28 Jan/);

  fireEvent.click(plan.getByRole("button", { name: "Put the lesson back" }));
  expect(lessons()).toEqual(before);
});

test("the six parts of the job are named equally", () => {
  renderPage();
  const parts = section(/Six parts of the job/).getAllByRole("heading", { level: 3 });
  expect(parts.map((h) => h.textContent)).toEqual([
    "Classes",
    "Lessons",
    "Homework",
    "Past papers and mocks",
    "Exam readiness",
    "Parents",
  ]);
});

test("a student with no work is shown as no work yet, never as a number", () => {
  renderPage();
  const ready = section(/Know who's ready/);
  expect(ready.getByRole("status").textContent).toMatch(
    /^4 students need help with Acids and bases/,
  );

  fireEvent.click(ready.getByRole("button", { name: "Energetics" }));
  const students = ready.getAllByRole("listitem").map((li) => li.textContent);
  expect(students).toContain("Amira No work yet");
  expect(students.filter((s) => s?.endsWith("No work yet"))).toHaveLength(5);
  expect(students.join(" ")).not.toMatch(/\d/);
  expect(ready.getByRole("status").textContent).toMatch(/^5 students have not started Energetics/);
});

test("the tutor, the student and the parent each have their own view", () => {
  renderPage();
  const views = section(/Everyone sees what they need/).getAllByRole("heading", { level: 3 });
  expect(views.map((h) => h.textContent)).toEqual(["You", "Your student", "Their parent"]);
});

test("the beta is $20, the prices after it are in riyals, and the worked examples add up", () => {
  const { container } = renderPage();
  // A price never breaks across two lines, so its space is a fixed one.
  const words = container.querySelector("#pricing")?.textContent ?? "";
  expect(words).not.toMatch(/\d QAR/);
  const pricing = words.replaceAll("\u00a0", " ");
  expect(pricing).toContain("200 QAR a month plus 50 QAR for each student");
  expect(pricing).toContain("150 QAR a month plus 30 QAR for each student");
  expect(pricing).toContain(`with 15 students that is ${200 + 50 * 15} QAR a month`);
  expect(pricing).toContain(`or ${150 + 30 * 15} QAR for one of the first 10`);
  // The beta is the one price in dollars (owner, 22 December 2026), and it is not free.
  expect(pricing.match(/\$\d+/g)).toEqual(["$20", "$20"]);
  expect(screen.getByRole("main").textContent).not.toMatch(/\bfree\b|40%/i);
});

test("marking is never mentioned", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).not.toMatch(/\bmark(s|ed|ing|er)?\b/i);
});

test("one button pauses the moving pictures and plays them again", () => {
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Pause the pictures" }));
  fireEvent.click(screen.getByRole("button", { name: "Play the pictures" }));
  expect(screen.getByRole("button", { name: "Pause the pictures" })).toBeTruthy();
});

test("parent updates are never described as something the tutor sends", () => {
  renderPage();
  // The weekly update goes out by itself (services/weekly_send.py).
  expect(screen.getByRole("main").textContent).not.toMatch(/for you to send|send each parent/i);
});

test("the last words stand in the doorway", () => {
  renderPage();
  const end = section(/Start with one class/);
  expect(end.getByRole("link", { name: "Start as a tutor" })).toBeTruthy();
  expect(end.getByText("The beta is $20. No card needed to sign up.")).toBeTruthy();
});

test("the footer says the examples are samples and links only to pages that exist", () => {
  renderPage();
  const footer = within(screen.getByRole("contentinfo"));
  expect(
    footer.getByText("The names, classes, dates and results shown here are samples."),
  ).toBeTruthy();
  expect(footer.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/privacy"]);
});

test("the page does not claim WhatsApp", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).not.toMatch(/whatsapp/i);
});

test("the page copy has no em-dashes", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).not.toContain("—");
});

test("the contact FAQ entry appears only when a contact email is set", () => {
  const first = renderPage();
  expect(screen.queryByText("Can I talk to a person?")).toBeNull();
  // With no inbox, the page must not ask the reader to get in touch.
  expect(screen.getByRole("main").textContent).not.toMatch(/tell me|tell us|email /i);
  first.unmount();

  site.SITE.contactEmail = "hello@example.com";
  renderPage();
  expect(screen.getByText("Can I talk to a person?")).toBeTruthy();
  expect(screen.getByRole("main").textContent).toMatch(/email hello@example\.com/i);
});

test("the page does not call the pilot closed while sign-up is open", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).not.toMatch(
    /closed pilot|small (number|group) of tutors/i,
  );
});

test("the page does not claim mocks feed topic readiness", () => {
  renderPage();
  const text = screen.getByRole("main").textContent ?? "";
  expect(text).not.toMatch(/every piece of work/i);
  expect(text).not.toMatch(/mocks[^.]*(feed|roll)/i);
});
