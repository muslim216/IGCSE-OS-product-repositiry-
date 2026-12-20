import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PlanSlot } from "../api/teachingPlan";
import {
  breaksAfter,
  lessonTimes,
  outline,
  planWeeks,
  weekRange,
  weekStart,
} from "../tutor/plan/planWeeks";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-13T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const slot = (id: number, date: string, chapter = 1, over: Partial<PlanSlot> = {}): PlanSlot =>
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

test("a week runs Monday to Sunday", () => {
  expect(weekStart("2027-01-11")).toBe("2027-01-11");
  expect(weekStart("2027-01-17")).toBe("2027-01-11");
  expect(weekRange("2027-01-11")).toBe("11 to 17 Jan");
  expect(weekRange("2026-12-28")).toBe("28 Dec 2026 to 3 Jan");
});

test("weeks are numbered over the weeks with lessons, so a holiday uses none up", () => {
  const weeks = planWeeks([slot(3, "2027-01-25"), slot(1, "2027-01-04"), slot(2, "2027-01-07")]);
  expect(weeks.map((w) => [w.start, w.number, w.slots.length])).toEqual([
    ["2027-01-04", 1, 2],
    ["2027-01-25", 2, 1],
  ]);
});

test("a lesson's times come from its start and the plan's length; unknown stays unknown", () => {
  expect(lessonTimes("17:00:00", 90)).toBe("17:00 to 18:30");
  expect(lessonTimes("23:30:00", 60)).toBe("23:30 to 00:30");
  expect(lessonTimes("17:00:00", null)).toBe("17:00");
  expect(lessonTimes(null, 90)).toBeNull();
});

test("a break is shown once, after the week it follows", () => {
  const breaks = [{ id: 1, start_date: "2027-01-12", end_date: "2027-01-22", label: "Mid-year" }];
  expect(breaksAfter("2027-01-04", "2027-01-25", breaks)).toHaveLength(1);
  expect(breaksAfter("2027-01-25", undefined, breaks)).toHaveLength(0);
});

describe("the year in chapters", () => {
  const done = { provenance: "completed" };
  test("taught is read from recorded lessons, never from the date", () => {
    const weeks = planWeeks([
      slot(1, "2027-01-04", 1, done),
      slot(2, "2027-01-06", 2),
      slot(3, "2027-02-01", 3),
      slot(4, "2027-02-08", 3),
    ]);
    expect(outline(weeks, "2027-01-13").map((c) => [c.name, c.state, c.when])).toEqual([
      ["1 Chapter 1", "taught", "Week 1 · taught"],
      // Its one lesson has passed and nobody recorded it: not taught.
      ["2 Chapter 2", "now", "Week 1 · teaching now"],
      ["3 Chapter 3", "next", "From week 2 · 2 lessons"],
    ]);
  });

  test("a cancelled lesson is no part of its chapter", () => {
    const weeks = planWeeks([
      slot(1, "2027-01-04", 1, done),
      slot(2, "2027-01-11", 1, { cancelled: true }),
    ]);
    expect(outline(weeks, "2027-01-13")[0].state).toBe("taught");
  });
});
