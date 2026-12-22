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

/* T-098: the "once built" Plan board. */
import { dayName, homeworkByLesson, planStatus, weekChapters } from "../tutor/plan/planWeeks";

describe("T-098 plan board helpers", () => {
  test("dayName is the full weekday of the calendar date, in no zone", () => {
    expect(dayName("2027-01-11")).toBe("Monday");
    expect(dayName("2027-01-17")).toBe("Sunday");
  });

  test("homework sits under the last lesson before its due day", () => {
    const slots = [slot(1, "2027-01-11"), slot(2, "2027-01-13"), slot(3, "2027-01-18")];
    const hw = [
      { id: 7, due_at: "2027-01-18T17:00:00Z" },
      { id: 8, due_at: "2027-01-13T09:00:00Z" },
      { id: 9, due_at: null },
      { id: 10, due_at: "2027-01-01T09:00:00Z" },
    ];
    const by = homeworkByLesson(slots, hw, "UTC");
    expect(by.get(2)?.map((a) => a.id)).toEqual([7]);
    expect(by.get(1)?.map((a) => a.id)).toEqual([8]);
    // No due date, or due before any lesson: under no lesson, never guessed.
    expect([...by.values()].flat().map((a) => a.id)).not.toContain(9);
    expect([...by.values()].flat().map((a) => a.id)).not.toContain(10);
  });

  test("a cancelled lesson holds no homework", () => {
    const slots = [slot(1, "2027-01-11"), slot(2, "2027-01-13", 1, { cancelled: true })];
    const by = homeworkByLesson(slots, [{ id: 7, due_at: "2027-01-15T17:00:00Z" }], "UTC");
    expect(by.get(1)?.map((a) => a.id)).toEqual([7]);
    expect(by.has(2)).toBe(false);
  });

  test("the due day is read in the tutor's zone", () => {
    const slots = [slot(1, "2027-01-11"), slot(2, "2027-01-13")];
    // 22:30 UTC on the 13th is the 14th in Doha: due after the 13th's lesson, not on it.
    const due = [{ id: 7, due_at: "2027-01-13T22:30:00Z" }];
    expect(
      homeworkByLesson(slots, due, "Asia/Qatar")
        .get(2)
        ?.map((a) => a.id),
    ).toEqual([7]);
    expect(
      homeworkByLesson(slots, due, "UTC")
        .get(1)
        ?.map((a) => a.id),
    ).toEqual([7]);
  });

  test("weekChapters names each chapter once, in order", () => {
    const week = planWeeks([
      slot(1, "2027-01-11", 1),
      slot(2, "2027-01-13", 2),
      slot(3, "2027-01-14", 2),
    ])[0];
    expect(weekChapters(week)).toBe("1 Chapter 1 → 2 Chapter 2");
  });

  test("the status line says the chapter being taught, when the syllabus ends and the revision left", () => {
    const slots = [
      slot(1, "2027-01-04", 1, { provenance: "confirmed" }),
      slot(2, "2027-01-11", 1),
      slot(3, "2027-01-18", 2),
      slot(4, "2027-03-01", 2),
    ];
    expect(planStatus({ slots, examDate: "2027-05-03", today: "2027-01-13", onPlan: true })).toBe(
      "On plan. 1 Chapter 1 runs until Mon 11 Jan. The syllabus finishes on Mon 1 Mar, leaving 9 weeks of revision before the exam on Mon 3 May.",
    );
  });

  test("the status line leaves out what it cannot know, and never says 0 weeks", () => {
    const slots = [slot(1, "2027-01-11", 1), slot(2, "2027-05-01", 1)];
    expect(planStatus({ slots, examDate: "2027-05-03", today: "2027-01-01", onPlan: false })).toBe(
      "The syllabus finishes on Sat 1 May, 2 days before the exam on Mon 3 May.",
    );
    expect(
      planStatus({ slots: [], examDate: "2027-05-03", today: "2027-01-01", onPlan: false }),
    ).toBe("Exam on Mon 3 May.");
  });

  test("a cancelled lesson is not the end of the syllabus", () => {
    const slots = [slot(1, "2027-01-11", 1), slot(2, "2027-02-01", 1, { cancelled: true })];
    expect(planStatus({ slots, examDate: "2027-01-25", today: "2027-01-01", onPlan: false })).toBe(
      "The syllabus finishes on Mon 11 Jan, leaving 2 weeks of revision before the exam on Mon 25 Jan.",
    );
  });
});
