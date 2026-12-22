import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Pause, Play } from "lucide-react";
import { Button, buttonClasses } from "../../components/controls";
import { useDocumentTitle } from "../../components/page";
import { motionAllowed } from "../../lib/motion";
import { LOOP, SAMPLE_CLASS, SAMPLE_META, STOPS } from "./stops";

const CAPTION_MS = 4000;

function StopView({
  index,
  onBack,
  onNext,
}: Readonly<{ index: number; onBack: () => void; onNext: () => void }>) {
  const stop = STOPS[index];
  const heading = useRef<HTMLHeadingElement>(null);
  // Each stop is read out as it opens, and the keyboard carries on from here.
  useEffect(() => heading.current?.focus(), [index]);
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
      <section
        aria-label={`Sample: ${stop.place}`}
        className="rounded-xl border border-line bg-surface max-lg:order-2"
      >
        <div className="border-b border-line px-5 py-4">
          <p className="text-xs text-ink-500">
            {stop.inClass ? `${SAMPLE_CLASS} · ${stop.place}` : stop.place}
          </p>
          {stop.inClass && <p className="mt-0.5 text-sm text-ink-500">{SAMPLE_META}</p>}
          <p className="mt-2 flex items-baseline justify-between gap-3">
            <span className="font-semibold text-ink-900">{stop.boxTitle}</span>
            <span className="text-sm text-ink-500">{stop.boxNote}</span>
          </p>
        </div>
        <dl className="text-sm">
          {stop.rows.map(({ title, detail, value }) => (
            <div
              key={title}
              className="flex items-center justify-between gap-4 border-line px-5 py-3 not-first:border-t"
            >
              <dt>
                <span className="block font-medium text-ink-900">{title}</span>
                <span className="text-ink-500">{detail}</span>
              </dt>
              <dd className="shrink-0 font-medium text-ink-700">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="lg:sticky lg:top-8">
        <p className="text-sm text-ink-500">
          {index + 1} of {STOPS.length}
        </p>
        <h1
          ref={heading}
          tabIndex={-1}
          className="mt-1 text-xl font-semibold text-ink-900 outline-none"
        >
          {stop.title}
        </h1>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-700">{stop.text}</p>
        <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm">
          {stop.flow.map((part, i) => (
            <span key={part} className="inline-flex items-center gap-2">
              <span className="rounded-full bg-brand-50 px-2.5 py-1 font-medium text-brand-700">
                {part}
              </span>
              {i < stop.flow.length - 1 && (
                <ArrowRight aria-label="then" className="h-3.5 w-3.5 text-ink-500" />
              )}
            </span>
          ))}
        </p>
        <div className="mt-6 flex gap-3">
          {index > 0 && (
            <Button variant="secondary" onClick={onBack}>
              Back
            </Button>
          )}
          <Button onClick={onNext}>
            {index === STOPS.length - 1 ? "See how it fits together" : "Next"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Half a minute, one caption at a time, and it can be paused. Where motion is
 *  turned off it does not play: the captions are simply a list. */
function HowItFits() {
  const [moves] = useState(motionAllowed);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(moves);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const ended = at >= LOOP.length;
  useEffect(() => {
    if (!playing || ended) return;
    const timer = setTimeout(() => setAt((n) => n + 1), CAPTION_MS);
    return () => clearTimeout(timer);
  }, [playing, ended, at]);

  return (
    <div className="mx-auto max-w-2xl py-6">
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-center text-2xl font-semibold text-ink-900 outline-none"
      >
        How Avora fits together
      </h1>
      <ol className="mt-8 space-y-2">
        {LOOP.map((part, i) => {
          const reached = !moves || i <= at;
          const now = moves && i === at;
          return (
            <li
              key={part.name}
              aria-current={now ? "step" : undefined}
              className={`flex gap-4 rounded-xl px-4 py-3 transition-colors duration-200 ${
                now ? "bg-brand-50" : ""
              }`}
            >
              <span
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-semibold transition-colors duration-200 ${
                  reached ? "bg-brand-600 text-white" : "border border-line-strong text-ink-700"
                }`}
              >
                {i + 1}
              </span>
              <span>
                <span className="block font-medium text-ink-900">{part.name}</span>
                <span className="text-[15px] leading-relaxed text-ink-700">{part.caption}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 px-4 text-[15px] text-ink-700">
        Then the report shows the weak topics, and you plan them back in.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        {moves && !ended && (
          <Button variant="secondary" onClick={() => setPlaying((p) => !p)}>
            {playing ? (
              <Pause aria-hidden className="h-4 w-4" />
            ) : (
              <Play aria-hidden className="h-4 w-4" />
            )}
            {playing ? "Pause" : "Play"}
          </Button>
        )}
        {moves && ended && (
          <Button
            variant="secondary"
            onClick={() => {
              setAt(0);
              setPlaying(true);
            }}
          >
            Watch again
          </Button>
        )}
        <Link to="/tutor" className={buttonClasses("primary")}>
          Start with my class
        </Link>
      </div>
    </div>
  );
}

/** A look round Avora on a made-up class (T-094). Reached from the end of the
 *  3-step start and from Settings, and never shown without being asked for. */
export default function TourPage() {
  const [index, setIndex] = useState(0);
  useDocumentTitle("Tour");
  return (
    <div>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-muted px-4 py-2.5 text-sm text-ink-700">
        <p>This is a sample. Nothing here is real, and it won't touch your own classes.</p>
        <Link to="/tutor" className="font-medium text-brand-600 hover:text-brand-700">
          End tour
        </Link>
      </div>
      {index < STOPS.length ? (
        <StopView
          index={index}
          onBack={() => setIndex(index - 1)}
          onNext={() => setIndex(index + 1)}
        />
      ) : (
        <HowItFits />
      )}
    </div>
  );
}
