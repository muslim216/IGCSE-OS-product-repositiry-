import { WEEKDAYS } from "../api/groups";

/** Lessons repeat weekly, so a slot is a weekday plus a wall-clock start time. */

export interface SelectOption<T extends string | number> {
  value: T;
  label: string;
}

export const WEEKDAY_OPTIONS: SelectOption<number>[] = WEEKDAYS.map((label, value) => ({
  value,
  label,
}));

export const DURATION_OPTIONS: SelectOption<number>[] = [
  { value: 30, label: "30 minutes" },
  { value: 45, label: "45 minutes" },
  { value: 60, label: "1 hour" },
  { value: 90, label: "1 hour 30" },
  { value: 120, label: "2 hours" },
  { value: 180, label: "3 hours" },
];

/** "17:00:00" / "7:00" -> "17:00" / "07:00". Tolerates the seconds the API sends back.
 *
 * 24-hour, because the Today page prints a lesson's start as the API's own
 * "HH:MM" — and the same lesson read "5:00 PM" on the class page and "17:00"
 * on Today, which looks like two different times to a reader skimming both. */
export function formatTime(value: string): string {
  const [rawHour, minute = "00"] = value.split(":");
  return `${rawHour.padStart(2, "0")}:${minute.slice(0, 2)}`;
}

/** Quarter-hour slots across a plausible teaching day, as a dropdown. */
export const TIME_OPTIONS: SelectOption<string>[] = Array.from({ length: 4 * 17 }, (_, i) => {
  const minutes = 6 * 60 + i * 15; // 06:00 through 22:45
  const value = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(
    minutes % 60,
  ).padStart(2, "0")}`;
  return { value, label: formatTime(value) };
});

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/** Compact slot label for cards: "Tue 17:00". */
export function formatSlot(weekday: number, startTime: string): string {
  return `${WEEKDAYS[weekday]?.slice(0, 3) ?? "?"} ${formatTime(startTime)}`;
}

export const joinAnd = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** "Mondays and Wednesdays, 17:00", or "Mondays 17:00, Wednesdays 18:30" when the
 *  times differ. Null with no timetable: nothing is said rather than a guess. */
export function lessonDaysText(
  lessons: readonly { weekday: number; start_time: string }[],
): string | null {
  if (!Array.isArray(lessons) || lessons.length === 0) return null;
  const seen = new Set<string>();
  const rows = lessons
    .filter((r) => {
      const key = `${r.weekday}-${formatTime(r.start_time)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
  const day = (w: number) => `${WEEKDAYS[w] ?? "?"}s`;
  const times = new Set(rows.map((r) => formatTime(r.start_time)));
  if (times.size === 1) {
    const days = [...new Set(rows.map((r) => day(r.weekday)))];
    return `${joinAnd(days)}, ${[...times][0]}`;
  }
  return rows.map((r) => `${day(r.weekday)} ${formatTime(r.start_time)}`).join(", ");
}
