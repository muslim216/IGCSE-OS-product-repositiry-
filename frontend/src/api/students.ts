import { api } from "./client";
import type { components } from "./schema";

// FE-4: aliases of the generated schema, never hand-written interfaces — a
// rename on the server becomes a compile error here rather than a silent
// divergence (RISK-6).
export type StudentMistakeRollup = components["schemas"]["StudentMistakeRollup"];
export type MistakeTally = components["schemas"]["MistakeTally"];

/** One student's tagged mistakes across one subject, all time (4.4).
 *
 * `analysed_questions` is the denominator and zero means *no data*, not a
 * clean record. `total` is the only subject figure: the per-topic and
 * per-chapter tallies count a multi-topic mistake once under each topic it
 * touches (decision 11), so they must never be summed.
 */
export const studentMistakes = (studentId: number, subjectId: number) =>
  api<StudentMistakeRollup>(`/api/v1/students/${studentId}/mistakes?subject_id=${subjectId}`);

/** The student's own mistake pattern, one entry per subject they are enrolled
 *  in (4.5).
 *
 * Deliberately a different shape from `StudentMistakeRollup`: categories only,
 * no severity and no syllabus breakdown. Severity is an internal weighting
 * signal and reads as a verdict to the person who made the mistakes, so the
 * server does not send it rather than trusting a client not to render it.
 *
 * There is no student id to pass — the student is the token holder (`SEC-7`).
 * `analysed_questions === 0` means nobody has examined that subject's work,
 * which is not a clean record (`PROD-2`).
 */
export type MyMistakePattern = components["schemas"]["MyMistakePattern"];

export const myMistakes = () => api<MyMistakePattern[]>("/api/v1/me/mistakes");

/** A student in the tutor's cross-class list: who they are, whether a parent is
 *  linked, and how they are doing in each of the caller's classes they sit in. A
 *  child waiting to be deleted has only their name, classes and date. */
export type TutorStudent = components["schemas"]["TutorStudentRow"];

/** That student in one class. `average` is `null` and `recent` empty when no work
 *  has been returned, never 0 (`PROD-2`). */
export type TutorStudentClass = components["schemas"]["TutorStudentClass"];
export type LastHomework = components["schemas"]["LastHomework"];

/** The list with the server's own word on whether it was cut short, and the cap
 *  it applied, so no number is mirrored here. */
export type TutorStudentList = components["schemas"]["TutorStudentList"];

export const listMyStudents = () => api<TutorStudentList>("/api/v1/students");

/** One attempt a tutor set aside so the student could hand the work in again.
 *  The marks are over the questions that had a final mark; both are `null` —
 *  never 0 — when none did (`PROD-2`). */
export type AttemptRedo = components["schemas"]["AttemptRedoOut"];

export const studentRedos = (studentId: number) =>
  api<AttemptRedo[]>(`/api/v1/students/${studentId}/redos`);

export type StudentRenamed = components["schemas"]["StudentRenamed"];

/** A tutor renames a student they teach. */
export const renameStudent = (studentId: number, name: string) =>
  api<StudentRenamed>(`/api/v1/students/${studentId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });

/** One piece of a student's homework, as their record lists it. The total is
 *  sent only once the marks are settled. */
export type StudentHomework = components["schemas"]["CrmHomeworkItem"];

/** The student's record. Its `homework` is the last 20 pieces by due date. */
export const studentRecord = (studentId: number) =>
  api<components["schemas"]["StudentCrmOut"]>(`/api/v1/students/${studentId}/crm`);
