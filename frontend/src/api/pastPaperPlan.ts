import { api } from "./client";
import type { components } from "./schema";

/** A class's past paper plan (T-143): its settings and its dates. Tutor-only
 *  server-side, like the teaching plan its exam dates come from. The server works
 *  out every date; nothing here or on the screens repeats its rules. */
export type PastPaperPlan = components["schemas"]["PastPaperPlanOut"];
export type PastPaperPlanBody = components["schemas"]["PastPaperPlanIn"];
export type PastPaperPlanPreview = components["schemas"]["PastPaperPlanPreviewOut"];
export type PastPaperPlanChange = components["schemas"]["PastPaperPlanChangeOut"];
export type PastPaperStartOption = components["schemas"]["PastPaperStartOptionOut"];
export type PastPaperExam = components["schemas"]["PastPaperExamOut"];
export type PlannedPastPaper = components["schemas"]["PlannedPastPaperOut"];
export type UndoneMove = components["schemas"]["UndoneMoveOut"];

const base = (groupId: number) => `/api/v1/groups/${groupId}/past-paper-plan`;

export const getPastPaperPlan = (groupId: number) => api<PastPaperPlan>(base(groupId));

export const savePastPaperPlan = (groupId: number, body: PastPaperPlanBody) =>
  api<PastPaperPlan>(base(groupId), { method: "PUT", body: JSON.stringify(body) });

/** The dates this body would give. Stores nothing. */
export const previewPastPaperPlan = (
  groupId: number,
  body: PastPaperPlanBody,
  signal?: AbortSignal,
) =>
  api<PastPaperPlanPreview>(`${base(groupId)}/preview`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });

/** Moves one saved date. No other date changes. */
export const movePlannedPastPaper = (groupId: number, itemId: number, scheduledDate: string) =>
  api<PastPaperPlan>(`${base(groupId)}/items/${itemId}`, {
    method: "PATCH",
    body: JSON.stringify({ scheduled_date: scheduledDate }),
  });
