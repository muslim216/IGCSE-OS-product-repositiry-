import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createSubject, type NewSubject, type Subject } from "../api/groups";
import { Button, Field, Select } from "../components/controls";
import { Modal } from "../components/ui";
import { friendlyError } from "../lib/errors";
import {
  BLANK_SUBJECT,
  NewSubjectOptions,
  OTHER,
  TypedSubject,
  isWholeSubject,
  newSubjectFor,
} from "./start/SubjectFields";

function AddSubjectForm({
  mine,
  onAdded,
  onUpload,
  onCancel,
}: Readonly<{
  mine: readonly Subject[];
  onAdded: (subject: Subject) => void;
  onUpload: () => void;
  onCancel: () => void;
}>) {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState("");
  const [typed, setTyped] = useState<NewSubject>(BLANK_SUBJECT);
  const chosen = newSubjectFor(choice, typed);
  const ready = chosen !== null && isWholeSubject(chosen);

  const add = useMutation({
    mutationFn: createSubject,
    onSuccess: (subject) => {
      // Put on the list at once: until it is there, its id in the address names
      // nothing and the page would fall back to the first subject.
      queryClient.setQueryData<Subject[]>(["subjects"], (old) =>
        old?.some((s) => s.id === subject.id) ? old : [...(old ?? []), subject],
      );
      void queryClient.invalidateQueries({ queryKey: ["subjects"] });
      void queryClient.invalidateQueries({ queryKey: ["onboarding"] });
    },
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Given here and not to the hook, so a tutor who has closed this or gone to
    // another page while it saved is not pulled to the new subject.
    if (ready && !add.isPending) add.mutate(chosen, { onSuccess: onAdded });
  }

  return (
    <form onSubmit={onSubmit}>
      {/* The dialog itself does not scroll, and the typed form is taller than a
          small phone. */}
      <div className="-mx-1 max-h-[60vh] space-y-4 overflow-y-auto px-1 pb-1">
        <Field label="Subject">
          <Select
            value={choice}
            disabled={add.isPending}
            onChange={(e) => setChoice(e.target.value)}
          >
            <option value="" disabled>
              Choose a subject
            </option>
            <NewSubjectOptions mine={mine} choice={choice} />
          </Select>
        </Field>
        {choice === OTHER && (
          <TypedSubject value={typed} onChange={setTyped} disabled={add.isPending} stacked />
        )}
        <p className="text-sm text-ink-500">
          Marks link to topics once its syllabus is here, now or later.{" "}
          <button
            type="button"
            disabled={add.isPending}
            onClick={onUpload}
            className="font-medium text-brand-600 hover:text-brand-700"
          >
            Upload its syllabus instead
          </button>
        </p>
      </div>
      {add.isError && (
        <p role="alert" className="mt-3 text-sm text-risk-600">
          {friendlyError(add.error, "That subject wasn't added. Try again.")}
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={add.isPending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready} loading={add.isPending}>
          Add subject
        </Button>
      </div>
    </form>
  );
}

/** Adds a subject by name, or sends the tutor to the syllabus upload, which makes
 *  one from the document. The form is mounted only while it is open, so it starts
 *  blank each time. */
export default function AddSubjectDialog({
  open,
  onClose,
  ...form
}: Readonly<{
  open: boolean;
  onClose: () => void;
  mine: readonly Subject[];
  onAdded: (subject: Subject) => void;
  onUpload: () => void;
}>) {
  return (
    <Modal open={open} onClose={onClose} title="Add a subject">
      <AddSubjectForm {...form} onCancel={onClose} />
    </Modal>
  );
}
