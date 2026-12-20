import { expect, test } from "vitest";
import { GROUP_PALETTE, groupColour } from "../lib/groupColour";

test("the same group always gets the same colour, from the fixed palette", () => {
  expect(GROUP_PALETTE).toHaveLength(6);
  expect(GROUP_PALETTE.slice(0, 4)).toEqual(["#4f46c8", "#0e7490", "#b45309", "#7c3aed"]);
  for (let id = -3; id < 40; id++) {
    expect(GROUP_PALETTE).toContain(groupColour(id));
    expect(groupColour(id)).toBe(groupColour(id));
  }
  expect(groupColour(1)).not.toBe(groupColour(2));
});

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("every palette colour clears 3:1 against white", () => {
  for (const hex of GROUP_PALETTE) expect(1.05 / (luminance(hex) + 0.05)).toBeGreaterThanOrEqual(3);
});
