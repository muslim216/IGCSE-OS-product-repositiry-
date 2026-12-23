import { expect, test } from "vitest";
import type { TodayView } from "../api/today";
import { countWord, coverageLabel, isClearDay } from "../lib/verdict";

function view(over: Partial<TodayView> = {}): TodayView {
  return {
    classes: [],
    lessons: [],
    review_count: 0,
    class_count: 1,
    joined_student_count: 10,
    classes_with_evidence: 1,
    ...over,
  };
}

function cls(status: TodayView["classes"][number]["status"], name = "C") {
  return {
    group_id: Math.random(),
    name,
    subject_name: "Physics",
    score: 60,
    predicted_grade: "5",
    status,
    boundaries_missing: false,
    member_count: 10,
    students_with_evidence: 10,
    awaiting_review_count: 0,
  };
}

test("counts up to ten are words, beyond that digits", () => {
  expect(countWord(1)).toBe("one");
  expect(countWord(10)).toBe("ten");
  expect(countWord(11)).toBe("11");
});

test("a clear day needs classes, no lessons, no review and nothing off track", () => {
  expect(isClearDay(view({ classes: [cls("on_track")] }), 0)).toBe(true);
  expect(isClearDay(view({ classes: [cls("at_risk")] }), 0)).toBe(false);
  expect(isClearDay(view({ classes: [cls("on_track")], review_count: 1 }), 0)).toBe(false);
  expect(isClearDay(view({ classes: [cls("on_track")] }), 1)).toBe(false);
  // No classes at all is not a "clear day" — it is a cold start.
  expect(isClearDay(view({ class_count: 0 }), 0)).toBe(false);
});

test("coverage renders as a pair, and is absent for an empty class", () => {
  expect(coverageLabel({ students_with_evidence: 9, member_count: 11 })).toBe("9/11");
  expect(coverageLabel({ students_with_evidence: 0, member_count: 0 })).toBeNull();
});
