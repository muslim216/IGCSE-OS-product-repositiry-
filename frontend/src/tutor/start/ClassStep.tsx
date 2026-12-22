import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  WEEKDAYS,
  createGroup,
  createLesson,
  createSubject,
  listGroups,
  listSubjects,
  type NewSubject,
} from "../../api/groups";
import { uploadSyllabus } from "../../api/syllabusUpload";
import { Button, Field, FileInput, Input, Select } from "../../components/controls";
import { PageHeader } from "../../components/page";
import { friendlyError } from "../../lib/errors";
import { KNOWN_SUBJECTS, subjectLabel } from "../../lib/knownSubjects";
import { DURATION_OPTIONS, TIME_OPTIONS } from "../../lib/schedule";
import { CLASS_MUTATION, START_MUTATION, useLastError } from "./mutation";

/** What step 1 hands on: the class, and what became of the syllabus. */
export interface MadeClass {
  groupId: number;
  problem: string | null;
  syllabusSent: boolean;
}

const OTHER = "other";
const BLANK: NewSubject = {
  name: "",
  exam_board: "",
  code: "",
  level: "igcse",
  grade_scale: "",
};
const SCALES = ["A*-G", "9-1", "A*-E"];

/** Step 1. Makes the subject if it is new, then the class, then its weekly
 *  lessons: one press for the tutor, several requests for the server. What has
 *  been made is remembered, so pressing again after a failure carries on from
 *  there and never makes a second class. */
