"use client";

import {AEVUM_CHAIN_ID} from "@aevum/sdk";
import {useEffect, useRef, useState} from "react";

/**
 * The scroll-driven opening.
 *
 * A tall empty runway scrolls; the viewport itself is pinned. Three parallel
 * lines draw themselves down the page, turn, cross, retract, and the whole
 * drawing scrolls up to meet the next beat — so the scrollbar is really
 * driving a timeline rather than a document. Five beats carry the argument the
 * rest of the page then backs with chain data.
 *
 * ## Why this is hand-rolled rather than a scroll library
 *
 * The choreography is the only thing on screen, so it has to be exact: a line
 * must finish drawing before its beat is readable, and must finish retracting
 * before the drawing scrolls. That is a phase table, not a set of tweens, and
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
 *   - **Narrow screens get the same static fallback.** A 2000vh runway on a
 *     phone is a scroll distance nobody asked for, and the lines need width to
 *     read as anything.
 *   - **No JavaScript means the static fallback too.** The content is in the
 *     DOM from the first render and is never hidden by this component; the
 *     pinned mode is switched on after mount, once we know it is wanted.
 */

type Beat = {
  tag: string;
  title: readonly string[];
  body: string;
};

const BEATS: readonly Beat[] = [
  {
    tag: "Hold8",
    title: ["authorize · capture · void"],
    body: "The missing half of a stablecoin payment, on Aevum testnet.",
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
const LINE_GAP = 20;
const CORNER = 65;
const MARGIN = 80;
const WIDTHS = [9, 7.5, 6];

/* ───────────────────────────── phase table ─────────────────────────────── */

/**
 * The timeline, in scroll progress.
 *
 * Read it as: travel to a beat, hold still while a line draws, hold still
 * while it retracts, then travel again — with the drawing sliding up during
 * the travel so the next line starts where the eye already is.
 */
const T = {
  toB1: 0.1, // travel: title → beat 1
  drawA: 0.21, // beat 1 held: line A draws
  pullA: 0.28, // beat 1 held: line A retracts
  toB2: 0.37, // travel: beat 1 → beat 2  (+ lines slide up)
  drawB: 0.47, // beat 2 held: line B draws
  pullB: 0.54, // beat 2 held: line B retracts
  toB3: 0.63, // travel: beat 2 → beat 3  (+ slide up)
  drawC: 0.73, // beat 3 held: line C draws
  pullC: 0.8, // beat 3 held: line C retracts
  toB4: 0.9, // travel: beat 3 → beat 4  (+ slide up)
  // 0.9 → 1 : beat 4 held, then the runway releases
} as const;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Smooth in and out; the lines should not start or stop abruptly. */
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
/** Progress of `t` through the window `[a, b]`. */
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));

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

type Line = {d: string; width: number; opacity: number};

/**
 * Three lines, each a thinner, fainter copy of the one before it, so they read
 * as one stroke that has been split rather than as unrelated paths.
 *
 * Each is stacked exactly **one viewport below** the last, and each slide moves
 * the drawing up by exactly one viewport. That is the whole invariant: a line
 * is on screen when its turn comes, and the arithmetic cannot drift. Deriving
 * the slides from a chain of corner radii and fractions — which is what this
 * did first — put line B at 1181px inside a 900px frame, lit and off screen,
 * because the slide that would have brought it into view does not happen until
 * *after* it draws.
 *
 * They alternate direction so the eye is handed left, then right, then left:
 *   A: down the left, turn, across to the right, turn, away down the right.
 *   B: in from the right, across to the left, turn, away down the left.
 *   C: in from the left, across to the right, turn, away down the right.
 */
