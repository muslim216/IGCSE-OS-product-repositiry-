import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { listClassifieds } from "../api/homework";
import { listGroups, listSubjects, type Subject } from "../api/groups";
import { listMocks } from "../api/mocks";
import { listPastPapers } from "../api/pastPapers";
import { LIBRARY_RESOURCE_LIMIT, listMyResources } from "../api/resources";
import { listChapters } from "../api/syllabus";
import { Button, Select } from "../components/controls";
import { PageHeader, SectionSkeleton } from "../components/page";
import { EmptyState, SectionCard } from "../components/ui";
import { friendlyError } from "../lib/errors";
import { KINDS, KIND_LABEL, kindFrom, kindWords, type Kind } from "./library/kinds";
import LibraryTable from "./library/LibraryTable";
import { classifiedRows, paperRows, resourceRows, testRows, type LibraryRow } from "./library/rows";
import UploadMenu from "./library/UploadMenu";

/**
 * Library is the tutor's teaching material, kept in one place as a record: the
 * classifieds homework is built from, the past papers and tests, and the files
 * and recordings shared with classes. It once held eleven entries (papers, mocks,
 * readiness, five setup pages, settings): the owner liked how Classes is set up
 * but not that major parts of the app were "just thrown into Library". So
 * settings and syllabus setup stay out of it (9.3a, 9.3b), and a sentence at the
 * foot points at where syllabuses went so nobody who remembers them here is
 * stranded.
 *
 * The owner then decided (5 Oct 2026, 9.3b) that the shared files and recordings
 * belong here, and T-138 put every kind in one table. This page only reads:
 * adding, fixing and removing stay where they are, and Upload and the names in
 * the table lead there.
 *
 * Each kind is its own query, so one failing says so with a retry and leaves the
 * others on screen. The kind and the subject shown are in the address.
 */
const linkClass = "font-medium text-brand-600 hover:text-brand-700";

interface Loaded {
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  data: unknown;
  refetch: () => unknown;
}

/** Nothing to show, and a failure is why. Rows already on screen win over an
 *  error: a background refetch that fails must not replace a list the tutor is
 *  reading. */
const failed = (query: Loaded) => query.isError && query.data === undefined;

/** Every request the page makes: one for each kind, the subjects, and the
 *  chapters of the subjects that have a classified filed under one. */
function useLibrary() {
  const classifieds = useQuery({
    queryKey: ["classifieds", "library"],
    queryFn: () => listClassifieds(),
  });
  const papers = useQuery({ queryKey: ["past-papers"], queryFn: () => listPastPapers() });
  const tests = useQuery({ queryKey: ["mocks"], queryFn: listMocks });
  const files = useQuery({
    queryKey: ["resources", "library", "file"],
    queryFn: () => listMyResources("file"),
  });
  const recordings = useQuery({
    queryKey: ["resources", "library", "recording"],
    queryFn: () => listMyResources("recording"),
  });
  const subjects = useQuery({ queryKey: ["subjects"], queryFn: listSubjects });
  // The menu's own list, so in the app this is no extra request.
  const groups = useQuery({ queryKey: ["groups"], queryFn: listGroups });
  const filed = (classifieds.data ?? []).filter((c) => c.chapter_id != null);
  const chapters = useQueries({
    queries: [...new Set(filed.map((c) => c.subject_id))].map((id) => ({
      queryKey: ["chapters", id],
      queryFn: () => listChapters(id),
    })),
  });

  const queries: Record<Kind, Loaded> = {
    classifieds,
    "past-papers": papers,
    tests,
    files,
    recordings,
  };
  // Held until their chapters are in, or the list would reorder under the tutor.
  const chaptersPending = chapters.some((q) => q.isPending);
  const rows: Record<Kind, LibraryRow[]> = {
    classifieds: chaptersPending
      ? []
      : classifiedRows(
          classifieds.data ?? [],
          chapters.flatMap((q) => q.data ?? []),
        ),
    "past-papers": paperRows(papers.data ?? [], groups.data),
    tests: testRows(tests.data ?? [], groups.data),
    files: resourceRows(files.data ?? []),
    recordings: resourceRows(recordings.data ?? []),
  };
  const isPending = (kind: Kind) =>
    queries[kind].isPending || (kind === "classifieds" && chaptersPending);
  const isCut = (kind: Kind) =>
    (kind === "files" || kind === "recordings") && rows[kind].length === LIBRARY_RESOURCE_LIMIT;
  return { queries, rows, isPending, isCut, subjects, failedChapters: chapters.filter(failed) };
}

