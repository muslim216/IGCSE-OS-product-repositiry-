import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useDocumentTitle } from "../components/page";
import { SITE } from "../lib/site";
import {
  NEEDS_HELP,
  PARTS,
  PLAN,
  RINGS,
  STUDENTS,
  TOPICS,
  VIEWS,
  faqItems,
  readinessWord,
  sampleLessons,
  topicSummary,
} from "./landingContent";
import { startLanding, type LandingScenes } from "./landingScenes";
import { SiteFooter, SiteHeader } from "./SiteChrome";
import "./landing.css";

/* The public front page (T-097). The teaching plan leads and avora is pitched as
   the tutor's whole practice, never as a marking app, so marking is not
   mentioned. The pictures are decoration drawn by landingScenes.ts
   into the `data-scene` elements; everything they show is also here in words, so
   the page reads completely if nothing can be drawn. */

const START = "Start free as a tutor";

function StartLink() {
  return (
    <Link to="/signup" className="sl-btn">
      {START}
    </Link>
  );
}

function Hero({
  picked,
  onPick,
  paused,
  onPause,
}: Readonly<{
  picked: number;
  onPick: (ring: number) => void;
  paused: boolean;
  onPause: () => void;
}>) {
  const names = [...RINGS, { name: "Your teaching plan", note: "What to teach, and when" }];
  return (
    <section className="sl-hero">
      <Picture scene="hero" />
      <div className="sl-wrap">
        <div className="sl-copy">
          <h1>Everything your practice needs, in one place</h1>
          <p className="sl-lead">
            avora drafts your teaching plan from your syllabus and exam date. Lessons, homework,
            exam readiness and parent updates all turn around it.
          </p>
          <StartLink />
          <p className="sl-small">For IGCSE, O Level and A Level tutors</p>
        </div>
      </div>
      <p className="sr-only">
        A drawing of the Simurgh, a bird from old stories, in flight. Its six tail feathers circle
        your teaching plan, one for each part of the job.
      </p>
      <div className="sl-picture" data-scene="picture" />
      <div className="sl-names">
        {names.map(({ name, note }, i) => (
          <button
            key={name}
            type="button"
            data-scene="name"
            data-plan={i === PLAN || undefined}
            aria-pressed={picked === i}
            onClick={() => onPick(i)}
            onFocus={() => onPick(i)}
            onPointerEnter={() => onPick(i)}
          >
            {name} <small>{note}</small>
          </button>
        ))}
      </div>
      <button type="button" className="sl-pause" onClick={onPause}>
        {paused ? "Play" : "Pause"}
        <span className="sr-only"> the pictures</span>
      </button>
    </section>
  );
}

/** One of the drawings. The words around it say everything it shows, so it is
    hidden from a screen reader by a wrapper that takes no part in the layout. */
function Picture({ scene }: Readonly<{ scene: string }>) {
  return (
    <span aria-hidden className="contents">
      <canvas data-scene={scene} />
    </span>
  );
}

function knotClass(index: number, topic: string | null) {
  if (topic === null) return "sl-knot sl-knot-off";
  return index === 0 ? "sl-knot sl-knot-taught" : "sl-knot";
}

function PlanSection() {
  const [cancelled, setCancelled] = useState(false);
  return (
    <section id="plan" className="sl-section" data-scene="plan-section">
      <p className="sl-tale" data-scene="tale">
        In the old stories, the Simurgh leaves you a feather, so that help is never far away.
      </p>
      <div className="sl-wrap" data-scene="plan">
        <div id="how-it-works" className="sl-plan-top">
          <h2>It starts with your teaching plan</h2>
          <p className="sl-lead">
            Give avora your syllabus, lesson days, holidays and exam date. It drafts what to teach
            and when, and nothing starts until you accept it.
          </p>
        </div>
        <ol className="sl-days">
          {sampleLessons(cancelled).map(({ day, topic }, i) => (
            <li key={day}>
              <i className={knotClass(i, topic)} data-scene="knot" aria-hidden />
              <small>{day}</small>{" "}
              <b key={topic} className={topic ? "" : "sl-cancelled"}>
                {topic ?? "Cancelled"}
              </b>
            </li>
          ))}
          <li>
            <i className="sl-knot sl-knot-exam" data-scene="knot" aria-hidden />
            <small>Wed 12 May</small> <b>The exam</b>
          </li>
        </ol>
        <div className="sl-act">
          <button type="button" className="sl-ghost" onClick={() => setCancelled((v) => !v)}>
            {cancelled ? "Put the lesson back" : "Cancel Thursday 14 January"}
          </button>
          <output>
            {cancelled
              ? "Everything after it moved along by one lesson. Energetics is now on Thu 28 Jan, and it all still fits before the exam."
              : "If you cancel a lesson, the rest of the plan moves along for you. Try it."}
          </output>
        </div>
      </div>
    </section>
  );
}

