import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { GroupDetail } from "../../api/groups";
import { uploadAssignment } from "../../api/homework";
import { Button, Field, FileInput, Input } from "../../components/controls";
import { PageHeader } from "../../components/page";
import { friendlyError } from "../../lib/errors";
import { suggestTitle } from "../../lib/homeworkTitle";
import { START_MUTATION } from "./mutation";

const ACCEPT = "application/pdf,image/*,.heic,.heif";

export interface SetHomework {
  title: string;
  dueAt: string | null;
}

/** Step 3. The four things a first homework needs. Everything else about it is
 *  on the full Set homework page, which this one does not replace. */
export default function HomeworkStep({
  group,
  onBack,
  onSkip,
  onSet,
}: Readonly<{
  group: GroupDetail;
  onBack: () => void;
  onSkip: () => void;
  onSet: (homework: SetHomework) => void;
}>) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [suggested, setSuggested] = useState("");
  const [paper, setPaper] = useState<File | null>(null);
  const [scheme, setScheme] = useState<File | null>(null);
  const [due, setDue] = useState("");
  const set = useMutation({
    mutationKey: START_MUTATION,
    mutationFn: async () => {
      const dueAt = due ? new Date(due).toISOString() : null;
      await uploadAssignment({
        group_id: group.id,
        file: paper!,
        mark_scheme: scheme,
        title: title.trim(),
        due_at: dueAt,
        question_range: null,
        chapter_id: null,
        notes: "",
      });
      return { title: title.trim(), dueAt };
    },
    onSuccess: () => {
      for (const key of ["homework", "assignments", "classifieds", "today-overview"])
        void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  const ready = paper !== null && title.trim() !== "";

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Given here and not to the hook, so a tutor who has gone to another page
    // while it uploaded is not pulled back to this one.
    if (ready && !set.isPending) set.mutate(undefined, { onSuccess: onSet });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <PageHeader
        title="Set the first homework"
        description="Upload your questions and mark scheme. Students hand in photos of their work, Avora marks them, and you check every mark before anyone sees it."
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Questions">
          <FileInput
            accept={ACCEPT}
            prompt="Choose the questions"
            hint="PDF or photo. Just the pages they need."
            onFiles={(files) => {
              const file = files[0] ?? null;
              setPaper(file);
              if (title === "" || title === suggested) {
                const next = file ? suggestTitle(file.name) : "";
                setTitle(next);
                setSuggested(next);
              }
            }}
          />
        </Field>
        <Field label="Mark scheme" optional>
          <FileInput
            accept={ACCEPT}
            prompt="Choose the mark scheme"
            hint="Avora marks better with one."
            onFiles={(files) => setScheme(files[0] ?? null)}
          />
        </Field>
        <Field label="Title" hint="Students see this.">
          <Input
            value={title}
            maxLength={255}
            placeholder="e.g. Energetics homework"
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="Due" optional>
          <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
      </div>
      {set.isError && (
        <p role="alert" className="text-sm text-risk-600">
          {friendlyError(set.error, "Couldn't set the homework. Try again.")}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-5">
        <Button
          type="button"
          variant="ghost"
          className="mr-auto"
          disabled={set.isPending}
          onClick={onSkip}
        >
          Skip for now
        </Button>
        {!ready && (
          <p id="homework-needs" className="text-sm text-ink-500">
            Needs the questions and a title.
          </p>
        )}
        <Button type="button" variant="secondary" disabled={set.isPending} onClick={onBack}>
          Back
        </Button>
        <Button
          type="submit"
          size="lg"
          disabled={!ready}
          loading={set.isPending}
          aria-describedby={ready ? undefined : "homework-needs"}
        >
          Set homework
        </Button>
      </div>
    </form>
  );
}
