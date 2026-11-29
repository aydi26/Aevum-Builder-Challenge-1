"use client";

import {AEVUM_CHAIN_ID} from "@aevum/sdk";
import {useEffect, useRef, useState, type ReactNode} from "react";

/**
 * The scroll-driven opening.
 *
 * A tall empty runway scrolls; the viewport itself is pinned. Three parallel
 * lines draw themselves down the page, turn, cross, retract, and the whole
 * drawing slides up to meet the next beat — so the scrollbar is really driving
 * a timeline rather than a document. Five beats carry the argument the rest of
 * the page then backs with chain data.
 *
 * ## One flat colour, and black on it
 *
 * `#FFDE21` edge to edge, with no gradient, no mesh and no card. A landing
 * page that has exactly one idea is better served by one surface: everything
 * that is not the type or the lines is simply absent, so there is nothing to
 * look at but the argument. Black on this yellow measures about 15:1, which is
 * far past AA at any size — the only contrast risk left is the deliberately
 * dimmed body copy, which is why it stops at 0.6 rather than the 0.4 a purely
 * decorative treatment would use.
 *
 * ## Every dimension is relative
 *
 * Type is `clamp()` against `vw`, padding is `vw`, and the line geometry is
 * computed from the live viewport on every resize rather than from constants.
 * At 900px and at 2560px the composition is the same drawing, not the same
 * drawing with more empty space around it.
 *
 * ## Why this is hand-rolled rather than a scroll library
 *
 * The choreography is the only thing on screen, so it has to be exact: a line
 * must finish drawing before its beat is readable, and must finish retracting
 * before the drawing slides. That is a phase table, not a set of tweens, and
 * expressing it directly is both smaller and clearer than bending a general
 * library into it. It costs one passive scroll listener and one rAF.
 *
 * ## Three ways this refuses to be hostile
 *
 * Pinned scroll pages are usually the worst thing on a site for anyone not
 * using a mouse on a large screen, so:
 *
 *   - **`prefers-reduced-motion` gets no pinning at all.** Not a faster
 *     version — the beats render as ordinary stacked sections in normal flow.
 *     Hijacking the scrollbar *is* the motion; there is no gentle variant.
 *   - **Narrow screens get the same static fallback.** A 1500vh runway on a
 *     phone is a scroll distance nobody asked for, and the lines need width to
 *     read as anything.
 *   - **No JavaScript means the static fallback too.** The content is in the
 *     DOM from the first render and is never hidden by this component; the
 *     pinned mode is switched on after mount, once we know it is wanted.
 */

const YELLOW = "#FFDE21";

type Beat = {
  tag: string;
  title: readonly string[];
  body: string;
};

const BEATS: readonly Beat[] = [
  {
    tag: "Fiducia",
    title: ["Hold the money.", "Charge what you owe."],
    body: "The missing half of a stablecoin payment. Live on Aevum testnet.",
  },
  {
    tag: "001 — The gap",
    title: ["Stablecoins only", "push. Once."],
    body: "A transfer is final the moment it lands. There is no reserve, no adjustment, no release — so every merchant either over-charges and refunds, or trusts and hopes.",
  },
  {
    tag: "002 — The hold",
    title: ["Escrowed,", "not approved."],
    body: "The tUSD8 moves into the vault under a mandatory expiry. An allowance would not stop the payer spending the same balance a second later; a hold has to move the money.",
  },
  {
    tag: "003 — The capture",
    title: ["Charge what", "you actually owe."],
    body: "Part of it, more than once, strictly before the expiry. A hotel reserving 200 charges the 140 you spent, and the other 60 was never out of your name.",
  },
  {
    tag: "004 — The return",
    title: ["Nothing stays", "stranded."],
    body: "Void early, close and refund the remainder in one transaction, or let it lapse — after which anyone at all can return the funds to the payer. Not even the deployer can send them elsewhere.",
  },
];

/** Beats × this = runway height, in viewport heights. */
const VH_PER_BEAT = 300;

/** Below this width the pinned mode is never used. */
const MIN_PINNED_WIDTH = 900;

const LINE_COUNT = 3;
/** Three shades, so the strokes read as one line split rather than three. */
const INKS = ["#0a0a0a", "#1a1a1a", "#2a2a2a"];

/* ───────────────────────────── shared type scale ───────────────────────── */

const TAG = "font-mono uppercase";
const tagStyle = {
  fontSize: "clamp(0.62rem, 0.75vw, 0.74rem)",
  letterSpacing: "0.18em",
  opacity: 0.45,
} as const;

