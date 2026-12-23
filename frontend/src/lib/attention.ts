import type { AssignmentAttention } from "../api/homework";

/** What kind of work this is, when it is not homework: homework is the usual
 * case and goes unsaid. One place, for the same reason as `attentionHref`. */
export function workKind(item: {
  past_paper_id?: number | null;
  mock_id?: number | null;
}): "Past paper" | "Mock" | null {
  if (item.past_paper_id) return "Past paper";
  return item.mock_id ? "Mock" : null;
}

/** Where an item on the tutor's to-do list is dealt with.
 *
 * One place, because the list renders on Today and on Review, and two copies
 * of this choice are two chances to send a past paper to an assignment URL. A
 * submission opens its marking review; a past paper the AI couldn't read goes
 * to the past-papers shelf, which holds the fix; anything else is homework.
 */
export function attentionHref(item: AssignmentAttention): string {
  if (item.submission_id) return `/tutor/submissions/${item.submission_id}`;
  if (item.past_paper_id) return `/tutor/past-papers#paper-${item.past_paper_id}`;
  return `/tutor/assignments/${item.assignment_id}`;
}