/** The kind and subject in the address. A kind or subject that is not one of
 *  theirs shows everything; while the subjects load the id is taken at its word,
 *  and if they do not, no filter applies, since the menu could not undo it. */
function useFilters(subjects: Loaded & { data: Subject[] | undefined }) {
  const [params, setParams] = useSearchParams();
  const kind = kindFrom(params.get("kind"));
  const asked = Number(params.get("subject")) || null;
  const subject = subjects.data?.find((s) => s.id === asked) ?? null;
  const subjectId = subjects.isPending ? asked : (subject?.id ?? null);

  // Pushed, so Back undoes a filter. The one already showing adds no step.
  function choose(name: "kind" | "subject", value: string, now: string) {
    if (value === now) return;
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next);
  }
  return {
    kind,
    subject,
    subjectId,
    setKind: (value: Kind | null) => choose("kind", value ?? "", kind ?? ""),
    setSubject: (value: string) => choose("subject", value, String(subject?.id ?? "")),
  };
}

function KindFilter({
  kind,
  onPick,
}: Readonly<{ kind: Kind | null; onPick: (kind: Kind | null) => void }>) {
  return (
    <fieldset className="flex min-w-0 flex-wrap gap-x-5">
      <legend className="sr-only">Kind</legend>
      {[null, ...KINDS].map((k) => (
        <button
          key={k ?? "everything"}
          type="button"
          aria-pressed={k === kind}
          onClick={() => onPick(k)}
          className={`avora-press min-h-11 border-b-2 text-sm transition ${
            k === kind
              ? "border-ink-900 font-medium text-ink-900"
              : "border-transparent text-ink-500 hover:text-ink-900 forced-colors:border-b-[Canvas]"
          }`}
        >
          {k ? KIND_LABEL[k] : "Everything"}
        </button>
      ))}
    </fieldset>
  );
}

/** One thing that did not load, said above whatever did. */
function DidNotLoad({ words, queries }: Readonly<{ words: string; queries: Loaded[] }>) {
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-line-strong py-3 text-sm"
    >
      <p className="min-w-0 flex-1 basis-64 text-ink-700">
        <span className="font-medium text-risk-600">{words}</span> {friendlyError(queries[0].error)}
      </p>
      <Button
        variant="secondary"
        size="sm"
        loading={queries.some((q) => q.isFetching)}
        onClick={() => queries.forEach((q) => q.refetch())}
      >
        Try again
      </Button>
    </div>
  );
}

const EMPTY: Record<Kind, { title: string; hint: string; to: string; action: string }> = {
  classifieds: {
    title: "No classifieds yet.",
    hint: "A classified is added when you set homework from a class, by uploading its questions.",
    to: "/tutor/classes",
    action: "Choose a class to set homework",
  },
  "past-papers": {
    title: "No past papers yet.",
    hint: "Add one and every student doing its subject can sit it.",
    to: "/tutor/past-papers",
    action: "Add a past paper",
  },
  tests: {
    title: "No tests yet.",
    hint: "Upload a mock and Avora marks what your students hand in.",
    to: "/tutor/mocks",
    action: "Add a mock",
  },
  files: {
    title: "No files shared yet.",
    hint: "Add one from a class's Materials tab.",
    to: "/tutor/classes",
    action: "Choose a class",
  },
  recordings: {
    title: "No recordings shared yet.",
    hint: "Add one from a class's Materials tab.",
    to: "/tutor/classes",
    action: "Choose a class",
  },
};

function Nothing({
  kind,
  subject,
  cut,
  onAllSubjects,
}: Readonly<{
  kind: Kind | null;
  subject: Subject | null;
  /** Only the newest were looked through, so there may be older ones. */
  cut: boolean;
  onAllSubjects: () => void;
}>) {
  let empty: ReactNode;
  if (subject)
    empty = (
      <EmptyState
        title={
          kind ? `No ${kindWords(kind)} for ${subject.name}.` : `Nothing for ${subject.name} yet.`
        }
        hint={
          cut
            ? `Among the ${LIBRARY_RESOURCE_LIMIT} most recent. There may be older ones.`
            : undefined
        }
        action={
          <Button variant="secondary" size="sm" onClick={onAllSubjects}>
            Show all subjects
          </Button>
        }
      />
    );
  else if (kind)
    empty = (
      <EmptyState
        title={EMPTY[kind].title}
        hint={EMPTY[kind].hint}
        action={
          <Link to={EMPTY[kind].to} className={linkClass}>
            {EMPTY[kind].action}
          </Link>
        }
      />
    );
  else
    empty = (
      <EmptyState
        title="Nothing in your Library yet."
        hint="Your question sheets, past papers, tests, files and recordings are listed here as you add them. Upload shows where each one goes."
      />
    );
  return <SectionCard>{empty}</SectionCard>;
}

