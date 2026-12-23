import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import { listSubjects } from "../api/groups";
import {
  getMistakeCategories,
  saveMistakeCategories,
  type MistakeCategories,
  type MistakeCategoryItem,
} from "../api/mistakeCategories";
import { Plus } from "lucide-react";
import { Button, buttonClasses, Field, Input, Select, Textarea } from "../components/controls";
import { ErrorState, PageHeader, SectionSkeleton } from "../components/page";
import { EmptyState, SectionCard, useToast } from "../components/ui";
import { friendlyError } from "../lib/errors";
import SetupState from "./SetupState";
import { useSubjectSetup } from "./SubjectSetupContext";

/**
 * The mistake-category editor — a per-(organization, subject) list the tutor
 * owns, replacing the old five-member `MistakeCategory` enum. A direct copy of
 * the grade-boundary pattern (`GradeBoundariesPage.tsx`): defaults are offered
 * on read and written only on save, so an organization that has never opened
 * this screen has no categories anywhere — not the published five quietly
 * standing in for a decision nobody made.
 *
 * **Draft vs server data (FE-6).** The saved list lives in TanStack Query.
 * `draft` is the row of inputs the tutor is currently editing — legitimate
 * local state, re-seeded from the server value whenever it changes.
 */

interface DraftCategory {
  id: number | null;
  name: string;
  description: string;
  /** Stable across renders, so React tracks a row rather than a position.
   *  Keying by array index means removing a row shifts every row below it onto
   *  a different key, and React reuses those inputs for the shifted content —
   *  which moves a half-typed IME composition, an autofill entry or an undo
   *  history onto the wrong category. A new row has no `id` to key on, so the
   *  key cannot come from the server. */
  key: string;
}

let nextDraftKey = 0;
const draftKey = () => `draft-${nextDraftKey++}`;

function toDraft(categories: MistakeCategoryItem[]): DraftCategory[] {
  return categories.map((c) => ({
    id: c.id ?? null,
    name: c.name,
    description: c.description ?? "",
    key: draftKey(),
  }));
}

function sourceNote(data: MistakeCategories): string {
  if (data.source === "organization") return "Your organisation's mistake categories.";
  // PROD-8/UX-20: nobody has confirmed this list yet. It is the published
  // starting point, pre-filled so the tutor is not made to invent five
  // categories from nothing — but it must never read as though it is already
  // in force, because until it is saved nothing is tagged against any of it.
  return "Nothing set yet. These are the published starting categories, not your organisation's own — save them to make them yours.";
}

