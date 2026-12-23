/* Everything that moves on the landing page (T-097): the Simurgh circling the
   teaching plan, the wing, the students' feathers, the doorway, and the one
   indigo line a falling feather writes down the page as the reader scrolls.

   LandingPage.tsx renders all the words and controls. This module only finds
   the elements marked `data-scene`, draws in them, and tidies up after itself.
   The rules it keeps: a canvas is drawn only while on screen; Pause and reduced
   motion both show the finished picture; and when nothing is moving the frame
   loop stops altogether. */

import {
  ARCH_RISE,
  INDIGO,
  INK,
  TAU,
  arch,
  clamp,
  easeOut,
  feather,
  mix,
  normal,
  ray,
  rosette,
  scale,
  simurgh,
  smooth,
  starTiles,
  strokeLine,
  trace,
  vane,
  type Point,
} from "../lib/engraving";
import { PLAN, STUDENTS } from "./landingContent";

type Ctx = CanvasRenderingContext2D;
type Size = { w: number; h: number };

export type LandingState = { paused: boolean; topic: number; picked: number };
export type LandingScenes = {
  update: (next: Partial<LandingState>) => void;
  /** The reader chose a name: stay on it for a while before moving on. */
  hold: () => void;
  stop: () => void;
};

type Stage = Size & {
  canvas: HTMLCanvasElement;
  ctx: Ctx;
  draw: (stage: Stage, time: number) => void;
  /** Seconds this canvas has been moving on screen; runs its entrance. */
  age: number;
  /** Keeps moving, rather than being drawn once. */
  live: boolean;
  visible: boolean;
  dirty: boolean;
  /** Smoothed cost of one drawing, in ms. A slow device draws every other frame. */
  cost: number;
  skip: boolean;
};

const PHONE = 900;
const isNarrow = () => window.innerWidth < PHONE;

/* ------------------------------------------------- the plan, its rings, the bird */

/** One ring each: size, tilt, turn, and how many degrees its plume covers. */
const ORBITS = [
  [1, 0, 0, 268],
  [0.88, 0.5, -0.5, 130],
  [0.76, 0.62, 0.95, 162],
  [0.64, 0.55, 2.1, 196],
  [0.51, 0.7, 0.35, 246],
  [0.36, 0.5, 1.35, 452],
] as const;
/** Where on the outer ring the bird rests. */
const PERCH = -2.12;
/** Where each ring's name sits around the picture, in ring radii. */
const NAME_SPOTS: readonly Point[] = [
  [-1.12, 0.66],
  [1.25, 0.02],
  [1.2, 0.42],
  [1.02, 0.8],
  [-0.72, 1.14],
  [1.17, -0.4],
];

type Orbit = { cx: number; cy: number; r: number };
type SceneOptions = {
  grown: number;
  look: Point;
  small: boolean;
  medallion: boolean;
  /** 0 to 1: how much the plan itself is being pointed at. */
  planGlow: number;
};
type Spot = readonly [x: number, y: number, depth: number];

function orbitPoint(
  o: Orbit,
  time: number,
  look: Point,
  i: number,
  a: number,
  blend: number,
): Spot {
  const [size, tilt, turn] = ORBITS[i];
  const lean = (tilt + Math.sin(time * 0.17 + i * 1.7) * 0.12 + (i ? look[0] * 0.16 : 0)) * blend;
  const axis = turn + time * 0.035 * (i % 2 ? 1 : -1) + look[1] * 0.12;
  const r = o.r * size * (1 + Math.sin(a * 3 + time * 0.7 + i) * 0.006);
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r;
  const u = x * Math.cos(axis) + y * Math.sin(axis);
  const v = -x * Math.sin(axis) + y * Math.cos(axis);
  const w = v * Math.cos(lean);
  return [
    o.cx + u * Math.cos(axis) - w * Math.sin(axis),
    o.cy + u * Math.sin(axis) + w * Math.cos(axis),
    v * Math.sin(lean),
  ];
}

