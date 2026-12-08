import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";
import "@fontsource/instrument-serif/400-italic.css";
import HeroVisual from "./HeroVisual";
import { AvoraGrain } from "../components/brand";
import { PILL_GHOST, PILL_PRIMARY, SiteFooter, SiteHeader } from "./SiteChrome";

/* Every claim on this page has to be true of the product as built. Where a line
   names a behaviour (the tutor checks what the AI wasn't sure of, missing data
   is never a zero), it is the behaviour CLAUDE.md binds the code to. No logos,
   counts or quotes appear until real ones exist. The product views below are
   drawn in markup with made-up example data, and the page says so. */

const STEPS = [
  {
    title: "Set the homework",
    body: "Drop in a past paper. Avora pulls out the questions and sends it to your class.",
  },
  {
    title: "Students photograph their work",
    body: "They hand in from their phone. No scanning, no printing.",
  },
  {
    title: "Avora drafts, you check",
    body: "Each answer is marked against the mark scheme. You check the marks Avora wasn't sure of before they count, and you can change any mark.",
  },
];

const FAQ_BASE: { q: string; a: string }[] = [
  {
    q: "Does the AI decide my students' grades?",
    a: "No. A mark only counts on its own when the AI is confident and there is an official mark scheme to check against. Everything else waits in your review queue. You can change any mark, every change is recorded, and predicted grades come from the grade boundaries you set, never from the AI.",
  },
  {
    q: "What if a student thinks a mark is wrong?",
    a: "They can ask for any question to be looked at again. The request always comes to you, with the AI's reasoning attached. The AI never settles it.",
  },
  {
    q: "Which subjects and exam boards does it work with?",
    a: "Any IGCSE subject. Upload your exam board's syllabus and avora drafts its chapters and topics for you to check; homework and readiness are then tracked against that topic list.",
  },
  {
    q: "How do students and parents join?",
    a: "You share a class code with your students. Parents join through a private link you send them, which shows only their own child.",
  },
  {
    q: "Who can see my students' work?",
    a: "You, the student, and that student's linked parent. Each tutor's data is kept separate from every other tutor's. Our privacy policy explains what we store, where, and why.",
  },
  {
    q: "What does it cost?",
    a: "Nothing while avora is in its pilot. After it, $19 a month plus $5 for each student who had work marked that month. A tutor with 15 students pays $94. Pilot tutors get 40% off for their first 12 months, and students and parents never pay.",
  },
];

/* The contact entry is added only once SITE.contactEmail is set, the same guard
   the footer uses, so the page never points at an unmonitored inbox. */
function faqItems() {
  return SITE.contactEmail
    ? [
        ...FAQ_BASE,
        {
          q: "Can I talk to a person?",
          a: `Yes. Email ${SITE.contactEmail} and you'll get a reply from the person building avora, not a bot.`,
        },
      ]
    : FAQ_BASE;
}

/* Adds `is-in` once the element scrolls into view (CSS does the movement, and
   only when motion is allowed). With no IntersectionObserver it shows at once. */
function useInView<T extends HTMLElement>(once: boolean) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => {
      setSeen(e.isIntersecting);
      if (e.isIntersecting && once) io.disconnect();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [once]);
  return [ref, seen] as const;
}

function Reveal({
  children,
  className = "",
  tilt = false,
}: {
  children: ReactNode;
  className?: string;
  tilt?: boolean;
}) {
  const [ref, seen] = useInView<HTMLDivElement>(true);
  return (
    <div
      ref={ref}
      className={`lp-reveal ${tilt ? "lp-tilt" : ""} ${seen ? "is-in" : ""} ${className}`}
    >
      {children}
    </div>
  );
}

const SUBJECTS = [
  "Chemistry",
  "Physics",
  "Biology",
  "Mathematics",
  "Computer Science",
  "Economics",
  "English",
];

/* Plain subject names, no logos or counts. The second copy is hidden from
   screen readers and from reduced-motion users (who get a static wrapped row). */
