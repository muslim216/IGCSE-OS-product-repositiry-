import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PlanSlot } from "../api/teachingPlan";
import { groupByChapter } from "../tutor/plan/byChapter";

/* T-099: the Homework, Tests and Materials tabs list their items under the
   chapter they belong to, as on the once-built board. */

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const slot = (id: number, date: string, chapter: number, over: Partial<PlanSlot> = {}) =>
  ({
    id,
    chapter_id: chapter,
    chapter_code: String(chapter),
    chapter_title: `Chapter ${chapter}`,
    scheduled_date: date,
    sequence: id,
    provenance: "generated",
    cancelled: false,
    ...over,
  }) as PlanSlot;

const SLOTS = [
  slot(1, "2027-01-04", 2, { provenance: "confirmed" }),
  slot(2, "2027-01-06", 2, { provenance: "confirmed" }),
  slot(3, "2027-01-11", 3, { provenance: "confirmed" }),
  slot(4, "2027-01-13", 3),
  slot(5, "2027-01-18", 3),
  slot(6, "2027-01-25", 4),
];
type Item = { id: number; day: string | null };
const day = (i: Item) => i.day;

test("items go under the chapter of their lesson, newest chapter first, newest item first", () => {
  const items: Item[] = [
    { id: 1, day: "2027-01-05" },
    { id: 2, day: "2027-01-12" },
    { id: 3, day: "2027-01-14" },
  ];
  const groups = groupByChapter(items, day, SLOTS, "2027-01-13");
  expect(groups.map((g) => g.name)).toEqual(["3 Chapter 3", "2 Chapter 2"]);
  expect(groups[0].items.map((i) => i.id)).toEqual([3, 2]);
  expect(groups[1].items.map((i) => i.id)).toEqual([1]);
});

test("each chapter says where it stands, never a made-up count", () => {
  const items: Item[] = [
    { id: 1, day: "2027-01-05" },
    { id: 2, day: "2027-01-12" },
    { id: 3, day: "2027-01-26" },
  ];
  const [next, now, done] = groupByChapter(items, day, SLOTS, "2027-01-13");
  expect(next.sub).toBe("Starts 25 Jan");
  expect(now.sub).toBe("Teaching now · lesson 2 of 3");
  expect(done.sub).toBe("Done 6 Jan");
});

test("strict: an item dated on a lesson's day belongs to the lesson before (homework due that day)", () => {
  const items: Item[] = [{ id: 1, day: "2027-01-11" }];
  expect(groupByChapter(items, day, SLOTS, "2027-01-13", { strict: true })[0].name).toBe(
    "2 Chapter 2",
  );
  expect(groupByChapter(items, day, SLOTS, "2027-01-13")[0].name).toBe("3 Chapter 3");
});

test("an item with no date comes first; one before the plan sits at the end", () => {
  const items: Item[] = [
    { id: 1, day: null },
    { id: 2, day: "2026-12-01" },
    { id: 3, day: "2027-01-12" },
  ];
  const groups = groupByChapter(items, day, SLOTS, "2027-01-13");
  expect(groups.map((g) => g.name)).toEqual(["No date yet", "3 Chapter 3", "Not in the plan"]);
  expect(groups[0].items.map((i) => i.id)).toEqual([1]);
  expect(groups[2].sub).toBeNull();
  expect(groups[2].items.map((i) => i.id)).toEqual([2]);
});

test("strict: homework due after a lesson still to come stays with the lesson already taught", () => {
  // Set today in chapter 3, due after chapter 4 starts on 25 Jan.
  const groups = groupByChapter([{ id: 1, day: "2027-01-27" }], day, SLOTS, "2027-01-13", {
    strict: true,
  });
  expect(groups.map((g) => g.name)).toEqual(["3 Chapter 3"]);
  // A test sat on that day (not strict) is under the chapter of its day.
  expect(groupByChapter([{ id: 1, day: "2027-01-27" }], day, SLOTS, "2027-01-13")[0].name).toBe(
    "4 Chapter 4",
  );
});

test("a chapter the plan returns to says when it returns, and sits by its newest item", () => {
  const slots = [...SLOTS.slice(0, 5), slot(7, "2027-02-01", 2)];
  const items: Item[] = [
    { id: 1, day: "2027-01-12" },
    { id: 2, day: "2027-02-02" },
  ];
  const groups = groupByChapter(items, day, slots, "2027-01-13");
  expect(groups.map((g) => g.name)).toEqual(["2 Chapter 2", "3 Chapter 3"]);
  expect(groups[0].sub).toBe("Returns 1 Feb");
});

test("cancelled lessons own nothing", () => {
  const slots = [slot(1, "2027-01-04", 2), slot(2, "2027-01-11", 3, { cancelled: true })];
  const groups = groupByChapter([{ id: 1, day: "2027-01-12" }], day, slots, "2027-01-13");
  expect(groups.map((g) => g.name)).toEqual(["2 Chapter 2"]);
});

test("with no plan every item is in one unnamed group, newest first", () => {
  const items: Item[] = [
    { id: 1, day: "2027-01-05" },
    { id: 2, day: "2027-01-12" },
  ];
  const groups = groupByChapter(items, day, [], "2027-01-13");
  expect(groups).toHaveLength(1);
  expect(groups[0].name).toBeNull();
  expect(groups[0].items.map((i) => i.id)).toEqual([2, 1]);
});

test("with no plan an item with no date still comes first", () => {
  const items: Item[] = [
    { id: 1, day: "2027-01-05" },
    { id: 2, day: null },
    { id: 3, day: "2027-01-12" },
  ];
  expect(groupByChapter(items, day, [], "2027-01-13")[0].items.map((i) => i.id)).toEqual([2, 3, 1]);
});

test("no items, no groups", () => {
  expect(groupByChapter([], day, SLOTS, "2027-01-13")).toEqual([]);
});
