import { Fragment } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { X } from "lucide-react";
import { topicEvidence, type ReadinessSummary, type TopicEvidence } from "../../api/readiness";
import { studentMistakes, type MistakeTally, type StudentMistakeRollup } from "../../api/students";
import {
  ESTIMATE_BADGE,
  LOW_CONFIDENCE_BADGE,
  SubjectReadinessCard,
} from "../../components/ReadinessView";
import CustomCriteriaPanel from "../../components/CustomCriteriaPanel";
import AttendancePanel from "../../components/AttendancePanel";
import { ABSENT, sourceLabel } from "../../lib/labels";
import { Feather } from "../../components/drawings";
import { EmptyState, SectionCard } from "../../components/ui";
import { Button } from "../../components/controls";
import { SectionSkeleton } from "../../components/page";
import { formatDate } from "../../lib/dates";
import ContactBox from "./ContactBox";
import StudentFacts from "./StudentFacts";
import { RecentWork } from "./StudentHomework";

export default function SummaryTab({
  studentId: sid,
  readiness: r,
  selectedTopic,
  setSelectedTopic,
  workPath,
  accountPath,
}: Readonly<{
  studentId: number;
  readiness: ReadinessSummary;
  selectedTopic: number | null;
  setSelectedTopic: (id: number | null) => void;
  /** All work, and Account and data, for this student. */
  workPath: string;
  accountPath: string;
}>) {
  const evidence = useQuery({
    queryKey: ["topic-evidence", sid, selectedTopic],
    queryFn: () => topicEvidence(sid, selectedTopic!),
    enabled: selectedTopic !== null,
  });

  // The subject whose card holds the open topic. A refresh can drop the topic
  // from every card, and the panel then stays under the last one until closed.
  const opened =
    selectedTopic === null
      ? undefined
      : (r.subjects.find((s) =>
          [...s.topics, ...s.weak_topics].some((t) => t.topic_id === selectedTopic),
        ) ?? r.subjects.at(-1));

  return (
    <div className="space-y-6">
      <StudentFacts readiness={r} />

      <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 space-y-6">
          {/* Stacked: side by side left a single subject at half width. */}
          {r.subjects.map((s) => (
            <Fragment key={s.subject_id}>
              <SubjectReadinessCard subject={s} onTopicClick={setSelectedTopic} />
              {/* Right under the card it explains, so a click on a topic opens
                  its evidence where the tutor is looking. */}
              {s === opened && (
                <EvidencePanel evidence={evidence} onClose={() => setSelectedTopic(null)} />
              )}
            </Fragment>
          ))}
          {r.subjects.length === 0 && (
            <SectionCard>
              <EmptyState
                art={<Feather score={null} />}
                title="No readiness yet"
                hint="Readiness appears once this student's work is marked."
              />
            </SectionCard>
          )}
          <RecentWork studentId={sid} allWork={workPath} />
        </div>
        <ContactBox studentId={sid} change={accountPath} />
      </div>

      {/* Beside readiness, never in it (AV-33). */}
      <AttendancePanel studentId={sid} />

      {/* Beside readiness, never in it (owner decision 6). */}
      <CustomCriteriaPanel studentId={sid} editable />

      {/* One per subject, each named: a single section fed by one subject would
          silently omit every other subject the student takes (PROD-2). */}
      {r.subjects.map((s) => (
        <MistakeRollupSection
          key={s.subject_id}
          studentId={sid}
          subjectId={s.subject_id}
          subjectName={s.subject_name}
        />
      ))}
    </div>
  );
}

function EvidencePanel({
  evidence,
  onClose,
}: Readonly<{ evidence: UseQueryResult<TopicEvidence>; onClose: () => void }>) {
  return (
    <SectionCard>
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg text-ink-900">
          {evidence.data ? (
            <>
              Behind the score: {evidence.data.topic_title}
              <span className="ml-2 font-sans text-sm text-ink-500">
                {evidence.data.topic_code}
              </span>
            </>
          ) : (
            "Behind the score"
          )}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Close the work behind this score"
          onClick={onClose}
        >
          <X aria-hidden className="h-4 w-4" />
          Close
        </Button>
      </div>
      <EvidenceBody evidence={evidence} />
    </SectionCard>
  );
}

