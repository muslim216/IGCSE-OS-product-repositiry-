import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";

/* The public landing page's copy rules: the exact headline, the entry
   points, no em-dashes, and a contact FAQ entry that only
   exists once there is a monitored inbox to send people to. */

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

test("the headline is the human one", () => {
  renderPage();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "Know who's ready. Before the exam does.",
  );
});

test("the entry points: sign up, see how it works, and sign in", () => {
  renderPage();
  const signups = screen.getAllByRole("link", { name: /^Start (free )?as a tutor$/ });
  expect(signups.length).toBeGreaterThanOrEqual(2);
  for (const a of signups) expect(a.getAttribute("href")).toBe("/signup");
  expect(screen.getByRole("link", { name: "See how it works" }).getAttribute("href")).toBe(
    "#how-it-works",
  );
  expect(screen.getAllByRole("link", { name: "Sign in" })[0].getAttribute("href")).toBe("/login");
});

test("the hero presents the whole operating system", () => {
  renderPage();
  expect(screen.getByText("The operating system for IGCSE and A Level tutors")).toBeTruthy();
});

test("the everything-in-one-place section lists the parts of the product", () => {
  renderPage();
  expect(screen.getByRole("heading", { name: "Everything you run, in one place." })).toBeTruthy();
  for (const part of [
    "Classes and students",
    "Lessons and your teaching plan",
    "Homework and past papers",
    "Mocks and grade boundaries",
    "Readiness for each topic",
    "Reports and parent updates",
  ]) {
    expect(screen.getByRole("heading", { level: 3, name: part })).toBeTruthy();
  }
});

test("the hero strip runs the whole week: plan, teach, know", () => {
  renderPage();
  const tiles = screen.getAllByRole("listitem").filter((li) => li.querySelector("b"));
  expect(tiles.map((li) => li.querySelector("b")?.textContent)).toEqual(["Plan", "Teach", "Know"]);
});

test("the three steps are a first week across the whole system", () => {
  renderPage();
  expect(screen.getByText("Set up your classes and syllabus")).toBeTruthy();
});

test("the FAQ says A Level and O Level are covered", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).toMatch(/IGCSE, O Level and A Level/);
});

test("the page does not claim WhatsApp", () => {
  renderPage();
  expect(screen.getByRole("main").textContent).not.toMatch(/whatsapp/i);
});

test("the hero's example label shows an unsure mark waiting for the tutor", () => {
  renderPage();
  expect(screen.getByText(/Q3b · not sure/i)).toBeTruthy();
});

test("the moving pictures can be paused, from either button", () => {
  renderPage();
  const [hero, globe] = screen.getAllByRole("button", { name: "Pause animation" });
  expect(hero.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(hero);
  expect(globe.getAttribute("aria-pressed")).toBe("true");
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
