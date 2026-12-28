import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AuthLayout } from "../auth/AuthLayout";
import { Arch, Simurgh } from "../components/drawings";

const show = (joining = false) =>
  render(
    <MemoryRouter>
      <AuthLayout documentTitle="Sign in" title="Welcome back" joining={joining}>
        <input aria-label="Email" />
      </AuthLayout>
    </MemoryRouter>,
  );

test("the panel is one line about the whole practice, and nothing about marking or AI", () => {
  show();
  const panel = screen.getByRole("complementary");
  expect(panel).toHaveTextContent(/^Everything your practice needs, in one place$/);
  expect(panel.textContent).not.toMatch(/\bmark|\bAI\b/i);
});

test("a student or parent on an invitation sees only the picture, and nothing is announced", () => {
  const { container } = show(true);
  expect(container.querySelector("canvas")).toBeInTheDocument();
  expect(screen.queryByText(/your practice/)).not.toBeInTheDocument();
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("the doorway and the bird are hidden from a screen reader", () => {
  show();
  const panel = screen.getByRole("complementary");
  const pictures = panel.querySelectorAll("svg, canvas");
  expect(pictures).toHaveLength(2);
  for (const picture of pictures) expect(picture.closest("[aria-hidden=true]")).not.toBeNull();
});

test("the arch keeps whatever stands in the doorway readable", () => {
  render(<Arch>Come in</Arch>);
  expect(screen.getByText("Come in").closest("[aria-hidden]")).toBeNull();
});

/* jsdom has no canvas and lays nothing out, so the bird is drawn for real only
   against these stand-ins. */
describe("the Simurgh", () => {
  let resize: () => void;
  let width: number;
  let watching: number;
  let strokes: number;
  let inks: Set<unknown>;

  beforeEach(() => {
    width = 300;
    watching = 0;
    strokes = 0;
    inks = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(tell: () => void) {
          resize = tell;
        }
        observe() {
          watching += 1;
        }
        disconnect() {
          watching -= 1;
        }
      },
    );
    vi.stubGlobal("requestAnimationFrame", () => {
      throw new Error("the bird must not start a loop");
    });
    const pen = new Proxy({ globalAlpha: 1 } as Record<string, unknown>, {
      get: (target, key: string) => {
        if (key === "stroke") return () => (strokes += 1);
        return key in target ? target[key] : () => {};
      },
      set: (target, key: string, value) => {
        if (key === "strokeStyle" || key === "fillStyle") inks.add(value);
        target[key] = value;
        return true;
      },
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(pen as never);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("is drawn once, still, in ink on paper only", () => {
    const { unmount } = render(<Simurgh />);
    act(() => resize());
    expect(strokes).toBeGreaterThan(100);
    expect([...inks].sort()).toEqual(["#18181b", "#fff"]);
    unmount();
    expect(watching).toBe(0);
  });

  test("costs a phone nothing, where the panel is not shown", () => {
    width = 0;
    render(<Simurgh />);
    act(() => resize());
    expect(strokes).toBe(0);
  });
});
