import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { listGroups, listSubjects, type Subject } from "../api/groups";
import { listChapters } from "../api/syllabus";
import { Button, Select } from "../components/controls";
import { ErrorState, PageHeader, SectionSkeleton } from "../components/page";
import { EmptyState, SectionCard } from "../components/ui";
import { ITEM_SECTIONS, shortState, useOnboarding } from "../lib/onboarding";
import AddSubjectDialog from "./AddSubjectDialog";
import GradeBoundariesPage from "./GradeBoundariesPage";
import MarkingRulesPage from "./MarkingRulesPage";
import MistakeCategoriesPage from "./MistakeCategoriesPage";
import PreferencesPage from "./PreferencesPage";
import { Section, SectionedLayout, focusSection, type SectionItem } from "./SectionedPage";
import SyllabusUploadPage from "./SyllabusUploadPage";
import { SubjectSetupContext } from "./SubjectSetupContext";
import TeachingGuidancePage from "./TeachingGuidancePage";

/**
 * Everything that belongs to a subject, in one place (9.3a, owner decision
 * 2026-10-05): the syllabus that creates it, its grade boundaries, teaching
 * guidance, marking rules, mistake categories and readiness preferences. These
 * were sections of Settings, each with its own "Subject" picker; the tutor now
 * chooses the subject once, at the top, and every section shows it.
 *
 * Each section is still its former page composed in whole (EmbeddedPageContext
 * turns its PageHeader into a section heading); they read the subject from
 * SubjectSetupContext. The choice lives in the URL (`?subject=<id>`) so a link
 * can open a given subject and a reload keeps it; an absent or unknown id means
 * the first subject. The Syllabus section is not filtered by it, because it is
 * how a subject is created.
 *
 * Sections are keyed on the subject so each remounts when it changes: an
 * unsaved draft, a chosen file or an open dialog belongs to the subject it was
 * made for and must not be carried onto another. Opening another section of the
 * same subject keeps them (`SectionedLayout`).
 */
export const SUBJECT_SETUP_SECTIONS = [
  { id: "syllabus", label: "Syllabus" },
  { id: "boundaries", label: "Grade boundaries" },
  { id: "teaching-guidance", label: "Teaching guidance" },
  { id: "marking-rules", label: "How you mark" },
  { id: "mistake-categories", label: "Types of mistake" },
  { id: "preferences", label: "Preferences" },
] as const;

/** Preferences holds several settings and the server says how only one of them
 *  stands, so the list says nothing of it; the section itself does. */
const STATED = new Set(["boundaries", "teaching-guidance", "marking-rules", "mistake-categories"]);

/** The sections with how each stands for this subject, where that is known. A
 *  list still loading, or one that failed, adds no words. */
function useSectionStates(subjectId: number | null): SectionItem[] {
  const onboarding = useOnboarding();
  const chapters = useQuery({
    queryKey: ["chapters", subjectId],
    queryFn: () => listChapters(subjectId!),
    enabled: subjectId !== null,
  });
  const states = new Map<string, string | undefined>();
  if (chapters.data) {
    const n = chapters.data.length;
    const counted = `${n} ${n === 1 ? "chapter" : "chapters"}`;
    states.set("syllabus", n === 0 ? "No chapters yet" : counted);
  }
  const subject = onboarding.data?.subjects.find((s) => s.subject_id === subjectId);
  for (const item of subject?.items ?? []) {
    const section = ITEM_SECTIONS[item.key];
    if (STATED.has(section)) states.set(section, shortState(item));
  }
  return SUBJECT_SETUP_SECTIONS.map((s) => ({ ...s, state: states.get(s.id) }));
}

const listed = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** "Used by Year 10 Chemistry and Year 12 Chemistry". */
function UsedBy({ subjectId }: Readonly<{ subjectId: number }>) {
  // The menu's own list, so in the app this is no extra request.
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups });
  const mine = groups.data?.filter((g) => g.subject.id === subjectId).map((g) => g.name);
  let words = "Loading its classes…";
  if (mine)
    words =
      mine.length > 0 ? `Used by ${listed.format(mine)}` : "Not used by any of your classes yet";
  else if (groups.isError) words = "The classes that use it didn't load.";
  return <span className="text-ink-500">{words}</span>;
}

const nameAndCode = (s: Subject) => (s.code ? `${s.name} (${s.code})` : s.name);