function medallion(c: Ctx, { cx, cy, r }: Orbit, grown: number) {
  c.strokeStyle = INDIGO;
  c.lineWidth = 0.8;
  for (const [size, alpha] of [
    [1.13, 0.45],
    [1.165, 0.25],
  ]) {
    c.globalAlpha = alpha * grown;
    c.beginPath();
    for (let i = 0; i <= 480; i++) {
      const a = (i / 480) * TAU;
      const lobe = r * size * (0.97 + 0.03 * Math.abs(Math.sin(a * 12)));
      c.lineTo(cx + Math.cos(a) * lobe, cy + Math.sin(a) * lobe);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
}

/** The teaching plan: a solid sun in an eight-pointed star. */
function planSun(c: Ctx, { cx, cy }: Orbit, r: number, time: number, weight: number) {
  c.globalAlpha = 1;
  c.strokeStyle = INDIGO;
  c.fillStyle = "#fff";
  c.beginPath();
  c.arc(cx, cy, r * 1.95, 0, TAU);
  c.fill();
  c.lineWidth = 0.9 * weight;
  const turn = time * 0.04;
  for (let k = 0; k < 2; k++) {
    c.beginPath();
    for (let j = 0; j <= 4; j++) {
      const a = (k * Math.PI) / 4 + (j * Math.PI) / 2 + turn;
      c.lineTo(cx + Math.cos(a) * r * 1.9, cy + Math.sin(a) * r * 1.9);
    }
    c.stroke();
  }
  for (let j = 0; j < 16; j++) {
    const a = (j * Math.PI) / 8 + turn;
    const at = (angle: number, d: number): Point => [
      cx + Math.cos(angle) * r * d,
      cy + Math.sin(angle) * r * d,
    ];
    const waist = at(a, 1.24);
    const tip = at(a, j % 2 ? 1.3 : 1.42);
    c.beginPath();
    c.moveTo(...at(a - 0.11, 1.14));
    c.quadraticCurveTo(...waist, ...tip);
    c.quadraticCurveTo(...waist, ...at(a + 0.11, 1.14));
    c.stroke();
  }
  c.beginPath();
  c.arc(cx, cy, r, 0, TAU);
  c.fillStyle = INDIGO;
  c.fill();
}

/** The eye at the end of a plume: two paper lobes and an indigo heart. */
function plumeEye(c: Ctx, at: Point, angle: number, size: number, weight: number) {
  c.save();
  c.translate(at[0], at[1]);
  c.rotate(angle);
  for (const k of [1, 0.66, 0.36]) {
    const x0 = size * (1 - k) * 0.8;
    const tip = size * 2.5 * k + x0;
    const mid = size * 1.6 * k + x0;
    c.beginPath();
    c.moveTo(tip, 0);
    c.bezierCurveTo(mid, -size * 1.15 * k, x0, -size * 1.1 * k, x0 - size * 0.2 * k, 0);
    c.bezierCurveTo(x0, size * 1.1 * k, mid, size * 1.15 * k, tip, 0);
    c.fillStyle = k < 0.5 ? INDIGO : "#fff";
    c.fill();
    if (k > 0.5) {
      c.strokeStyle = INK;
      c.lineWidth = weight * (k === 1 ? 1 : 0.6);
      c.stroke();
    }
  }
  c.restore();
}

const plumeWidth = (t: number) =>
  mix(0.3, 1, smooth(t * 1.7)) * (t > 0.9 ? mix(1, 0.3, smooth((t - 0.9) * 10)) : 1);

/** Splits a plume into the runs that pass in front of the plan, or behind it. */
function runs(line: readonly Spot[], front: boolean): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let k = 0; k <= line.length; k++) {
    const here = k < line.length && line[k][2] >= -0.001 === front;
    if (here && start < 0) start = k;
    if (!here && start >= 0) {
      const end = Math.min(line.length - 1, k);
      if (end - start >= 3) out.push([start, end]);
      start = -1;
    }
  }
  return out;
}

