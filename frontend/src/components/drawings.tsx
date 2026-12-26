import { useEffect, useRef, type ReactNode } from "react";
import {
  ARCH_RISE,
  clamp,
  feather,
  mix,
  normal,
  ray,
  simurgh,
  smooth,
  vane,
  type Point,
} from "../lib/engraving";

/* avora's shared drawings (T-100): the feather, the plan line, the arch and the
   Simurgh. Every screen that shows one uses these, so the same thing always looks
   the same. A second feather or plan line drawn inside a screen would drift.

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

const FEATHER_SIZES = { sm: "h-8", md: "h-16" };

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
}: Readonly<{ score: number | null; size?: keyof typeof FEATHER_SIZES }>) {
  const share = score === null ? 0 : Math.min(100, Math.max(0, score)) / 100;
  // A real score always shows at least one barb, so a low one never looks empty.
  const filled = score === null ? 0 : Math.max(1, Math.round(share * BARBS));
  // The outline keeps its weight on screen at every size, or the small one fades.
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${BOX.width} ${BOX.height}`}
      data-feather={score === null ? "none" : filled}
      className={`${FEATHER_SIZES[size]} w-auto shrink-0`}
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

/* ---------------------------------------------------------------- the doorway */

const DOOR = { width: 480, height: 610, floor: 604, spring: 250 };

const archPath = (half: number) => {
  const x = DOOR.width / 2;
  const curve = `A${half * 1.42} ${half * 1.42} 0 0 1`;
  const tip = DOOR.spring - half * ARCH_RISE;
  return `M${x - half} ${DOOR.floor}V${DOOR.spring}${curve} ${x} ${tip}${curve} ${x + half} ${DOOR.spring}V${DOOR.floor}`;
};
const DOOR_FRAME = archPath(180);
const DOOR_INNER = archPath(160);

/**
 * The doorway that closes the front page, in ink: for a way in and nowhere else
 * (sign in, sign up, joining a class). It draws itself once as it arrives. What
 * stands in it is ordinary content; only the lines are hidden from a screen
 * reader. Size it by its height.
 */
export function Arch({
  className = "",
  children,
}: Readonly<{ className?: string; children?: ReactNode }>) {
  return (
    <div className={`relative aspect-[480/610] ${className}`}>
      <svg
        aria-hidden
        viewBox={`0 0 ${DOOR.width} ${DOOR.height}`}
        className="absolute inset-0 h-full w-full stroke-ink-900"
        fill="none"
      >
        <path d={DOOR_FRAME} pathLength="1" className="avora-draw" strokeWidth="1.1" />
        <path d={DOOR_INNER} pathLength="1" className="avora-draw" strokeWidth="0.6" />
        <path d={`M0 ${DOOR.floor}H${DOOR.width}`} strokeWidth="1" />
      </svg>
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}

/* ---------------------------------------------------------------- the Simurgh */

const plumeWidth = (t: number) =>
  mix(0.3, 1, smooth(t * 1.7)) * (t > 0.9 ? mix(1, 0.3, smooth((t - 0.9) * 10)) : 1);

export type PlumeStyle = {
  width: number;
  weight: number;
  /** How many notches run down its edge. */
  teeth: number;
  /** Barbs for each step of the line. */
  barbs: number;
  /** Draw only this run of the line, for a plume that passes behind something. */
  from?: number;
  to?: number;
};

/** One of the Simurgh's long tail plumes. The front page draws its plumes with this too. */
export function plume(c: CanvasRenderingContext2D, line: readonly Point[], style: PlumeStyle) {
  const steps = line.length - 1;
  const { from = 0, to = steps } = style;
  feather(c, line.slice(from, to + 1), style.width, {
    line: style.weight,
    barbs: Math.max(4, Math.round((to - from) * style.barbs)),
    sweep: Math.min(0.4, 3.2 / (to - from)),
    profile: (u) => {
      const along = mix(from, to, u) / steps;
      return plumeWidth(along) * (1 - 0.34 * Math.pow((along * style.teeth) % 1, 1.6));
    },
    barbAlpha: 0.6,
    side: 1,
    open: true,
  });
}

/** Where each plume streams: its angle from the tail, its length, and its bend. */
const PLUMES = [
  [-0.14, 410, 1.05],
  [0.1, 220, 0.5],
  [0.18, 330, 0.85],
  [0.38, 240, 0.55],
  [0.44, 400, 1.05],
  [0.62, 310, 0.95],
] as const;
/** The picture's own units: how big it is, and where the tail leaves the bird. */
const FLIGHT = { width: 620, height: 740, tail: [245, 408] as Point, tilt: 0.14 };

function drawFlight(c: CanvasRenderingContext2D, scale: number) {
  const weight = clamp(scale, 0.55, 1.15);
  const [x, y] = [FLIGHT.tail[0] * scale, FLIGHT.tail[1] * scale];
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const [angle, length, bend] of PLUMES) {
    plume(c, ray(x, y, angle, length * scale, bend, 90), {
      width: 12 * scale,
      weight: weight * 0.85,
      teeth: length / 14,
      barbs: 0.9,
    });
  }
  simurgh(c, [x, y], scale, FLIGHT.tilt, 0);
}

/**
 * The Simurgh in flight, in ink: the front page's own bird, small and still. For
 * signing in, the welcome, and when something is truly finished. Never beside a
 * mark. Size it by its width.
 */
export function Simurgh({ className = "" }: Readonly<{ className?: string }>) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    // An old browser or a test DOM: the words stand on their own without it.
    if (!canvas || typeof ResizeObserver === "undefined") return;
    // Drawn when it has a size, so a phone that hides it never does the work.
    const resize = new ResizeObserver(() => {
      const width = canvas.clientWidth;
      const c = width > 0 && canvas.getContext("2d");
      if (!c) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * ratio;
      canvas.height = ((width * FLIGHT.height) / FLIGHT.width) * ratio;
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      drawFlight(c, width / FLIGHT.width);
    });
    resize.observe(canvas);
    return () => resize.disconnect();
  }, []);
  return (
    <div aria-hidden className={`aspect-[620/740] ${className}`}>
      <canvas ref={ref} className="block h-full w-full" />
    </div>
  );
}
