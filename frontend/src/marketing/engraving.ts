/* The pen the landing page draws with: feathers, the Simurgh, arches and star
   tiles, as fine line on a 2D canvas (T-097). Pure drawing. Nothing here knows
   about the page, time or scrolling; landingScenes.ts does.

   Rules from the owner's design: the bird is ink only, never tinted, and it is
   never shown marking anything. Indigo belongs to the page and the plan. */

export type Point = readonly [number, number];
type Ctx = CanvasRenderingContext2D;

export const INK = "#18181b";
export const INDIGO = "#4f46c8";
const PAPER = "#fff";
const { PI } = Math;
export const TAU = PI * 2;

export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
export const easeOut = (x: number) => 1 - Math.pow(1 - clamp(x), 3);

/** The unit normal of a polyline at point i. */
export function normal(line: readonly Point[], i: number): Point {
  const a = line[Math.max(0, i - 1)];
  const b = line[Math.min(line.length - 1, i + 1)];
  const x = b[0] - a[0];
  const y = b[1] - a[1];
  const n = Math.hypot(x, y) || 1;
  return [-y / n, x / n];
}

/** A Catmull-Rom curve through the knots, `steps` points per span. */
function curve(knots: readonly Point[], steps: number): Point[] {
  const out: Point[] = [];
  const last = knots.length - 1;
  for (let i = 0; i < last; i++) {
    const p = knots[Math.max(0, i - 1)];
    const a = knots[i];
    const b = knots[i + 1];
    const q = knots[Math.min(last, i + 2)];
    const at = (d: 0 | 1, t: number) =>
      0.5 *
      (2 * a[d] +
        (b[d] - p[d]) * t +
        (2 * p[d] - 5 * a[d] + 4 * b[d] - q[d]) * t * t +
        (3 * a[d] - p[d] - 3 * b[d] + q[d]) * t * t * t);
    for (let j = 0; j < steps; j++) out.push([at(0, j / steps), at(1, j / steps)]);
  }
  out.push(knots[last]);
  return out;
}

/** A gently bending line from (x, y): start angle, length, and how far it turns. */
export function ray(x: number, y: number, angle: number, length: number, bend: number, n = 12) {
  const out: Point[] = [[x, y]];
  for (let i = 0; i < n; i++) {
    const a = angle + (bend * (i + 0.5)) / n;
    x += (Math.cos(a) * length) / n;
    y += (Math.sin(a) * length) / n;
    out.push([x, y]);
  }
  return out;
}

export function trace(c: Ctx, line: readonly Point[]) {
  line.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])));
}

export function strokeLine(c: Ctx, line: readonly Point[]) {
  c.beginPath();
  trace(c, line);
  c.stroke();
}

/** The two edges of a shape that is `width(i)` wide around a centre line. */
function edges(line: readonly Point[], width: (i: number) => number, left = 1): [Point[], Point[]] {
  const l: Point[] = [];
  const r: Point[] = [];
  line.forEach((p, i) => {
    const m = normal(line, i);
    const w = width(i);
    l.push([p[0] + m[0] * w * left, p[1] + m[1] * w * left]);
    r.push([p[0] - m[0] * w, p[1] - m[1] * w]);
  });
  return [l, r];
}

function closedShape(c: Ctx, [l, r]: [Point[], Point[]]) {
  c.beginPath();
  trace(c, l);
  for (let i = r.length - 1; i >= 0; i--) c.lineTo(r[i][0], r[i][1]);
  c.closePath();
}

/** A point part of the way (0 to 1) along a polyline. */
function along(line: readonly Point[], u: number): Point {
  const n = line.length - 1;
  const f = clamp(u) * n;
  const i = Math.min(n - 1, Math.trunc(f));
  return [mix(line[i][0], line[i + 1][0], f - i), mix(line[i][1], line[i + 1][1], f - i)];
}

/* ---------------------------------------------------------------- feathers */

