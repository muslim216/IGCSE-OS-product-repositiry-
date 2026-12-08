import type React from "react";

/* The hero centrepiece: a student's handwritten answer page being marked, with
   technical annotation lines. All made-up example work, drawn in SVG/CSS. The
   page and its leader lines are decorative (aria-hidden); the meaning is the
   real text in the labels. The marks draw in once on load, in order; under
   reduced motion the finished state shows at once (see `.lp-draw` in index.css). */

const HAND = '"Bradley Hand", "Segoe Script", "Comic Sans MS", "Marker Felt", cursive';

/* y positions on the paper (330 x 440), used by the paper and the leader lines. */
const ROWS = [
  { y: 150, text: "2. Covalent bonds share electrons", mark: "tick" },
  { y: 235, text: "3b. Dots show the outer electrons", mark: "unsure" },
  { y: 320, text: "4. Salt is held by shared electrons", mark: "cross" },
] as const;

const LABELS = [
  { top: 122, delay: 1.1, tone: "bg-ok-700", text: "Q2 · 2/2 · matches your mark scheme" },
  { top: 207, delay: 1.9, tone: "bg-warn-700", text: "Q3b · not sure · waits for you" },
  { top: 292, delay: 2.7, tone: "bg-risk-600", text: "Q4 · 0/1 · electrons, not ions" },
];

function Mark({ kind, y, delay }: { kind: string; y: number; delay: number }) {
  const style = { "--d": `${delay}s` } as React.CSSProperties;
  if (kind === "tick")
    return (
      <path
        className="lp-draw"
        pathLength={1}
        style={style}
        d={`M290 ${y - 8} l9 11 l20 -26`}
        fill="none"
        stroke="#2f9e5f"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  if (kind === "cross")
    return (
      <g stroke="#d64545" strokeWidth="4" strokeLinecap="round" fill="none">
        <path className="lp-draw" pathLength={1} style={style} d={`M292 ${y - 20} l24 24`} />
        <path
          className="lp-draw"
          pathLength={1}
          style={{ "--d": `${delay + 0.25}s` } as React.CSSProperties}
          d={`M316 ${y - 20} l-24 24`}
        />
      </g>
    );
  return (
    <g fill="none" stroke="#d99a1f" strokeWidth="3.5" strokeLinecap="round">
      <path
        className="lp-draw"
        pathLength={1}
        style={style}
        d={`M298 ${y - 19} a8 8 0 1 1 8 8 v5`}
      />
      <circle cx="306" cy={y + 6} r="1" strokeWidth="3" />
    </g>
  );
}

export default function HeroVisual() {
  return (
    <div className="relative mx-auto w-full max-w-[34rem] lg:h-[520px] lg:w-[560px] lg:max-w-none xl:origin-[25%_50%] xl:scale-[1.22]">
      {/* Faint grid and corner ticks behind the page. */}
      <div aria-hidden className="lp-grid pointer-events-none absolute -inset-4 lg:-inset-6" />
      <div aria-hidden className="lp-core pointer-events-none absolute inset-0" />
      {[
        "left-0 top-0 border-l border-t",
        "right-0 top-0 border-r border-t",
        "bottom-0 left-0 border-b border-l",
        "bottom-0 right-0 border-b border-r",
      ].map((c) => (
        <span
          key={c}
          aria-hidden
          className={`pointer-events-none absolute h-3 w-3 border-white/25 ${c}`}
        />
      ))}

      {/* The answer page, tilted a little, with a soft shadow. */}
      <div className="lp-paper relative mx-auto w-[min(100%,20.6rem)] lg:absolute lg:left-4 lg:top-10 lg:mx-0">
        <svg
          aria-hidden
          viewBox="0 0 330 440"
          className="block h-auto w-full rounded-[6px] shadow-[0_60px_110px_-20px_rgba(0,0,0,1),0_0_0_1px_rgba(255,255,255,0.06)]"
        >
          <rect width="330" height="440" rx="6" fill="#f6f1e6" />
          {Array.from({ length: 12 }, (_, i) => (
            <line
              key={i}
              x1="0"
              x2="330"
              y1={70 + i * 32}
              y2={70 + i * 32}
              stroke="#dcd3c0"
              strokeWidth="1"
            />
          ))}
          <line x1="34" x2="34" y1="0" y2="440" stroke="#e7b8b0" strokeWidth="1" />
          <text x="46" y="42" fontFamily={HAND} fontSize="17" fill="#2b3a67">
            Chemistry homework: Bonding
          </text>
          {ROWS.map((r) => (
            <text key={r.y} x="46" y={r.y} fontFamily={HAND} fontSize="16" fill="#2b3a67">
              {r.text}
            </text>
          ))}
          {ROWS.map((r, i) => (
            <Mark key={r.y} kind={r.mark} y={r.y} delay={0.8 + i * 0.8} />
          ))}
        </svg>
      </div>

      {/* Leader lines from each answer to its label (large screens only). */}
      <svg
        aria-hidden
        viewBox="0 0 560 520"
        className="pointer-events-none absolute inset-0 hidden h-full w-full lg:block"
      >
        {LABELS.map((l) => (
          <g key={l.top} className="lp-hud" style={{ "--d": `${l.delay}s` } as React.CSSProperties}>
            <circle cx={318} cy={l.top + 48} r="3" fill="#c4b5fd" />
            <path
              d={`M318 ${l.top + 48} H352 L366 ${l.top + 34} H380`}
              fill="none"
              stroke="rgba(196,181,253,0.7)"
              strokeWidth="1"
            />
          </g>
        ))}
      </svg>

      {/* The labels: real text. Stacked under the page on phones. */}
      <ul className="mt-5 space-y-2 lg:mt-0 lg:space-y-0">
        {LABELS.map((l) => (
          <li
            key={l.text}
            className="lp-hud flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.06em] text-ink-700 lg:absolute lg:left-[392px] lg:max-w-[170px] lg:items-start"
            style={{ "--d": `${l.delay}s`, top: l.top + 26 } as React.CSSProperties}
          >
            <span aria-hidden className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${l.tone}`} />
            {l.text}
          </li>
        ))}
        <li
          className="lp-hud rounded-lg border border-white/[0.14] bg-surface/70 p-3 font-mono text-[11px] uppercase tracking-[0.06em] text-ink-700 lg:absolute lg:left-[392px] lg:top-[400px] lg:w-[168px]"
          style={{ "--d": "3.4s" } as React.CSSProperties}
        >
          Bonding · building
          <span aria-hidden className="mt-2 block h-1 overflow-hidden rounded-full bg-white/10">
            <span className="lp-fill block h-1 w-1/2 origin-left rounded-full bg-brand-600" />
          </span>
        </li>
      </ul>
    </div>
  );
}
