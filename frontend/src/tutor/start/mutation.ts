import { useMutationState } from "@tanstack/react-query";

/** Marks the steps' own saves, so the page knows not to offer a way out mid-save. */
export const START_MUTATION = ["tutor-start"];
export const CLASS_MUTATION = [...START_MUTATION, "class"];
export const homeworkMutation = (groupId: number) => [...START_MUTATION, "homework", groupId];

/** What went wrong with the latest save of one step, or null. Read from the cache
 *  and not the form, so a save that failed after the tutor left is still said. */
export function useLastError(mutationKey: readonly unknown[]): Error | null {
  const last = useMutationState({
    filters: { mutationKey },
    select: (m) => m.state,
  }).at(-1);
  return last?.status === "error" ? last.error : null;
}