const taper = (t: number) => Math.sqrt(clamp((1 - t) * 7)) * Math.pow(clamp(t * 12), 0.6);
/** How wide an ordinary feather is, from its root (0) to its tip (1). */
export const vane = (t: number) =>
  Math.pow(Math.sin(PI * Math.min(1, 0.05 + 0.93 * Math.pow(t, 0.85))), 0.55) * taper(t);

export type FeatherStyle = {
  line?: number;
  barbs?: number;
  /** How far each barb leans toward the tip, as a share of the length. */
  sweep?: number;
  profile?: (t: number) => number;
  /** Width of the narrower side against the wider one. */
  side?: number;
  barbAlpha?: number;
  barbWeight?: number;
  barbColour?: string;
  /** Draw barbs only this far along: how a student's feather fills. */
  filledTo?: number;
  /** Leave what is underneath showing instead of laying paper first. */
  clear?: boolean;
  /** No end caps, for a plume drawn in several pieces. */
  open?: boolean;
};

/** One engraved feather along a line: paper, two edges, a rib, and barbs. */
export function feather(c: Ctx, line: readonly Point[], width: number, style: FeatherStyle = {}) {
  const { line: weight = 1, profile = vane, side = 0.8 } = style;
  const n = line.length - 1;
  const shape = edges(line, (i) => width * profile(i / n), side);
  const alpha = c.globalAlpha;
  closedShape(c, shape);
  if (!style.clear) {
    c.fillStyle = PAPER;
    c.fill();
  }
  c.strokeStyle = INK;
  c.lineWidth = weight;
  if (style.open) {
    c.beginPath();
    trace(c, shape[0]);
    trace(c, shape[1]);
  }
  c.stroke();
  barbs(c, line, shape, weight, style);
  c.globalAlpha = alpha;
  c.strokeStyle = INK;
  c.lineWidth = weight * 0.8;
  strokeLine(c, line);
}

function barbs(
  c: Ctx,
  line: readonly Point[],
  shape: [Point[], Point[]],
  weight: number,
  style: FeatherStyle,
) {
  const { barbs: count = 14, sweep = 0.09, filledTo = 1 } = style;
  c.beginPath();
  for (let j = 1; j < count; j++) {
    const u = 0.04 + (0.9 * j) / count;
    if (u > filledTo) break;
    const root = along(line, u);
    const lean = along(line, u + sweep * 0.6);
    for (const edge of shape) {
      const tip = along(edge, u + sweep);
      c.moveTo(root[0], root[1]);
      c.quadraticCurveTo((lean[0] + tip[0]) / 2, (lean[1] + tip[1]) / 2, tip[0], tip[1]);
    }
  }
  c.globalAlpha *= style.barbAlpha ?? 0.5;
  c.lineWidth = weight * (style.barbWeight ?? 0.5);
  if (style.barbColour) c.strokeStyle = style.barbColour;
  c.stroke();
}

/** A small overlapping scale, open at the root. */
export function scale(c: Ctx, x: number, y: number, r: number, facing: number, spread: number) {
  c.beginPath();
  c.arc(x, y, r, facing - spread, facing + spread);
  c.fillStyle = PAPER;
  c.fill();
  c.stroke();
}

/** A tapering ribbon: the crest and the wattles. */
function ribbon(c: Ctx, line: readonly Point[], width: number, weight: number) {
  const n = line.length - 1;
  closedShape(
    c,
    edges(line, (i) => width * Math.pow(1 - i / n, 0.7)),
  );
  c.fillStyle = PAPER;
  c.fill();
  c.strokeStyle = INK;
  c.lineWidth = weight;
  c.stroke();
  c.lineWidth = weight * 0.45;
  strokeLine(c, line);
}

/* ------------------------------------------------------- the Simurgh, facing left */

/** Where the tail leaves the body, in the bird's own units. */
const TAIL: Point = [92, 24];

type WingPen = { beat: number; weight: number; coarse: boolean; far: boolean };

