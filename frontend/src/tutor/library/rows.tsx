import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Group } from "../../api/groups";
import {
  classifiedFilePath,
  classifiedMarkSchemePath,
  type ListedClassified,
} from "../../api/homework";
import { mockMarkSchemePath, type Mock } from "../../api/mocks";
import { pastPaperMarkSchemePath, type PastPaper } from "../../api/pastPapers";
import { isSafeHttpUrl, resourceFilePath, type LibraryResource } from "../../api/resources";
import type { Chapter } from "../../api/syllabus";
import { AuthFileLink } from "../../components/AuthFile";
import { formatDate } from "../../lib/dates";
import { nameOf } from "../PastPapersPage";
import type { Kind } from "./kinds";

/** One line of the Library's table. A fact left out does not apply to its kind:
 *  a recording has no mark scheme to be missing. One that applies but is not
 *  known is said in words, never as 0 (PROD-2). */
export interface LibraryRow {
  key: string;
  kind: Kind;
  subjectId: number;
  name: ReactNode;
  /** What it is, under its name. */
  about: string;
  chapter?: ReactNode;
  questions?: ReactNode;
  scheme?: ReactNode;
  usedIn: ReactNode;
}

const linkClass = "font-medium text-brand-600 hover:text-brand-700";
const muted = (words: string) => <span className="text-ink-500">{words}</span>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const MISSING = <span className="text-warn-700">Missing</span>;

function markScheme(attached: boolean, path: string, title: string, none: ReactNode = MISSING) {
  return attached ? (
    <AuthFileLink
      path={path}
      label="Attached"
      ariaLabel={`Attached, open mark scheme for ${title}`}
    />
  ) : (
    none
  );
}

/** "26 · 82 marks" for one that has been read. */
function questionCount(count: number, marks: number | null) {
  return marks ? `${count} · ${marks} marks` : String(count);
}
const UNREADABLE = <span className="text-risk-600">Couldn&apos;t be read</span>;
const READING = muted("Still being read");

/* ------------------------------------------------------------- classifieds */

const chapterOf = (c: ListedClassified, chapters: Map<number, Chapter>) =>
  c.chapter_id == null ? undefined : chapters.get(c.chapter_id);

/** Filed as they were on the old shelf: by subject, then by chapter in the order
 *  it is taught (`position`, not the code), then the ones in no chapter. */
function inTeachingOrder(rows: ListedClassified[], chapters: Map<number, Chapter>) {
  const subjects = [...new Set(rows.map((c) => c.subject_id))];
  const place = (c: ListedClassified) => chapterOf(c, chapters)?.position ?? Infinity;
  return [...rows].sort((a, b) => {
    const bySubject = subjects.indexOf(a.subject_id) - subjects.indexOf(b.subject_id);
    if (bySubject !== 0) return bySubject;
    return place(a) === place(b) ? 0 : place(a) - place(b);
  });
}

/** `chapters` is every chapter that loaded. A subject with none on the page says
 *  nothing about chapters, rather than "none set" on every row of it. */
export function classifiedRows(classifieds: ListedClassified[], chapters: Chapter[]): LibraryRow[] {
  const byId = new Map(chapters.map((c) => [c.id, c]));
  const filed = new Set(
    classifieds.filter((c) => chapterOf(c, byId) !== undefined).map((c) => c.subject_id),
  );
  return inTeachingOrder(classifieds, byId).map((c) => {
    const chapter = chapterOf(c, byId);
    const noChapter = filed.has(c.subject_id) ? "No chapter set" : undefined;
    return {
      key: `classified-${c.id}`,
      kind: "classifieds",
      subjectId: c.subject_id,
      name: (
        <AuthFileLink
          path={classifiedFilePath(c.id)}
          label={c.title}
          ariaLabel={`Open questions for ${c.title}`}
        />
      ),
      about: `Classified · Added ${formatDate(c.created_at)}`,
      chapter: chapter ? `${chapter.code} ${chapter.title}` : noChapter,
      // No count: questions are read from the part a homework sets, not the whole file.
      // Not "Missing": a classified may have its answers in the same file.
      scheme: markScheme(
        Boolean(c.mark_scheme_name),
        classifiedMarkSchemePath(c.id),
        c.title,
        muted("No separate file"),
      ),
      usedIn:
        c.used_in.length === 0
          ? muted("Not used in your classes")
          : c.used_in.map((use) => (
              <span key={use.group_id} className="block">
                <Link to={`/tutor/groups/${use.group_id}/homework`} className={linkClass}>
                  {use.group_name}
                </Link>
                {muted(` · ${plural(use.homework_count, "piece", "pieces")} of homework`)}
              </span>
            )),
    };
  });
}