function PartsSection() {
  return (
    <section className="sl-section">
      <Picture scene="wing" />
      <div className="sl-wrap">
        <h2 className="sl-narrow">Six parts of the job, around one plan</h2>
        <ul className="sl-parts">
          {PARTS.map(({ title, body }) => (
            <li key={title} data-scene="part">
              <h3>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function ReadySection({
  topic,
  onTopic,
}: Readonly<{ topic: number; onTopic: (topic: number) => void }>) {
  return (
    <section className="sl-section">
      <div className="sl-wrap">
        <h2>Know who's ready. Before the exam does.</h2>
        <fieldset className="sl-topics">
          <legend className="sr-only">Topic</legend>
          {TOPICS.map((name, i) => (
            <button key={name} type="button" aria-pressed={topic === i} onClick={() => onTopic(i)}>
              {name}
            </button>
          ))}
        </fieldset>
        <ul className="sl-students">
          {STUDENTS.map(({ name, scores }, i) => {
            const word = readinessWord(scores[topic]);
            return (
              <li key={name}>
                <div data-scene={i === 0 ? "feet" : undefined}>
                  <Picture scene="student" />
                </div>
                <b>{name}</b> <small className={word === NEEDS_HELP ? "sl-help" : ""}>{word}</small>
              </li>
            );
          })}
        </ul>
        <output className="sl-say">
          {topicSummary(topic)} Where there's no work, avora says so and never shows a zero.
        </output>
      </div>
    </section>
  );
}

function ViewsSection() {
  return (
    <section className="sl-section">
      <div className="sl-wrap">
        <h2>Everyone sees what they need</h2>
        <div className="sl-views" data-scene="views">
          {VIEWS.map(({ who, rows }) => (
            <div key={who}>
              <Picture scene="view" />
              <h3>{who}</h3>
              <dl>
                {rows.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function PricingSection() {
  return (
    <section id="pricing" className="sl-section">
      <div className="sl-wrap sl-pricing">
        <div>
          <h2>Free while we're in the pilot</h2>
          <p className="sl-lead">
            After that it's 200&nbsp;QAR a month plus 50&nbsp;QAR for each student. The first 10
            tutors pay 150&nbsp;QAR a month plus 30&nbsp;QAR for each student. Students and parents
            never pay.
          </p>
        </div>
        <div id="faq">
          {faqItems(SITE.contactEmail).map(({ q, a }) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Frieze(): ReactNode {
  return <div className="sl-frieze" aria-hidden />;
}

export default function LandingPage() {
  useDocumentTitle("Everything your practice needs, in one place");
  const root = useRef<HTMLElement>(null);
  const scenes = useRef<LandingScenes | null>(null);
  const [paused, setPaused] = useState(false);
  const [topic, setTopic] = useState(TOPICS.indexOf("Acids and bases"));
  const [picked, setPicked] = useState(PLAN);

  // Started once: later changes reach the running scenes through update().
  const initial = useRef({ paused, topic, picked });
  useEffect(() => {
    if (!root.current) return;
    const running = startLanding(root.current, initial.current, setPicked);
    scenes.current = running;
    return () => running.stop();
  }, []);
  useEffect(() => scenes.current?.update({ paused, topic }), [paused, topic]);

  // The app moves its own pages and leaves a link to a place on one, such as
  // /#pricing, to that page. Keyed so the same link works a second time.
  const { hash, key } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [hash, key]);

  function pick(ring: number) {
    setPicked(ring);
    scenes.current?.update({ picked: ring });
    scenes.current?.hold();
  }

  return (
    <div className="lp sl">
      <SiteHeader />
      <main ref={root}>
        <svg className="sl-ink" aria-hidden>
          <path data-scene="ink" />
        </svg>
        <div className="sl-quill" data-scene="quill" aria-hidden>
          <canvas />
        </div>
        <Hero picked={picked} onPick={pick} paused={paused} onPause={() => setPaused((v) => !v)} />
        <PlanSection />
        <PartsSection />
        <ReadySection topic={topic} onTopic={setTopic} />
        <ViewsSection />
        <Frieze />
        <PricingSection />
        <Frieze />
        <section className="sl-end">
          <Picture scene="door" />
          <div className="sl-door">
            <h2>Start with one class</h2>
            <StartLink />
            <p className="sl-small">Free during the pilot. No card needed.</p>
          </div>
        </section>
      </main>
      <SiteFooter note="The names, classes, dates and results shown here are samples." />
    </div>
  );
}