export default function MistakeCategoriesPage() {
  const queryClient = useQueryClient();
  const { toast, showToast } = useToast();
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  // Inside Subject setup the page-level picker owns the subject (see
  // SubjectSetupContext); standing alone the page keeps its own.
  const setup = useSubjectSetup();
  const [subjectId, setSubjectId] = useState<number | null>(null);
  const selected = setup ? setup.subjectId : (subjectId ?? subjects.data?.[0]?.id ?? null);

  const categories = useQuery({
    queryKey: ["mistake-categories", selected],
    queryFn: () => getMistakeCategories(selected!),
    enabled: selected !== null,
  });

  // Local edit state, seeded from the server's answer. The server value stays
  // in TanStack Query (FE-6); this is the draft the tutor is typing, which is
  // a different thing from what is stored and is not server data.
  const [draft, setDraft] = useState<DraftCategory[]>([]);
  // Seeded once per subject, not on every query update — the same guard
  // `MarkingRulesPage` carries, and for the same reason it was added there: a
  // refetch is enough to copy the stored list over whatever the tutor has
  // typed and not yet saved, and a window regaining focus is a refetch. These
  // categories are shared by every tutor in an organization, so a colleague
  // saving the same subject in another tab is the ordinary way the server's
  // answer changes mid-edit.
  // State rather than a ref, because the editor below is gated on it. A ref
  // would record which subject the draft belongs to without being able to keep
  // the wrong subject's rows off the screen while it catches up.
  const [hydratedFor, setHydratedFor] = useState<number | null>(null);
  useEffect(() => {
    if (categories.data && hydratedFor !== categories.data.subject_id) {
      setHydratedFor(categories.data.subject_id);
      setDraft(toDraft(categories.data.categories));
    }
  }, [categories.data, hydratedFor]);

  // Focus has to go somewhere deliberate when a row is removed: the button the
  // tutor just pressed stops existing, and a browser drops focus to <body>,
  // which puts a keyboard or screen-reader user back at the top of the page.
  const addButton = useRef<HTMLButtonElement | null>(null);
  const removeRow = (index: number) => {
    setDraft(draft.filter((_, j) => j !== index));
    addButton.current?.focus();
  };

  const save = useMutation({
    // The subject and the rows are handed in by the click, not read from this
    // closure. TanStack Query takes up a new closure in an effect, just after the
    // screen is drawn, so a click in that gap could send the draft from the render
    // before: an empty list, which the API refuses (T-123).
    mutationFn: ({ subject, rows }: { subject: number; rows: DraftCategory[] }) =>
      saveMistakeCategories(
        subject,
        rows.map((c) => ({
          id: c.id ?? undefined,
          name: c.name,
          // Trimmed, so the 400-character check below measures what is
          // actually sent. Sending the raw string let a description of 400
          // content characters plus a trailing newline pass on screen and come
          // back rejected by the API (cubic). The API trims too; agreeing with
          // it is what keeps the two bounds the same bound.
          description: c.description.trim() || undefined,
        })),
      ),
    onSuccess: (data, { subject }) => {
      // The PUT reply carries the same shape as the GET, ids included — write
      // it straight into the cache rather than refetching.
      queryClient.setQueryData(["mistake-categories", subject], data);
      // And adopt it here too. The per-subject hydration guard deliberately
      // ignores query updates, so without this the rows just created would keep
      // `id: null` and the next save would present them as new again. A save is
      // an explicit action, unlike the refetch that guard exists to ignore, so
      // taking what was actually stored is right here and wrong there.
      setHydratedFor(data.subject_id);
      setDraft(toDraft(data.categories));
      queryClient.invalidateQueries({ queryKey: ["onboarding"] });
      showToast("Mistake categories saved.");
    },
  });

  // Mirrors the backend's own checks (schemas/mistake_categories.py) so the
  // tutor sees the reason beside the field rather than a rejected save. The
  // server stays the authority: where the two disagree on something exotic —
  // JS has no exact equivalent of Python's `casefold`, so a pair like "ß"/"ss"
  // is one name to the API and two here — the API refuses and its own message
  // is shown, which is why that message had to stop being generic.
  const trimmedNames = draft.map((c) => c.name.trim());
  const folded = trimmedNames.map((n) => n.toLowerCase());
  /** Why this row's name cannot be saved, in the tutor's words, or null.
   *
   *  Per row rather than per page: a list of forty categories with one page
   *  footnote saying "every category needs a name" does not say which one, and
   *  a screen reader reaching a disabled Save has nothing tying it to a field.
   *  Each message is attached to its own input with `aria-describedby` (cubic).
   */
  const nameError = (i: number): string | null => {
    if (draft[i].name.length > 60) return "Name must be 60 characters or fewer.";
    if (trimmedNames[i].length === 0) return "Every category needs a name.";
    if (folded.some((n, j) => j !== i && n === folded[i]))
      return "Each category name can appear only once.";
    return null;
  };
  // Measured on what is actually sent, which is the trimmed string.
  const descriptionError = (i: number): string | null =>
    draft[i].description.trim().length > 400
      ? "Description must be 400 characters or fewer."
      : null;

  const tooMany = draft.length > 40;
  const invalid =
    draft.length === 0 ||
    tooMany ||
    draft.some((_, i) => nameError(i) !== null || descriptionError(i) !== null);

  const header = (
    <PageHeader
      title="Mistake categories"
      meta={<SetupState item="mistake_categories" />}
      description="The words used to sort what went wrong on a marked answer. These are your organisation's own — nothing forces every tutor of every subject to sort mistakes the same way."
      back={{ to: "/tutor/subject-setup", label: "Subject setup" }}
    />
  );

  if (subjects.isLoading) {
    return (
      <div>
        {header}
        <SectionSkeleton rows={4} label="Loading your subjects" />
      </div>
    );
  }
  // A failed load is not an empty list. Telling a tutor whose subjects simply
  // did not arrive that they have none sends them off to add a syllabus they
  // already have, and hides the fact that anything went wrong (PROD-2, UX-19).
  if (subjects.isError) {
    return (
      <div>
        {header}
        <ErrorState error={subjects.error} onRetry={() => subjects.refetch()} />
      </div>
    );
  }
  if (!subjects.data || subjects.data.length === 0) {
    return (
      <div>
        {header}
        <SectionCard>
          <EmptyState
            title="No subjects yet."
            hint="Mistake categories are set per subject — add a syllabus first."
          />
        </SectionCard>
      </div>
    );
  }

  // The server's own reason for a rejected save, not a generic one. "Refresh
  // the page to try again" is wrong advice for a rejected save, and it is the
  // wrong advice precisely when the tutor most needs the real message — a stale
  // row, or a rule the checks below did not mirror. A stale row arrives as a
  // 404 whose detail names it, which friendlyError would replace with its
  // generic "couldn't find that", so that one is passed through as written.
  const saveError =
    save.error instanceof ApiError && save.error.status === 404 && save.error.message
      ? save.error.message
      : friendlyError(save.error, "Your categories didn't save. Try again.");

  return (
    <div className="max-w-3xl">
      {header}

      <div className="space-y-6">
        {!setup && (
          <Field label="Subject" className="max-w-sm">
            <Select value={selected ?? ""} onChange={(e) => setSubjectId(Number(e.target.value))}>
              {subjects.data.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.exam_board} {s.code})
                </option>
              ))}
            </Select>
          </Field>
        )}

        {/* The editor appears only once the *draft* belongs to the selected
            subject — not merely once the query's answer does. Switching to a
            subject already in the cache renders its data synchronously, while
            `draft` still holds the previous subject's rows until the effect above
            runs: one render with Save enabled, pointed at the new subject,
            carrying the old subject's list. Gating on the loaded data's
            `subject_id` passed in exactly that render, because the data had
            already arrived and only the draft was behind (cubic). */}
        {categories.isError ? (
          // Before the hydration gate, not after: a failed load never hydrates,
          // so testing it second would leave the skeleton pulsing forever with
          // nothing saying the request had failed.
          <ErrorState error={categories.error} onRetry={() => categories.refetch()} />
        ) : categories.isLoading || !categories.data || hydratedFor !== selected ? (
          <SectionCard>
            <SectionSkeleton rows={5} label="Loading mistake categories" />
          </SectionCard>
        ) : (
          <SectionCard className="space-y-4">
            {categories.data.source === "none" ? (
              // <output> rather than a div with role="status": it carries that
              // role implicitly and is announced by assistive tech that does not
              // honour the attribute on a generic element (SonarCloud).
              <output className="block rounded-lg bg-warn-100 p-3 text-sm text-warn-700">
                {sourceNote(categories.data)}
              </output>
            ) : (
              <p className="text-sm text-ink-500">{sourceNote(categories.data)}</p>
            )}

            <ul className="space-y-3">
              {draft.map((category, i) => (
                <li
                  key={category.key}
                  className="space-y-2 rounded-lg border border-line bg-canvas p-3"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex-1 space-y-2">
                      <label htmlFor={`category-name-${category.key}`} className="sr-only">
                        Category {i + 1} name
                      </label>
                      <Input
                        id={`category-name-${category.key}`}
                        aria-invalid={nameError(i) !== null}
                        aria-describedby={
                          nameError(i) !== null ? `category-name-error-${category.key}` : undefined
                        }
                        value={category.name}
                        onChange={(e) =>
                          setDraft(
                            draft.map((c, j) => (i === j ? { ...c, name: e.target.value } : c)),
                          )
                        }
                        placeholder="Category name"
                        className="font-medium"
                      />
                      <label htmlFor={`category-description-${category.key}`} className="sr-only">
                        Description for {category.name || `category ${i + 1}`}
                      </label>
                      <Textarea
                        id={`category-description-${category.key}`}
                        aria-invalid={descriptionError(i) !== null}
                        aria-describedby={
                          descriptionError(i) !== null
                            ? `category-description-error-${category.key}`
                            : undefined
                        }
                        value={category.description}
                        onChange={(e) =>
                          setDraft(
                            draft.map((c, j) =>
                              i === j ? { ...c, description: e.target.value } : c,
                            ),
                          )
                        }
                        placeholder="Description (optional) — the AI reads this when it tags a mistake with this category"
                        rows={2}
                      />
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => removeRow(i)}>
                      Remove<span className="sr-only"> {category.name || `category ${i + 1}`}</span>
                    </Button>
                  </div>
                  {nameError(i) && (
                    <p id={`category-name-error-${category.key}`} className="text-sm text-risk-600">
                      {nameError(i)}
                    </p>
                  )}
                  {descriptionError(i) && (
                    <p
                      id={`category-description-error-${category.key}`}
                      className="text-sm text-risk-600"
                    >
                      {descriptionError(i)}
                    </p>
                  )}
                </li>
              ))}
            </ul>

            {draft.length === 0 && (
              <p className="text-sm text-ink-500">Add at least one category before saving.</p>
            )}
            {/* Empty and duplicate names used to be reported here, as page
                footnotes that never said which row was wrong. They are on the
                rows now. This one stays: it is about the list, not a field. */}
            {tooMany && <p className="text-sm text-risk-600">You can have up to 40 categories.</p>}

            <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
              {/* A plain <button> with the shared classes rather than <Button>:
                  removing a row focuses this one, and <Button> takes no ref. */}
              <button
                type="button"
                ref={addButton}
                onClick={() =>
                  setDraft([...draft, { id: null, name: "", description: "", key: draftKey() }])
                }
                disabled={draft.length >= 40}
                className={buttonClasses("ghost", "md")}
              >
                <Plus aria-hidden className="h-4 w-4" />
                Add a category
              </button>
              <span className="flex-1" />
              <Button
                onClick={() => save.mutate({ subject: selected!, rows: draft })}
                disabled={invalid}
                loading={save.isPending}
              >
                Save categories
              </Button>
            </div>

            {save.isError && (
              <p className="text-sm text-risk-600" role="alert">
                {saveError}
              </p>
            )}
          </SectionCard>
        )}
      </div>
      {toast}
    </div>
  );
}
