import type { NewSubject } from "../api/groups";

/** Subjects a tutor can pick without typing a code: the sciences, maths and the
 *  other subjects most often taught at IGCSE, O Level and A Level, each with the
 *  board's own syllabus code and grade scale. Anything else is typed in. */
type Row = [name: string, code: string];

const group = (
  exam_board: string,
  level: NewSubject["level"],
  grade_scale: string,
  rows: Row[],
): NewSubject[] => rows.map(([name, code]) => ({ name, code, exam_board, level, grade_scale }));

export const KNOWN_SUBJECTS: NewSubject[] = [
  ...group("Cambridge IGCSE", "igcse", "A*-G", [
    ["Chemistry", "0620"],
    ["Physics", "0625"],
    ["Biology", "0610"],
    ["Mathematics", "0580"],
    ["Additional Mathematics", "0606"],
    ["Combined Science", "0653"],
    ["Computer Science", "0478"],
    ["Economics", "0455"],
    ["Business Studies", "0450"],
  ]),
  ...group("Edexcel IGCSE", "igcse", "9-1", [
    ["Chemistry", "4CH1"],
    ["Physics", "4PH1"],
    ["Biology", "4BI1"],
    ["Mathematics A", "4MA1"],
    ["Further Pure Mathematics", "4PM1"],
  ]),
  ...group("Cambridge O Level", "o_level", "A*-E", [
    ["Chemistry", "5070"],
    ["Physics", "5054"],
    ["Biology", "5090"],
    ["Mathematics", "4024"],
  ]),
  ...group("Cambridge A Level", "a_level", "A*-E", [
    ["Chemistry", "9701"],
    ["Physics", "9702"],
    ["Biology", "9700"],
    ["Mathematics", "9709"],
    ["Computer Science", "9618"],
    ["Economics", "9708"],
  ]),
];

export const subjectLabel = (s: { name: string; exam_board: string; code: string }) =>
  `${s.exam_board} ${s.name} (${s.code})`;