/** Bird, plumes, rings and plan. Returns where each of the six plumes ends. */
function flight(c: Ctx, o: Orbit, time: number, opts: SceneOptions): Point[] {
  const { grown, look, small } = opts;
  const { cx, cy, r } = o;
  const start = PERCH + (1 - easeOut(grown)) * 0.7;
  const weight = clamp(r / 300, 0.55, 1.15);
  const bob = Math.sin(time * 1.05 - 0.6) * r * 0.012;
  const tail: Point = [cx + Math.cos(start) * r * 1.05, cy + Math.sin(start) * r * 1.05 + bob];
  c.lineCap = "round";
  c.lineJoin = "round";
  if (opts.medallion) medallion(c, o, grown);

  c.globalAlpha = 0.3 * grown;
  c.strokeStyle = INK;
  c.lineWidth = 0.8 * weight;
  ORBITS.forEach((_, i) => {
    c.beginPath();
    for (let k = 0; k <= 120; k++) {
      const p = orbitPoint(o, time, look, i, (k / 120) * TAU, 1);
      c.lineTo(p[0], p[1]);
    }
    c.stroke();
  });
  c.globalAlpha = 1;

  // Each plume leaves the tail, then settles onto its own ring.
  const steps = small ? 70 : 130;
  const plumes = ORBITS.map(([, , , degrees], i) => {
    const sweep = (degrees / 180) * Math.PI * smooth(grown * 1.25 - 0.2) + 0.02;
    return Array.from({ length: steps + 1 }, (_, k): Spot => {
      const turned = (k / steps) * sweep;
      const settled = smooth(turned / 1.15);
      const ring = orbitPoint(o, time, look, i, start + turned, settled);
      const leaveX = tail[0] + turned * r * 0.62;
      const fall = turned * turned * 0.32 - turned * (0.1 + i * 0.02) + (i - 2.5) * 0.014;
      const t = smooth(turned / 0.95);
      return [mix(leaveX, ring[0], t), mix(tail[1] + fall * r, ring[1], t), ring[2] * settled];
    });
  });

  const ends: Point[] = [];
  const drawPlumes = (front: boolean) =>
    plumes.forEach((spots, i) => {
      const line = spots.map(([x, y]): Point => [x, y]);
      const teeth = (small ? 16 : 26) * ((ORBITS[i][3] * ORBITS[i][0]) / 268);
      for (const [from, to] of runs(spots, front)) {
        feather(c, line.slice(from, to + 1), r * 0.043 * (1 - i * 0.07), {
          line: weight * 0.85,
          barbs: Math.max(4, Math.round((to - from) * (small ? 0.9 : 1.15))),
          sweep: Math.min(0.4, 3.2 / (to - from)),
          profile: (u) => {
            const along = mix(from, to, u) / steps;
            return plumeWidth(along) * (1 - 0.34 * Math.pow((along * teeth) % 1, 1.6));
          },
          barbAlpha: 0.6,
          side: 1,
          open: true,
        });
      }
      if (spots[steps][2] >= -0.001 !== front) return;
      const m = normal(line, steps);
      const angle = Math.atan2(-m[0], m[1]);
      const size = r * 0.052 * (1 - i * 0.05) * smooth(grown * 2 - 1);
      if (size > 0.5) plumeEye(c, line[steps], angle, size, weight);
      ends[i] = [
        line[steps][0] + Math.cos(angle) * size * 2.5,
        line[steps][1] + Math.sin(angle) * size * 2.5,
      ];
    });

  drawPlumes(false);
  planSun(c, o, r * 0.125 * easeOut(grown * 1.6) * (1 + opts.planGlow * 0.07), time, weight);
  drawPlumes(true);
  const size = (r / 430) * (opts.medallion ? 0.92 : 1.02);
  const tilt = (start - PERCH) * 0.75 + 0.14 + Math.sin(time * 0.52) * 0.02;
  simurgh(c, [tail[0] + r * 0.03, tail[1] - r * 0.004], size, tilt, time);
  return ends;
}

/* ------------------------------------------------------------ the other canvases */

const partFeather = (u: number) =>
  Math.pow(Math.sin(Math.PI * Math.min(1, 0.02 + 0.96 * u)), 0.5) *
  (0.55 + 0.45 * Math.min(1, u * 2.2)) *
  Math.sqrt(clamp((1 - u) * 9));

type Row = { left: number; right: number; top: number; bottom: number };

/** Phone: one long feather lies above each part. */
function wingRows(c: Ctx, { w }: Size, rows: Row[], grown: number, time: number) {
  rows.forEach((row, i) => {
    const y = row.top + 64;
    const reach = (w - row.left) * grown * (0.94 - (i % 2) * 0.12);
    const line = Array.from({ length: 41 }, (_, k): Point => {
      const u = k / 40;
      const drift = Math.sin(u * 4 + time * 0.8 + i) * 2;
      return [mix(w + 20, w - reach, u), y - Math.sin(u * Math.PI) * 16 + drift];
    });
    feather(c, line, 15, { line: 0.95, barbs: 60, sweep: 0.05 });
  });
}

/** Laptop: an open wing whose six long feathers reach out to the six parts. */
function wingOpen(c: Ctx, { w }: Size, rows: Row[], grown: number, time: number) {
  const root: Point = [w - Math.max(w * 0.045, 18), (rows[0].top + rows[5].bottom) / 2 - 40];
  const lines = rows.map((row, i) =>
    Array.from({ length: 71 }, (_, k): Point => {
      const v = (k / 70) * grown;
      const y = mix(root[1] + (i - 2.5) * 12, row.bottom, 1 - Math.pow(1 - v, 2.3));
      const x = mix(root[0], row.right + w * 0.015, v);
      return [x, y + Math.sin(v * 3.4 - time * 0.9 + i * 0.6) * 5 * v];
    }),
  );
  c.globalAlpha = 0.8 * grown;
  c.strokeStyle = INK;
  c.lineWidth = 0.9;
  lines.forEach((line, i) => {
    const row = rows[i];
    const [x, y] = line.at(-1) as Point;
    c.beginPath();
    c.moveTo(x, y);
    c.bezierCurveTo(x - 30, row.bottom + 1, row.right - 40, row.bottom, row.right - 80, row.bottom);
    c.lineTo(mix(row.right - 80, row.left, grown), row.bottom);
    c.stroke();
  });
  c.globalAlpha = 1;
  // The middle feathers lie on top of the outer ones.
  for (const i of [0, 5, 1, 4, 2, 3]) {
    feather(c, lines[i], w * 0.0225, {
      line: 1.05,
      barbs: 120,
      sweep: 0.035,
      profile: partFeather,
    });
  }
  for (const [count, length, width, count2, fan] of [
    [12, 0.19, 13, 20, 2.1],
    [11, 0.125, 12, 14, 2.3],
    [10, 0.075, 10, 9, 2.5],
  ]) {
    for (let j = 0; j <= count; j++) {
      const u = (j % 2 ? count - (j >> 1) : j >> 1) / count - 0.5;
      const reach = w * length * (1 - Math.abs(u) * 0.35) * grown;
      const line = ray(root[0] + 4, root[1] + u * 66, Math.PI - u * fan, reach, -u * 0.5, 12);
      feather(c, line, width, { barbs: count2, side: 0.9 });
    }
  }
  c.strokeStyle = INK;
  c.lineWidth = 0.8;
  for (let ring = 3; ring >= 0; ring--) {
    for (let j = -6; j <= 6; j++) {
      const a = Math.PI + ((j + (ring % 2) / 2) / 6) * 1.35;
      const d = 8 + ring * 13;
      scale(c, root[0] + 6 + Math.cos(a) * d, root[1] + Math.sin(a) * d * 1.5, 8, a, 1.4);
    }
  }
}