const h1Style = {
  fontSize: "clamp(2.2rem, 5.9vw, 5.4rem)",
  lineHeight: 1.02,
  letterSpacing: "-0.03em",
} as const;

const h2Style = {
  fontSize: "clamp(2rem, 4.5vw, 4rem)",
  lineHeight: 1.08,
  letterSpacing: "-0.03em",
} as const;

const bodyStyle = {
  fontSize: "clamp(1rem, 1.3vw, 1.2rem)",
  lineHeight: 1.75,
  opacity: 0.6,
} as const;

/* ───────────────────────────── phase table ─────────────────────────────── */

/**
 * The timeline, in scroll progress.
 *
 * Read it as: travel to a beat, hold still while a line draws, hold still
 * while it retracts, then travel again — with the drawing sliding up during
 * the travel so the next line starts where the eye already is.
 */
const T = {
  toB1: 0.08, // travel: title → beat 1
  drawA: 0.17, // beat 1 held: line A draws
  pullA: 0.23, // beat 1 held: line A retracts
  toB2: 0.31, // travel: beat 1 → beat 2  (+ lines slide up)
  drawB: 0.4, // beat 2 held: line B draws
  pullB: 0.46, // beat 2 held: line B retracts
  toB3: 0.54, // travel: beat 2 → beat 3  (+ slide up)
  drawC: 0.63, // beat 3 held: line C draws
  pullC: 0.69, // beat 3 held: line C retracts
  toB4: 0.77, // travel: beat 3 → beat 4  (+ slide up)
  drawD: 0.87, // beat 4 held: line D draws
  pullD: 0.94, // beat 4 held: line D retracts
  // 0.94 → 1 : the last beat stands alone, then the runway releases
} as const;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Smooth in and out; the lines should not start or stop abruptly. */
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
/** Progress of `t` through the window `[a, b]`. */
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
/** The CSS `clamp()` idea, in JavaScript, for geometry that must be numeric. */
const fit = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Which beat is centred, as a fractional index, so travel is continuous. */
function trackPosition(t: number): number {
  if (t <= T.toB1) return span(t, 0, T.toB1);
  if (t <= T.pullA) return 1;
  if (t <= T.toB2) return 1 + span(t, T.pullA, T.toB2);
  if (t <= T.pullB) return 2;
  if (t <= T.toB3) return 2 + span(t, T.pullB, T.toB3);
  if (t <= T.pullC) return 3;
  if (t <= T.toB4) return 3 + span(t, T.pullC, T.toB4);
  return 4;
}

/* ─────────────────────────────── geometry ──────────────────────────────── */

type Line = {d: string; width: number; ink: string};

/**
 * Three lines, each thinner and a shade lighter than the last.
 *
 * Every measurement is a fraction of the live viewport, bounded so the drawing
 * neither disappears on a laptop nor turns into a cable on a 4K monitor.
 *
 * Each line is stacked exactly **one viewport below** the last, and each slide
 * moves the drawing up by exactly one viewport. That is the whole invariant: a
 * line is on screen when its turn comes, and the arithmetic cannot drift.
 * Deriving the slides from a chain of corner radii and fractions — which is
 * what this did first — put line B at 1181px inside a 900px frame, lit and off
 * screen, because the slide that would have brought it into view does not
 * happen until *after* it draws.
 *
 * They alternate direction so the eye is handed left, then right, then left:
 *   A: down the left, turn, across to the right, turn, away down the right.
 *   B: in from the right, across to the left, turn, away down the left.
 *   C: in from the left, across to the right, turn, away down the right.
 */
