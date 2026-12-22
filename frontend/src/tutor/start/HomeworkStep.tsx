import { useState, type FormEvent } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GroupDetail } from "../../api/groups";
import { listGroupAssignments, uploadAssignment } from "../../api/homework";
import { Button, Field, FileInput, Input } from "../../components/controls";
import { PageHeader } from "../../components/page";
import { friendlyError } from "../../lib/errors";
import { suggestTitle } from "../../lib/homeworkTitle";
import { START_MUTATION, homeworkMutation, useLastError } from "./mutation";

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
  /** On to the last page, and whether the class already has homework. */
  onSkip: (alreadySet: boolean) => void;
  onSet: (homework: SetHomework) => void;
}>) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [suggested, setSuggested] = useState("");
  const [paper, setPaper] = useState<File | null>(null);
  const [scheme, setScheme] = useState<File | null>(null);
  const [due, setDue] = useState("");
  const set = useMutation({
    mutationKey: homeworkMutation(group.id),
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
    // This class's list is waited for, so the form never opens again without it.
    onSuccess: () => {
      for (const key of ["homework", "classifieds", "today-overview"])
        void queryClient.invalidateQueries({ queryKey: [key] });
      return queryClient.invalidateQueries({ queryKey: ["assignments", group.id] });
    },
  });
  // Counts a save begun here before the tutor went back a step, which this copy
  // of the form knows nothing about: sending again would set it twice.
  const saving = useIsMutating({ mutationKey: START_MUTATION }) > 0;
  // The server's answer to "did I set it already?", for a tutor who comes back.
  const already = useQuery({
    queryKey: ["assignments", group.id],
    queryFn: () => listGroupAssignments(group.id),
  });
  const titles = already.data?.map((a) => a.title) ?? [];
  const alreadySet = !saving && titles.length > 0;
  const failure = useLastError(homeworkMutation(group.id));
  const ready = paper !== null && title.trim() !== "";

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Given here and not to the hook, so a tutor who has gone to another page
    // while it uploaded is not pulled back to this one.
    if (ready && !saving) set.mutate(undefined, { onSuccess: onSet });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <PageHeader
        title="Set the first homework"
        description="Upload your questions and mark scheme. Students hand in photos of their work, Avora marks them, and you check every mark before anyone sees it."
      />
      <output className="block">
        {alreadySet && (
          <p className="rounded-lg bg-surface-muted px-4 py-3 text-sm text-ink-700">
            Already set for this class: {titles.join(", ")}. Anything you add here is another one.
          </p>
        )}
        {!saving && already.isError && (
          <p className="rounded-lg bg-warn-100 px-4 py-3 text-sm text-warn-700">
            We couldn't check whether this class already has homework. If you've set some, look in
            its Homework tab before adding more.
          </p>
        )}
      </output>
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
      {failure && !saving && (
        <p role="alert" className="text-sm text-risk-600">
          {friendlyError(failure, "Couldn't set the homework. Try again.")}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-5">
        <Button
          type="button"
          variant="ghost"
          className="mr-auto"
          disabled={saving || already.isLoading}
          onClick={() => onSkip(alreadySet)}
        >
          {alreadySet ? "Carry on" : "Skip for now"}
        </Button>
        {!ready && (
          <p id="homework-needs" className="text-sm text-ink-500">
            Needs the questions and a title.
          </p>
        )}
        <Button type="button" variant="secondary" disabled={saving} onClick={onBack}>
          Back
        </Button>
        <Button
          type="submit"
          size="lg"
          disabled={!ready}
          loading={saving}
          aria-describedby={ready ? undefined : "homework-needs"}
        >
          Set homework
        </Button>
      </div>
    </form>
  );
}