/** One student: a standing feather filled as far as they are ready. */
function studentFeather(
  c: Ctx,
  { w, h }: Size,
  index: number,
  time: number,
  score: number | null,
  shown: number,
) {
  const tall = h * 0.93 * (0.9 + ((index * 37) % 11) / 110);
  const sway = Math.sin(time * 0.8 + index);
  const line = ray(w / 2, h, -Math.PI / 2 - 0.05 + sway * 0.012, tall, 0.16 + sway * 0.02, 40);
  const blade = line.slice(6);
  c.strokeStyle = score === null ? "#8b8d97" : INK;
  c.lineWidth = 1.3;
  strokeLine(c, line.slice(0, 8));
  if (score === null) {
    // No work yet: a dotted outline, never a feather filled to nothing.
    const width = Math.min(w * 0.24, 30);
    c.setLineDash([1.5, 6]);
    strokeLine(c, line);
    c.lineWidth = 1;
    for (const side of [-1, 1]) {
      const edge = blade.map((p, i): Point => {
        const m = normal(blade, i);
        const d = width * vane(i / (blade.length - 1)) * side;
        return [p[0] + m[0] * d, p[1] + m[1] * d];
      });
      strokeLine(c, edge);
    }
    c.setLineDash([]);
    return;
  }
  const width = Math.min(w * 0.24, 34);
  feather(c, blade, width, { barbs: 22, barbAlpha: 0.28, side: 0.85, sweep: 0.1 });
  feather(c, blade, width, {
    barbs: 92,
    barbAlpha: 1,
    barbWeight: 1.05,
    barbColour: INDIGO,
    side: 0.85,
    sweep: 0.1,
    filledTo: shown,
    clear: true,
  });
}

/** The arch over each of the three views. Drawn once. */
function viewArch(c: Ctx, { w, h }: Size) {
  const half = w / 2 - 14;
  const spring = 12 + half * ARCH_RISE;
  c.save();
  c.beginPath();
  c.rect(0, 0, w, h);
  arch(c, w / 2, h - 1, spring, half);
  c.closePath();
  c.clip("evenodd");
  c.strokeStyle = INDIGO;
  c.lineWidth = 0.7;
  c.globalAlpha = 0.42;
  starTiles(c, w, h, w / 11, w / 2);
  c.restore();
  c.strokeStyle = INK;
  c.lineWidth = 1.3;
  c.beginPath();
  arch(c, w / 2, h - 1, spring, half);
  c.stroke();
  c.lineWidth = 0.6;
  c.beginPath();
  arch(c, w / 2, h - 1, spring + 4, half - 7);
  c.stroke();
  c.lineWidth = 1;
  c.strokeRect(0.5, 0.5, w - 1, h - 1);
  rosette(c, w / 2, spring - half * 0.52, half * 0.2);
}

/** The closing doorway's measurements, shared by its canvas and the written line. */
function doorway(w: number, h: number) {
  const narrow = isNarrow();
  const floor = h - (narrow ? 44 : 58);
  const spring = floor - (narrow ? 300 : 345);
  const half = Math.min(narrow ? w * 0.4 : 330, (spring - 60) / ARCH_RISE);
  return { x: w / 2, floor, spring, half, frame: half + (narrow ? 12 : 26) };
}

