import { useQuery } from "@tanstack/react-query";
import { myOrganization } from "../../api/auth";
import { getPlan, type PlanSlot } from "../../api/teachingPlan";
import { useMyTimezone } from "../../auth/AuthContext";
import { dayKeyIn } from "../../lib/timezones";

const NONE: PlanSlot[] = [];

/** The zone a tutor's days are counted in: their own, or their organization's. */
export function useTutorTimezone(): string | null {
  const myZone = useMyTimezone();
  const org = useQuery({ queryKey: ["my-organization"], queryFn: myOrganization });
  return myZone ?? org.data?.timezone ?? null;
}

/** The class's live plan lessons and the tutor's today, for putting a tab's
 *  items under their chapter. The plan is the Plan tab's own query, so it is
 *  usually already loaded. A plan that fails to load, or none yet, leaves the
 *  lessons empty and the tab lists its items without chapters. */
export function usePlanDays(groupId: number) {
  const plan = useQuery({ queryKey: ["plan", groupId], queryFn: () => getPlan(groupId) });
  const timeZone = useTutorTimezone();
  return {
    slots: plan.data?.accepted?.slots ?? NONE,
    timeZone,
    today: dayKeyIn(new Date(), timeZone),
    // Stop waiting after the first failed try: the list shows without
    // chapters while the plan retries, instead of loading bars for ~7s.
    loading: plan.isLoading && plan.failureCount === 0,
  };
}
