import { expect, test } from "vitest";
import { TIME_OPTIONS, formatSlot, formatTime } from "../lib/schedule";

/* Lesson times read the same everywhere: the Today page prints the API's own
   "HH:MM", so the class pages must not turn the same lesson into "5:00 PM". */

test("times are 24-hour and drop the seconds the API sends back", () => {
  expect(formatTime("17:00:00")).toBe("17:00");
  expect(formatTime("09:30")).toBe("09:30");
  expect(formatTime("7:05")).toBe("07:05");
});

test("a slot is a short weekday and a 24-hour time", () => {
  expect(formatSlot(0, "17:00:00")).toBe("Mon 17:00");
});

test("the start-time picker labels match the stored value", () => {
  for (const option of TIME_OPTIONS) expect(option.label).toBe(option.value);
});

/* T-098: the class header's one line about when the class meets. */
import { lessonDaysText } from "../lib/schedule";

describe("lessonDaysText", () => {
  const row = (weekday: number, start_time: string) => ({ weekday, start_time });
  test("days that share a time are said once, in week order", () => {
    expect(lessonDaysText([row(2, "17:00:00"), row(0, "17:00:00")])).toBe(
      "Mondays and Wednesdays, 17:00",
    );
    expect(lessonDaysText([row(0, "17:00"), row(2, "17:00"), row(4, "17:00")])).toBe(
      "Mondays, Wednesdays and Fridays, 17:00",
    );
  });
  test("days with their own times each keep theirs", () => {
    expect(lessonDaysText([row(0, "17:00:00"), row(2, "18:30:00")])).toBe(
      "Mondays 17:00, Wednesdays 18:30",
    );
  });
  test("no timetable says nothing", () => {
    expect(lessonDaysText([])).toBeNull();
  });
});

test("lessonDaysText: the same day and time twice is said once", () => {
  expect(
    lessonDaysText([
      { weekday: 0, start_time: "17:00:00" },
      { weekday: 0, start_time: "17:00" },
      { weekday: 2, start_time: "18:30" },
    ]),
  ).toBe("Mondays 17:00, Wednesdays 18:30");
});
