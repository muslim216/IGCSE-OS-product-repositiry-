import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { formatCalendarDate, formatDate, formatDateTime, longToday, shortDay } from "../lib/dates";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-12T09:00:00Z"));
});
afterEach(() => vi.useRealTimers());

test("day first, month as a word, and the year only when it is not this year", () => {
  expect(formatDate("2026-09-05T09:00:00Z", "UTC")).toBe("5 Sep");
  expect(formatDate("2025-11-13T09:00:00Z", "UTC")).toBe("13 Nov 2025");
});

test("an instant falls on the reader's own day", () => {
  // 22:00 UTC is already the next day in Dubai.
  expect(formatDate("2026-10-12T22:00:00Z", "UTC")).toBe("12 Oct");
  expect(formatDate("2026-10-12T22:00:00Z", "Asia/Dubai")).toBe("13 Oct");
});

test("'this year' is the reader's year too", () => {
  vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
  // In Dubai it is already 2027, so a 2026 date needs its year there.
  expect(formatDate("2026-12-01T09:00:00Z", "UTC")).toBe("1 Dec");
  expect(formatDate("2026-12-01T09:00:00Z", "Asia/Dubai")).toBe("1 Dec 2026");
});

test("a calendar date never shifts, and junk is shown as it came", () => {
  expect(formatCalendarDate("2027-05-10")).toBe("10 May 2027");
  expect(formatCalendarDate("soon")).toBe("soon");
  expect(shortDay("2026-10-06")).toBe("Tue 6 Oct");
});

test("an unreadable instant is blank rather than 'Invalid Date' or a crash", () => {
  expect(formatDate("not a date", "UTC")).toBe("");
});

test("today is named in the zone asked for, and an unknown zone means UTC", () => {
  vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
  expect(longToday("UTC")).toBe("Thursday 31 December");
  expect(longToday("Asia/Dubai")).toBe("Friday 1 January");
  expect(longToday("Not/AZone")).toBe("Thursday 31 December");
});

test("a moment has its time in the reader's zone, and survives a zone nobody knows", () => {
  expect(formatDateTime("2026-10-12T22:05:00Z", "UTC")).toBe("12 Oct at 22:05");
  expect(formatDateTime("2026-10-12T22:05:00Z", "Asia/Dubai")).toBe("13 Oct at 02:05");
  expect(formatDateTime("2026-10-12T22:05:00Z", "Not/AZone")).toMatch(/ at \d\d:\d\d$/);
  expect(formatDateTime("not a date", "UTC")).toBe("");
});
