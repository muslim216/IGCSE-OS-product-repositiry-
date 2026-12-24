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

  test("a lesson today has not passed, so its chapter is not behind", () => {
    // Two lessons today: the class is on the second one's chapter.
    const weeks = planWeeks([slot(1, "2027-01-13", 1), slot(2, "2027-01-13", 2)]);
    expect(outline(weeks, "2027-01-13").map((c) => [c.state, c.when])).toEqual([
      ["next", "From week 1 · 1 lesson"],
      ["now", "Week 1 · teaching now"],
    ]);
    expect(outline(weeks, "2027-01-14")[0].when).toBe("Week 1 · not all recorded");
  });

  test("a chapter the class comes back to says when, and how much is left", () => {
    const weeks = planWeeks([
      slot(1, "2027-01-04", 1, done),
      slot(2, "2027-01-11", 2),
      slot(3, "2027-01-18", 2),
      slot(4, "2027-01-25", 1),
      slot(5, "2027-02-01", 1),
    ]);
    expect(outline(weeks, "2027-01-13").map((c) => [c.state, c.when])).toEqual([
      ["next", "Returns in week 4 · 2 lessons left"],
      ["now", "Weeks 2 to 3 · teaching now"],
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
import {
  currentChapter,
  dayName,
  homeworkByLesson,
  homeworkLine,
  planStatus,
  weekChapters,
} from "../tutor/plan/planWeeks";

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

  const st = (slots: PlanSlot[], examDate: string, today: string, onPlan = false) =>
    planStatus({ slots, examDate, today, onPlan });
  const FOUR = [
    slot(1, "2027-01-04", 1, { provenance: "confirmed" }),
    slot(2, "2027-01-11", 1),
    slot(3, "2027-01-18", 2),
    slot(4, "2027-03-01", 2),
  ];

  test("the status line names the next lesson's chapter, the last lesson and the revision left", () => {
    expect(st(FOUR, "2027-05-03", "2027-01-13", true)).toBe(
      "On plan. 2 Chapter 2 starts on Mon 18 Jan. The last planned lesson is on Mon 1 Mar, leaving 9 weeks for revision before the exam on Mon 3 May.",
    );
    expect(st(FOUR, "2027-05-03", "2027-01-11")).toMatch(/^1 Chapter 1 runs until Mon 11 Jan\./);
  });

  test("a chapter with an old unrecorded lesson is not called current", () => {
    // Lesson 2 (11 Jan) was never recorded; it is now February.
    expect(st(FOUR, "2027-05-03", "2027-02-10")).toMatch(/^2 Chapter 2 runs until Mon 1 Mar\./);
  });

  test("a plan wholly behind us speaks in the past", () => {
    expect(st(FOUR, "2027-05-03", "2027-04-01", true)).toBe(
      "The last planned lesson was on Mon 1 Mar. The exam is on Mon 3 May.",
    );
    expect(st(FOUR, "2027-05-03", "2027-06-01")).toBe("The last planned lesson was on Mon 1 Mar.");
  });

  test("the gap to the exam: one week, days, the same day, after it; never 0 weeks", () => {
    const one = [slot(1, "2027-01-11", 1)];
    expect(st(one, "2027-01-18", "2027-01-01")).toMatch(/leaving 1 week for revision/);
    expect(st(one, "2027-01-24", "2027-01-01")).toMatch(/leaving 1 week for revision/);
    expect(st(one, "2027-01-12", "2027-01-01")).toMatch(/Mon 11 Jan, 1 day before the exam/);
    expect(st(one, "2027-01-11", "2027-01-01")).toMatch(/Mon 11 Jan, the day of the exam\./);
    expect(st(one, "2027-01-10", "2027-01-01")).toMatch(
      /The last planned lesson, on Mon 11 Jan, is after the exam on Sun 10 Jan\./,
    );
    expect(st([], "2027-05-03", "2027-01-01")).toBe("Exam on Mon 3 May.");
    expect(st([slot(1, "2027-01-11", 1, { cancelled: true })], "2027-05-03", "2027-01-01")).toBe(
      "Exam on Mon 3 May.",
    );
  });

  test("a date in another year says its year", () => {
    expect(st([slot(1, "2027-01-11", 1)], "2028-05-03", "2027-01-01")).toMatch(
      /exam on Wed 3 May 2028\.$/,
    );
  });

  test("unsorted lessons and a cancelled last lesson do not move the end", () => {
    const slots = [slot(2, "2027-02-01", 1, { cancelled: true }), slot(1, "2027-01-11", 1)];
    expect(st(slots, "2027-01-25", "2027-01-01")).toMatch(
      /last planned lesson is on Mon 11 Jan, leaving 2 weeks/,
    );
  });

  test("homeworkLine: due and handed in, a count above the class drops 'of', unseen work says so", () => {
    const pub = { status: "published", due_at: "2027-01-18T17:00:00Z", submission_count: 5 };
    expect(homeworkLine(pub, { timeZone: "UTC", memberCount: 6 })).toBe(
      "Due Mon 18 Jan · 5 of 6 handed in",
    );
    expect(homeworkLine({ ...pub, submission_count: 7 }, { timeZone: "UTC", memberCount: 6 })).toBe(
      "Due Mon 18 Jan · 7 handed in",
    );
    expect(homeworkLine({ ...pub, status: "review" }, { timeZone: "UTC", memberCount: 6 })).toBe(
      "Check the questions · not set yet",
    );
    expect(homeworkLine({ ...pub, status: "extracting" }, { timeZone: "UTC" })).toBe(
      "Reading the paper… · not set yet",
    );
  });

  test("a lesson recorded today is behind us: the line names the next one still to teach", () => {
    const slots = [
      slot(1, "2027-01-11", 1, { provenance: "confirmed" }),
      slot(2, "2027-01-13", 1, { provenance: "confirmed" }),
      slot(3, "2027-01-18", 2),
    ];
    expect(st(slots, "2027-05-03", "2027-01-13")).toMatch(/^2 Chapter 2 starts on Mon 18 Jan\./);
    // Every lesson to come recorded: the sentence is left out, not guessed.
    const allDone = [slot(1, "2027-01-13", 1, { provenance: "confirmed" })];
    expect(st(allDone, "2027-05-03", "2027-01-13")).toBe(
      "The last planned lesson is on Wed 13 Jan, leaving 15 weeks for revision before the exam on Mon 3 May.",
    );
  });

  test("two lessons on one day across a chapter boundary: the chapter runs on, it does not 'return'", () => {
    const slots = [
      slot(1, "2027-01-04", 1),
      slot(2, "2027-01-13", 1),
      slot(3, "2027-01-13", 2),
      slot(4, "2027-01-18", 2),
    ];
    expect(st(slots, "2027-05-03", "2027-01-13")).toMatch(/^1 Chapter 1 runs until Wed 13 Jan\./);
  });

  test("currentChapter is the latest lesson's while not all recorded, and none once the plan is past", () => {
    expect(currentChapter(FOUR, "2027-01-12")).toBe(1);
    expect(currentChapter(FOUR, "2027-02-10")).toBe(2);
    expect(currentChapter(FOUR, "2027-03-02")).toBeNull();
    // Before the first lesson nothing is being taught yet.
    expect(currentChapter(FOUR, "2027-01-01")).toBeNull();
  });

  test("a chapter met again later 'returns', and a chapter left behind is 'not all recorded'", () => {
    const slots = [
      slot(1, "2027-01-04", 1, { provenance: "confirmed" }),
      slot(2, "2027-01-18", 2),
      slot(3, "2027-03-01", 2),
      slot(4, "2027-04-05", 1),
    ];
    expect(st(slots, "2027-05-03", "2027-03-10")).toMatch(/^1 Chapter 1 returns on Mon 5 Apr\./);
    expect(outline(planWeeks(slots), "2027-03-10").map((c) => [c.name, c.state])).toEqual([
      ["1 Chapter 1", "next"],
      ["2 Chapter 2", "now"],
    ]);
    const behind = [slot(1, "2027-01-04", 1), slot(2, "2027-01-18", 2), slot(3, "2027-02-01", 2)];
    expect(outline(planWeeks(behind), "2027-01-20").map((c) => c.when)).toEqual([
      "Week 1 · not all recorded",
      "Weeks 2 to 3 · teaching now",
    ]);
  });
});
