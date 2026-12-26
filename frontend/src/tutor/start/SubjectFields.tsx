import type { NewSubject, Subject } from "../../api/groups";
import { Field, Input, Select } from "../../components/controls";
import { KNOWN_SUBJECTS } from "../../lib/knownSubjects";

/* Naming a subject before there is a syllabus for it (T-093): picked from the ones
   most often taught, or typed in. Shared by the start step and Subjects. */

/** The choice in the subject menu that means "let me type it". */
export const OTHER = "other";
export const BLANK_SUBJECT: NewSubject = {
  name: "",
  exam_board: "",
  code: "",
  level: "igcse",
  grade_scale: "",
};
const SCALES = ["A*-G", "9-1", "A*-E"];
const BOARDS = [...new Set(KNOWN_SUBJECTS.map((s) => s.exam_board))];

/** The new subject a choice in the menu stands for, or null for none. */
export const newSubjectFor = (choice: string, typed: NewSubject): NewSubject | null =>
  choice === OTHER ? typed : (KNOWN_SUBJECTS.find((s) => `new-${s.code}` === choice) ?? null);

/** Nothing about a subject is guessed for the tutor, so all of it is needed. */
export const isWholeSubject = (s: NewSubject) =>
  [s.name, s.exam_board, s.code, s.grade_scale].every((v) => v.trim());

/** The subjects that can be added, by board. One the tutor already has is left
 *  out, unless it is the one chosen: once made, the box would go blank. */
export function NewSubjectOptions({
  mine,
  choice,
}: Readonly<{ mine: readonly Subject[]; choice: string }>) {
  const isMine = (s: NewSubject) =>
    mine.some((m) => m.exam_board === s.exam_board && m.code === s.code);
  return (
    <>
      {BOARDS.map((board) => (
        <optgroup key={board} label={board}>
          {KNOWN_SUBJECTS.filter(
            (s) => s.exam_board === board && (!isMine(s) || `new-${s.code}` === choice),
          ).map((s) => (
            <option key={s.code} value={`new-${s.code}`}>
              {s.name} ({s.code})
            </option>
          ))}
        </optgroup>
      ))}
      <option value={OTHER}>Something else</option>
    </>
  );
}

export function TypedSubject({
  value,
  onChange,
  disabled,
  stacked = false,
}: Readonly<{
  value: NewSubject;
  onChange: (value: NewSubject) => void;
  disabled?: boolean;
  /** One field to a line, for somewhere narrow such as a dialog. */
  stacked?: boolean;
}>) {
  return (
    <fieldset
      disabled={disabled}
      className={`grid gap-4 rounded-xl border border-line p-4 ${stacked ? "" : "sm:grid-cols-2"}`}
    >
      <legend className="px-1 text-sm font-medium text-ink-900">Your subject</legend>
      <Field label="Subject name">
        <Input
          value={value.name}
          maxLength={128}
          placeholder="e.g. Geography"
          onChange={(e) => onChange({ ...value, name: e.target.value })}
        />
      </Field>
      <Field label="Exam board">
        <Input
          value={value.exam_board}
          maxLength={64}
          placeholder="e.g. Cambridge IGCSE"
          onChange={(e) => onChange({ ...value, exam_board: e.target.value })}
        />
      </Field>
      <Field label="Syllabus code" hint="On the front of the syllabus.">
        <Input
          value={value.code}
          maxLength={16}
          placeholder="e.g. 0460"
          onChange={(e) => onChange({ ...value, code: e.target.value })}
        />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Level">
          <Select
            value={value.level}
            onChange={(e) => onChange({ ...value, level: e.target.value as NewSubject["level"] })}
          >
            <option value="igcse">IGCSE</option>
            <option value="o_level">O Level</option>
            <option value="a_level">A Level</option>
          </Select>
        </Field>
        <Field label="Grades">
          <Select
            value={value.grade_scale}
            onChange={(e) => onChange({ ...value, grade_scale: e.target.value })}
          >
            <option value="" disabled>
              Choose
            </option>
            {SCALES.map((s) => (
              <option key={s} value={s}>
                {s.replace("-", " to ")}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </fieldset>
  );
}
