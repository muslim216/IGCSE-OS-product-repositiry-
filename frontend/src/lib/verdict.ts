import type { TodayView } from "../api/today";

/* The tutor's verdict — the one sentence that answers "does anything need me?".
   Pure derivation so the composition rules are unit-testable and live in exactly
   one place rather than being re-derived inside JSX. */

/** Counts up to ten are words in prose, digits in chips and counters (copy §4.1).
    Beyond ten a digit reads faster than a word in either place. */
const WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
] as const;

export function countWord(n: number): string {
  return n >= 0 && n <= 10 ? WORDS[n] : String(n);
}

/** True when the whole surface is clear, so the day can end with a sentence
    rather than a screen of empty panels (copy §4.4, UX-29). */
export function isClearDay(view: TodayView, lessons: number | null): boolean {
  return (
    view.class_count > 0 &&
    lessons === 0 &&
    view.review_count === 0 &&
    view.classes.every((c) => c.status === "on_track" || c.status === null)
  );
}

/** Coverage as the `9/11` pair, or null when the class has nobody in it — a
    coverage chip on an empty class is noise, and the row says "no students" instead. */
export function coverageLabel(row: { students_with_evidence: number; member_count: number }) {
  if (row.member_count === 0) return null;
  return `${row.students_with_evidence}/${row.member_count}`;
}