function EvidenceBody({ evidence }: Readonly<{ evidence: UseQueryResult<TopicEvidence> }>) {
  if (evidence.isLoading) {
    return (
      <div className="mt-3">
        <SectionSkeleton rows={3} label="Loading the work behind this score" />
      </div>
    );
  }
  if (evidence.isError || !evidence.data) {
    // A retry here rather than "refresh the page", which would also
    // close this panel and drop the topic the tutor had opened.
    return (
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <p role="alert" className="text-sm text-ink-500">
          {ABSENT.loadFailedRetry}
        </p>
        <Button
          variant="secondary"
          size="sm"
          loading={evidence.isFetching}
          onClick={() => evidence.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  }
  const d = evidence.data;
  return (
    <>
      <p className="mt-1 text-sm text-ink-500">
        {d.score === null
          ? "Not enough data yet"
          : [
              `Readiness ${Math.round(d.score)}%`,
              d.confidence === "low" && LOW_CONFIDENCE_BADGE.toLowerCase(),
              d.tutor_estimate && ESTIMATE_BADGE.toLowerCase(),
            ]
              .filter(Boolean)
              .join(" · ")}
      </p>
      <ul className="mt-3 divide-y divide-line text-sm">
        {d.evidence.map((e) => (
          <li
            key={`${e.source_type}|${e.occurred_at}|${e.label ?? ""}|${e.score_pct}`}
            className="flex items-center justify-between gap-3 py-2"
          >
            <span className="min-w-0 text-ink-700">
              {e.label ?? sourceLabel(e.source_type)}{" "}
              <span className="text-xs text-ink-500">({sourceLabel(e.source_type)})</span>
            </span>
            <span className="flex shrink-0 items-center gap-3 tabular-nums">
              <span className="text-ink-900">{Math.round(e.score_pct)}%</span>
              <span className="text-xs text-ink-500">{formatDate(e.occurred_at)}</span>
            </span>
          </li>
        ))}
        {d.evidence.length === 0 && <li className="py-2 text-ink-500">Nothing marked yet.</li>}
      </ul>
    </>
  );
}

/* The mistake rollup (4.4).

   Two failures this section exists to not commit. First, a student nobody has
   examined must never read as flawless: `analysed_questions === 0` is absence
   and is rendered as absence, never as "0 mistakes" and never as an empty
   table (PROD-2, UX-19) — which is also why a failed request gets its own
   wording rather than falling through to the clean-record line. Second, the
   per-topic and per-chapter numbers must never be added up: a mistake on a
   question testing three topics is counted under each of the three on purpose
   (decision 11), so every bucket is labelled "touching" and `total` is the
   only subject figure. Category names are the tutor's own words — rendered,
   never branched on, because they can be renamed tomorrow. */
const countMistakes = (n: number) => `${n} mistake${n === 1 ? "" : "s"}`;
const countQuestions = (n: number) => `${n} question${n === 1 ? "" : "s"}`;

function CategoryChips({ categories }: Readonly<{ categories: MistakeTally["categories"] }>) {
  return (
    <>
      {categories.map((c) => (
        <span
          key={c.category_id}
          className="rounded bg-surface-muted px-1.5 py-0.5 text-xs text-ink-700"
        >
          {c.category_name} {c.mistakes} · severity {c.severity_total}
        </span>
      ))}
    </>
  );
}

function TallyDetail({ tally }: Readonly<{ tally: MistakeTally }>) {
  return (
    <span className="flex flex-wrap items-baseline gap-2 text-sm text-ink-500">
      <span>{countMistakes(tally.mistakes)}</span>
      <span className="text-xs">severity {tally.severity_total}</span>
      <CategoryChips categories={tally.categories} />
    </span>
  );
}

function TallyList({
  title,
  note,
  rows,
}: Readonly<{
  title: string;
  note: string;
  rows: { key: string; label: string; tally: MistakeTally }[];
}>) {
  return (
    <div className="mt-4">
      <h3 className="text-sm font-medium text-ink-900">{title}</h3>
      <p className="mt-0.5 text-xs text-ink-500">{note}</p>
      <ul className="mt-2 divide-y divide-line">
        {rows.map((r) => (
          <li
            key={r.key}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
          >
            <span className="text-sm text-ink-700">{r.label}</span>
            <TallyDetail tally={r.tally} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function MistakeRollupSection({
  studentId,
  subjectId,
  subjectName,
}: Readonly<{
  studentId: number;
  subjectId: number;
  subjectName: string;
}>) {
  const rollup = useQuery({
    queryKey: ["student-mistakes", studentId, subjectId],
    queryFn: () => studentMistakes(studentId, subjectId),
  });

  return (
    <SectionCard>
      <h2 className="text-lg text-ink-900">Mistakes in {subjectName}</h2>
      <MistakeRollupBody rollup={rollup} subjectName={subjectName} />
    </SectionCard>
  );
}

function MistakeRollupBody({
  rollup,
  subjectName,
}: Readonly<{ rollup: UseQueryResult<StudentMistakeRollup>; subjectName: string }>) {
  if (rollup.isPending) {
    return (
      <div className="mt-3">
        <SectionSkeleton rows={2} label={`Loading mistakes in ${subjectName}`} />
      </div>
    );
  }
  const d = rollup.data;
  if (rollup.isError || !d) {
    // Never the clean-record line and never an empty table: a request that
    // failed knows nothing about this student's work (PROD-2).
    return (
      <p role="alert" className="mt-1 text-sm text-risk-600">
        Could not load mistakes. {ABSENT.loadFailed}
      </p>
    );
  }
  if (d.analysed_questions === 0) {
    return (
      <p className="mt-1 max-w-prose text-sm text-ink-500">
        This student's work hasn't been checked for mistakes yet.
      </p>
    );
  }
  if (d.total.mistakes === 0) {
    return (
      <p className="mt-1 max-w-prose text-sm text-ink-500">
        No mistakes in the {countQuestions(d.analysed_questions)} checked so far.
      </p>
    );
  }
  return (
    <>
      <p className="mt-1 flex flex-wrap items-baseline gap-2 text-sm text-ink-700">
        <span>
          {countMistakes(d.total.mistakes)} in {countQuestions(d.analysed_questions)} checked
        </span>
        <span className="text-xs text-ink-500">severity {d.total.severity_total}</span>
        <CategoryChips categories={d.total.categories} />
      </p>
      <TallyList
        title="By topic"
        note="A question can test several topics, so one mistake can count under more than one."
        rows={[
          ...d.topics.map((t) => ({
            key: `topic-${t.topic_id}`,
            label: t.topic_title,
            tally: t.tally,
          })),
          {
            key: "topicless",
            label: "Not linked to any topic",
            tally: d.topicless,
          },
        ]}
      />
      <TallyList
        title="By chapter"
        note="A mistake that spans two chapters counts in both."
        rows={[
          ...d.chapters.map((c) => ({
            key: `chapter-${c.chapter_id}`,
            label: c.chapter_title,
            tally: c.tally,
          })),
          {
            key: "chapterless",
            label: "Topics with no chapter",
            tally: d.chapterless,
          },
        ]}
      />
    </>
  );
}
