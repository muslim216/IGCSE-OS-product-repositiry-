import { useEffect, useRef } from "react";

/* The two canvas visuals on the public page. Both follow the same rules: the
   device pixel ratio is capped at 2, the animation loop stops while the canvas
   is off screen or paused by the visitor (WCAG 2.2.2), reduced motion gets one
   still frame, the canvas is refitted only when its box changes size, and
   everything is torn down on unmount. They are decorative, so the canvas sits
   in an aria-hidden wrapper; the page text carries the meaning. */

type Cleanup = () => void;

/** Shared with the component: the pause flag, and a hook to re-evaluate the loop. */
type Control = { paused: boolean; update: () => void };

function useCanvas(
  paused: boolean,
  setup: (cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D, ctl: Control) => Cleanup,
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ctl = useRef<Control>({ paused, update: () => {} });
  useEffect(() => {
    ctl.current.paused = paused;
    ctl.current.update();
  }, [paused]);
  useEffect(() => {
    const cv = ref.current;
    // No matchMedia means a very old browser or a test DOM: draw nothing.
    if (!cv || typeof window.matchMedia !== "function") return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    return setup(cv, ctx, ctl.current);
    // The visual is set up once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}

function fitTo(cv: HTMLCanvasElement) {
  const r = cv.getBoundingClientRect();
  const d = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.max(1, Math.round(r.width * d));
  cv.height = Math.max(1, Math.round(r.height * d));
  return d;
}

/** Runs `draw` each frame only while visible, unpaused and motion is allowed. */
function runLoop(
  cv: HTMLCanvasElement,
  ctl: Control,
  still: boolean,
  fit: () => void,
  draw: (time: number) => void,
  drawStill: () => void,
): Cleanup {
  let visible = true;
  let raf = 0;
  const loop = (t: number) => {
    draw(t);
    raf = requestAnimationFrame(loop);
  };
  const update = () => {
    const run = !still && visible && !ctl.paused;
    if (run && !raf) raf = requestAnimationFrame(loop);
    if (!run && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  ctl.update = update;
  let size = "";
  const measure = () => `${cv.clientWidth}x${cv.clientHeight}`;
  const refit = () => {
    fit();
    size = measure();
    // A stopped canvas was cleared by the resize, so paint it once again.
    if (!raf) drawStill();
  };
  fit();
  size = measure();
  if (still) drawStill();
  update();
  const io =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((es) => {
          visible = es.at(-1)?.isIntersecting ?? visible;
          update();
        });
  io?.observe(cv);
  const ro =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (measure() !== size) refit();
        });
  ro?.observe(cv);
  return () => {
    cancelAnimationFrame(raf);
    ctl.update = () => {};
    io?.disconnect();
    ro?.disconnect();
  };
}

/* ---------------------------------------------------------------- stream */

type Particle = {
  t: number;
  lane: number;
  sp: number;
  sz: number;
  j: number;
  lit: boolean;
  alpha: number;
};

const STOPS = [
  [79, 70, 200],
  [124, 58, 237],
  [180, 176, 240],
];
const T_STEPS = 32;
const ALPHAS = 5;

/** Indigo, then violet, then a soft lavender, along the stream. */
function streamColour(t: number, alpha: number) {
  const k = Math.min(t, 0.999) * 2;
  const i = Math.floor(k);
  const f = k - i;
  const [a, b] = [STOPS[i], STOPS[i + 1]];
  const c = a.map((v, n) => Math.round(v + (b[n] - v) * f));
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

// Every colour a particle can have, built once: [alpha level][position].
const STREAM_COLOURS = Array.from({ length: ALPHAS }, (_, a) =>
  Array.from({ length: T_STEPS }, (_, s) =>
    streamColour(s / T_STEPS, 0.35 + (0.55 * a) / (ALPHAS - 1)),
  ),
);
const LIT_STREAM = "rgba(79,70,200,1)";

function particleSize(lit: boolean) {
  if (lit) return 3.4;
  return Math.random() < 0.1 ? 2.8 : 1.5;
}

function seed(p: Particle, fresh: boolean) {
  p.t = fresh ? Math.random() : 0;
  p.lane = Math.random() - 0.5;
  p.sp = 0.0012 + Math.random() * 0.0026;
  p.lit = Math.random() < 0.025;
  p.sz = particleSize(p.lit);
  p.j = Math.random() * 6.28;
  p.alpha = Math.floor(Math.random() * ALPHAS);
}

/** A river of particles curving from bottom-left to top-right, indigo to violet. */
export function ParticleStream({
  className = "",
  paused = false,
}: Readonly<{ className?: string; paused?: boolean }>) {
  const ref = useCanvas(paused, (cv, ctx, ctl) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const count = window.innerWidth < 640 ? 1000 : 4000;
    const P: Particle[] = Array.from({ length: count }, () => {
      const p = {} as Particle;
      seed(p, true);
      return p;
    });
    let dpr = 1;
    const draw = (time: number) => {
      const w = cv.width;
      const h = cv.height;
      // Fade the old frame to transparent (not white) so the glow behind shows.
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,.22)";
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
      for (const p of P) {
        if (!still) {
          p.t += p.sp;
          if (p.t > 1) seed(p, false);
        }
        const t = p.t;
        const sx = w * 0.04;
        const sy = h * 1.05;
        const ex = w * 1.02;
        const ey = h * 0.08;
        const cx = w * 0.55;
        const cy = h * 0.95;
        const bx = (1 - t) * (1 - t) * sx + 2 * (1 - t) * t * cx + t * t * ex;
        const by = (1 - t) * (1 - t) * sy + 2 * (1 - t) * t * cy + t * t * ey;
        const spread =
          (60 + t * 340) * dpr * p.lane + Math.sin(time * 0.001 + p.j + t * 8) * 14 * dpr * t;
        ctx.fillStyle = p.lit
          ? LIT_STREAM
          : STREAM_COLOURS[p.alpha][Math.min(T_STEPS - 1, Math.trunc(t * T_STEPS))];
        ctx.fillRect(bx - spread * 0.55, by + spread * 0.85, p.sz * dpr, p.sz * dpr);
      }
    };
    return runLoop(
      cv,
      ctl,
      still,
      () => (dpr = fitTo(cv)),
      draw,
      () => {
        for (let i = 0; i < 30; i++) draw(i * 16);
      },
    );
  });
  return (
    <div aria-hidden="true" className={className}>
      <canvas ref={ref} className="block h-full w-full" />
    </div>
  );
}

/* ----------------------------------------------------------------- globe */

type Dot = { x: number; y: number; z: number; lit: number; kind: number };

// Lavender, green, amber: the colours a marked answer lights up in.
const LIT_COLOURS = ["rgb(180,176,240)", "rgb(74,200,130)", "rgb(245,180,60)"];
const DIM_LEVELS = 16;
const DIM_COLOURS = Array.from(
  { length: DIM_LEVELS + 1 },
  (_, n) => `rgba(228,228,231,${(n / DIM_LEVELS).toFixed(3)})`,
);
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const COS_TILT = Math.cos(0.38);
const SIN_TILT = Math.sin(0.38);

function makeDots(count: number): Dot[] {
  return Array.from({ length: count }, (_, i) => {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const th = GOLDEN * i;
    return { x: Math.cos(th) * r, y, z: Math.sin(th) * r, lit: 0, kind: Math.random() };
  });
}

type View = { c: number; s: number; R: number; cx: number; cy: number; dpr: number };

/** Draws one dot, and fades its light a little if it is lit. */
function drawDot(ctx: CanvasRenderingContext2D, p: Dot, v: View, animate: boolean) {
  const x = p.x * v.c - p.z * v.s;
  const zr = p.x * v.s + p.z * v.c;
  const y = p.y * COS_TILT - zr * SIN_TILT;
  const z = p.y * SIN_TILT + zr * COS_TILT;
  const sc = 1 / (1.9 - z * 0.6);
  const px = v.cx + x * v.R * sc * 1.3;
  const py = v.cy + y * v.R * sc * 1.3;
  if (p.lit <= 0) {
    const a = (0.15 + (z + 1) * 0.35) * 0.85;
    ctx.fillStyle = DIM_COLOURS[Math.round(a * DIM_LEVELS)];
    ctx.fillRect(px, py, 1.3 * v.dpr, 1.3 * v.dpr);
    return;
  }
  ctx.fillStyle = LIT_COLOURS[Number(p.kind >= 0.6) + Number(p.kind >= 0.8)];
  ctx.beginPath();
  ctx.arc(px, py, (0.7 + p.lit * 2) * 1.3 * v.dpr * sc, 0, 6.28);
  ctx.fill();
  if (animate) p.lit *= 0.992;
  if (p.lit < 0.05) p.lit = 0;
}

/** A slowly turning globe of dots, lighting up as answers are marked. */
export function DotGlobe({
  className = "",
  paused = false,
}: Readonly<{ className?: string; paused?: boolean }>) {
  const ref = useCanvas(paused, (cv, ctx, ctl) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pts = makeDots(900);
    let rot = 0;
    let dpr = 1;
    let glow: CanvasGradient | null = null; // rebuilt only when the size changes
    const draw = () => {
      const w = cv.width;
      const h = cv.height;
      const R = Math.min(w, h) * 0.4;
      const cx = w / 2;
      const cy = h / 2;
      ctx.clearRect(0, 0, w, h);
      if (!glow) {
        glow = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.25);
        glow.addColorStop(0, "rgba(180,176,240,.14)");
        glow.addColorStop(1, "rgba(180,176,240,0)");
      }
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      if (!still && Math.random() < 0.9) pts[Math.trunc(Math.random() * pts.length)].lit = 1;
      const view = { c: Math.cos(rot), s: Math.sin(rot), R, cx, cy, dpr };
      for (const p of pts) drawDot(ctx, p, view, !still);
      ctx.strokeStyle = "rgba(255,255,255,.25)";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * 1.32, R * 0.36, -0.2, 0, 6.28);
      ctx.stroke();
      if (!still) rot += 0.0028;
    };
    return runLoop(
      cv,
      ctl,
      still,
      () => {
        dpr = fitTo(cv);
        glow = null;
      },
      draw,
      () => {
        if (still) {
          pts.forEach((p, i) => {
            if (i % 7 === 0) p.lit = 0.8;
          });
        }
        draw();
      },
    );
  });
  return (
    <div aria-hidden="true" className={className}>
      <canvas ref={ref} className="block h-full w-full" />
    </div>
  );
}