/** The feathers of one wing, longest layer first so each covers the last. */
const WING_LAYERS = [
  { count: 17, length: 1, width: 10.5, barbs: 22, from: 0, bend: -0.34, turn: 0 },
  { count: 17, length: 0.62, width: 9.5, barbs: 14, from: 0.02, bend: -0.24, turn: 0.03 },
  { count: 15, length: 0.4, width: 8.5, barbs: 9, from: 0.02, bend: -0.16, turn: 0.05 },
  { count: 14, length: 0.24, width: 7.5, barbs: 6, from: 0, bend: -0.1, turn: 0.08 },
];

function wing(c: Ctx, { beat, weight, coarse, far }: WingPen) {
  const bone = curve(
    [
      [-20, -6],
      [-62, -62],
      [-44, -138 - beat * 14],
      [26 - beat * 26, -206 - beat * 16],
    ],
    9,
  );
  const angle = (t: number) => mix(0.42, -1.02 - beat * 0.2, Math.pow(t, 0.85)) + beat * 0.05;
  const length = (t: number) =>
    mix(104, 188, smooth(t * 1.15)) * (t > 0.9 ? 1 - (t - 0.9) * 1.3 : 1);

  for (const layer of WING_LAYERS) {
    for (let j = layer.count; j >= 0; j--) {
      const t = layer.from + ((1 - layer.from) * j) / layer.count;
      const [x, y] = along(bone, t);
      const line = ray(x, y, angle(t) + layer.turn, length(t) * layer.length, layer.bend, 11);
      feather(c, line, layer.width * (0.8 + 0.35 * t), {
        line: weight,
        barbs: coarse ? layer.barbs >> 1 : layer.barbs,
        barbAlpha: far ? 0.35 : 0.5,
        side: 0.65,
        sweep: 0.11,
      });
    }
  }

  c.strokeStyle = INK;
  c.lineWidth = weight * 0.75;
  for (let row = 2; row >= 0; row--) {
    for (let j = 13; j >= 0; j--) {
      const t = clamp((j + (row % 2) / 2) / 14);
      const [x, y] = along(bone, t);
      const a = angle(t) + 0.1;
      const d = 4 + row * 8;
      scale(c, x + Math.cos(a) * d, y + Math.sin(a) * d, 6.2, a, 1.45);
    }
  }
  c.lineWidth = weight * 1.5;
  strokeLine(c, bone);
  c.lineWidth = weight * 0.6;
  strokeLine(c, edges(bone, () => 4)[0]);
}

const BODY_WIDTHS = [6, 20, 30, 29, 18.5, 11.5, 9.5, 9];

function body(c: Ctx, head: Point, nod: number, weight: number) {
  const spine = curve(
    [[84, 22], [50, 20], [8, 12], [-36, -4], [-68, -34], [-76, -74], [-92, -106 + nod * 0.7], head],
    10,
  );
  const n = spine.length - 1;
  const width = (i: number) => {
    const q = (i / n) * 7;
    const j = Math.min(6, Math.trunc(q));
    return mix(BODY_WIDTHS[j], BODY_WIDTHS[j + 1], smooth(q - j));
  };
  closedShape(c, edges(spine, width));
  c.fillStyle = PAPER;
  c.fill();
  c.strokeStyle = INK;
  c.lineWidth = weight * 1.15;
  c.stroke();

  c.save();
  c.clip();
  c.lineWidth = weight * 0.6;
  c.globalAlpha *= 0.85;
  for (let i = 2, row = 0; i < n - 1; i += i > 40 ? 2 : 3, row++) {
    const m = normal(spine, i);
    const w = width(i);
    const across = Math.max(3, Math.round(w / 4.5));
    const facing = Math.atan2(-m[0], m[1]) + PI;
    for (let j = -across; j <= across; j++) {
      const u = ((j + (row % 2) / 2) / across) * w;
      scale(c, spine[i][0] + m[0] * u, spine[i][1] + m[1] * u, (w / across) * 1.05, facing, 1.25);
    }
  }
  c.restore();
}

