import { render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { Feather, PlanLine } from "../components/drawings";

const feather = (score: number | null) =>
  render(<Feather score={score} />).container.querySelector("svg")!;

describe("the readiness feather", () => {
  test("no work yet is an empty dotted feather, never one filled to nothing", () => {
    const svg = feather(null);
    expect(svg).toHaveAttribute("data-feather", "none");
    expect(svg.querySelector("[stroke-dasharray]")).not.toBeNull();
    expect(svg.querySelector(".avora-fill")).toBeNull();
  });

  test("a measured zero is not drawn like missing work", () => {
    const svg = feather(0);
    expect(svg.querySelector("[stroke-dasharray]")).toBeNull();
    // At least one barb is drawn, or it would be a feather filled to nothing.
    expect(svg.getAttribute("data-feather")).toBe("1");
    expect(svg.querySelector(".avora-fill")?.getAttribute("d")).toMatch(/^M/);
  });

  test("it fills with the score and never past the tip", () => {
    const filled = (score: number) => Number(feather(score).getAttribute("data-feather"));
    expect(filled(80)).toBeGreaterThan(filled(40));
    expect(filled(140)).toBe(filled(100));
  });

  test("it leaves the meaning to the words beside it", () => {
    expect(feather(64)).toHaveAttribute("aria-hidden", "true");
  });
});

test("the plan line says each lesson's state in words as well as shape", () => {
  render(
    <PlanLine
      label="Lessons"
      stops={[
        { id: 1, state: "taught", content: "Bonding" },
        { id: 2, state: "cancelled", content: "Energetics" },
        { id: 3, state: "exam", content: "Paper 2" },
      ]}
    />,
  );
  const stops = within(screen.getByRole("list", { name: "Lessons" })).getAllByRole("listitem");
  expect(stops.map((s) => s.textContent)).toEqual([
    "Taught: Bonding",
    "Cancelled: Energetics",
    "Exam: Paper 2",
  ]);
});
