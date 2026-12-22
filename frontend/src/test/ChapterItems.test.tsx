import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import { ChapterItems, type ChapterItem } from "../tutor/tabs/ChapterItems";
import type { ChapterGroup } from "../tutor/plan/byChapter";

/* T-099: the chapter filter on Homework, Tests and Materials. */

type Item = { id: number; title: string };
const group = (n: number, items: Item[]): ChapterGroup<Item> => ({
  key: `c${n}`,
  name: `${n} Chapter ${n}`,
  sub: null,
  items,
});
const toItem = (i: Item): ChapterItem => ({
  key: i.id,
  kind: "material",
  title: i.title,
  meta: "",
});

function view(groups: ChapterGroup<Item>[]) {
  return (
    <MemoryRouter>
      <ChapterItems
        label="Materials"
        groups={groups}
        toItem={toItem}
        action={<button>Add</button>}
      />
    </MemoryRouter>
  );
}

test("a chosen chapter that disappears falls back to every chapter, never an empty list", () => {
  const two = group(2, [{ id: 1, title: "Old notes" }]);
  const three = group(3, [{ id: 2, title: "New notes" }]);
  const { rerender } = render(view([three, two]));
  fireEvent.change(screen.getByLabelText("Chapter"), { target: { value: "c3" } });
  expect(screen.queryByText("Old notes")).not.toBeInTheDocument();
  expect(screen.getByText("New notes")).toBeInTheDocument();

  // Its last item is removed: chapter 3 is gone from the list.
  rerender(view([two]));
  expect(screen.getByText("Old notes")).toBeInTheDocument();
});

test("with chapters still to choose from, a vanished choice shows every chapter again", () => {
  const two = group(2, [{ id: 1, title: "Old notes" }]);
  const three = group(3, [{ id: 2, title: "New notes" }]);
  const four = group(4, [{ id: 3, title: "Newest notes" }]);
  const { rerender } = render(view([four, three, two]));
  fireEvent.change(screen.getByLabelText("Chapter"), { target: { value: "c3" } });
  rerender(view([four, two]));
  expect(screen.getByLabelText("Chapter")).toHaveValue("all");
  expect(screen.getByText("Old notes")).toBeInTheDocument();
  expect(screen.getByText("Newest notes")).toBeInTheDocument();
});