export default function SubjectSetupPage() {
  const navigate = useNavigate();
  const { search, hash } = useLocation();
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(false);

  // The same query and key every subject page already uses: one cached request.
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  const list = subjects.data;

  const requested = Number(params.get("subject"));
  const subjectId =
    list && list.length > 0 ? (list.find((s) => s.id === requested) ?? list[0]).id : null;

  // Pin the resolved subject in the URL. Left implicit, "the first subject"
  // moves when a newly applied syllabus sorts ahead of it, and the page would
  // switch subject under the tutor and drop every section's unsaved draft.
  useEffect(() => {
    if (subjectId !== null && subjectId !== requested) {
      navigate({ search: `?subject=${subjectId}`, hash }, { replace: true });
    }
  }, [subjectId, requested, navigate, hash]);

  // A section's save in flight belongs to the subject it was started for.
  // Changing subject remounts the section, so its confirmation or error would
  // land nowhere. The pages locked their own picker for this; the lock moves up.
  const saving = useIsMutating() > 0;

  const shown = list?.find((s) => s.id === subjectId);

  const context = useMemo(
    () => ({
      subjectId,
      // Replace, not push: stepping through subjects should not fill the
      // history. The hash is kept so the tutor stays on the section they are in.
      setSubjectId: (id: number) => navigate({ search: `?subject=${id}`, hash }, { replace: true }),
    }),
    [subjectId, navigate, hash],
  );

  // Failed and empty are different facts (PROD-2): a retry and a next step. In
  // both the subject sections have nothing to show, so only the Syllabus section
  // follows, which is where a subject comes from.
  // A refresh that fails keeps the subjects already here, and what is typed in them.
  const noSubjects = list === undefined ? subjects.isError : list.length === 0;
  const stated = useSectionStates(subjectId);
  const sections = noSubjects ? stated.slice(0, 1) : stated;

  return (
    <div>
      <PageHeader
        eyebrow={shown && "Subjects"}
        title={shown ? nameAndCode(shown) : "Subjects"}
        meta={shown && <UsedBy subjectId={shown.id} />}
        description={
          shown &&
          "Everything here is for this subject, except your list of syllabuses and your settings for all subjects."
        }
        actions={
          list && (
            <>
              {list.length > 0 && (
                <Select
                  aria-label="Subject"
                  className="w-auto min-w-0 max-w-full sm:max-w-80"
                  value={subjectId ?? ""}
                  disabled={saving}
                  onChange={(e) => context.setSubjectId(Number(e.target.value))}
                >
                  {list.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.exam_board} {s.code})
                    </option>
                  ))}
                </Select>
              )}
              <Button
                variant="secondary"
                // Adding one opens it, so it waits for a save as the menu does.
                // aria-disabled, not disabled, or closing the dialog could not
                // give the focus back.
                aria-disabled={saving || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={() => {
                  if (!saving) setAdding(true);
                }}
              >
                Add a subject
              </Button>
            </>
          )
        }
      />

      {/* The sections below remount without naming the subject; this says which
          one they now show to someone who cannot see the picker (WCAG 4.1.3). */}
      <p role="status" className="sr-only">
        {shown ? `Showing ${shown.name} (${shown.exam_board} ${shown.code})` : ""}
      </p>

      {subjects.isLoading && (
        <div className="mb-6">
          <SectionSkeleton rows={1} label="Loading your subjects" />
        </div>
      )}
      {subjects.isError && !list && (
        <div className="mb-6">
          <ErrorState error={subjects.error} onRetry={() => subjects.refetch()} />
        </div>
      )}
      {list?.length === 0 && (
        <SectionCard className="mb-6">
          <EmptyState
            title="No subjects yet."
            hint="Add one by name, or add a syllabus below and apply it."
          />
        </SectionCard>
      )}

      <SubjectSetupContext.Provider value={context}>
        <SectionedLayout label="Subject sections" sections={sections}>
          <Section id="syllabus" label="Syllabus">
            <SyllabusUploadPage />
          </Section>
          {!noSubjects && (
            <>
              <Section id="boundaries" label="Grade boundaries">
                <GradeBoundariesPage key={subjectId} />
              </Section>
              <Section id="teaching-guidance" label="Teaching guidance">
                <TeachingGuidancePage key={subjectId} />
              </Section>
              <Section id="marking-rules" label="How you mark">
                <MarkingRulesPage key={subjectId} />
              </Section>
              <Section id="mistake-categories" label="Types of mistake">
                <MistakeCategoriesPage key={subjectId} />
              </Section>
              <Section id="preferences" label="Preferences">
                <PreferencesPage key={subjectId} />
              </Section>
            </>
          )}
        </SectionedLayout>
      </SubjectSetupContext.Provider>

      <AddSubjectDialog
        open={adding}
        onClose={() => setAdding(false)}
        mine={list ?? []}
        onAdded={(subject) => {
          setAdding(false);
          context.setSubjectId(subject.id);
        }}
        onUpload={() => {
          setAdding(false);
          navigate({ search, hash: "#syllabus" });
          // Once the dialog has given the focus back to its button: with the
          // syllabus already open, nothing else would move it.
          requestAnimationFrame(() => focusSection("syllabus"));
        }}
      />
    </div>
  );
}