function Marquee() {
  const list = (dup: boolean) => (
    <ul
      aria-hidden={dup || undefined}
      className={`flex shrink-0 items-center gap-10 pr-10 ${dup ? "lp-marquee-dup" : ""}`}
    >
      {SUBJECTS.map((x) => (
        <li
          key={x}
          className="flex items-center gap-10 whitespace-nowrap text-sm font-medium text-ink-500"
        >
          IGCSE {x}
          <span aria-hidden className="h-1 w-1 rounded-full bg-line-strong" />
        </li>
      ))}
    </ul>
  );
  return (
    <div
      className="lp-marquee overflow-hidden border-y border-line py-5"
      aria-label="Subjects tutors teach"
    >
      <div className="lp-marquee-track flex w-max">
        {list(false)}
        {list(true)}
      </div>
    </div>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

const WEEK: { group: string; dot: string; cells: (string | null)[] }[] = [
  {
    group: "Year 10 Chemistry",
    dot: "bg-brand-600",
    cells: ["Rates of reaction", null, "Energetics", null, null],
  },
  { group: "Year 11 Physics", dot: "bg-ok-700", cells: [null, "Specific heat", null, null, null] },
  { group: "Year 12 Chemistry", dot: "bg-warn-700", cells: [null, null, null, "Bonding", null] },
];

const NEEDS_YOU = [
  {
    dot: "bg-warn-700",
    title: "Tell Avora how Thursday's lesson went",
    sub: "Year 12 Chemistry, Bonding",
    action: "Fill in",
  },
  {
    dot: "bg-brand-600",
    title: "Check 4 answers Avora wasn't sure about",
    sub: "Year 10 Chemistry, Lesson 2 homework",
    action: "Check",
  },
];

/* The hero visual: the tutor's week, drawn in markup. The inner view is hidden
   from screen readers (it is made-up example data); the figure's label says
   what it is. The lesson grid is dropped on phones to avoid sideways scroll. */
function WeekShot() {
  return (
    <figure
      aria-label="Example of a tutor's week in Avora, with made-up lessons"
      className="lp-light mx-auto max-w-5xl overflow-hidden rounded-[14px] border border-white/[0.14] bg-surface text-left shadow-[0_40px_120px_-20px_rgba(0,0,0,0.85),0_0_90px_-10px_rgba(79,70,200,0.35)]"
    >
      <div aria-hidden className="space-y-5 p-4 sm:p-7">
        <p className="text-xl font-semibold tracking-[-0.015em] text-ink-900 sm:text-2xl">
          This week
        </p>
        <div className="overflow-hidden rounded-[10px] border border-line">
          <p className="flex items-center gap-2 border-b border-line px-4 py-3 text-[13px] font-semibold text-ink-900">
            Needs you
            <span className="rounded-full bg-brand-50 px-2 text-xs font-semibold text-brand-700">
              {NEEDS_YOU.length}
            </span>
          </p>
          {NEEDS_YOU.map((n) => (
            <div
              key={n.title}
              className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-b-0"
            >
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${n.dot}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink-900">{n.title}</span>
                <span className="block text-xs text-ink-500">{n.sub}</span>
              </span>
              <span className="hidden shrink-0 rounded-lg border border-line-strong px-3 py-1 text-xs font-medium text-ink-900 sm:block">
                {n.action}
              </span>
            </div>
          ))}
        </div>
        <div className="hidden overflow-hidden rounded-[10px] border border-line sm:block">
          <div className="grid grid-cols-[150px_repeat(5,1fr)] text-[13px]">
            <div className="border-b border-line" />
            {DAYS.map((d) => (
              <div
                key={d}
                className="border-b border-l border-line px-3 py-2 text-xs font-medium text-ink-500"
              >
                {d}
              </div>
            ))}
            {WEEK.map((row, i) => {
              const edge = i < WEEK.length - 1 ? "border-b border-line" : "";
              return (
                <div key={row.group} className="contents">
                  <div
                    className={`flex items-center gap-2 px-3 py-4 font-medium text-ink-900 ${edge}`}
                  >
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${row.dot}`} />
                    {row.group}
                  </div>
                  {row.cells.map((c, j) => (
                    <div key={j} className={`border-l border-line px-3 py-4 text-ink-700 ${edge}`}>
                      {c}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </figure>
  );
}

/* A product-detail panel: a heading and a line of text above a small drawn view. */
function Panel({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div className="lp-card lp-ticks flex flex-col rounded-2xl border border-line bg-surface p-6">
      <h3 className="text-lg font-semibold tracking-[-0.01em] text-ink-900">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-ink-700">{body}</p>
      <div
        aria-hidden
        className="mt-6 flex-1 rounded-[10px] border border-line bg-canvas p-4 text-[13px]"
      >
        {children}
      </div>
    </div>
  );
}

const READINESS: { topic: string; width: string | null; word: string }[] = [
  { topic: "Bonding", width: "w-4/5", word: "Strong" },
  { topic: "Rates of reaction", width: "w-1/2", word: "Building" },
  { topic: "Energetics", width: null, word: "Not enough data yet" },
];

const EYEBROW = "mb-4 font-mono text-xs uppercase tracking-[0.14em] text-brand-700";

const H2 = "max-w-2xl text-3xl font-bold leading-tight tracking-[-0.03em] text-ink-900 sm:text-4xl";

export default function LandingPage() {
  useDocumentTitle("Marking, readiness and reporting for IGCSE tutors");
  const [heroRef, heroLive] = useInView<HTMLElement>(false);
  return (
    <div className="lp-dark min-h-screen bg-canvas">
      <AvoraGrain />
      <SiteHeader />

      <main>
        {/* Hero */}
        <section ref={heroRef} data-live={heroLive} className="relative overflow-hidden">
          <div
            aria-hidden
            className="lp-glow pointer-events-none absolute inset-x-0 bottom-0 h-[38rem]"
          />
          <div className="relative mx-auto grid max-w-6xl items-center gap-14 xl:max-w-[80rem] px-6 pb-20 pt-14 sm:pt-20 lg:grid-cols-[1fr_560px] lg:gap-8">
            <div>
              <p className="mb-8 inline-flex items-center gap-2 rounded-full border border-white/[0.12] px-3.5 py-1.5 font-mono text-xs uppercase tracking-[0.12em] text-ink-700">
                <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-brand-600" />
                For IGCSE tutors
              </p>
              <h1 className="font-sans text-balance text-[2.75rem] font-bold leading-[1] tracking-[-0.035em] text-ink-900 sm:text-[4.25rem] lg:text-[4rem] xl:text-[4.5rem]">
                Hand back marked homework, not your <span className="lp-serif">evening.</span>
              </h1>
              <p className="mt-7 max-w-[32rem] text-[17px] leading-relaxed text-ink-500 sm:text-lg">
                Students photograph their work. Avora drafts the marks. You check them before they
                count.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-3">
                <Link to="/signup" className={PILL_PRIMARY}>
                  Start free as a tutor
                </Link>
                <a href="#how-it-works" className={PILL_GHOST}>
                  See how it works
                </a>
              </div>
              <p className="mt-4 max-w-md text-sm text-ink-500">
                Free during the pilot, no card needed. Students and parents join with an invite from
                you.
              </p>
            </div>
            <HeroVisual />
          </div>
        </section>

        <Marquee />

        {/* The tutor's week, below the hero */}
        <section className="relative overflow-hidden px-6 py-20 sm:py-28">
          <div
            aria-hidden
            className="lp-glow pointer-events-none absolute inset-x-0 bottom-0 h-[30rem] opacity-30"
          />
          <div className="relative mx-auto max-w-5xl">
            <p className={EYEBROW}>{"// this week"}</p>
            <Reveal tilt>
              <WeekShot />
            </Reveal>
            <p className="mt-3 text-center text-xs text-ink-500">
              Example lessons, made up for this page.
            </p>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="scroll-mt-20 border-t border-line bg-surface">
          <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
            <Reveal>
              <p className={EYEBROW}>{"// how it works"}</p>
              <h2 className={H2}>Three steps, and you check the result.</h2>
              <ol className="mt-12 grid gap-10 md:grid-cols-3">
                {STEPS.map(({ title, body }, i) => (
                  <li key={title} className="lp-card">
                    <span className="text-sm font-semibold tabular-nums text-brand-700">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <h3 className="mt-3 text-xl font-semibold tracking-[-0.01em] text-ink-900">
                      {title}
                    </h3>
                    <p className="mt-2 leading-relaxed text-ink-700">{body}</p>
                  </li>
                ))}
              </ol>
            </Reveal>
          </div>
        </section>

        {/* What the tutor gets */}
        <section className="border-t border-line">
          <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
            <Reveal>
              <p className={EYEBROW}>{"// what you get"}</p>
              <h2 className={H2}>You stay in charge of every mark.</h2>
              <div className="mt-12 grid gap-6 md:grid-cols-2">
                <Panel
                  title="Check answers Avora wasn't sure about"
                  body="Marks Avora is unsure of wait for you. Change any mark and both versions are kept."
                >
                  <p className="text-ink-500">Question 3b</p>
                  <p className="mt-1 text-ink-900">
                    Student answer: ionic bonding, electrons transferred
                  </p>
                  <p className="mt-3 text-ink-700">Suggested mark: 1 out of 2</p>
                  <p className="mt-1 inline-block rounded-full bg-warn-100 px-2 py-0.5 text-xs font-medium text-warn-700">
                    Not sure
                  </p>
                  <div className="mt-4 flex gap-2">
                    <span className="rounded-lg bg-brand-600 px-3 py-1 text-xs font-medium text-surface">
                      Accept
                    </span>
                    <span className="rounded-lg border border-line-strong px-3 py-1 text-xs font-medium text-ink-900">
                      Change
                    </span>
                  </div>
                </Panel>
                <Panel
                  title="Readiness for each topic"
                  body="Every checked mark counts as evidence. Where there is no work yet, Avora says so instead of showing a zero."
                >
                  <ul className="space-y-4">
                    {READINESS.map((r) => (
                      <li key={r.topic}>
                        <div className="flex justify-between gap-3 text-ink-900">
                          <span>{r.topic}</span>
                          <span className="text-ink-500">{r.word}</span>
                        </div>
                        {r.width && (
                          <div className="mt-1.5 h-1.5 rounded-full bg-surface-muted">
                            <div className={`h-1.5 rounded-full bg-brand-600 ${r.width}`} />
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </Panel>
                <Panel
                  title="Parent updates"
                  body="Parents see plain-language progress through a private link you send. Only their own child, never anyone else's."
                >
                  <p className="text-ink-500">Chemistry this week</p>
                  <p className="mt-2 leading-relaxed text-ink-900">
                    Homework handed in on time. Bonding is going well. Energetics has not been
                    marked yet.
                  </p>
                </Panel>
                <Panel
                  title="The week at a glance"
                  body="See every lesson and what is waiting on you. Homework only goes out once the lesson has happened."
                >
                  <div className="grid grid-cols-5 gap-1.5 text-center text-xs">
                    {DAYS.map((d, i) => (
                      <div key={d} className="space-y-1.5">
                        <p className="text-ink-500">{d}</p>
                        <p
                          className={`rounded-md py-3 ${[0, 2, 3].includes(i) ? "bg-brand-50 font-medium text-brand-700" : "bg-surface-muted text-ink-500"}`}
                        >
                          {[0, 2, 3].includes(i) ? "Lesson" : "Free"}
                        </p>
                      </div>
                    ))}
                  </div>
                </Panel>
              </div>
            </Reveal>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 border-t border-line bg-surface">
          <Reveal className="mx-auto grid max-w-6xl gap-10 px-6 py-20 sm:py-24 lg:grid-cols-[1fr_2fr]">
            <div>
              <p className={EYEBROW}>{"// faq"}</p>
              <h2 className={H2}>Questions</h2>
            </div>
            <div className="divide-y divide-line border-y border-line">
              {faqItems().map(({ q, a }) => (
                <details key={q} className="group py-5">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 font-medium text-ink-900 [&::-webkit-details-marker]:hidden">
                    {q}
                    <span
                      aria-hidden
                      className="text-xl leading-none text-brand-700 transition-transform group-open:rotate-45"
                    >
                      +
                    </span>
                  </summary>
                  <p className="mt-3 max-w-2xl leading-relaxed text-ink-700">{a}</p>
                </details>
              ))}
            </div>
          </Reveal>
        </section>

        {/* Closing call */}
        <section className="border-t border-line">
          <div className="mx-auto flex max-w-6xl flex-col items-center gap-6 px-6 py-20 text-center">
            <h2 className={H2}>Get your evenings back this term.</h2>
            <Link to="/signup" className={PILL_PRIMARY}>
              Start free as a tutor
            </Link>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
