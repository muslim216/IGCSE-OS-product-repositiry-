import { act, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { usePageScroll } from "../lib/scroll";

/* A page opens at the top and Back returns to the old place, as any website
   does. Nothing handled either, so a class opened from half way down Today
   opened half way down. */

let y = 0;
beforeEach(() => {
  y = 0;
  vi.stubGlobal("scrollTo", (_x: number, to: number) => {
    y = to;
  });
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Pages() {
  usePageScroll();
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/class")}>open</button>
      <button onClick={() => navigate("/class?filter=1")}>filter</button>
      <button onClick={() => navigate("/papers#paper-9")}>paper</button>
      <button onClick={() => navigate(-1)}>back</button>
      <Routes>
        <Route path="*" element={null} />
      </Routes>
    </>
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const scrollTo = (to: number) =>
  act(() => {
    y = to;
    window.dispatchEvent(new Event("scroll"));
  });

function start(entries = ["/today"], at = 0) {
  render(
    <MemoryRouter initialEntries={entries} initialIndex={at}>
      <Pages />
    </MemoryRouter>,
  );
}

test("a new page opens at the top, and Back returns to where you were", () => {
  start();
  scrollTo(640);
  click("open");
  expect(y).toBe(0);
  scrollTo(90);
  click("back");
  expect(y).toBe(640);
});

test("a filter on the same page, or a link to a place on one, is left alone", () => {
  start();
  click("open");
  scrollTo(300);
  click("filter");
  expect(y).toBe(300);
  click("paper");
  expect(y).toBe(300);
});

test("Back to a page not seen since a reload opens it at the top", () => {
  start(["/today", "/class"], 1);
  scrollTo(700);
  click("back");
  expect(y).toBe(0);
});

test("a page still too short to go back to keeps its old place for next time", () => {
  start();
  scrollTo(640);
  click("open");
  // Its data has not arrived, so the page can only be scrolled to 120.
  vi.stubGlobal("scrollTo", (_x: number, to: number) => {
    y = Math.min(to, 120);
    window.dispatchEvent(new Event("scroll"));
  });
  click("back");
  expect(y).toBe(120);
  click("open");
  vi.stubGlobal("scrollTo", (_x: number, to: number) => {
    y = to;
  });
  click("back");
  expect(y).toBe(640);
});
