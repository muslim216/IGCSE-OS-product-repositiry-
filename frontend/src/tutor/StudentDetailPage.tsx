import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createObservation, seedStudentReadiness, studentReadiness } from "../api/readiness";
import { ApiError } from "../api/client";
import { ErrorState, NotFoundState, PageHeader, PageSkeleton } from "../components/page";
import { buttonClasses } from "../components/controls";
import { InitialsAvatar, Tabs } from "../components/ui";
import { listMyStudents } from "../api/students";
import { groupColour } from "../lib/groupColour";
import SummaryTab from "./student/SummaryTab";
import WorkTab from "./student/WorkTab";
import NotesTab, { type ObsDraft, type SeedDraft } from "./student/NotesTab";
import AboutTab from "./student/AboutTab";

const TABS = [
  { id: "summary", label: "Summary" },
  { id: "work", label: "All work" },
  { id: "notes", label: "Notes" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/** `?tab=about`: Account and data. Not one of the tabs, so the controls that
 *  delete a child's record are never one arrow key from the daily work. */
const ACCOUNT = "about";
const ACCOUNT_HEADING = "account-and-data";

/** Where updates to parents live today: when they go out, and which did not
 *  arrive. */
const PARENT_UPDATES = "/tutor/settings#messages";

// Keyed on the student, so the drafts, the picked topic and the pending saves
// below never carry from one student to the next when only the URL changes.
export default function StudentDetailPage() {
  const { studentId } = useParams();
  return <StudentDetail key={studentId} />;
}

function StudentDetail() {
  const { studentId } = useParams();
  const sid = Number(studentId);
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const groupId = params.get("group");
  const subjectIdParam = params.get("subject");
  // The open tab is in the URL so Back and a shared link both land on it; an
  // unknown value is the default rather than an empty page (`progress`, what
  // Summary was called, included).
  const tab: TabId = TABS.find((t) => t.id === params.get("tab"))?.id ?? "summary";
  const onAccount = params.get("tab") === ACCOUNT;

  // A link that opens another part of this page can go with the part it was in
  // ("All work", "Change"), and focus with it: it then moves to what opened,
  // which also brings that into view. Coming back from Account and data turns the
  // link just pressed into the way out to Students, so focus moves to the name
  // and a second Enter goes nowhere.
  const place = onAccount ? ACCOUNT : tab;
  const lastPlace = useRef<string>(place);
  useEffect(() => {
    const from = lastPlace.current;
    lastPlace.current = place;
    if (from === place) return;
    if (from === ACCOUNT) document.querySelector<HTMLElement>("main h1, h1")?.focus();
    else if (document.activeElement === document.body)
      document
        .getElementById(place === ACCOUNT ? ACCOUNT_HEADING : `student-tab-${place}`)
        ?.focus();
  }, [place]);

  const readiness = useQuery({
    queryKey: ["student-readiness", sid],
    queryFn: () => studentReadiness(sid),
  });
  // Which classes they sit in: the same list the Students page has just loaded.
  // Shown when known and left out otherwise; nothing here claims "no classes".
  const roster = useQuery({ queryKey: ["students", "mine"], queryFn: listMyStudents });
  const classes = roster.data?.items?.find((s) => s.id === sid)?.classes ?? [];
  const [selectedTopic, setSelectedTopic] = useState<number | null>(null);
  // Drafts live here, not in the tabs, so unsaved text survives a tab switch.
  const [obs, setObs] = useState<ObsDraft>({ topic_id: "", comment: "", rating: "" });
  const [seed, setSeed] = useState<SeedDraft>({ topic_id: "", score_pct: "" });

  // The saves live here for the same reason as the drafts: a tab unmounts, and a
  // save still in flight (or its error) must be there when the tutor comes back,
  // or the button looks free and a second click sends a duplicate.
  const addObservation = useMutation({
    mutationFn: () =>
      createObservation({
        student_id: sid,
        topic_id: obs.topic_id ? Number(obs.topic_id) : null,
        comment: obs.comment,
        rating: obs.rating ? Number(obs.rating) : null,
      }),
    onSuccess: () => {
      setObs({ topic_id: "", comment: "", rating: "" });
      // An observation changes the profile's list, never readiness (PROD-15).
      queryClient.invalidateQueries({ queryKey: ["observations", sid] });
    },
  });
  const seedReadiness = useMutation({
    mutationFn: () =>
      seedStudentReadiness(sid, [
        { topic_id: Number(seed.topic_id), score_pct: Number(seed.score_pct) },
      ]),
    onSuccess: () => {
      setSeed({ topic_id: "", score_pct: "" });
      queryClient.invalidateQueries({ queryKey: ["student-readiness", sid] });
    },
  });

  const subjectId = subjectIdParam
    ? Number(subjectIdParam)
    : readiness.data?.subjects[0]?.subject_id;

  function withTab(id: TabId | typeof ACCOUNT) {
    const next = new URLSearchParams(params);
    next.set("tab", id);
    return next;
  }
  const pathTo = (id: TabId | typeof ACCOUNT) => `/tutor/students/${sid}?${withTab(id)}`;

  function open(id: TabId) {
    // Already open: nothing to change, so no history entry for Back to step
    // through (this includes Summary on a bare URL).
    if (id !== tab) setParams(withTab(id));
  }

  if (readiness.isLoading) return <PageSkeleton label="Loading the student" />;
  const back = groupId
    ? { to: `/tutor/groups/${groupId}/students`, label: "Back to class" }
    : { to: "/tutor/students", label: "Students" };
  if (readiness.isError && readiness.error instanceof ApiError && readiness.error.status === 404) {
    return (
      <NotFoundState
        title="We couldn't find that student"
        body="They may have left your classes, or the link may be wrong."
        back={back}
      />
    );
  }
  if (readiness.isError || !readiness.data) {
    return (
      <ErrorState
        title="This student's profile didn't load"
        error={readiness.error}
        onRetry={() => readiness.refetch()}
      />
    );
  }
  const r = readiness.data;

  return (
    <div>
      <PageHeader
        title={
          <span className="inline-flex items-center gap-3">
            <InitialsAvatar name={r.student_name} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{r.student_name}</span>
          </span>
        }
        documentTitle={r.student_name}
        back={onAccount ? { to: pathTo("summary"), label: `Back to ${r.student_name}` } : back}
        meta={
          classes.length > 0 && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-500">
              {classes.map((c) => (
                <li key={c.group_id} className="inline-flex items-center gap-2">
                  {/* The same colour the class has in the sidebar. */}
                  <span
                    aria-hidden
                    data-swatch={groupColour(c.group_id)}
                    className="h-[9px] w-[9px] shrink-0 rounded-full"
                    style={{ backgroundColor: groupColour(c.group_id) }}
                  />
                  {c.group_name}
                </li>
              ))}
            </ul>
          )
        }
        actions={
          <>
            <Link to={PARENT_UPDATES} className={buttonClasses("secondary")}>
              Parent updates
            </Link>
            <Link
              to={pathTo(ACCOUNT)}
              aria-current={onAccount ? "page" : undefined}
              className={buttonClasses("secondary")}
            >
              Account and data
            </Link>
          </>
        }
      />

      {onAccount ? (
        <section aria-labelledby={ACCOUNT_HEADING}>
          <h2 id={ACCOUNT_HEADING} tabIndex={-1} className="mb-4 text-xl text-ink-900">
            Account and data
          </h2>
          <AboutTab studentId={sid} name={r.student_name} />
        </section>
      ) : (
        <>
          <Tabs
            label="Student sections"
            idPrefix="student"
            items={[...TABS]}
            selected={tab}
            onSelect={(id) => open(id as TabId)}
            className="mb-6"
          />

          {/* Only the open tab is mounted, so a closed tab asks for nothing. */}
          <div role="tabpanel" id={`student-panel-${tab}`} aria-labelledby={`student-tab-${tab}`}>
            {/* The sections below start at h3 in places; this keeps the outline h1, h2, h3. */}
            <h2 className="sr-only">{TABS.find((t) => t.id === tab)?.label}</h2>
            {tab === "summary" && (
              <SummaryTab
                studentId={sid}
                readiness={r}
                selectedTopic={selectedTopic}
                setSelectedTopic={setSelectedTopic}
                workPath={pathTo("work")}
                accountPath={pathTo(ACCOUNT)}
              />
            )}
            {tab === "work" && <WorkTab studentId={sid} />}
            {tab === "notes" && (
              <NotesTab
                studentId={sid}
                subjectId={subjectId}
                obs={obs}
                setObs={setObs}
                seed={seed}
                setSeed={setSeed}
                addObservation={addObservation}
                seedReadiness={seedReadiness}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