function buildLines(
  w: number,
  h: number,
): {a: Line[]; b: Line[]; c: Line[]; d: Line[]; slide: number; inset: number} {
  const a: Line[] = [];
  const b: Line[] = [];
  const c: Line[] = [];
  const d: Line[] = [];

  const margin = fit(w * 0.055, 32, 120);
  const corner = fit(h * 0.075, 34, 86);
  const gap = fit(w * 0.015, 11, 26);
  const turnY = h * 0.72;
  const tail = h * 0.55; // how far a line runs off the bottom before it ends

  /**
   * How far the type must stay clear of the drawing.
   *
   * Derived from the same numbers the paths are, rather than written out as a
   * padding that looked about right: a hand-picked value held at one width and
   * then let the descending strokes cut straight through the headline and clip
   * the tag at another. This is the outermost stroke's far edge plus a margin
   * of its own, so the clearance holds at every viewport by construction.
   */
  const widest = gap * 0.48;
  const inset = margin + (LINE_COUNT - 1) * gap + widest + fit(w * 0.035, 28, 88);

  for (let i = 0; i < LINE_COUNT; i++) {
    const off = i * gap;
    const left = margin + off;
    const right = w - margin - off;
    const width = gap * (0.48 - i * 0.09);
    const ink = INKS[i];

    const yA = turnY + off;
    a.push({
      d:
        `M ${left} ${-corner} L ${left} ${yA - corner}` +
        ` Q ${left} ${yA} ${left + corner} ${yA}` +
        ` L ${right - corner} ${yA}` +
        ` Q ${right} ${yA} ${right} ${yA + corner}` +
        ` L ${right} ${yA + tail}`,
      width,
      ink,
    });

    const yB = h + turnY + off;
    b.push({
      d:
        `M ${w + margin * 2} ${yB} L ${left + corner} ${yB}` +
        ` Q ${left} ${yB} ${left} ${yB + corner}` +
        ` L ${left} ${yB + tail}`,
      width,
      ink,
    });

    const yC = 2 * h + turnY + off;
    c.push({
      d:
        `M ${-margin * 2} ${yC} L ${right - corner} ${yC}` +
        ` Q ${right} ${yC} ${right} ${yC + corner}` +
        ` L ${right} ${yC + tail}`,
      width,
      ink,
    });

    // The closing line. It alternates back to the left like B, so the last
    // beat is handed the same way the second one was — and it is the only one
    // that turns *upward* at the end, because this beat is about money going
    // back rather than onward.
    const yD = 3 * h + turnY + off;
    d.push({
      d:
        `M ${w + margin * 2} ${yD} L ${left + corner} ${yD}` +
        ` Q ${left} ${yD} ${left} ${yD - corner}` +
        ` L ${left} ${yD - tail}`,
      width,
      ink,
    });
  }

  return {a, b, c, d, slide: h, inset};
}

/* ─────────────────────────────── component ─────────────────────────────── */

export function ScrollStory() {
  // Starts false so the server, the first paint, and a reader with no
  // JavaScript all get the plain stacked version. Pinning is opt-in, after
  // we know the viewport is wide enough and the motion is wanted.
  const [pinned, setPinned] = useState(false);
  const [size, setSize] = useState<{w: number; h: number} | null>(null);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const decide = () => {
      const wide = window.innerWidth >= MIN_PINNED_WIDTH;
      setPinned(wide && !motion.matches);
      setSize({w: window.innerWidth, h: window.innerHeight});
    };

    decide();
    window.addEventListener("resize", decide);
    motion.addEventListener("change", decide);
    return () => {
      window.removeEventListener("resize", decide);
      motion.removeEventListener("change", decide);
    };
  }, []);

  return pinned && size ? <Pinned size={size} /> : <Stacked />;
}

/* ───────────────────────────── static fallback ─────────────────────────── */

/**
 * The same five beats as ordinary sections.
 *
 * Deliberately not a degraded version of the pinned one: it is the whole
 * argument, readable top to bottom, with a hairline between beats standing in
 * for the line that joins them.
 */