/** The star-tiled wall behind the doorway, painted once and reused. */
function tiledWall({ w, h }: Size): HTMLCanvasElement {
  const wall = document.createElement("canvas");
  wall.width = w * 2;
  wall.height = h * 2;
  const c = wall.getContext("2d");
  if (!c) return wall;
  const narrow = isNarrow();
  const door = doorway(w, h);
  c.scale(2, 2);
  c.strokeStyle = INDIGO;
  c.lineWidth = 0.75;
  c.globalAlpha = 0.5;
  starTiles(c, w, door.floor, narrow ? 44 : 66, door.x);
  c.globalAlpha = 1;
  const fade = (gradient: CanvasGradient, stops: [number, number][]) => {
    for (const [at, alpha] of stops) gradient.addColorStop(at, `rgba(255,255,255,${alpha})`);
    c.fillStyle = gradient;
    c.fillRect(0, 0, w, h);
  };
  fade(c.createLinearGradient(0, 0, 0, h * 0.55), [
    [0, 1],
    [1, 0],
  ]);
  if (!narrow) {
    fade(c.createLinearGradient(0, 0, w, 0), [
      [0, 1],
      [0.24, 0.1],
      [0.76, 0.1],
      [1, 1],
    ]);
  }
  c.fillStyle = "#fff";
  c.fillRect(0, door.floor, w, h);
  c.beginPath();
  arch(c, door.x, door.floor, door.spring, door.frame);
  c.closePath();
  c.fill();
  return wall;
}

function doorwayLines(c: Ctx, w: number, door: ReturnType<typeof doorway>) {
  c.strokeStyle = INK;
  c.lineWidth = 1.1;
  c.beginPath();
  arch(c, door.x, door.floor, door.spring, door.frame);
  c.stroke();
  c.lineWidth = 0.6;
  c.beginPath();
  arch(c, door.x, door.floor, door.spring, door.half - 9);
  c.stroke();
  const inset = isNarrow() ? 0 : w * 0.06;
  c.lineWidth = 1;
  strokeLine(c, [
    [inset, door.floor],
    [w - inset, door.floor],
  ]);
}

/* ------------------------------------------------------- the line down the page */

type Box = { left: number; right: number; top: number; bottom: number; x: number; y: number };

/** An SVG path through right-angled corners, each one rounded. */
export function roundedPath(corners: readonly Point[]): string {
  let d = `M${corners[0].join(" ")}`;
  for (let i = 1; i < corners.length - 1; i++) {
    const [a, b, n] = [corners[i - 1], corners[i], corners[i + 1]];
    const before = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const after = Math.hypot(n[0] - b[0], n[1] - b[1]);
    if (!before || !after) continue;
    const r = Math.min(46, before / 2, after / 2);
    const toward = (p: Point, length: number) =>
      `${b[0] + ((p[0] - b[0]) / length) * r} ${b[1] + ((p[1] - b[1]) / length) * r}`;
    d += `L${toward(a, before)}Q${b.join(" ")} ${toward(n, after)}`;
  }
  return `${d}L${corners.at(-1)?.join(" ")}`;
}

/* ------------------------------------------------------------------------ start */

const IDLE: LandingScenes = { update: () => {}, hold: () => {}, stop: () => {} };