/** Crest plumes: angle, length, bend, and which way the tip curls. */
const CREST = [
  [-0.62, 64, -0.5, 3.8],
  [-0.36, 74, -0.3, 3.8],
  [-0.95, 56, -0.75, 3.8],
  [-0.12, 66, 0.3, -3.6],
  [-1.3, 40, -0.9, 3.8],
] as const;

function head(c: Ctx, at: Point, nod: number, time: number, weight: number) {
  const sway = (k: number) => Math.sin(time * 1.2 + k) * 0.14;
  c.save();
  c.translate(at[0] - 6, at[1] - 5);
  c.rotate(-0.1 + nod * 0.012);
  c.scale(1.18, 1.18);

  CREST.forEach(([angle, length, bend, curl], i) => {
    const stem = ray(2 - i, -9, angle + sway(i) * 0.5, length, bend, 12);
    const [x, y] = stem[12];
    ribbon(
      c,
      [...stem, ...ray(x, y, angle + bend + 0.3, 20, curl, 10).slice(1)],
      4.2,
      weight * 0.85,
    );
  });

  // The face and the hooked beak.
  c.beginPath();
  c.moveTo(13, 9);
  c.bezierCurveTo(15, -8, 3, -16, -9, -13.5);
  c.bezierCurveTo(-15, -12, -19, -9, -22, -6.5);
  c.bezierCurveTo(-32, -6, -41, 0, -42, 13);
  c.bezierCurveTo(-37, 7, -31, 5.5, -24, 5.5);
  c.bezierCurveTo(-20, 10, -12, 13, -4, 13);
  c.closePath();
  c.fillStyle = PAPER;
  c.fill();
  c.lineWidth = weight;
  c.stroke();

  // Where the beak meets the face, the mouth, the nostril and the cheek.
  c.lineWidth = weight * 0.6;
  c.beginPath();
  c.moveTo(-22, -6.5);
  c.quadraticCurveTo(-17, -1, -24, 5.5);
  c.moveTo(-24, 2);
  c.quadraticCurveTo(-32, 1, -39, 5);
  c.moveTo(-28, -3.5);
  c.lineTo(-25.5, -2.5);
  c.moveTo(-2, 8);
  c.bezierCurveTo(5, 9, 8, 3, 4, 0);
  c.bezierCurveTo(1, -1, 0, 3, 3, 3.5);
  c.stroke();
  eye(c, time, weight);

  ribbon(c, ray(-17, 9, 2.1 + sway(4), 26, -1.2, 10), 3, weight * 0.75);
  ribbon(c, ray(-11, 11, 1.75 + sway(5), 32, -0.9, 10), 3, weight * 0.75);
  c.restore();
}

function eye(c: Ctx, time: number, weight: number) {
  const blinking = time > 1 && time % 5.3 < 0.16;
  const lid = blinking ? 0.12 : 1;
  c.beginPath();
  c.moveTo(-15, -2);
  c.bezierCurveTo(-11, -2 - 6 * lid, -4, -2 - 5 * lid, 2, -4);
  c.bezierCurveTo(-3, -1, -9, 0, -15, -2);
  c.fillStyle = PAPER;
  c.fill();
  c.lineWidth = weight * 0.8;
  c.stroke();
  if (!blinking) {
    c.beginPath();
    c.arc(-8, -3.4, 1.9, 0, TAU);
    c.fillStyle = INK;
    c.fill();
  }
  c.lineWidth = weight * 1.1;
  c.beginPath();
  c.moveTo(-16, -4);
  c.bezierCurveTo(-10, -10, -3, -9, 7, -6);
  c.stroke();
}