export default function ClassStep({
  onMade,
  onCreated,
}: Readonly<{
  onMade: (made: MadeClass) => void;
  /** The class exists, though its lessons are still to save: this step stays. */
  onCreated: (groupId: number) => void;
}>) {
  const queryClient = useQueryClient();
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups });
  const [name, setName] = useState("");
  const [choice, setChoice] = useState("");
  const [typed, setTyped] = useState<NewSubject>(BLANK);
  const [days, setDays] = useState<number[]>([]);
  const [time, setTime] = useState("17:00");
  const [minutes, setMinutes] = useState(90);
  const [syllabus, setSyllabus] = useState<File | null>(null);

  const mine = subjects.data ?? [];
  const isMine = (s: NewSubject) =>
    mine.some((m) => m.exam_board === s.exam_board && m.code === s.code);
  const boards = [...new Set(KNOWN_SUBJECTS.map((s) => s.exam_board))];
  const chosen: NewSubject | null =
    choice === OTHER ? typed : (KNOWN_SUBJECTS.find((s) => `new-${s.code}` === choice) ?? null);
  const subjectReady =
    choice.startsWith("mine-") ||
    (chosen !== null &&
      [chosen.name, chosen.exam_board, chosen.code, chosen.grade_scale].every((v) => v.trim()));
  const ready = name.trim() !== "" && subjectReady && days.length > 0;

  const made = useRef<{ subjectId?: number; groupId?: number; days: Set<number> }>({
    days: new Set(),
  });
  // Once the tutor has gone to another page, nothing here may change the address.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const create = useMutation({
    mutationKey: CLASS_MUTATION,
    mutationFn: async (): Promise<MadeClass> => {
      const so = made.current;
      if (so.subjectId === undefined) {
        if (choice.startsWith("mine-")) so.subjectId = Number(choice.slice("mine-".length));
        else if (chosen) so.subjectId = (await createSubject(chosen)).id;
        else throw new Error("Choose a subject first.");
      }
      if (so.groupId === undefined) {
        so.groupId = (await createGroup(name.trim(), so.subjectId)).id;
        // Said at once, not at the end: a refresh while the lessons or a big
        // syllabus are still saving must find the class, not a blank form.
        if (here.current) onCreated(so.groupId);
      }
      for (const weekday of days) {
        if (so.days.has(weekday)) continue;
        await createLesson(so.groupId, {
          weekday,
          start_time: time,
          duration_min: minutes,
          title: null,
        });
        so.days.add(weekday);
      }
      // The class stands without it, so a syllabus that fails to upload is said
      // on the next step rather than holding the tutor here.
      const problem = syllabus ? await syllabusProblem(syllabus) : null;
      return {
        groupId: so.groupId,
        problem,
        syllabusSent: syllabus !== null && problem === null,
      };
    },
    // After a failure too: the class may exist by then, and the menu must show it.
    // The class list is waited for, so the form never opens again without it.
    onSettled: () => {
      for (const key of ["subjects", "today", "today-overview", "onboarding"])
        void queryClient.invalidateQueries({ queryKey: [key] });
      return queryClient.invalidateQueries({ queryKey: ["groups"] });
    },
  });

  // Any save of these steps, not only this form's: one left running by going back
  // must end first, or a second press would make a second class.
  const saving = useIsMutating({ mutationKey: START_MUTATION }) > 0;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!ready || saving) return;
    // Given here and not to the hook, so a tutor who has gone to another page
    // while it saved is not pulled back to this one.
    create.mutate(undefined, { onSuccess: onMade });
  }
  const failure = useLastError(CLASS_MUTATION);
  // What a failed press already made is settled: pressing again carries on from
  // there, so a change to it would be quietly ignored. Lock it instead, and lock
  // everything while a press is being saved.
  const subjectSettled = saving || (create.isError && made.current.subjectId !== undefined);
  const settled = saving || (create.isError && made.current.groupId !== undefined);
  const timesSettled = saving || (create.isError && made.current.days.size > 0);

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <PageHeader
        title="Your class"
        description="Just the basics. You can add a teaching plan, past papers and the rest later."
      />
      <output className="block">
        {!settled && groups.data && groups.data.length > 0 && (
          <p className="rounded-lg bg-surface-muted px-4 py-3 text-sm text-ink-700">
            You already have{" "}
            {groups.data.map((g, i) => (
              <span key={g.id}>
                {i > 0 && ", "}
                <Link
                  to={`/tutor/start?class=${g.id}&step=2`}
                  className="font-medium text-brand-600 underline"
                >
                  {g.name}
                </Link>
              </span>
            ))}
            . Choose it to carry on, or fill this in to add another.
          </p>
        )}
      </output>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Class name">
          <Input
            value={name}
            maxLength={120}
            disabled={settled}
            placeholder="e.g. Year 10 Chemistry"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Subject">
          <Select
            value={choice}
            disabled={subjectSettled}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value="" disabled>
              Choose a subject
            </option>
            {mine.length > 0 && (
              <optgroup label="Your subjects">
                {mine.map((s) => (
                  <option key={s.id} value={`mine-${s.id}`}>
                    {subjectLabel(s)}
                  </option>
                ))}
              </optgroup>
            )}
            {boards.map((board) => (
              <optgroup key={board} label={board}>
                {/* The one chosen stays listed once it is made, or the box would go blank. */}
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
          </Select>
        </Field>
      </div>

      {choice === OTHER && (
        <fieldset
          disabled={subjectSettled}
          className="grid gap-4 rounded-xl border border-line p-4 sm:grid-cols-2"
        >
          <legend className="px-1 text-sm font-medium text-ink-900">Your subject</legend>
          <Field label="Subject name">
            <Input
              value={typed.name}
              maxLength={128}
              placeholder="e.g. Geography"
              onChange={(e) => setTyped({ ...typed, name: e.target.value })}
            />
          </Field>
          <Field label="Exam board">
            <Input
              value={typed.exam_board}
              maxLength={64}
              placeholder="e.g. Cambridge IGCSE"
              onChange={(e) => setTyped({ ...typed, exam_board: e.target.value })}
            />
          </Field>
          <Field label="Syllabus code" hint="On the front of the syllabus.">
            <Input
              value={typed.code}
              maxLength={16}
              placeholder="e.g. 0460"
              onChange={(e) => setTyped({ ...typed, code: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Level">
              <Select
                value={typed.level}
                onChange={(e) =>
                  setTyped({ ...typed, level: e.target.value as NewSubject["level"] })
                }
              >
                <option value="igcse">IGCSE</option>
                <option value="o_level">O Level</option>
                <option value="a_level">A Level</option>
              </Select>
            </Field>
            <Field label="Grades">
              <Select
                value={typed.grade_scale}
                onChange={(e) => setTyped({ ...typed, grade_scale: e.target.value })}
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
      )}

      <fieldset>
        <legend className="text-sm font-medium text-ink-900">Lesson days</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {WEEKDAYS.map((day, weekday) => {
            const on = days.includes(weekday);
            // A lesson already made on this day stays, so un-ticking it can't be offered.
            const kept = saving || (create.isError && made.current.days.has(weekday));
            return (
              <button
                key={day}
                type="button"
                disabled={kept}
                aria-pressed={on}
                aria-label={day}
                onClick={() =>
                  setDays((now) =>
                    now.includes(weekday)
                      ? now.filter((d) => d !== weekday)
                      : [...now, weekday].sort((a, b) => a - b),
                  )
                }
                className={`min-h-10 min-w-14 rounded-lg border px-3 text-sm font-medium transition ${
                  on
                    ? "border-brand-600 bg-brand-600 text-white"
                    : "border-line-control text-ink-900 hover:border-brand-600"
                } disabled:cursor-not-allowed disabled:opacity-60`}
              >
                {day.slice(0, 3)}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Time">
          <Select value={time} disabled={timesSettled} onChange={(e) => setTime(e.target.value)}>
            {TIME_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Lesson length">
          <Select
            value={minutes}
            disabled={timesSettled}
            onChange={(e) => setMinutes(Number(e.target.value))}
          >
            {DURATION_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field
        label="Syllabus"
        optional
        hint="Avora uses it to link each mark to a topic. You can add it later."
      >
        <FileInput
          accept="application/pdf"
          prompt="Choose the syllabus PDF"
          onFiles={(files) => setSyllabus(files[0] ?? null)}
        />
      </Field>

      {failure && !saving && (
        <p role="alert" className="text-sm text-risk-600">
          {create.isError
            ? friendlyError(failure, "Your class isn't finished yet. Try again.")
            : "The last class you started didn't finish saving. If it's listed above, carry on with that one."}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-5">
        {!ready && (
          <p id="class-needs" className="text-sm text-ink-500">
            Needs a name, a subject and at least one lesson day.
          </p>
        )}
        <Button
          type="submit"
          size="lg"
          disabled={!ready}
          loading={saving}
          aria-describedby={ready ? undefined : "class-needs"}
        >
          Continue
        </Button>
      </div>
    </form>
  );
}

async function syllabusProblem(file: File): Promise<string | null> {
  try {
    await uploadSyllabus(file.name.replace(/\.pdf$/i, ""), file);
    return null;
  } catch (err) {
    return `Your class is ready, but the syllabus didn't upload. ${friendlyError(err, "")} You can add it later from Subjects.`;
  }
}
