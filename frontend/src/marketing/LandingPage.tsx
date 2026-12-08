import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AvoraGrain } from "../components/brand";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";
import { DotGlobe, ParticleStream } from "./canvases";
import { BTN_GHOST, BTN_PRIMARY, BTN_SKY, SiteFooter, SiteHeader } from "./SiteChrome";

/* Every claim on this page has to be true of the product as built. Where a line
   names a behaviour (the tutor checks what the AI wasn't sure of, missing data
   is never a zero), it is the behaviour CLAUDE.md binds the code to. No logos,
   counts or quotes appear until real ones exist. The labels and mini views are
   drawn in markup with made-up example data. */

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
function Reveal({ children, className = "" }: { children: ReactNode; className?: string }) {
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

const EYEBROW = "mb-4 font-mono text-xs uppercase tracking-[0.14em] text-brand-700";
const H2 =
  "max-w-2xl text-3xl font-medium leading-tight tracking-[-0.035em] text-ink-900 sm:text-5xl";
const HUD =
  "absolute z-[2] hidden border border-white/20 bg-canvas/70 px-2.5 py-1.5 font-mono text-[10.5px] uppercase leading-snug tracking-[0.06em] text-ink-700 before:absolute before:right-full before:top-1/2 before:h-px before:w-[46px] before:bg-white/35 before:content-[''] md:block";

const TILES = [
  { t: "Photo in", s: "from the student's phone" },
  { t: "Draft mark", s: "against your scheme" },
  { t: "You check", s: "before it counts" },
];

/* A feature card: a heading and a line of text above a small drawn view. */
function Panel({ title, body, children }: { title: string; body: string; children: ReactNode }) {
  return (
    <div className="lp-card lp-ticks flex flex-col rounded-[4px] border border-line bg-surface p-6">
      <h3 className="text-lg font-medium tracking-[-0.02em] text-ink-900">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-ink-500">{body}</p>
      <div
        aria-hidden
        className="mt-6 flex-1 rounded-[3px] border border-line bg-canvas p-4 font-mono text-xs"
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

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export default function LandingPage() {
  useDocumentTitle("Marking, readiness and reporting for IGCSE tutors");
  return (
    <div className="lp-dark min-h-screen bg-canvas">
      <AvoraGrain />
      <SiteHeader />

      <main>
        {/* Hero: a stream of marked answers */}
        <section className="relative isolate flex min-h-[620px] flex-col overflow-hidden bg-[#050507]">
          <ParticleStream className="absolute inset-0 -z-10 h-full w-full" />
          <div className="relative z-[2] mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 pb-10 pt-14 sm:pt-20 lg:max-w-[1200px]">
            <div className="flex max-w-[35rem] flex-col gap-5">
              <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-500">
                {"// marking for IGCSE tutors"}
              </p>
              <h1 className="text-balance text-[2.5rem] font-medium leading-none tracking-[-0.04em] text-ink-900 sm:text-6xl lg:text-7xl">
                Every answer marked. <span className="lp-accent">Not just counted.</span>
              </h1>
              <p className="max-w-[44ch] text-base leading-relaxed text-ink-500">
                Avora reads each photographed answer against your mark scheme and drafts the mark.
                Anything it isn't sure about waits for you to check.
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
          <div className={`${HUD} right-[30%] top-[26%]`}>
            Q2 · 2/2
            <br />
            matches your scheme
          </div>
          <div className={`${HUD} right-[8%] top-[48%]`}>
            Q3b · not sure
            <br />
            waits for you
          </div>
          <div className={`${HUD} right-[24%] top-[68%]`}>
            Q4 · 0/1
            <br />
            electrons, not ions
          </div>
          <ul className="relative z-[2] mx-auto mt-auto grid w-full max-w-6xl gap-px px-6 pb-8 sm:grid-cols-3 lg:max-w-[1200px] lg:flex lg:gap-0">
            {TILES.map((x) => (
              <li
                key={x.t}
                className="min-w-[150px] border border-white/[0.14] bg-canvas/60 px-3.5 py-2.5"
              >
                <b className="block text-lg font-medium text-ink-900 [font-family:'Space_Grotesk',var(--font-sans)]">
                  {x.t}
                </b>
                <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-ink-500">
                  {x.s}
                </span>
              </li>
            ))}
          </ul>
        </section>

        {/* Readiness: the class in orbit */}
        <section className="relative overflow-hidden border-t border-line bg-[#030712]">
          <div aria-hidden className="lp-grid pointer-events-none absolute inset-0" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-6 py-20 md:grid-cols-2 sm:py-28">
            <Reveal>
              <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-[#7dd3fc]">
                {"// readiness for each topic"}
              </p>
              <h2 className="mt-4 text-4xl font-semibold leading-[1.02] tracking-[-0.035em] text-ink-900 sm:text-6xl">
                See every answer. <span className="lp-sky">Know</span> every student.
              </h2>
              <p className="mt-5 max-w-[44ch] text-base leading-relaxed text-[#94a3b8]">
                Each homework answer is marked against your scheme and rolled up into readiness for
                each topic, so you know who needs what before the next lesson. Where there is no
                work yet, Avora says so instead of showing a zero.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link to="/signup" className={BTN_SKY}>
                  Start free as a tutor
                </Link>
              </div>
            </Reveal>
            <div className="relative mx-auto aspect-square w-full max-w-md md:max-w-none">
              <DotGlobe className="block h-full w-full" />
              {[
                "left-0 top-0 border-l border-t",
                "right-0 top-0 border-r border-t",
                "bottom-0 left-0 border-b border-l",
                "bottom-0 right-0 border-b border-r",
              ].map((c) => (
                <span
                  key={c}
                  aria-hidden
                  className={`absolute h-3.5 w-3.5 border-[#38bdf8]/60 ${c}`}
                />
              ))}
              <p className="absolute left-[2%] top-[20%] hidden whitespace-nowrap border border-[#1e293b] bg-[#030712]/85 px-2 py-1 font-mono text-[10.5px] text-[#cbd5e1] md:block">
                Q3b · <span className="lp-sky">not sure</span> → you
              </p>
              <p className="absolute right-0 top-[44%] hidden whitespace-nowrap border border-[#1e293b] bg-[#030712]/85 px-2 py-1 font-mono text-[10.5px] text-[#cbd5e1] md:block">
                Bonding · <span className="lp-sky">strong</span>
              </p>
              <p className="absolute bottom-[12%] left-[10%] hidden whitespace-nowrap border border-[#1e293b] bg-[#030712]/85 px-2 py-1 font-mono text-[10.5px] text-[#cbd5e1] md:block">
                Energetics · not enough data yet
              </p>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="scroll-mt-20 border-t border-line bg-canvas">
          <div className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
            <Reveal>
              <p className={EYEBROW}>{"// how it works"}</p>
              <h2 className={H2}>Three steps, and you check the result.</h2>
              <ol className="mt-12 grid gap-6 md:grid-cols-3">
                {STEPS.map(({ title, body }, i) => (
                  <li key={title} className="lp-card lp-ticks border border-line bg-surface p-6">
                    <span className="font-mono text-sm tabular-nums text-brand-700">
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
        <section className="border-t border-line bg-surface">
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
                  <p className="mt-1 inline-block bg-warn-100 px-2 py-0.5 text-warn-700">
                    Not sure
                  </p>
                  <div className="mt-4 flex gap-2">
                    <span className="rounded-[3px] bg-brand-600 px-3 py-1 text-canvas">Accept</span>
                    <span className="rounded-[3px] border border-line-strong px-3 py-1 text-ink-900">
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
                          <div className="mt-1.5 h-1.5 bg-surface-muted">
                            <div className={`h-1.5 bg-[#7dd3fc] ${r.width}`} />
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
              </div>
            </Reveal>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 border-t border-line bg-canvas">
          <Reveal className="mx-auto grid max-w-6xl gap-10 px-6 py-20 sm:py-24 lg:grid-cols-[1fr_2fr]">
            <div>
              <p className={EYEBROW}>{"// faq"}</p>
              <h2 className={H2}>Questions</h2>
            </div>
            <div className="divide-y divide-line border-y border-line">
              {faqItems().map(({ q, a }) => (
                <details key={q} className="group py-4">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 font-medium text-ink-900 [&::-webkit-details-marker]:hidden">
                    {q}
                    <span
                      aria-hidden
                      className="font-mono text-xl leading-none text-brand-600 transition-transform group-open:rotate-45"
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
        <section className="border-t border-line bg-surface">
          <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 py-16 sm:flex-row sm:items-center">
            <h2 className={H2}>Get your evenings back this term.</h2>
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