/** The whole bird, placed by the root of its tail. */
export function simurgh(c: Ctx, at: Point, size: number, tilt: number, time: number) {
  const weight = clamp(0.95 / size, 0.9, 2.6);
  const coarse = size < 0.5;
  const beat = Math.sin(time * 1.05);
  const nod = Math.sin(time * 0.55) * 4;
  c.save();
  c.translate(at[0], at[1]);
  c.rotate(tilt);
  c.scale(size, size);
  c.translate(-TAIL[0], -TAIL[1]);
  c.lineJoin = "round";
  c.lineCap = "round";

  c.save();
  c.globalAlpha = 0.62;
  c.translate(-26, -4);
  c.rotate(-0.62 + beat * 0.05);
  c.scale(0.86, 0.9);
  wing(c, { beat: beat * 0.8, weight: weight * 0.9, coarse: true, far: true });
  c.restore();

  // Short feathers that hide the roots of the six plumes.
  for (const k of [0.62, -0.5, 0.4, -0.28, 0.16, -0.06]) {
    feather(c, ray(62, 17, k * 0.8 + 0.12, 62 - Math.abs(k) * 18, k * 0.5, 10), 7, {
      line: weight,
      barbs: 9,
    });
  }
  const headAt: Point = [-106 + nod * 0.6, -122 + nod];
  body(c, headAt, nod, weight);
  wing(c, { beat, weight, coarse, far: false });
  head(c, headAt, nod, time, weight);
  c.restore();
}

/* --------------------------------------------------------- Ottoman ornament */

/** The rise of a pointed arch above its springing line, for a half-width of 1. */
export const ARCH_RISE = 1.3565;

/** A pointed arch: centre, the floor, where the curve springs, half its width. */
export function arch(c: Ctx, x: number, floor: number, spring: number, half: number) {
  const offset = half * 0.42;
  const r = half + offset;
  const turn = Math.acos(offset / r);
  c.moveTo(x - half, floor);
  c.lineTo(x - half, spring);
  c.arc(x + offset, spring, r, PI, PI + turn);
  c.arc(x - offset, spring, r, -turn, 0);
  c.lineTo(x + half, floor);
}

function star(c: Ctx, x: number, y: number, outer: number, inner: number, points: number, a = 0) {
  for (let j = 0; j <= points * 2; j++) {
    const r = j % 2 ? inner : outer;
    const t = a + (j * PI) / points;
    const px = x + Math.cos(t) * r;
    const py = y + Math.sin(t) * r;
    if (j) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
}

/** Eight-pointed star tiles over a box, one of them centred on `middle`. */
export function starTiles(c: Ctx, width: number, height: number, tile: number, middle: number) {
  c.beginPath();
  for (let x = middle - Math.ceil(middle / tile) * tile; x <= width + tile; x += tile) {
    for (let y = height; y >= -tile; y -= tile) {
      star(c, x, y, tile * 0.5, tile * 0.383, 8);
      star(c, x, y, tile * 0.4, tile * 0.306, 8);
      star(c, x, y, tile * 0.15, tile * 0.07, 8, PI / 8);
      star(c, x + tile / 2, y - tile / 2, tile * 0.13, tile * 0.05, 4);
    }
  }
  c.stroke();
}

/** A twelve-petal rosette with the plan's solid indigo centre. */
export function rosette(c: Ctx, x: number, y: number, r: number) {
  c.strokeStyle = INDIGO;
  c.lineWidth = 1;
  for (let j = 0; j < 12; j++) {
    c.save();
    c.translate(x, y);
    c.rotate((j * PI) / 6);
    c.beginPath();
    c.moveTo(0, -r * 0.36);
    c.bezierCurveTo(r * 0.3, -r * 0.55, r * 0.22, -r * 0.9, 0, -r);
    c.bezierCurveTo(-r * 0.22, -r * 0.9, -r * 0.3, -r * 0.55, 0, -r * 0.36);
    c.stroke();
    c.restore();
  }
  c.beginPath();
  c.arc(x, y, r * 0.26, 0, TAU);
  c.fillStyle = INDIGO;
  c.fill();
}
