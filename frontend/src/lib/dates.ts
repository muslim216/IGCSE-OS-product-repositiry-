import { dayKeyIn } from "./timezones";

/**
 * The one way Avora writes a date: day first, month as a word, and the year only
 * when it is not this year. "5 Sep", "5 Sep 2025", "Tue 6 Oct".
 *
 * Built from fixed English names rather than the browser's locale. Screens used
 * to ask the browser, so the same day read 11/13/2026 on one and 13 Nov on the
 * next, and a tutor in the Gulf or the UK read the first as a different day.
 * ESLint refuses `toLocaleDateString` outside this file and `timezones.ts`.
 */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

interface DayParts {
  year: number;
  month: string;
  day: number;
  weekday: string;
}

/** The parts of a calendar date, or null for anything that is not one. No zone
    is involved: the weekday is worked out in UTC from the date's own parts. */
function partsOf(iso: string): DayParts | null {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(at.getTime()) || !MONTHS[m - 1]) return null;
  return { year: y, month: MONTHS[m - 1], day: d, weekday: DAYS[at.getUTCDay()] };
}

function write(parts: DayParts, thisYear: number): string {
  const day = `${parts.day} ${parts.month.slice(0, 3)}`;
  return parts.year === thisYear ? day : `${day} ${parts.year}`;
}

/** An instant ("2026-09-05T09:00:00Z") as the day it falls on in `timeZone`, or
    in the browser's zone when none is set or the stored one is unusable. An
    unreadable instant is an empty string: one bad row must not take the screen
    down, and no date is better than a made-up one. */
export function formatDate(instant: Date | string, timeZone?: string | null): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return "";
  const parts = partsOf(dayKeyIn(at, timeZone));
  return parts ? write(parts, Number(dayKeyIn(new Date(), timeZone).slice(0, 4))) : "";
}

/** An instant as "5 Sep at 09:05", in `timeZone` or the browser's own. Empty for
    an unreadable one, as `formatDate`. */
export function formatDateTime(instant: Date | string, timeZone?: string | null): string {
  const day = formatDate(instant, timeZone);
  if (!day) return "";
  const time = (zone?: string) =>
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: zone,
    }).format(new Date(instant));
  try {
    return `${day} at ${time(timeZone ?? undefined)}`;
  } catch {
    return `${day} at ${time()}`; // a stored zone the browser does not know
  }
}

/** A calendar date ("2026-09-05"), which is a day and not an instant: it never
    shifts with a zone. Anything that is not one is shown as it came. */
export function formatCalendarDate(iso: string): string {
  const parts = partsOf(iso);
  return parts ? write(parts, Number(dayKeyIn(new Date()).slice(0, 4))) : iso;
}

/** "Tue 6 Oct", with the year when it is not this one ("Wed 3 May 2028"): for a
    date the reader may be planning towards across a new year. */
export function shortDayYear(iso: string): string {
  const parts = partsOf(iso);
  if (!parts) return iso;
  const thisYear = Number(dayKeyIn(new Date()).slice(0, 4));
  return parts.year === thisYear ? shortDay(iso) : `${shortDay(iso)} ${parts.year}`;
}

/** "Tuesday" from a calendar date, for a lesson's day in the plan. */
export function weekdayOf(iso: string): string {
  return partsOf(iso)?.weekday ?? iso;
}

/** "Tue 6 Oct" from a calendar date: for a lesson or an exam, where the weekday
    is what the reader plans by. */
export function shortDay(iso: string): string {
  const parts = partsOf(iso);
  return parts ? `${parts.weekday.slice(0, 3)} ${parts.day} ${parts.month.slice(0, 3)}` : iso;
}

/** "Thursday 2 October": today, in `timeZone`. A zone the browser cannot load
    falls back to UTC, which is what the server does with it too (`now_in`). */
export function longToday(timeZone: string): string {
  let usable = timeZone;
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    usable = "UTC";
  }
  const parts = partsOf(dayKeyIn(new Date(), usable));
  return parts ? `${parts.weekday} ${parts.day} ${parts.month}` : "";
}
