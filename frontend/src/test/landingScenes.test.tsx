import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import LandingPage from "../marketing/LandingPage";

/* The landing page's pictures, run for real against a stand-in browser (T-097).
   jsdom has no canvas, observers or matchMedia, so without these the drawing
   code would never run in a test at all, and a loop that never stopped or a
   picture that threw would pass unseen. */

let frames: Map<number, FrameRequestCallback>;
let now: number;
let reduced: boolean;
let live: Set<object>;

function runFrames(count: number) {
  act(() => {
    for (let i = 0; i < count; i++) {
      now += 50;
      const due = [...frames.values()];
      frames.clear();
      for (const f of due) f(now);
    }
  });
}

beforeEach(() => {
  frames = new Map();
  now = 0;
  reduced = false;
  live = new Set();
  let id = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => {
    frames.set(++id, f);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (n: number) => frames.delete(n));
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return reduced;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  class Watcher {
    constructor(private readonly tell: (entries: object[]) => void) {}
    observe(el: HTMLElement) {
      live.add(this);
      // Only the opening is on screen, as when the page first loads.
      if (this instanceof Seen) this.tell([{ isIntersecting: el.dataset.scene === "hero" }]);
    }
    disconnect() {
      live.delete(this);
    }
  }
  class Seen extends Watcher {}
  vi.stubGlobal("ResizeObserver", Watcher);
  vi.stubGlobal("IntersectionObserver", Seen);
  const pen = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
    get: (target, key: string) =>
      key in target ? target[key] : () => ({ addColorStop: () => {} }),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
  Object.assign(SVGElement.prototype, {
    getTotalLength: () => 5000,
    getPointAtLength: (at: number) => ({ x: 0, y: at }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <StrictMode>
      <MemoryRouter>
        <LandingPage />
      </MemoryRouter>
    </StrictMode>,
  );
const pressed = () =>
  screen.getAllByRole("button", { pressed: true }).find((b) => b.dataset.scene === "name")
    ?.textContent;

test("the pictures move in one loop, and Pause stops it", () => {
  show();
  runFrames(5);
  expect(frames.size).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Pause the pictures" }));
  runFrames(3);
  expect(frames.size).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Play the pictures" }));
  runFrames(3);
  expect(frames.size).toBe(1);
});

test("reduced motion shows the finished picture and then rests", () => {
  reduced = true;
  show();
  runFrames(3);
  expect(frames.size).toBe(0);
});

test("leaving the page stops everything it started", () => {
  const page = show();
  runFrames(2);
  expect(live.size).toBeGreaterThan(0);
  page.unmount();
  expect(frames.size).toBe(0);
  expect(live.size).toBe(0);
});

test("the names take turns, but never while someone is reading one", () => {
  show();
  const first = pressed();
  runFrames(160);
  expect(pressed()).not.toBe(first);

  const lessons = screen.getByRole("button", { name: /^Lessons/ });
  const matches = lessons.matches.bind(lessons);
  vi.spyOn(lessons, "matches").mockImplementation(
    (selector) => selector.startsWith(":hover") || matches(selector),
  );
  fireEvent.click(lessons);
  runFrames(180);
  expect(pressed()).toMatch(/^Lessons/);
});
