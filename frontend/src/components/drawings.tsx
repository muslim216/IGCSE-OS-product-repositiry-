import type { ReactNode } from "react";
import { normal, ray, vane, type Point } from "../lib/engraving";

/* avora's shared drawings (T-100): the feather and the plan line. Every screen
   that shows readiness or a plan uses these, so the same thing always looks the
   same. A second feather or plan line drawn inside a screen would drift.

   They are pictures only. The words beside them carry the meaning, so each is
   hidden from assistive technology and none of them states a value by itself. */

/* ---------------------------------------------------------------- the feather */

const BOX = { width: 48, height: 104 };
const HALF = 18;
const SPINE = ray(21, 103, -Math.PI / 2 - 0.02, 100, 0.16, 40);
const BLADE = SPINE.slice(6);
/** Where the barbs begin and end along the blade, as a share of its length. */
const FROM = 0.05;
const TO = 0.93;
const BARBS = 34;

const d = (line: readonly Point[]) =>
  line.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

const edge = (side: 1 | -1) =>
  BLADE.map((p, i): Point => {
    const m = normal(BLADE, i);
    const w = HALF * vane(i / (BLADE.length - 1)) * side;
    return [p[0] + m[0] * w, p[1] + m[1] * w];
  });
const LEFT = edge(-1);
const RIGHT = edge(1);

const pointAt = (line: readonly Point[], u: number) =>
  line[Math.min(line.length - 1, Math.round(u * (line.length - 1)))];

const OUTLINE = `${d(LEFT)}${d([...RIGHT].reverse()).replace("M", "L")}Z`;
const STEM = d(SPINE);
const BARB_PATHS = Array.from({ length: BARBS }, (_, i) => {
  const u = FROM + ((TO - FROM) * i) / (BARBS - 1);
  const [x, y] = pointAt(BLADE, u);
  return [LEFT, RIGHT]
    .map((side) => {
      const [tx, ty] = pointAt(side, Math.min(1, u + 0.09));
      return `M${x.toFixed(1)} ${y.toFixed(1)}L${tx.toFixed(1)} ${ty.toFixed(1)}`;
    })
    .join("");
});

const FEATHER_SIZES = { sm: "h-8", md: "h-16", lg: "h-28" };

/**
 * How ready someone is, as a feather filled up to their score (0 to 100).
 *
 * `null` means there is no work to go on, and draws an empty dotted feather:
 * never a feather filled to nothing, which would read as a zero (PROD-2). Always
 * put the word or the figure beside it.
 */
export function Feather({
  score,
  size = "md",
  className = "",
}: Readonly<{ score: number | null; size?: keyof typeof FEATHER_SIZES; className?: string }>) {
  const share = score === null ? 0 : Math.min(100, Math.max(0, score)) / 100;
  // A real score always shows at least one barb, so a low one never looks empty.
  const filled = score === null ? 0 : Math.max(1, Math.round(share * BARBS));
  // The outline keeps its weight on screen at every size, or the small one fades.
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${BOX.width} ${BOX.height}`}
      data-feather={score === null ? "none" : filled}
      className={`${FEATHER_SIZES[size]} w-auto shrink-0 ${className}`}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {score === null ? (
        <g className="stroke-line-control" strokeWidth="1.5" strokeDasharray="0.1 3.4">
          <path d={OUTLINE} vectorEffect="non-scaling-stroke" />
          <path d={STEM} vectorEffect="non-scaling-stroke" />
        </g>
      ) : (
        <>
          <path d={BARB_PATHS.join("")} className="stroke-line-strong" strokeWidth="0.7" />
          <path
            d={BARB_PATHS.slice(0, filled).join("")}
            className="avora-fill stroke-brand-600"
            strokeWidth="2.3"
          />
          <g className="stroke-ink-900" strokeWidth="0.9">
            <path d={OUTLINE} vectorEffect="non-scaling-stroke" />
            <path d={STEM} vectorEffect="non-scaling-stroke" />
          </g>
        </>
      )}
    </svg>
  );
}

/** One loose feather, for a screen with nothing on it yet. It measures nothing. */
export function LooseFeather({ className = "h-14" }: Readonly<{ className?: string }>) {
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${BOX.width} ${BOX.height}`}
      className={`w-auto shrink-0 rotate-[28deg] stroke-ink-700 ${className}`}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={BARB_PATHS.join("")} strokeWidth="0.6" opacity="0.6" />
      <path d={OUTLINE} strokeWidth="1.1" />
      <path d={STEM} strokeWidth="1.1" />
    </svg>
  );
}

/* -------------------------------------------------------------- the plan line */

export type KnotState = "next" | "taught" | "cancelled" | "exam";

const KNOT_WORDS: Record<KnotState, string> = {
  next: "To come",
  taught: "Taught",
  cancelled: "Cancelled",
  exam: "Exam",
};

/** One lesson's mark on the plan line, on its own for a screen that lays its
    lessons out itself. The paper disc behind it breaks the line it sits on. */
export function Knot({ state }: Readonly<{ state: KnotState }>) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      data-knot={state}
      className="relative h-5 w-5 shrink-0"
      fill="none"
    >
      <circle cx="10" cy="10" r="9.5" className="fill-surface" />
      {state === "next" && (
        <circle cx="10" cy="10" r="5.5" className="stroke-brand-600" strokeWidth="1.5" />
      )}
      {state === "taught" && (
        <>
          <circle cx="10" cy="10" r="5" className="fill-brand-600" />
          <circle cx="10" cy="10" r="8.5" className="stroke-brand-600" />
        </>
      )}
      {state === "cancelled" && (
        <circle
          cx="10"
          cy="10"
          r="5.5"
          className="stroke-ink-500"
          strokeWidth="1.5"
          strokeDasharray="2.6 2.6"
        />
      )}
      {state === "exam" && (
        <>
          <path d="M10 5.5 14.5 10 10 14.5 5.5 10Z" className="fill-brand-600" />
          <path d="M10 .8 19.2 10 10 19.2 .8 10Z" className="stroke-brand-600" />
        </>
      )}
    </svg>
  );
}

export type PlanStop = { id: string | number; state: KnotState; content: ReactNode };

/**
 * Lessons on the one indigo line that means "the teaching plan". Down the left
 * on a phone; `across` turns it sideways from a laptop up, which suits about
 * eight stops or fewer. Each stop's state is also said in words to a screen
 * reader, because a shape alone would not be.
 */
export function PlanLine({
  label,
  stops,
  across = false,
}: Readonly<{ label: string; stops: PlanStop[]; across?: boolean }>) {
  return (
    <ol aria-label={label} className={across ? "lg:flex" : undefined}>
      {stops.map((stop, i) => (
        <li
          key={stop.id}
          className={`relative min-w-0 pb-6 pl-9 last:pb-0 ${
            across ? "lg:flex-1 lg:pb-0 lg:pl-0 lg:pr-4 lg:pt-9" : ""
          }`}
        >
          {i < stops.length - 1 && (
            <span
              aria-hidden
              className={`absolute left-[9.25px] top-2.5 h-full w-[1.5px] bg-brand-600 ${
                across ? "lg:left-2.5 lg:top-[9.25px] lg:h-[1.5px] lg:w-full" : ""
              }`}
            />
          )}
          <span className="absolute left-0 top-0">
            <Knot state={stop.state} />
          </span>
          <span className="sr-only">{KNOT_WORDS[stop.state]}: </span>
          {stop.content}
        </li>
      ))}
    </ol>
  );
}
