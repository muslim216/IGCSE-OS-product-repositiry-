import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test } from "vitest";
import WeekGrid from "../tutor/today/WeekGrid";
import type { ClassStripRow, WeekLesson } from "../api/today";

/* T-115: Today's week, with more than one class in it. */

const classRow = (group_id: number, name: string) => ({ group_id, name }) as ClassStripRow;
const lesson = (group_id: number, chapter_title: string): WeekLesson => ({
  group_id,
  chapter_title,
  lesson_date: "2026-10-06",
  start_time: "16:00:00",
  slot_id: group_id,
  lesson_id: null,
  recorded: false,
});

function renderWeek() {
  render(
    <MemoryRouter>
      <WeekGrid
        weekStart="2026-10-05"
        today="2026-10-07"
        classes={[classRow(5, "Physics A"), classRow(6, "Chemistry B")]}
        lessons={[lesson(5, "Waves"), lesson(6, "Bonding")]}
      />
    </MemoryRouter>,
  );
}

test("each lesson is in its own class's row only", () => {
  renderWeek();
  const row = (name: string) =>
    within(screen.getByRole("rowheader", { name }).closest("tr") as HTMLElement);
  expect(row("Physics A").getByText("Waves")).toBeInTheDocument();
  expect(row("Physics A").queryByText("Bonding")).toBeNull();
  expect(row("Chemistry B").getByText("Bonding")).toBeInTheDocument();
  expect(row("Chemistry B").queryByText("Waves")).toBeNull();
});

test("on a phone, two classes on one day are both listed, each under its name", () => {
  renderWeek();
  const list = within(screen.getByRole("list"));
  expect(list.getAllByRole("listitem")).toHaveLength(1);
  expect(list.getByText("Physics A").parentElement).toHaveTextContent("Waves");
  expect(list.getByText("Physics A").parentElement).not.toHaveTextContent("Bonding");
  expect(list.getByText("Chemistry B").parentElement).toHaveTextContent("Bonding");
});

test("each How did it go? says which lesson it means", () => {
  renderWeek();
  const list = within(screen.getByRole("list"));
  expect(
    list.getByRole("link", { name: "How did it go? Physics A, Tue 6 Oct" }),
  ).toBeInTheDocument();
  expect(
    list.getByRole("link", { name: "How did it go? Chemistry B, Tue 6 Oct" }),
  ).toBeInTheDocument();
});

test("a week with no lessons says so", () => {
  render(
    <MemoryRouter>
      <WeekGrid weekStart="2026-10-05" today="2026-10-07" classes={[]} lessons={[]} />
    </MemoryRouter>,
  );
  expect(screen.getByText("No lessons this week.")).toBeInTheDocument();
});