function Stacked() {
  return (
    <section
      className="w-full px-[clamp(1.25rem,6vw,6rem)] pt-[7rem] pb-[clamp(3rem,8vw,7rem)]"
      style={{background: YELLOW, color: "#0a0a0a"}}
    >
      {BEATS.map((beat, index) => (
        <div
          key={beat.tag}
          className={
            index > 0
              ? "mt-[clamp(2.5rem,7vw,5rem)] border-t border-black/15 pt-[clamp(2.5rem,7vw,5rem)]"
              : undefined
          }
        >
          <p className={TAG} style={tagStyle}>
            {beat.tag}
          </p>
          {index === 0 ? (
            <h1 className="mt-[1.1rem] font-semibold text-balance" style={h1Style}>
              {beat.title.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </h1>
          ) : (
            <h2 className="mt-[1.1rem] font-semibold text-balance" style={h2Style}>
              {beat.title.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </h2>
          )}
          <p className="mt-[1.3rem] max-w-[34rem]" style={bodyStyle}>
            {beat.body}
          </p>
          {index === 0 ? <Ctas className="mt-[2rem]" /> : null}
        </div>
      ))}
    </section>
  );
}

/* ────────────────────────────── pinned mode ────────────────────────────── */

function Pinned({size}: {size: {w: number; h: number}}) {
  const {w, h} = size;
  const {a, b, c, d, slide, inset} = buildLines(w, h);

  const runway = useRef<HTMLDivElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  const linesG = useRef<SVGGElement | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const hint = useRef<HTMLDivElement | null>(null);
  const pathsA = useRef<(SVGPathElement | null)[]>([]);
  const pathsB = useRef<(SVGPathElement | null)[]>([]);
  const pathsC = useRef<(SVGPathElement | null)[]>([]);
  const pathsD = useRef<(SVGPathElement | null)[]>([]);
  const beatEls = useRef<(HTMLDivElement | null)[]>([]);
  const queued = useRef<number | undefined>(undefined);

  useEffect(() => {
    const paint = () => {
      queued.current = undefined;
      const rail = runway.current;
      if (!rail) return;

      // Progress through the runway, measured from its own box rather than
      // from the document, so anything above it on the page cannot shift the
      // timeline.
      const top = rail.getBoundingClientRect().top;
      const travel = rail.offsetHeight - h;
      const t = clamp01(-top / Math.max(travel, 1));

      if (bar.current) bar.current.style.transform = `scaleX(${t})`;
      if (hint.current) hint.current.style.opacity = t > 0.02 ? "0" : "0.5";

      // The content track: one viewport height per beat.
      if (track.current) {
        track.current.style.transform = `translate3d(0, ${-trackPosition(t) * h}px, 0)`;
      }

      // The drawing slides up once per completed retraction, so the next line
      // begins near where the eye already is rather than off the bottom.
      const up =
        (ease(span(t, T.pullA, T.toB2)) +
          ease(span(t, T.pullB, T.toB3)) +
          ease(span(t, T.pullC, T.toB4))) *
        slide;
      if (linesG.current) linesG.current.setAttribute("transform", `translate(0, ${-up})`);

      // Head and tail per line. The tail never overtakes the head, so a line
      // is drawn, read, then pulled away in the direction it arrived.
      const draw = (els: (SVGPathElement | null)[], headT: number, tailT: number) => {
        els.forEach((el, i) => {
          if (!el) return;
          const stagger = i * 0.05;
          const head = ease(clamp01((headT - stagger) / (1 - stagger)));
          const tail = ease(clamp01((tailT - stagger) / (1 - stagger)));
          const len = el.getTotalLength();
          const from = tail * len;
          const visible = Math.max(0, head * len - from);
          el.style.strokeDasharray = visible <= 0 ? `0 ${len}` : `0 ${from} ${visible} ${len}`;
        });
      };

      draw(pathsA.current, span(t, T.toB1 - 0.03, T.drawA), span(t, T.drawA, T.pullA));
      draw(pathsB.current, span(t, T.toB2 - 0.03, T.drawB), span(t, T.drawB, T.pullB));
      draw(pathsC.current, span(t, T.toB3 - 0.03, T.drawC), span(t, T.drawC, T.pullC));
      draw(pathsD.current, span(t, T.toB4 - 0.03, T.drawD), span(t, T.drawD, T.pullD));

      // A beat is lit while the track is near it.
      const where = trackPosition(t);
      beatEls.current.forEach((el, i) => {
        if (!el) return;
        const near = clamp01(1 - Math.abs(where - i) * 1.8);
        el.style.opacity = String(near);
        el.style.transform = `translateY(${(1 - near) * 2.2}rem)`;
      });
    };

    const onScroll = () => {
      if (queued.current === undefined) queued.current = requestAnimationFrame(paint);
    };

    paint();
    window.addEventListener("scroll", onScroll, {passive: true});
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (queued.current !== undefined) cancelAnimationFrame(queued.current);
    };
  }, [h, slide]);

  const strokes = (lines: Line[], store: typeof pathsA, key: string) =>
    lines.map((line, i) => (
      <path
        key={`${key}${i}`}
        ref={(el) => {
          store.current[i] = el;
        }}
        d={line.d}
        fill="none"
        stroke={line.ink}
        strokeWidth={line.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ));

  return (
    <div
      ref={runway}
      className="relative w-full"
      style={{height: `${BEATS.length * VH_PER_BEAT}vh`, background: YELLOW}}
    >
      {/* Outside the pinned frame on purpose. `position: sticky` creates a
          stacking context, so a bar inside it could never rise above the
          app header; out here it can, and the header is `z-40`. */}
      <div
        ref={bar}
        aria-hidden="true"
        className="fixed top-0 left-0 z-50 h-[2px] w-full origin-left bg-black/35"
        style={{transform: "scaleX(0)"}}
      />

      <div className="sticky top-0 h-screen w-full overflow-hidden" style={{color: "#0a0a0a"}}>
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 h-full w-full"
          style={{overflow: "visible"}}
        >
          <g ref={linesG}>
            {strokes(a, pathsA, "a")}
            {strokes(b, pathsB, "b")}
            {strokes(c, pathsC, "c")}
            {strokes(d, pathsD, "d")}
          </g>
        </svg>

        {/* The track. Each beat is exactly one viewport tall, so translating
            by `index * h` centres it. */}
        <div ref={track} className="absolute inset-x-0 top-0 z-10 will-change-transform">
          {BEATS.map((beat, index) => (
            <div
              key={beat.tag}
              className="flex h-screen items-center"
              style={{paddingLeft: inset, paddingRight: inset}}
            >
              <div
                ref={(el) => {
                  beatEls.current[index] = el;
                }}
                className={
                  index === 0
                    ? "mx-auto max-w-[58rem] text-center"
                    : index % 2 === 0
                      ? "ml-auto max-w-[36rem] text-right"
                      : "max-w-[36rem]"
                }
              >
                <p className={TAG} style={tagStyle}>
                  {beat.tag}
                </p>
                {index === 0 ? (
                  <>
                    <h1 className="mt-[1.3rem] font-semibold text-balance" style={h1Style}>
                      {beat.title.map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))}
                    </h1>
                    <p className="mx-auto mt-[1.6rem] max-w-[32rem]" style={bodyStyle}>
                      {beat.body}
                    </p>
                    <Ctas className="mt-[2.2rem] justify-center" />
                  </>
                ) : (
                  <>
                    <h2 className="mt-[1.3rem] font-semibold text-balance" style={h2Style}>
                      {beat.title.map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))}
                    </h2>
                    <p
                      className={`mt-[1.6rem] max-w-[30rem] ${index % 2 === 0 ? "ml-auto" : ""}`}
                      style={bodyStyle}
                    >
                      {beat.body}
                    </p>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        <div
          ref={hint}
          aria-hidden="true"
          className="absolute bottom-[2rem] left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-[0.5rem] font-mono uppercase transition-opacity duration-500"
          style={{
            opacity: 0.5,
            fontSize: "clamp(0.55rem, 0.7vw, 0.65rem)",
            letterSpacing: "0.2em",
          }}
        >
          <span className="size-[0.25rem] animate-ping rounded-full bg-black" />
          scroll
        </div>
      </div>
    </div>
  );
}

/* ──────────────────────────────── shared ───────────────────────────────── */

function Ctas({className = ""}: {className?: string}) {
  return (
    <div className={`flex flex-wrap items-center gap-[0.7rem] ${className}`}>
      {/* Black on the yellow and yellow on the black, so the primary action
          inverts the page rather than introducing a third colour. */}
      <a
        href="/holds"
        className="group inline-flex items-center gap-[0.5rem] rounded-[0.6rem] bg-black px-[clamp(1.2rem,2.2vw,1.9rem)] py-[0.8rem] font-semibold transition hover:opacity-85"
        style={{color: YELLOW, fontSize: "clamp(0.85rem, 1vw, 0.95rem)"}}
      >
        See the live holds
        <Arrow />
      </a>
      <a
        href="/merchant"
        className="inline-flex items-center gap-[0.5rem] rounded-[0.6rem] border border-black/25 px-[clamp(1.2rem,2.2vw,1.9rem)] py-[0.8rem] font-semibold transition hover:border-black"
        style={{fontSize: "clamp(0.85rem, 1vw, 0.95rem)"}}
      >
        Merchant console
      </a>
      <span
        className="inline-flex items-center gap-[0.5rem] px-[0.3rem] font-mono"
        style={{fontSize: "clamp(0.68rem, 0.8vw, 0.78rem)", opacity: 0.55}}
      >
        <span className="relative flex size-[0.4rem]">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-black opacity-70" />
          <span className="relative inline-flex size-[0.4rem] rounded-full bg-black" />
        </span>
        chain {AEVUM_CHAIN_ID}
      </span>
    </div>
  );
}

function Arrow(): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-[1em] shrink-0 transition-transform group-hover:translate-x-[0.15em]"
    >
      <path d="M13 7l5 5-5 5M18 12H6" />
    </svg>
  );
}
