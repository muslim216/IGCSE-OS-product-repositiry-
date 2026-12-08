import { useEffect, useRef } from "react";

/* The two canvas visuals on the public page. Both follow the same rules: the
   device pixel ratio is capped at 2, drawing pauses while the canvas is off
   screen, reduced motion gets one still frame, the canvas is resized with its
   box, and everything is torn down on unmount. They are decorative, so the
   canvas is aria-hidden; the page text carries the meaning. */

type Cleanup = () => void;

function useCanvas(setup: (cv: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => Cleanup) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    // No matchMedia means a very old browser or a test DOM: draw nothing.
    if (!cv || typeof window.matchMedia !== "function") return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    return setup(cv, ctx);
    // The visual is set up once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}

/** Runs `draw` each frame while visible; returns its own cleanup. */
function runLoop(
  cv: HTMLCanvasElement,
  still: boolean,
  fit: () => void,
  draw: (time: number) => void,
  drawStill: () => void,
): Cleanup {
  let on = true;
  let raf = 0;
  const loop = (t: number) => {
    if (on) draw(t);
    raf = requestAnimationFrame(loop);
  };
  fit();
  if (still) drawStill();
  else raf = requestAnimationFrame(loop);
  const io =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((es) => es.forEach((e) => (on = e.isIntersecting)));
  io?.observe(cv);
  const onResize = () => {
    fit();
    if (still) drawStill();
  };
  window.addEventListener("resize", onResize);
  return () => {
    cancelAnimationFrame(raf);
    io?.disconnect();
    window.removeEventListener("resize", onResize);
  };
}

function fitTo(cv: HTMLCanvasElement) {
  const r = cv.getBoundingClientRect();
  const d = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.max(1, Math.round(r.width * d));
  cv.height = Math.max(1, Math.round(r.height * d));
  return d;
}

type Particle = { t: number; lane: number; sp: number; sz: number; j: number; lit: boolean };

function seed(p: Particle, fresh: boolean) {
  p.t = fresh ? Math.random() : 0;
  p.lane = Math.random() - 0.5;
  p.sp = 0.0012 + Math.random() * 0.0026;
  p.lit = Math.random() < 0.025;
  p.sz = p.lit ? 3.4 : Math.random() < 0.1 ? 2.8 : 1.5;
  p.j = Math.random() * 6.28;
}

const STOPS = [
  [79, 70, 200],
  [124, 58, 237],
  [180, 176, 240],
];

/** Indigo, then violet, then a soft lavender, along the stream. */
function streamColour(t: number, alpha: number) {
  const k = Math.min(t, 0.999) * 2;
  const i = Math.floor(k);
  const f = k - i;
  const [a, b] = [STOPS[i], STOPS[i + 1]];
  const c = a.map((v, n) => Math.round(v + (b[n] - v) * f));
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

/** A river of particles curving from bottom-left to top-right, indigo to orange. */
export function ParticleStream({ className = "" }: { className?: string }) {
  const ref = useCanvas((cv, ctx) => {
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
          ? "rgba(79,70,200,1)"
          : streamColour(t, 0.35 + 0.55 * Math.abs(Math.sin(p.j)));
        ctx.fillRect(bx - spread * 0.55, by + spread * 0.85, p.sz * dpr, p.sz * dpr);
      }
    };
    return runLoop(
      cv,
      still,
      () => (dpr = fitTo(cv)),
      draw,
      () => {
        for (let i = 0; i < 30; i++) draw(i * 16);
      },
    );
  });
  return <canvas ref={ref} aria-hidden="true" className={className} />;
}

type Dot = { x: number; y: number; z: number; lit: number; kind: number };

/** A slowly turning globe of dots, lighting up as answers are marked. */
export function DotGlobe({ className = "" }: { className?: string }) {
  const ref = useCanvas((cv, ctx) => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const M = 900;
    const ga = Math.PI * (3 - Math.sqrt(5));
    const pts: Dot[] = Array.from({ length: M }, (_, i) => {
      const y = 1 - (i / (M - 1)) * 2;
      const r = Math.sqrt(1 - y * y);
      const th = ga * i;
      return { x: Math.cos(th) * r, y, z: Math.sin(th) * r, lit: 0, kind: Math.random() };
    });
    let rot = 0;
    let dpr = 1;
    const draw = () => {
      const w = cv.width;
      const h = cv.height;
      const R = Math.min(w, h) * 0.4;
      const cx = w / 2;
      const cy = h / 2;
      ctx.clearRect(0, 0, w, h);
      const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.25);
      g.addColorStop(0, "rgba(180,176,240,.14)");
      g.addColorStop(1, "rgba(180,176,240,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const tilt = 0.38;
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      if (!still && Math.random() < 0.9) pts[(Math.random() * M) | 0].lit = 1;
      for (const p of pts) {
        const x = p.x * c - p.z * s;
        let z = p.x * s + p.z * c;
        const y = p.y * ct - z * st;
        z = p.y * st + z * ct;
        const sc = 1 / (1.9 - z * 0.6);
        const px = cx + x * R * sc * 1.3;
        const py = cy + y * R * sc * 1.3;
        const a = 0.15 + (z + 1) * 0.35;
        if (p.lit > 0) {
          const col = p.kind < 0.6 ? "180,176,240" : p.kind < 0.8 ? "74,200,130" : "245,180,60";
          ctx.fillStyle = `rgba(${col},${1})`;
          ctx.beginPath();
          ctx.arc(px, py, (0.7 + p.lit * 2) * 1.3 * dpr * sc, 0, 6.28);
          ctx.fill();
          if (!still) p.lit *= 0.992;
          if (p.lit < 0.05) p.lit = 0;
        } else {
          ctx.fillStyle = `rgba(228,228,231,${a * 0.85})`;
          ctx.fillRect(px, py, 1.3 * dpr, 1.3 * dpr);
        }
      }
      ctx.strokeStyle = "rgba(255,255,255,.25)";
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.ellipse(cx, cy, R * 1.32, R * 0.36, -0.2, 0, 6.28);
      ctx.stroke();
      if (!still) rot += 0.0028;
    };
    return runLoop(
      cv,
      still,
      () => (dpr = fitTo(cv)),
      draw,
      () => {
        pts.forEach((p, i) => {
          if (i % 7 === 0) p.lit = 0.8;
        });
        draw();
      },
    );
  });
  return <canvas ref={ref} aria-hidden="true" className={className} />;
}
