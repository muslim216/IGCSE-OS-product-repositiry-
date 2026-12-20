import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Pause, Play } from "lucide-react";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";
import { DotGlobe, ParticleStream } from "./canvases";
import { BTN_GHOST, BTN_PRIMARY, SiteFooter, SiteHeader } from "./SiteChrome";

/* Every claim on this page has to be true of the product as built. Where a line
   names a behaviour (the tutor checks what the AI wasn't sure of, missing data
   is never a zero), it is the behaviour CLAUDE.md binds the code to. No logos,
   counts or quotes appear until real ones exist. The labels and mini views are
   drawn in markup with made-up example data. */

const STEPS = [
  {
    title: "Set up your classes and syllabus",
    body: "Add your classes and invite students with a code. Upload your syllabus and Avora turns it into a topic list for you to check.",
  },
  {
    title: "Teach and set work",
    body: "Plan lessons, set homework and past papers, and record mocks. Students hand in from their phone. Avora drafts the marks and you check the ones it wasn't sure of.",
  },
  {
    title: "See who's ready, tell parents",
    body: "Readiness for each topic updates as work is checked. Send each parent a plain weekly summary and a progress report for their child.",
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
    a: "Any subject at IGCSE, O Level and A Level. Upload your exam board's syllabus and avora drafts its chapters and topics for you to check. Homework, lessons and readiness are then tracked against that topic list.",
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
function Reveal({
  children,
  className = "",
}: Readonly<{ children: ReactNode; className?: string }>) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`lp-reveal ${seen ? "is-in" : ""} ${className}`}>
      {children}
    </div>
  );
}

const EYEBROW = "mb-4 text-sm text-ink-500";
const H2 =
  "max-w-2xl text-3xl font-semibold leading-tight tracking-[-0.03em] text-ink-900 sm:text-5xl";
const HUD =
  "absolute z-[2] hidden border border-line bg-surface px-3 py-2 font-mono shadow-[0_1px_2px_rgba(24,24,27,0.08),0_10px_24px_-10px_rgba(24,24,27,0.18)] text-[11px] uppercase leading-snug tracking-[0.06em] text-ink-700 before:absolute before:right-full before:top-1/2 before:h-px before:w-[46px] before:bg-line-strong before:content-[''] xl:block";

const DOT = "mr-2 inline-block h-2 w-2 rounded-full align-middle";

const TILES = [
  { t: "Plan", s: "lessons and your syllabus" },
  { t: "Teach", s: "homework, past papers, mocks" },
  { t: "Know", s: "readiness, then tell parents" },
];