/** Where a kind is looked after, for the two with a page of their own. */
const LOOKED_AFTER: Partial<Record<Kind, { to: string; page: string }>> = {
  "past-papers": { to: "/tutor/past-papers", page: "Past papers" },
  tests: { to: "/tutor/mocks", page: "Mocks and tests" },
};

export default function LibraryPage() {
  const library = useLibrary();
  const { queries, subjects, failedChapters } = library;
  const { kind, subject, subjectId, setKind, setSubject } = useFilters(subjects);

  const shown = kind ? [kind] : [...KINDS];
  const failures = shown.filter((k) => failed(queries[k]));
  const pending = shown.filter(library.isPending);
  const rows = shown
    .flatMap((k) => library.rows[k])
    .filter((row) => subjectId === null || row.subjectId === subjectId);
  // "Nothing here" is only said once everything that could be here has answered.
  const settled = pending.length === 0 && (subjectId === null || !subjects.isPending);
  const elsewhere = kind && LOOKED_AFTER[kind];

  function subjectName(id: number): string {
    if (subjects.isPending) return "Loading…";
    if (!subjects.data) return "Subject not loaded";
    return subjects.data.find((s) => s.id === id)?.name ?? "Another subject";
  }

  return (
    <div>
      <PageHeader
        title="Library"
        description="Your question sheets, past papers, tests, files and recordings, in one place."
        actions={<UploadMenu />}
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <KindFilter kind={kind} onPick={setKind} />
        <Select
          aria-label="Subject"
          value={subject?.id ?? ""}
          disabled={!subjects.data}
          onChange={(e) => setSubject(e.target.value)}
          className="sm:max-w-65"
        >
          <option value="">All subjects</option>
          {subjects.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.exam_board} {s.code})
            </option>
          ))}
        </Select>
      </div>
      {/* The table changes without saying so; this does (WCAG 4.1.3). */}
      <output className="sr-only">
        {settled &&
          (kind || subject) &&
          `${rows.length} ${rows.length === 1 ? "item" : "items"} shown`}
      </output>

      {elsewhere && (
        <p className="mb-4 text-sm text-ink-500">
          Add or fix these on their own page.{" "}
          <Link to={elsewhere.to} className={linkClass}>
            Go to {elsewhere.page}
          </Link>
        </p>
      )}

      {failed(subjects) && (
        <DidNotLoad
          words="Your subjects didn't load, so they aren't named here."
          queries={[subjects]}
        />
      )}
      {failures.map((k) => (
        <DidNotLoad key={k} words={`Your ${kindWords(k)} didn't load.`} queries={[queries[k]]} />
      ))}
      {shown.includes("classifieds") && failedChapters.length > 0 && (
        <DidNotLoad
          words="Some chapters didn't load, so not every classified shows its own."
          queries={failedChapters}
        />
      )}

      {rows.length > 0 && <LibraryTable rows={rows} subjectName={subjectName} />}
      {!settled && (
        <div className="py-4">
          <SectionSkeleton rows={3} label="Loading your Library" />
        </div>
      )}
      {settled && rows.length === 0 && failures.length === 0 && (
        <Nothing
          kind={kind}
          subject={subject}
          cut={shown.some(library.isCut)}
          onAllSubjects={() => setSubject("")}
        />
      )}
      {shown.filter(library.isCut).map((k) => (
        <p key={k} className="mt-3 text-[13px] text-ink-500">
          Showing the {LIBRARY_RESOURCE_LIMIT} most recent {kindWords(k)}. Older ones are in each
          class&apos;s Materials tab.
        </p>
      ))}

      <p className="mt-8 text-sm text-ink-500">
        Looking for syllabuses? They are in{" "}
        <Link to="/tutor/subject-setup#syllabus" className={linkClass}>
          Subjects
        </Link>
        .
      </p>
    </div>
  );
}
