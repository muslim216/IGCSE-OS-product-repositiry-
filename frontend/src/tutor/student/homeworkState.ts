import type { StudentHomework } from "../../api/students";
import { shortDayYear } from "../../lib/dates";
import { REASON_LABELS } from "../../lib/labels";
import { dayKeyIn } from "../../lib/timezones";

export interface HomeworkState {
  label: string;
  classes: string;
  /** "31/41", or null until the work has gone back with its marks. */
  mark: string | null;
}

const RETURNED = new Set(["finalized", "auto_finalized"]);

/** The day a piece is due, as the tutor's calendar has it, or null for none. */
export function dueDay(item: StudentHomework, timeZone: string | null): string | null {
  return item.due_at ? shortDayYear(dayKeyIn(new Date(item.due_at), timeZone)) : null;
}

/** Where one student is with one piece of homework, in the tutor's words. */
export function homeworkState(item: StudentHomework, timeZone: string | null): HomeworkState {
  const status = item.submission_status;
  if (status !== null) {
    if (RETURNED.has(status)) {
      // Homework with no questions has nothing to be out of: no mark, not 0/0.
      const mark =
        item.total_final !== null && item.total_max > 0
          ? `${item.total_final}/${item.total_max}`
          : null;
      return { label: "Returned", classes: "text-ok-700", mark };
    }
    // Nobody is checking this one until the tutor steps in, so it says so.
    if (status === "ai_failed")
      return { label: REASON_LABELS.ai_failed, classes: "text-risk-600", mark: null };
    // Marked, and waiting for the tutor to look: the Students list's words.
    if (status === "ai_marked" || status === "needs_review")
      return { label: "Ready for you to check", classes: "text-warn-700", mark: null };
    return { label: "Being marked", classes: "text-ink-700", mark: null };
  }
  if (item.redo_asked) return { label: "Asked to redo", classes: "text-ink-700", mark: null };
  const due = dueDay(item, timeZone);
  if (item.status === "closed" || (item.due_at && new Date(item.due_at) <= new Date()))
    return { label: "Not handed in", classes: "text-risk-600", mark: null };
  return {
    label: due ? `Due ${due}` : "Not handed in yet",
    classes: "text-ink-700",
    mark: null,
  };
}