/* A feature card: a heading and a line of text above a small drawn view. */
function Panel({
  title,
  body,
  children,
}: Readonly<{ title: string; body: string; children?: ReactNode }>) {
  return (
    <div className="lp-card flex flex-col rounded-[10px] border border-line bg-surface p-6">
      <h3 className="text-lg font-medium tracking-[-0.02em] text-ink-900">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">{body}</p>
      {children != null ? (
        <div
          aria-hidden
          className="mt-6 flex-1 rounded-md border border-line bg-surface-muted p-4 text-xs"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

const READINESS: { topic: string; width: string | null; word: string }[] = [
  { topic: "Bonding", width: "w-4/5", word: "Strong" },
  { topic: "Rates of reaction", width: "w-1/2", word: "Building" },
  { topic: "Energetics", width: null, word: "Not enough data yet" },
];

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

/* A real pause control for the moving pictures (WCAG 2.2.2). One state drives both. */
function PauseToggle({
  paused,
  onToggle,
  dark = false,
  className = "",
}: Readonly<{ paused: boolean; onToggle: () => void; dark?: boolean; className?: string }>) {
  const Icon = paused ? Play : Pause;
  return (
    <button
      type="button"
      aria-pressed={paused}
      onClick={onToggle}
      className={`${className} inline-flex h-11 items-center gap-1.5 rounded-[8px] border px-3 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${
        dark
          ? "border-white/20 bg-[#1c1c22] text-[#f4f4f5] hover:bg-[#26262d]"
          : "border-line-strong bg-surface text-ink-700 hover:bg-surface-muted"
      }`}
    >
      <Icon aria-hidden className="h-3.5 w-3.5" />
      Pause animation
    </button>
  );
}

export default function LandingPage() {
  useDocumentTitle("The operating system for IGCSE and A Level tutors");
  const [paused, setPaused] = useState(false);
  const toggle = () => setPaused((v) => !v);
  return (
    <div className="lp min-h-screen bg-canvas">
      <SiteHeader />

      <main>
        {/* Hero: a stream of marked answers */}
        <section className="relative isolate flex min-h-[620px] flex-col overflow-hidden bg-canvas">
          <div
            aria-hidden
            className="absolute inset-0 -z-10 bg-[radial-gradient(60%_80%_at_76%_62%,#e4e1fb,#eeedfb_40%,transparent_75%)]"
          />
          <div aria-hidden className="lp-dots absolute inset-0 -z-10" />
          <ParticleStream paused={paused} className="absolute inset-0 -z-10 h-full w-full" />
          <div className="relative z-[2] mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 pb-10 pt-14 sm:pt-20 lg:max-w-[1200px]">
            <div className="flex max-w-[46rem] flex-col gap-5 max-lg:-mx-6 max-lg:bg-[linear-gradient(to_bottom,#fff_80%,rgba(255,255,255,0))] max-lg:px-6 max-lg:pb-10">
              <p className="text-sm text-ink-500">
                The operating system for IGCSE and A Level tutors
              </p>
              <h1 className="text-[2.5rem] font-bold leading-[1.02] tracking-[-0.03em] text-ink-900 sm:text-6xl lg:text-[4.25rem]">
                Know who's ready.{" "}
                <span className="block text-brand-600">Before the exam does.</span>
              </h1>
              <p className="max-w-[46ch] text-base leading-relaxed text-ink-500">
                Your classes, lessons, homework, past papers, mocks and parent reports in one place.
                Homework and past papers roll up into readiness for each topic, for every student.
              </p>
              <div className="flex flex-wrap gap-3">
                <Link to="/signup" className={BTN_PRIMARY}>
                  Start free as a tutor
                </Link>
                <a href="#how-it-works" className={BTN_GHOST}>
                  See how it works
                </a>
              </div>
              <p className="text-sm text-ink-500">
                Free during the pilot, no card needed. Students and parents join with an invite from
                you.
              </p>
            </div>
          </div>
          <div aria-hidden className={`${HUD} right-[30%] top-[26%]`}>
            <i className={`${DOT} bg-ok-700`} />
            Q2 · 2/2
            <br />
            matches your scheme
          </div>
          <div aria-hidden className={`${HUD} right-[8%] top-[48%]`}>
            <i className={`${DOT} bg-[#c27803]`} />
            Q3b · not sure
            <br />
            waits for you
          </div>
          <div aria-hidden className={`${HUD} right-[16%] top-[68%]`}>
            <i className={`${DOT} bg-risk-600`} />
            Q4 · 0/1
            <br />
            electrons, not ions
          </div>
          <div className="relative z-[2] mx-auto mt-auto w-full max-w-6xl px-6 pb-8 lg:max-w-[1200px]">
            <ol className="flex flex-col border border-line bg-surface sm:flex-row lg:inline-flex">
              {TILES.map((x, i) => (
                <li
                  key={x.t}
                  className="relative min-w-[170px] border-b border-line px-4 py-3 last:border-b-0 sm:border-b-0 sm:border-r sm:last:border-r-0"
                >
                  <b className="block text-lg font-semibold text-ink-900">{x.t}</b>
                  <span className="text-xs text-ink-500">{x.s}</span>
                  {i < TILES.length - 1 && (
                    <span
                      aria-hidden
                      className="absolute -bottom-2.5 left-4 z-10 grid h-5 w-5 rotate-90 place-items-center rounded-full border border-line bg-surface text-ink-500 sm:-right-2.5 sm:bottom-auto sm:left-auto sm:top-1/2 sm:-translate-y-1/2 sm:rotate-0"
                    >
                      <ArrowRight className="h-3 w-3" />
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
          <PauseToggle
            paused={paused}
            onToggle={toggle}
            className="absolute right-3 top-3 z-[3] sm:bottom-3 sm:top-auto"
          />
          <div
            aria-hidden
            className="absolute inset-x-0 bottom-0 z-[1] h-px bg-gradient-to-r from-transparent via-[#4f46c8] to-transparent shadow-[0_0_28px_6px_rgba(79,70,200,0.35)]"
          />
        </section>

        {/* Readiness: the class in orbit */}
        <section className="lp-band relative overflow-hidden bg-[#111114]">
          <div aria-hidden className="lp-grid pointer-events-none absolute inset-0" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-6 py-20 md:grid-cols-2 sm:py-28">
            <Reveal>
              <p className="lp-muted text-sm">Readiness for each topic</p>
              <h2 className="mt-4 text-4xl font-semibold leading-[1.05] tracking-[-0.03em] sm:text-6xl">
                Where each student stands, topic by topic.
              </h2>
              <p className="mt-5 max-w-[44ch] text-base leading-relaxed lp-muted">
                Homework and past papers feed readiness for each topic, so you know who needs what
                before the next lesson. Where there is no work yet, Avora says so instead of showing
                a zero.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link to="/signup" className={BTN_PRIMARY}>
                  Start free as a tutor
                </Link>
              </div>
            </Reveal>
            <div className="relative mx-auto aspect-square w-full max-w-md md:max-w-none">
              <DotGlobe paused={paused} className="h-full w-full" />
              {[
                "left-0 top-0 border-l border-t",
                "right-0 top-0 border-r border-t",
                "bottom-0 left-0 border-b border-l",
                "bottom-0 right-0 border-b border-r",
              ].map((c) => (
                <span
                  key={c}
                  aria-hidden
                  className={`absolute h-3.5 w-3.5 border-[#b4b0f0]/40 ${c}`}
                />
              ))}
              <p
                aria-hidden
                className="absolute left-[2%] top-[20%] hidden whitespace-nowrap lp-tag px-2 py-1 font-mono text-[10.5px] md:block"
              >
                Q3b · <span className="lp-lav">not sure</span> → you
              </p>
              <p
                aria-hidden
                className="absolute right-0 top-[44%] hidden whitespace-nowrap lp-tag px-2 py-1 font-mono text-[10.5px] md:block"
              >
                Bonding · <span className="lp-lav">strong</span>
              </p>
              <p
                aria-hidden
                className="absolute bottom-[12%] left-[10%] hidden whitespace-nowrap lp-tag px-2 py-1 font-mono text-[10.5px] md:block"
              >
                Energetics · not enough data yet
              </p>
              <PauseToggle
                dark
                paused={paused}
                onToggle={toggle}
                className="absolute bottom-0 right-0 z-[3]"
              />
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="scroll-mt-20 border-t border-line bg-canvas">
          <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
            <Reveal>
              <p className={EYEBROW}>How it works</p>
              <h2 className={H2}>Your first week.</h2>
              <ol className="mt-12 grid gap-6 md:grid-cols-3">
                {STEPS.map(({ title, body }, i) => (
                  <li
                    key={title}
                    className="lp-card rounded-[10px] border border-line bg-surface p-6"
                  >
                    <span className="text-sm font-medium tabular-nums text-brand-700">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <h3 className="mt-4 text-xl font-medium tracking-[-0.02em] text-ink-900">
                      {title}
                    </h3>
                    <p className="mt-2 leading-relaxed text-ink-500">{body}</p>
                  </li>
                ))}
              </ol>
            </Reveal>
          </div>
        </section>

        {/* What the tutor gets */}
        <section className="border-t border-line bg-surface-muted">
          <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
            <Reveal>
              <p className={EYEBROW}>What you get</p>
              <h2 className={H2}>Everything you run, in one place.</h2>
              <div className="mt-12 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                <Panel
                  title="Classes and students"
                  body="Every class and student, with a record for each student and a code to invite them."
                />
                <Panel
                  title="Lessons and your teaching plan"
                  body="Plan and schedule lessons and take attendance. Syllabus coverage comes from the topics you teach."
                >
                  <div className="grid grid-cols-5 gap-1.5 text-center">
                    {DAYS.map((d, i) => (
                      <div key={d} className="space-y-1.5">
                        <p className="text-ink-500">{d}</p>
                        <p
                          className={`rounded-[3px] py-3 ${[0, 2, 3].includes(i) ? "bg-brand-50 text-brand-700" : "bg-surface-muted text-ink-500"}`}
                        >
                          {[0, 2, 3].includes(i) ? "Lesson" : "Free"}
                        </p>
                      </div>
                    ))}
                  </div>
                </Panel>
                <Panel
                  title="Homework and past papers"
                  body="Marked against your scheme. Marks Avora is unsure of wait for you, and you can change any mark."
                >
                  <p className="text-ink-500">Question 3b</p>
                  <p className="mt-1 text-ink-900">
                    Student answer: ionic bonding, electrons transferred
                  </p>
                  <p className="mt-3 text-ink-700">Suggested mark: 1 out of 2</p>
                  <p className="mt-1 inline-block bg-warn-100 px-2 py-0.5 text-warn-700">
                    Not sure
                  </p>
                  <div className="mt-4 flex gap-2">
                    <span className="rounded-[3px] bg-brand-600 px-3 py-1 text-white">Accept</span>
                    <span className="rounded-[3px] border border-line-strong px-3 py-1 text-ink-900">
                      Change
                    </span>
                  </div>
                </Panel>
                <Panel
                  title="Mocks and grade boundaries"
                  body="Record mock and test marks for a class. Predicted grades come from the boundaries you set, never from the AI."
                />
                <Panel
                  title="Readiness for each topic"
                  body="Every checked homework and past-paper mark counts as evidence. Where there is no work yet, Avora says so instead of showing a zero."
                >
                  <ul className="space-y-4">
                    {READINESS.map((r) => (
                      <li key={r.topic}>
                        <div className="flex justify-between gap-3 text-ink-900">
                          <span>{r.topic}</span>
                          <span className="text-ink-500">{r.word}</span>
                        </div>
                        {r.width && (
                          <div className="mt-1.5 h-1.5 bg-line">
                            <div className={`h-1.5 bg-brand-600 ${r.width}`} />
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </Panel>
                <Panel
                  title="Reports and parent updates"
                  body="Class reports for you. Each parent gets a weekly summary and a progress report for their own child, and signs in through a private link."
                >
                  <p className="text-ink-500">Chemistry this week</p>
                  <p className="mt-2 leading-relaxed text-ink-900">
                    Homework handed in on time. Bonding is going well. Energetics has not been
                    marked yet.
                  </p>
                </Panel>
              </div>
            </Reveal>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 border-t border-line bg-canvas">
          <Reveal className="mx-auto grid max-w-6xl gap-10 px-6 py-20 sm:py-24 lg:grid-cols-[1fr_2fr]">
            <div>
              <p className={EYEBROW}>Questions</p>
              <h2 className={H2}>Frequently asked</h2>
            </div>
            <div className="divide-y divide-line border-y border-line">
              {faqItems().map(({ q, a }) => (
                <details key={q} className="group py-4">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 font-medium text-ink-900 [&::-webkit-details-marker]:hidden">
                    {q}
                    <span
                      aria-hidden
                      className="text-xl leading-none text-brand-600 transition-transform group-open:rotate-45"
                    >
                      +
                    </span>
                  </summary>
                  <p className="mt-3 max-w-2xl leading-relaxed text-ink-500">{a}</p>
                </details>
              ))}
            </div>
          </Reveal>
        </section>

        {/* Closing call */}
        <section className="border-t border-line bg-surface-muted">
          <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 py-16 sm:flex-row sm:items-center">
            <h2 className={H2}>Run your whole teaching week from avora.</h2>
            <Link to="/signup" className={BTN_PRIMARY}>
              Start free as a tutor
            </Link>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