/* ------------------------------------------------- past papers, and tests */

function paperQuestions(p: PastPaper) {
  if (p.extraction_error) return UNREADABLE;
  return p.question_count > 0 ? questionCount(p.question_count, p.total_marks) : READING;
}

/** A past paper belongs to a subject, so every class doing it can sit it. */
function openToSubject(subjectId: number, groups: Group[] | undefined) {
  if (!groups) return muted("Every class doing the subject");
  const mine = groups.filter((g) => g.subject.id === subjectId);
  if (mine.length === 0) return muted("No class does this subject");
  return mine.map((g) => (
    <span key={g.id} className="block">
      <Link to={`/tutor/groups/${g.id}/past-papers`} className={linkClass}>
        {g.name}
      </Link>
      {muted(" · open to the class")}
    </span>
  ));
}

export function paperRows(papers: PastPaper[], groups: Group[] | undefined): LibraryRow[] {
  return papers.map((p) => ({
    key: `paper-${p.id}`,
    kind: "past-papers",
    subjectId: p.subject_id,
    name: (
      <Link to={`/tutor/past-papers#paper-${p.id}`} className={linkClass}>
        {nameOf(p)}
      </Link>
    ),
    about: "Past paper",
    questions: paperQuestions(p),
    scheme: markScheme(Boolean(p.mark_scheme_name), pastPaperMarkSchemePath(p.id), nameOf(p)),
    usedIn: openToSubject(p.subject_id, groups),
  }));
}

function mockQuestions(m: Mock) {
  if (m.status === "extraction_failed") return UNREADABLE;
  if (m.status === "extracting") return READING;
  return m.question_count > 0
    ? questionCount(m.question_count, m.total_marks)
    : muted("None were read");
}

export function testRows(mocks: Mock[], groups: Group[] | undefined): LibraryRow[] {
  return mocks.map((m) => ({
    key: `mock-${m.id}`,
    kind: "tests",
    subjectId: m.subject_id,
    name: (
      <Link to={`/tutor/mocks/${m.id}`} className={linkClass}>
        {m.title}
      </Link>
    ),
    about: m.type === "test" ? "Class test" : "Mock",
    questions: mockQuestions(m),
    scheme: markScheme(Boolean(m.mark_scheme_name), mockMarkSchemePath(m.id), m.title),
    usedIn:
      m.group_id === null ? (
        muted("Not open to a class yet")
      ) : (
        <Link to={`/tutor/groups/${m.group_id}/tests`} className={linkClass}>
          {groups?.find((g) => g.id === m.group_id)?.name ?? "A class"}
        </Link>
      ),
  }));
}

/* ------------------------------------------- shared files, and recordings */

function resourceName(r: LibraryResource): ReactNode {
  if (r.kind === "file")
    return (
      <AuthFileLink path={resourceFilePath(r.id)} label={r.title} ariaLabel={`Open ${r.title}`} />
    );
  if (!isSafeHttpUrl(r.url)) return <span className="font-medium text-ink-900">{r.title}</span>;
  return (
    <a
      href={r.url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`Watch ${r.title}`}
      className={linkClass}
    >
      {r.title}
    </a>
  );
}

export function resourceRows(resources: LibraryResource[]): LibraryRow[] {
  return resources.map((r) => {
    const isFile = r.kind === "file";
    const unsafe = !isFile && !isSafeHttpUrl(r.url);
    return {
      key: `resource-${r.id}`,
      kind: isFile ? "files" : "recordings",
      subjectId: r.subject_id,
      name: resourceName(r),
      about: `${isFile ? "File" : "Recording"} · Shared ${formatDate(r.created_at)}${
        unsafe ? " · Link not available" : ""
      }`,
      usedIn: (
        <Link to={`/tutor/groups/${r.group_id}/materials`} className={linkClass}>
          {r.group_name}
        </Link>
      ),
    };
  });
}
