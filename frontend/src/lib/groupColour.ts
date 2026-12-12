/** A group's swatch in the sidebar: a fixed palette indexed by the group's id, so
    a group keeps its colour on every visit and on every device without storing
    anything. Each colour is at least 3:1 against white (a test holds that), as
    the swatch is a graphic and the group's name always sits beside it. */
export const GROUP_PALETTE = [
  "#4f46c8",
  "#0e7490",
  "#b45309",
  "#7c3aed",
  "#15803d",
  "#be185d",
] as const;

export function groupColour(id: number): string {
  const n = GROUP_PALETTE.length;
  return GROUP_PALETTE[((id % n) + n) % n];
}