/** Starts every scene inside `root`. `onTurn` is told when a new name is up. */
export function startLanding(
  root: HTMLElement,
  initial: LandingState,
  onTurn: (picked: number) => void,
): LandingScenes {
  // No matchMedia means a very old browser or a test DOM: the page reads
  // completely without its pictures, so draw nothing.
  if (typeof window.matchMedia !== "function" || typeof ResizeObserver === "undefined") return IDLE;
  const all = <T extends Element>(name: string) => [
    ...root.querySelectorAll<T>(`[data-scene="${name}"]`),
  ];
  const one = <T extends Element>(name: string) => all<T>(name)[0];
  const hero = one<HTMLCanvasElement>("hero");
  const picture = one<HTMLElement>("picture");
  const door = one<HTMLCanvasElement>("door");
  const wing = one<HTMLCanvasElement>("wing");
  const inkPath = one<SVGPathElement>("ink");
  const quill = one<HTMLElement>("quill");
  const names = all<HTMLElement>("name");
  const parts = all<HTMLElement>("part");
  if (!hero?.getContext("2d")) return IDLE;

  const state = { ...initial };
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const moving = () => !motion.matches && !state.paused;
  const stages: Stage[] = [];
  const cleanups: (() => void)[] = [];
  let ready = false;
  let raf = 0;
  let clock = 0;
  let last = performance.now();
  /** This frame's share of an ease toward a target, whatever the frame rate. */
  let ease = 1;
  let heldUntil = 0;
  let turnedAt = 0;
  const pointer = { x: 0, y: 0 };
  const look = { x: 0, y: 0 };

  function paint(s: Stage) {
    const from = performance.now();
    s.dirty = false;
    s.ctx.globalAlpha = 1;
    s.ctx.clearRect(0, 0, s.w, s.h);
    s.draw(s, motion.matches ? 2 : clock);
    s.cost = mix(s.cost, performance.now() - from, 0.2);
  }
  const grown = (s: Stage, seconds: number) => (moving() ? clamp(s.age / seconds) : 1);

  function stage(canvas: HTMLCanvasElement | undefined, live: boolean, draw: Stage["draw"]) {
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const s: Stage = {
      canvas,
      ctx,
      draw,
      live,
      w: 0,
      h: 0,
      age: 0,
      visible: false,
      dirty: true,
      cost: 0,
      skip: false,
    };
    const fit = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      s.w = canvas.clientWidth;
      s.h = canvas.clientHeight;
      canvas.width = Math.max(1, s.w * ratio);
      canvas.height = Math.max(1, s.h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      s.dirty = true;
      // Resizing wipes a canvas, so repaint now rather than show a blank frame.
      if (ready) paint(s);
    };
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    fit();
    const seen = new IntersectionObserver(
      (entries) => {
        s.visible = entries.at(-1)?.isIntersecting ?? s.visible;
        s.dirty = true;
        wake();
      },
      { rootMargin: "80px" },
    );
    seen.observe(canvas);
    cleanups.push(() => {
      resize.disconnect();
      seen.disconnect();
    });
    stages.push(s);
  }

  /* The opening. */
  function orbitIn(w: number, h: number): Orbit {
    if (isNarrow() && picture) {
      const r = Math.min(w * 0.36, picture.offsetHeight / 2.95);
      return { cx: w * 0.53, cy: picture.offsetTop + picture.offsetHeight - r * 1.2, r };
    }
    const r = Math.min((h - 80) / 3.02, (w * 0.345 - 118) / 1.25);
    return { cx: w * 0.655, cy: Math.max(h * 0.53, 40 + r * 1.7), r };
  }
  const glow = names.map(() => 0);
  /** Somebody is reading a name: with the pointer on it, or the keyboard. */
  const reading = () => names.some((el) => el.matches(":hover, :focus-visible"));
  function turnNames(grownUp: boolean) {
    // The name under someone's eyes never changes; the count starts again after.
    if (reading()) turnedAt = clock;
    if (grownUp && moving() && clock > heldUntil && clock - turnedAt > 3.4) {
      turnedAt = clock;
      state.picked = (state.picked + 1) % (PLAN + 1);
      onTurn(state.picked);
    }
    glow.forEach((g, i) => {
      glow[i] = mix(g, state.picked === i ? 1 : 0, moving() ? ease : 1);
    });
  }
  function leaders(c: Ctx, { cx, cy, r }: Orbit, ends: Point[], strength: number) {
    c.strokeStyle = INDIGO;
    c.fillStyle = INDIGO;
    ends.forEach((end, i) => {
      const [sx, sy] = NAME_SPOTS[i];
      const x = cx + sx * r + (sx < 0 ? 8 : -8);
      const y = cy + sy * r;
      c.globalAlpha = strength * (0.22 + 0.78 * glow[i]);
      c.lineWidth = 0.8 + glow[i] * 0.7;
      strokeLine(c, [end, [x, y]]);
      c.globalAlpha = strength;
      c.beginPath();
      c.arc(x, y, 2.2 + glow[i] * 1.5, 0, TAU);
      c.fill();
    });
    c.globalAlpha = strength * (0.5 + 0.5 * glow[PLAN]);
    c.lineWidth = 1.1;
    strokeLine(c, [
      [cx, cy + r * 0.13],
      [cx, cy + r * 1.2],
    ]);
  }
  /** A phone has no room for lines out to the names, so the picked one's plume is ringed. */
  function markPicked(c: Ctx, ends: Point[]) {
    c.strokeStyle = INDIGO;
    c.lineWidth = 1.6;
    ends.forEach(([x, y], i) => {
      c.globalAlpha = glow[i];
      c.beginPath();
      c.arc(x, y, 7 + glow[i] * 5, 0, TAU);
      c.stroke();
    });
    c.globalAlpha = 1;
  }
  stage(hero, true, (s, time) => {
    const o = orbitIn(s.w, s.h);
    const g = grown(s, 4.2);
    turnNames(g >= 1);
    const narrow = isNarrow();
    const ends = flight(s.ctx, o, time, {
      grown: g,
      look: [look.x, look.y],
      small: narrow,
      medallion: true,
      planGlow: glow[PLAN],
    });
    if (narrow) markPicked(s.ctx, ends);
    else leaders(s.ctx, o, ends, smooth(g * 4 - 3));
  });

  stage(wing, true, (s, time) => {
    const origin = s.canvas.getBoundingClientRect();
    const rows = parts.map((el): Row => {
      const b = el.getBoundingClientRect();
      return {
        left: b.left - origin.left,
        right: b.right - origin.left,
        top: b.top - origin.top,
        bottom: b.bottom - origin.top,
      };
    });
    const drawWing = isNarrow() ? wingRows : wingOpen;
    if (rows.length === 6) drawWing(s.ctx, s, rows, easeOut(grown(s, 2)), time);
  });

  const shown = STUDENTS.map(() => 0);
  all<HTMLCanvasElement>("student").forEach((canvas, i) =>
    stage(canvas, true, (s, time) => {
      const score = STUDENTS[i].scores[state.topic];
      shown[i] = mix(shown[i], (score ?? 0) / 100, moving() ? ease : 1);
      studentFeather(s.ctx, s, i, time, score, shown[i]);
    }),
  );
  for (const canvas of all<HTMLCanvasElement>("view")) {
    stage(canvas, false, (s) => viewArch(s.ctx, s));
  }

  let wall: HTMLCanvasElement | null = null;
  let wallSize = "";
  stage(door, true, (s, time) => {
    const size = `${s.w}x${s.h}`;
    if (!wall || size !== wallSize) {
      wall = tiledWall(s);
      wallSize = size;
    }
    const d = doorway(s.w, s.h);
    s.ctx.drawImage(wall, 0, 0, s.w, s.h);
    doorwayLines(s.ctx, s.w, d);
    const r = d.half * 0.37;
    flight(s.ctx, { cx: d.x + r * 0.08, cy: d.spring - d.half * 0.36, r }, time + 3, {
      grown: grown(s, 4),
      look: [look.x, look.y],
      small: true,
      medallion: false,
      planGlow: 0,
    });
  });

  /* The feather, and the line it writes. */
  const quillCanvas = quill?.querySelector("canvas");
  const quillPen = quillCanvas?.getContext("2d");
  if (quillCanvas && quillPen) {
    quillCanvas.width = 390;
    quillCanvas.height = 540;
    quillPen.scale(3, 3);
    const line = ray(20, 170, -1.32, 158, 0.55, 40);
    quillPen.strokeStyle = INDIGO;
    quillPen.lineWidth = 1.6;
    quillPen.beginPath();
    trace(quillPen, line.slice(0, 10));
    quillPen.stroke();
    feather(quillPen, line.slice(8), 14, { barbs: 58, sweep: 0.08, barbAlpha: 0.6, side: 0.75 });
  }

  let length = 0;
  let written = 0;
  let lean = 0;
  /** How far down the page the line has reached, at even steps along it. */
  let depths: number[] = [];

  function placeNames() {
    const w = hero.clientWidth;
    const { cx, cy, r } = orbitIn(w, hero.clientHeight);
    const narrow = isNarrow();
    names.forEach((el, i) => {
      el.style.cssText = "";
      if (narrow) return;
      if (i === PLAN) {
        el.style.left = `${cx}px`;
        el.style.top = `${cy + r * 1.2 + 24}px`;
        return;
      }
      const [sx, sy] = NAME_SPOTS[i];
      el.style.top = `${cy + sy * r}px`;
      if (sx < 0) el.style.right = `${w - (cx + sx * r) + 4}px`;
      else el.style.left = `${cx + sx * r + 4}px`;
    });
    // The line leaves the opening beside this sentence, so keep the words clear of it.
    const tale = one<HTMLElement>("tale");
    if (tale) tale.style.left = narrow ? "" : `${cx + 44}px`;
  }

  function route() {
    placeNames();
    if (!inkPath) return;
    const frame = root.getBoundingClientRect();
    const box = (el: Element): Box => {
      const b = el.getBoundingClientRect();
      const left = b.left - frame.left;
      const top = b.top - frame.top;
      return {
        left,
        right: left + b.width,
        top,
        bottom: top + b.height,
        x: left + b.width / 2,
        y: top + b.height / 2,
      };
    };
    const corners = lineCorners(box, frame.width);
    if (!corners || !door) return;
    const end = box(door);
    const d = doorway(end.right - end.left, end.bottom - end.top);
    const floor = end.top + d.floor;
    const spring = end.top + d.spring;
    const narrow = isNarrow();
    const side = narrow ? 1 : -1;
    const r = d.half * 1.42;
    const turn = narrow ? 1 : 0;
    const tail = narrow ? "" : `L${d.x - d.half - 110} ${floor}`;
    const near = d.x - side * d.half;
    const far = d.x + side * d.half;
    inkPath.setAttribute(
      "d",
      `${roundedPath([...corners, [near, floor]])}L${near} ${spring}` +
        `A${r} ${r} 0 0 ${turn} ${d.x} ${spring - d.half * ARCH_RISE}` +
        `A${r} ${r} 0 0 ${turn} ${far} ${spring}L${far} ${floor}${tail}`,
    );
    length = inkPath.getTotalLength();
    inkPath.style.strokeDasharray = `${length} ${length}`;
    let lowest = 0;
    depths = Array.from({ length: 701 }, (_, i) => {
      lowest = Math.max(lowest, inkPath.getPointAtLength((length * i) / 700).y);
      return lowest;
    });
    written = Math.min(written, length);
    wake();
  }

  /** From the plan's name, through the sample lessons, down the margins to the door. */
  function lineCorners(box: (el: Element) => Box, width: number): Point[] | null {
    const knots = all<HTMLElement>("knot").map(box);
    const wrap = one<HTMLElement>("plan");
    const plan = names[PLAN];
    const feet = one<HTMLElement>("feet");
    const views = one<HTMLElement>("views");
    if (knots.length !== 6 || !wrap || !plan || !feet || !views || !door) return null;
    const name = box(plan);
    const edge = box(wrap);
    const floor = box(door).top + doorway(door.clientWidth, door.clientHeight).floor;
    const first = knots[0];
    if (isNarrow()) {
      const turn = edge.top + 30;
      const left = 11;
      const below = knots[5].bottom + 34;
      return [
        [name.x, name.bottom + 2],
        [name.x, turn],
        [left, turn],
        [left, first.top - 40],
        [first.x, first.top - 40],
        [first.x, below],
        [left, below],
        [left, floor],
      ];
    }
    const gutter = Number.parseFloat(getComputedStyle(wrap).paddingLeft) || 0;
    const left = edge.left + gutter * 0.45;
    const right = Math.min(width, edge.right) - gutter * 0.45;
    const ground = box(feet).bottom;
    const under = box(views).bottom;
    return [
      [name.x, name.bottom + 30],
      [name.x, first.y - 92],
      [left, first.y - 92],
      [left, first.y],
      [right, first.y],
      [right, ground],
      [left, ground],
      [left, under],
      [right, under],
      [right, floor],
    ];
  }

  /** Moves the pen toward the reader's place on the page. True while still moving. */
  function write(): boolean {
    if (!inkPath || !quill || !length) return false;
    const view = window.innerHeight;
    const bottom = document.documentElement.scrollHeight - view;
    const nearEnd = smooth((window.scrollY - bottom + view * 0.45) / (view * 0.45));
    const down = window.scrollY + view * mix(0.66, 1.1, nearEnd) - root.offsetTop;
    const reached = depths.findIndex((y) => y > down);
    const target = moving() && reached >= 0 ? (length * reached) / 700 : length;
    const gap = target - written;
    written = moving() && Math.abs(gap) > 0.3 ? written + gap * ease : target;
    const at = inkPath.getPointAtLength(written);
    const narrow = isNarrow();
    let rest = 0;
    if (narrow) rest = -34;
    else if (at.x < window.innerWidth * 0.09) rest = -30;
    lean = mix(lean, rest, ease);
    const sway = moving() ? Math.sin(clock * 1.3) * 2.5 : 0;
    const angle = lean + clamp(gap * 0.012, -16, narrow ? 0 : 20) + sway;
    inkPath.style.strokeDashoffset = String(length - written);
    quill.style.opacity = String(clamp((written - 40) / 80));
    quill.style.transform = `translate(${at.x}px,${at.y}px) scale(${narrow ? 0.5 : 1}) rotate(${angle}deg)`;
    return Math.abs(target - written) > 0.3;
  }

  function step(s: Stage, seconds: number) {
    if (moving()) s.age += seconds;
    s.skip = !s.skip && s.cost > 10;
    if (s.dirty || !s.skip) paint(s);
  }

  function frame(now: number) {
    raf = 0;
    const seconds = clamp((now - last) / 1000);
    last = now;
    ease = 1 - Math.exp(-seconds * 4.6);
    if (moving()) {
      clock += Math.min(0.05, seconds);
      look.x = mix(look.x, pointer.x, ease * 0.6);
      look.y = mix(look.y, pointer.y, ease * 0.6);
    }
    let busy = write();
    for (const s of stages) {
      if (!s.visible) continue;
      const alive = s.live && moving();
      if (alive || s.dirty) step(s, seconds);
      busy = busy || alive;
    }
    if (busy) raf = requestAnimationFrame(frame);
  }
  function wake() {
    if (raf || !ready) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function redraw() {
    for (const s of stages) s.dirty = true;
    wake();
  }

  const onPointer = (e: PointerEvent) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
  };
  window.addEventListener("pointermove", onPointer, { passive: true });
  window.addEventListener("scroll", wake, { passive: true });
  motion.addEventListener("change", redraw);
  // An opening question changes the page's height on every frame of its fold, and
  // working the line out again is the dearest thing here, so wait until it settles.
  let settle = 0;
  const layout = new ResizeObserver(() => {
    window.clearTimeout(settle);
    settle = window.setTimeout(route, 120);
  });
  layout.observe(root);
  let stopped = false;
  void document.fonts?.ready.then(() => {
    if (!stopped) route();
  });

  route();
  ready = true;
  for (const s of stages) paint(s);
  write();
  wake();

  return {
    update(next) {
      Object.assign(state, next);
      // Pause shows the finished picture; playing again carries on from it.
      if (next.paused) for (const s of stages) if (s.visible) s.age = 99;
      redraw();
    },
    hold() {
      heldUntil = clock + 5;
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      ready = false;
      layout.disconnect();
      window.clearTimeout(settle);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", wake);
      motion.removeEventListener("change", redraw);
      for (const clean of cleanups) clean();
    },
  };
}