function buildLines(w: number, h: number): {a: Line[]; b: Line[]; c: Line[]; slide: number} {
  const a: Line[] = [];
  const b: Line[] = [];
  const c: Line[] = [];

  const turnY = h * 0.72;
  const tail = h * 0.55; // how far a line runs off the bottom before it ends

  for (let i = 0; i < LINE_COUNT; i++) {
    const off = i * LINE_GAP;
    const left = MARGIN + off;
    const right = w - MARGIN - off;
    const width = WIDTHS[i];
    const opacity = (1 - i * 0.22) * 0.55;

    const yA = turnY + off;
    a.push({
      d:
        `M ${left} ${-40} L ${left} ${yA - CORNER}` +
        ` Q ${left} ${yA} ${left + CORNER} ${yA}` +
        ` L ${right - CORNER} ${yA}` +
        ` Q ${right} ${yA} ${right} ${yA + CORNER}` +
        ` L ${right} ${yA + tail}`,
      width,
      opacity,
    });

    const yB = h + turnY + off;
    b.push({
      d:
        `M ${w + 240} ${yB} L ${left + CORNER} ${yB}` +
        ` Q ${left} ${yB} ${left} ${yB + CORNER}` +
        ` L ${left} ${yB + tail}`,
      width,
      opacity,
    });

    const yC = 2 * h + turnY + off;
    c.push({
      d:
        `M ${-240} ${yC} L ${right - CORNER} ${yC}` +
        ` Q ${right} ${yC} ${right} ${yC + CORNER}` +
        ` L ${right} ${yC + tail}`,
      width,
      opacity,
    });
  }

  return {a, b, c, slide: h};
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
 * argument, readable top to bottom, with a rule between beats standing in for
 * the line that joins them.
 */
function Stacked() {
  return (
    <section className="relative isolate overflow-hidden rounded-3xl border border-line">
      <Mesh />
      <div className="mx-auto max-w-3xl px-6 py-20 sm:px-10">
        {BEATS.map((beat, index) => (
          <div
            key={beat.tag}
            className={index > 0 ? "mt-14 border-t border-line pt-14" : undefined}
          >
            <p className="font-mono text-xs tracking-[0.18em] text-ink-soft uppercase">
              {beat.tag}
            </p>
            {index === 0 ? (
              <h1 className="mt-5 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
                Hold the money.
                <br />
                <GradientText>Charge what you owe.</GradientText>
              </h1>
            ) : (
              <h2 className="mt-5 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
                {beat.title.map((line, i) => (
                  <span key={line} className="block">
                    {i === beat.title.length - 1 && index > 0 ? (
                      <GradientText>{line}</GradientText>
                    ) : (
                      line
                    )}
                  </span>
                ))}
              </h2>
            )}
            <p className="mt-5 max-w-xl text-base leading-relaxed text-ink-soft">{beat.body}</p>
          </div>
        ))}
        <Ctas className="mt-14" />
      </div>
    </section>
  );
}

/* ────────────────────────────── pinned mode ────────────────────────────── */

function Pinned({size}: {size: {w: number; h: number}}) {
  const {w, h} = size;
  const {a, b, c, slide} = buildLines(w, h);

  const frame = useRef<HTMLDivElement | null>(null);
  const runway = useRef<HTMLDivElement | null>(null);
  const track = useRef<HTMLDivElement | null>(null);
  const linesG = useRef<SVGGElement | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const hint = useRef<HTMLDivElement | null>(null);
  const pathsA = useRef<(SVGPathElement | null)[]>([]);
  const pathsB = useRef<(SVGPathElement | null)[]>([]);
  const pathsC = useRef<(SVGPathElement | null)[]>([]);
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
      if (hint.current) hint.current.style.opacity = t > 0.02 ? "0" : "0.45";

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
      // is drawn, read, then pulled away in the same direction it arrived.
      const draw = (
        els: (SVGPathElement | null)[],
        headT: number,
        tailT: number,
      ) => {
        els.forEach((el, i) => {
          if (!el) return;
          const stagger = i * 0.05;
          const head = ease(clamp01((headT - stagger) / (1 - stagger)));
          const tail = ease(clamp01((tailT - stagger) / (1 - stagger)));
          const len = el.getTotalLength();
          const from = tail * len;
          const visible = Math.max(0, head * len - from);
          el.style.strokeDasharray =
            visible <= 0 ? `0 ${len}` : `0 ${from} ${visible} ${len}`;
        });
      };

      draw(pathsA.current, span(t, T.toB1 - 0.03, T.drawA), span(t, T.drawA, T.pullA));
      draw(pathsB.current, span(t, T.toB2 - 0.03, T.drawB), span(t, T.drawB, T.pullB));
      draw(pathsC.current, span(t, T.toB3 - 0.03, T.drawC), span(t, T.drawC, T.pullC));

      // A beat is lit while the track is near it.
      const where = trackPosition(t);
      beatEls.current.forEach((el, i) => {
        if (!el) return;
        const near = clamp01(1 - Math.abs(where - i) * 1.8);
        el.style.opacity = String(near);
        el.style.transform = `translateY(${(1 - near) * 34}px)`;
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

  return (
    <div ref={runway} className="relative" style={{height: `${BEATS.length * VH_PER_BEAT}vh`}}>
      <div
        ref={frame}
        className="sticky top-0 h-screen overflow-hidden rounded-3xl border border-line"
      >
        <Mesh />

        {/* Along the bottom, not the top. The app's own header is `sticky
            top-0` with a higher stacking order, so a bar at the top of this
            frame would be painted over and never seen by anyone. */}
        <div
          ref={bar}
          aria-hidden="true"
          className="absolute bottom-0 left-0 z-30 h-0.5 w-full origin-left bg-brand/50"
          style={{transform: "scaleX(0)"}}
        />

        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 h-full w-full"
          style={{overflow: "visible"}}
        >
          <g ref={linesG}>
            {a.map((line, i) => (
              <path
                key={`a${i}`}
                ref={(el) => {
                  pathsA.current[i] = el;
                }}
                d={line.d}
                fill="none"
                stroke="var(--color-brand)"
                strokeWidth={line.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={line.opacity}
              />
            ))}
            {b.map((line, i) => (
              <path
                key={`b${i}`}
                ref={(el) => {
                  pathsB.current[i] = el;
                }}
                d={line.d}
                fill="none"
                stroke="var(--color-brand)"
                strokeWidth={line.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={line.opacity}
              />
            ))}
            {c.map((line, i) => (
              <path
                key={`c${i}`}
                ref={(el) => {
                  pathsC.current[i] = el;
                }}
                d={line.d}
                fill="none"
                stroke="var(--color-brand)"
                strokeWidth={line.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={line.opacity}
              />
            ))}
          </g>
        </svg>

        {/* The track. Each beat is exactly one viewport tall, so translating
            by `index * h` centres it. */}
        <div ref={track} className="absolute inset-x-0 top-0 z-10 will-change-transform">
          {BEATS.map((beat, index) => (
            <div key={beat.tag} className="flex h-screen items-center px-[12%]">
              <div
                ref={(el) => {
                  beatEls.current[index] = el;
                }}
                className={
                  index === 0
                    ? "mx-auto max-w-2xl text-center"
                    : index % 2 === 0
                      ? "ml-auto max-w-xl text-right"
                      : "max-w-xl"
                }
              >
                <p className="font-mono text-xs tracking-[0.18em] text-ink-soft uppercase">
                  {beat.tag}
                </p>
                {index === 0 ? (
                  <>
                    <h1 className="mt-5 text-5xl font-semibold tracking-tight text-balance lg:text-7xl lg:leading-[1.05]">
                      Hold the money.
                      <br />
                      <GradientText>Charge what you owe.</GradientText>
                    </h1>
                    <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-ink-soft">
                      {beat.body}
                    </p>
                    <Ctas className="mt-9 justify-center" />
                  </>
                ) : (
                  <>
                    <h2 className="mt-5 text-4xl font-semibold tracking-tight text-balance lg:text-6xl lg:leading-[1.06]">
                      {beat.title.map((line, i) => (
                        <span key={line} className="block">
                          {i === beat.title.length - 1 ? <GradientText>{line}</GradientText> : line}
                        </span>
                      ))}
                    </h2>
                    <p
                      className={`mt-6 max-w-lg text-lg leading-relaxed text-ink-soft ${
                        index % 2 === 0 ? "ml-auto" : ""
                      }`}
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
          className="absolute bottom-8 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-2 font-mono text-[0.6rem] tracking-[0.2em] text-ink-soft uppercase transition-opacity duration-500"
          style={{opacity: 0.45}}
        >
          <span className="size-1 animate-ping rounded-full bg-brand" />
          scroll
        </div>
      </div>
    </div>
  );
}

/* ──────────────────────────────── shared ───────────────────────────────── */

/**
 * The light-mode stops are darker than the obvious pick: the gradient runs to
 * the bottom-right, so its *end* is what most of a line is painted in, and the
 * bright stops measured 1.8:1 against this mesh. `selection:bg-transparent` is
 * the subtler fix — with `bg-clip-text` the gradient *is* the background and the
 * glyphs are transparent, so a selection highlight paints over it with nothing
 * on top, erasing the line on any drag or Ctrl+A.
 */
function GradientText({children}: {children: React.ReactNode}) {
  return (
    <span className="bg-gradient-to-br from-brand via-sky-600 to-cyan-600 bg-clip-text text-transparent selection:bg-transparent dark:via-sky-400 dark:to-cyan-300">
      {children}
    </span>
  );
}

function Ctas({className = ""}: {className?: string}) {
  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`}>
      {/* `--color-brand` is a mid-violet in light and a *light* violet in dark,
          so one foreground cannot serve both: white on the dark scheme's brand
          measures 2.61:1. */}
      <a
        href="/holds"
        className="group inline-flex items-center gap-2 rounded-xl bg-brand px-7 py-3 text-sm font-semibold text-white transition hover:opacity-90 dark:text-[oklch(0.17_0.015_265)]"
      >
        See the live holds
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
        >
          <path d="M13 7l5 5-5 5M18 12H6" />
        </svg>
      </a>
      <a
        href="/merchant"
        className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface-raised/80 px-7 py-3 text-sm font-semibold backdrop-blur transition hover:border-brand/50"
      >
        Merchant console
      </a>
      <span className="inline-flex items-center gap-2 px-1 font-mono text-xs text-ink-soft">
        <span className="relative flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-70" />
          <span className="relative inline-flex size-1.5 rounded-full bg-ok" />
        </span>
        chain {AEVUM_CHAIN_ID}
      </span>
    </div>
  );
}

/** Lighting, not information: `aria-hidden` and inert throughout. */
function Mesh() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
      <div className="absolute inset-0 bg-gradient-to-br from-sky-50 via-surface to-indigo-50 dark:from-[oklch(0.21_0.055_255)] dark:via-[oklch(0.17_0.03_262)] dark:to-[oklch(0.19_0.05_275)]" />
      {/* A literal light violet rather than `var(--color-brand)`, and dim: in
          light mode the brand token is a mid-dark violet, and at this pool's
          falloff `text-ink-soft` measured 2.6:1 against the 4.5:1 it needs. */}
      <div
        className="absolute -top-[20%] -left-[10%] size-[60%] rounded-full opacity-25 blur-[120px] dark:opacity-35"
        style={{background: "radial-gradient(circle, oklch(0.72 0.12 285) 0%, transparent 70%)"}}
      />
      <div
        className="absolute -right-[10%] -bottom-[10%] size-[50%] rounded-full opacity-25 blur-[100px] dark:opacity-30"
        style={{background: "radial-gradient(circle, oklch(0.68 0.16 230) 0%, transparent 70%)"}}
      />
      <div
        className="absolute inset-0 opacity-[0.045] dark:opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(var(--color-ink) 1px, transparent 1px), linear-gradient(90deg, var(--color-ink) 1px, transparent 1px)",
          backgroundSize: "60px 60px",
          maskImage: "radial-gradient(120% 80% at 50% 30%, #000 25%, transparent 78%)",
          WebkitMaskImage: "radial-gradient(120% 80% at 50% 30%, #000 25%, transparent 78%)",
        }}
      />
    </div>
  );
}
