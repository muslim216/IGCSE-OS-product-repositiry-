import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { getGroup } from "../../api/groups";
import { Button, buttonClasses } from "../../components/controls";
import { ErrorState, PageHeader, PageSkeleton, useDocumentTitle } from "../../components/page";
import { SectionCard } from "../../components/ui";
import { useDismissals } from "../../lib/dismissals";
import { formatDate } from "../../lib/dates";
import ClassStep from "./ClassStep";
import HomeworkStep, { type SetHomework } from "./HomeworkStep";
import { START_MUTATION } from "./mutation";
import StudentsStep from "./StudentsStep";

/** Kept from the guide this replaced: what "Finish later" is remembered under. */
export const START_KEY = "setup_guide";

const STEPS = ["Your class", "Students", "First homework"] as const;
const LATER = ["Syllabus", "Teaching plan", "Past papers", "Grade boundaries", "Parent updates"];

/** The step's number: a green tick once done, a filled circle while it is open,
 *  an outlined one before that. */
function circleTone(done: boolean, now: boolean) {
  if (done) return "bg-ok-100 text-ok-700";
  return now ? "bg-brand-600 text-white" : "border border-line-strong text-ink-700";
}

function Rail({ step }: Readonly<{ step: number }>) {
  return (
    <aside className="text-sm max-lg:hidden">
      {/* Labels, not headings: the step's own title is the page's first heading. */}
      <p className="px-3 text-xs font-medium text-ink-500">Three steps</p>
      <ol className="mt-2 space-y-0.5">
        {STEPS.map((label, i) => {
          const done = i + 1 < step;
          const now = i + 1 === step;
          return (
            <li
              key={label}
              aria-current={now ? "step" : undefined}
              className={`flex items-center gap-3 rounded-lg px-3 py-2 ${
                now ? "bg-brand-50 font-medium text-ink-900" : "text-ink-700"
              }`}
            >
              <span
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${circleTone(done, now)}`}
              >
                {done ? <Check aria-hidden className="h-3.5 w-3.5" /> : i + 1}
              </span>
              {label}
              {done && <span className="sr-only">, done</span>}
            </li>
          );
        })}
      </ol>
      <p className="mt-6 px-3 text-xs font-medium text-ink-500">Later, when you want</p>
      <ul className="mt-2 space-y-1 px-3 text-ink-500">
        {LATER.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </aside>
  );
}

/** What setting the homework came to, or that it can wait. `isSet` is in the
 *  address, so a refresh still knows it was set when the details are gone. */
function homeworkLine(homework: SetHomework | null, isSet: boolean) {
  if (!isSet) return "You can set homework whenever you like, from the class's Homework tab.";
  if (!homework)
    return "The first homework is set. When students hand in, Avora marks it and puts it on your Today page for you to check.";
  const due = homework.dueAt ? `, due ${formatDate(homework.dueAt)}` : "";
  return `${homework.title} is set${due}. When students hand in, Avora marks it and puts it on your Today page for you to check.`;
}

function Ready({
  groupId,
  name,
  homework,
  homeworkSet,
  onAnother,
}: Readonly<{
  groupId: number;
  name: string;
  homework: SetHomework | null;
  homeworkSet: boolean;
  onAnother: () => void;
}>) {
  const next = [
    {
      title: "See how Avora works",
      note: "A two-minute look round, on a sample class",
      action: (
        <Link to="/tutor/tour" className={buttonClasses("secondary", "sm")}>
          Take the tour
        </Link>
      ),
    },
    {
      title: "Build a teaching plan",
      note: "Avora plans the year around your exam dates. It needs your syllabus.",
      action: (
        <Link
          to={`/tutor/groups/${groupId}/plan?settings=1`}
          aria-label="Start a teaching plan"
          className={buttonClasses("secondary", "sm")}
        >
          Start
        </Link>
      ),
    },
    {
      title: "Add another class",
      note: "The same three steps",
      action: (
        <Button variant="secondary" size="sm" aria-label="Add another class" onClick={onAnother}>
          Add
        </Button>
      ),
    },
  ];
  return (
    <div className="mx-auto max-w-xl space-y-6 py-8">
      <PageHeader title={`${name} is ready`} description={homeworkLine(homework, homeworkSet)} />
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
        {next.map((n) => (
          <li key={n.title} className="flex items-center justify-between gap-4 px-4 py-3">
            <span>
              <span className="block font-medium text-ink-900">{n.title}</span>
              <span className="text-sm text-ink-500">{n.note}</span>
            </span>
            {n.action}
          </li>
        ))}
      </ul>
      <Link to="/tutor" className={buttonClasses("primary", "lg")}>
        Go to Today
      </Link>
    </div>
  );
}

/**
 * How every tutor starts: a class, its students, the first homework (T-094,
 * owner 12 December 2026). Nothing else is asked for here, now or later; the
 * rest waits on Today and where it is first used.
 *
 * The class and the step are in the address, so a refresh, or coming back from
 * the class's chat with the link copied, lands on the same step.
 */
export default function StartPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const dismissals = useDismissals();
  const [homework, setHomework] = useState<SetHomework | null>(null);
  // Said on the next step, since the class itself was made and nothing is lost.
  const [warning, setWarning] = useState<string | null>(null);
  const [syllabusSent, setSyllabusSent] = useState(false);
  // The class exists but not all its lessons do: the first step stays open to
  // finish or try again, while the address already holds the class, so a refresh
  // finds it on step 2 instead of a blank form that would make another.
  const [partlyMade, setPartlyMade] = useState(false);
  const saving = useIsMutating({ mutationKey: START_MUTATION }) > 0;

  const groupId = Number(params.get("class")) || null;
  const step =
    groupId === null || partlyMade ? 1 : Math.min(Math.max(Number(params.get("step")) || 2, 2), 4);
  const group = useQuery({
    queryKey: ["group", groupId],
    queryFn: () => getGroup(groupId!),
    enabled: groupId !== null,
    // While the link is being shared, so each student appears as they join.
    refetchInterval: step === 2 ? 5000 : false,
  });

  // A new step is a new page: focus its title, as moving to a new page would, so
  // a keyboard or screen reader carries on from the top and not from nowhere.
  const shownStep = group.data || step === 1 ? step : null;
  const lastStep = useRef(shownStep);
  useEffect(() => {
    if (shownStep === null || shownStep === lastStep.current) return;
    lastStep.current = shownStep;
    document.querySelector<HTMLElement>("main h1, h1")?.focus();
  }, [shownStep]);

  const go = (to: number, id = groupId, more = {}) =>
    setParams(to === 1 ? {} : { class: String(id), step: String(to), ...more });
  // After something is made, the step that made it is replaced: Back to its form,
  // blank again, would invite making a second one.
  const made = (to: number, id = groupId, more = {}) =>
    setParams({ class: String(id), step: String(to), ...more }, { replace: true });

  if (step > 1 && group.isLoading) return <PageSkeleton label="Loading your class" />;
  if (step > 1 && !group.data)
    return (
      <ErrorState
        title="That class didn't load"
        error={group.error}
        onRetry={() => group.refetch()}
      />
    );

  if (step === 4 && group.data)
    return (
      <Ready
        groupId={group.data.id}
        name={group.data.name}
        homework={homework}
        homeworkSet={homework !== null || params.get("homework") === "set"}
        onAnother={() => {
          setHomework(null);
          setWarning(null);
          setSyllabusSent(false);
          go(1);
        }}
      />
    );

  return (
    <div>
      <div className="mb-6 flex items-center justify-between gap-4 border-b border-line pb-4">
        <p className="text-sm text-ink-500">
          Step {step} of 3<span className="lg:hidden"> · {STEPS[step - 1]}</span>
        </p>
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={() => {
            // Remembered only while there is no class: with one, Today is a
            // working page and there is nothing to keep out of its way.
            if (groupId === null) dismissals.hide(START_KEY, "setting up your first class");
            navigate("/tutor", { state: { later: true } });
          }}
        >
          Finish later
        </Button>
      </div>
      <div className="grid gap-10 lg:grid-cols-[14rem_minmax(0,38rem)]">
        <Rail step={step} />
        <div>
          {warning && step > 1 && (
            <output className="mb-5 block rounded-lg bg-warn-100 px-4 py-3 text-sm text-warn-700">
              {warning}
            </output>
          )}
          {syllabusSent && step > 1 && (
            <p className="mb-5 rounded-lg bg-surface-muted px-4 py-3 text-sm text-ink-700">
              Avora is reading your syllabus. When it's done, check it in{" "}
              <Link to="/tutor/subject-setup" className="font-medium text-brand-600 underline">
                Subjects
              </Link>
              . Marks link to topics after that.
            </p>
          )}
          {step === 1 && (
            <ClassStep
              onCreated={(id) => {
                setPartlyMade(true);
                made(2, id);
              }}
              onMade={({ groupId: id, problem, syllabusSent: sent }) => {
                setPartlyMade(false);
                setWarning(problem);
                setSyllabusSent(sent);
                made(2, id);
              }}
            />
          )}
          {step === 2 && group.data && <StudentsStep group={group.data} onNext={() => go(3)} />}
          {step === 3 && group.data && (
            <HomeworkStep
              group={group.data}
              onBack={() => go(2)}
              onSkip={(alreadySet) => go(4, groupId, alreadySet ? { homework: "set" } : {})}
              onSet={(set) => {
                setHomework(set);
                made(4, groupId, { homework: "set" });
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Today for a tutor with no class who chose to finish later. */
export function StartCard() {
  useDocumentTitle("Today");
  return (
    <SectionCard className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-lg font-semibold text-ink-900">Set up your first class</h1>
        <p className="mt-1 text-sm text-ink-500">
          Three steps: the class, its students, and their first homework.
        </p>
      </div>
      <Link to="/tutor/start" className={buttonClasses("primary")}>
        Start
      </Link>
    </SectionCard>
  );
}
