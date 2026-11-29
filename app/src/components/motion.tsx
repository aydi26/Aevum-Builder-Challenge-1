"use client";

import {formatTusd8, TUSD8} from "@aevum/sdk";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";

/**
 * The motion layer.
 *
 * Written here rather than vendored, so the repository stays a single MIT
 * licence. The ideas are the common ones — a counter that animates to its
 * value, a card lit by the pointer, a list whose new rows arrive rather than
 * appear — but the constraints below are specific to a tool that moves money,
 * and a general-purpose component would not carry them:
 *
 *   - **A money counter must land on the exact value, and must never display a
 *     number that was never true.** Both halves matter. Rounding an easing
 *     curve at t=1 is occasionally one unit out, so the final frame is
 *     *assigned*; and the animation starts from what is on screen rather than
 *     from the last requested target, so retargeting mid-flight cannot jump
 *     through a figure the vault never held.
 *
 *   - **It must animate on change, not on render.** The vault is polled every
 *     eight seconds and invalidated on every live event. A counter that
 *     restarted whenever its parent re-rendered would leave the page
 *     permanently in motion and the numbers permanently untrustworthy.
 *
 *   - **`prefers-reduced-motion` is honoured, not approximated.** Every effect
 *     resolves to its final state instantly. Nothing is merely faster.
 *
 *   - **No dependency.** `/merchant` already ships 380 kB of first-load
 *     JavaScript; a motion library to move three numbers would be a poor trade.
 *     Everything here is `requestAnimationFrame` and three custom properties.
 *
 * ## Why only `CountUpMoney` asks JavaScript whether motion is wanted
 *
 * `globals.css` already zeroes the duration tokens under
 * `prefers-reduced-motion` *and*, belt and braces, forces
 * `animation-duration: 0.01ms !important` on every element and pseudo-element.
 * A CSS keyframe therefore needs no JavaScript gate, and is strictly better off
 * without one: `useEffect` runs *after* the browser paints, so a component that
 * waits for an effect to decide paints once in its resting state and then has
 * `animation` added to a live element — which starts the animation from
 * scratch, and with `both` the backwards fill blanks it on the spot. The reader
 * sees the content appear, vanish, and animate back in, on every mount.
 *
 * So `StaggerList` and `ConfirmMark` attach their animations unconditionally
 * and let the stylesheet decide, exactly as `landing/Hero.tsx` does.
 * `CountUpMoney` is the one genuine exception: it is a JavaScript animation
 * driving a text node, which no media query can switch off.
 */

/**
 * Honours the OS preference, and keeps honouring it if the user changes it.
 *
 * Starts `true` so the very first paint is the still one — guessing "animate"
 * and correcting after mount is how a reduced-motion reader sees exactly the
 * movement they asked not to see. For `CountUpMoney` that default is free:
 * a counter's resting state and its reduced-motion state are the same thing.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(true);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

const EASE_OUT_CUBIC = (t: number) => 1 - (1 - t) ** 3;

/**
 * A tUSD8 amount that counts to its value when the value changes.
 *
 * @param units Base units. tUSD8 has 6 decimals, so `1200000` is `1.20`.
 * @param durationMs Capped internally: a balance that takes a second to settle
 *        reads as broken rather than polished.
 */
export function CountUpMoney({
  units,
  durationMs = 520,
  symbol = true,
  className = "",
}: {
  units: bigint;
  durationMs?: number;
  symbol?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(units);
  /** The value the last animation was asked to reach. */
  const target = useRef(units);
  /**
   * The value currently on screen.
   *
   * The animation has to start from this and not from `target`. Starting from
   * the previous *target* means a second reading arriving mid-flight makes the
   * display snap to the old target before sliding to the new one — asserting,
   * for a frame, a balance the vault never had. Two captures in consecutive
   * ~1s blocks is enough to trigger it, and the agent demo does exactly that.
   */
  const painted = useRef(units);
  const frame = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Deliberately above the equality guard. A dep change that is *not*
    // `units` — the OS preference flipping while a frame is in flight — must
    // still land on the truth. Returning early there would leave the visible
    // balance frozen on an interpolated value until the next poll, which on
    // the hero is the headline "the vault holds" figure.
    if (reduced) {
      target.current = units;
      painted.current = units;
      setShown(units);
      return;
    }

    if (target.current === units) return;

    const from = painted.current;
    target.current = units;

    // bigint cannot be interpolated, and Number loses precision above 2^53.
    // Interpolating the *delta* keeps the arithmetic small even when the
    // balances are not, and the delta between two readings of one vault is
    // always tiny.
    const delta = Number(units - from);
    if (!Number.isFinite(delta)) {
      painted.current = units;
      setShown(units);
      return;
    }

    const started = performance.now();
    const duration = Math.min(Math.max(durationMs, 120), 800);

    const step = (now: number) => {
      const t = Math.min((now - started) / duration, 1);
      if (t >= 1) {
        // The last frame is the real number, assigned rather than computed.
        painted.current = units;
        setShown(units);
        return;
      }
      const next = from + BigInt(Math.round(delta * EASE_OUT_CUBIC(t)));
      painted.current = next;
      setShown(next);
      frame.current = requestAnimationFrame(step);
    };

    frame.current = requestAnimationFrame(step);
    return () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, [units, durationMs, reduced]);

  // Derived during render rather than read from state, so a reduced-motion
  // reader is never one painted frame behind the real amount.
  const display = reduced ? units : shown;
  const animating = display !== units;

  return (
    <span className={`tabular ${className}`}>
      {/* At rest — which is almost always — the amount is in the DOM exactly
          once, so selecting it and pasting it into `cast` yields one number.
          The animated/accessible split exists only while a frame actually
          differs from the truth, and a screen reader reads the real amount
          throughout. */}
      {animating ? (
        <>
          <span aria-hidden="true">{formatTusd8(display)}</span>
          <span className="sr-only">{formatTusd8(units)}</span>
        </>
      ) : (
        formatTusd8(units)
      )}
      {symbol ? <span className="ml-1 text-xs text-ink-soft">{TUSD8.symbol}</span> : null}
    </span>
  );
}

/**
 * The arrow on a primary call to action, which nudges forward on hover.
 *
 * `aria-hidden`, because it decorates a link that already says where it goes;
 * announcing "arrow" after "See the live holds" is noise. The nudge is a
 * `transition`, so the reduced-motion block in `globals.css` zeroes it with
 * everything else. Requires `group` on the link.
 */
export function ArrowRight({className = ""}: {className?: string}) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`size-4 shrink-0 transition-transform group-hover:translate-x-0.5 ${className}`}
    >
      <path d="M13 7l5 5-5 5M18 12H6" />
    </svg>
  );
}

/** Give a card this class and a `SpotlightField` ancestor will light it. */
export const SPOTLIGHT = "spotlight";

/**
 * One pointer listener that lights whichever `.spotlight` card sits under the
 * pointer, and lets the light spill onto its neighbours.
 *
 * Deliberately a field rather than a per-card component. A list here can hold
 * twenty-odd holds, and a component per card would mean twenty listeners and
 * twenty `getBoundingClientRect` calls per frame. One listener on the container
 * reads the pointer once, and the spill — a neighbour catching a fraction of
 * the light by distance — is only possible from a vantage point that can see
 * every card, which a per-card component cannot.
 *
 * The gradient itself lives entirely in `globals.css`. This writes three custom
 * properties and nothing else, so moving the pointer across a full list
 * re-renders no React at all. The stylesheet also switches the effect off for
 * coarse pointers and under `prefers-reduced-motion`, rather than relying on a
 * prop a caller could forget.
 */
export function SpotlightField({
  children,
  className = "",
  as: Tag = "div",
  /** How far past a card's own edge the light still reaches, in pixels. */
  spill = 190,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "ul" | "ol" | "section";
  spill?: number;
}) {
  const host = useRef<HTMLElement | null>(null);
  const queued = useRef<number | undefined>(undefined);
  const point = useRef<{x: number; y: number} | null>(null);

  const paint = () => {
    queued.current = undefined;
    const node = host.current;
    const at = point.current;
    if (!node) return;

    for (const card of node.querySelectorAll<HTMLElement>(`.${SPOTLIGHT}`)) {
      if (!at) {
        card.style.setProperty("--spot-o", "0");
        continue;
      }
      const box = card.getBoundingClientRect();
      card.style.setProperty("--spot-x", `${at.x - box.left}px`);
      card.style.setProperty("--spot-y", `${at.y - box.top}px`);

      // Distance from the pointer to the card's nearest edge: zero while the
      // pointer is over it, then growing. Fading by that rather than by a
      // hover boundary is what makes the light look like one source rather
      // than a hover state that happens to be soft.
      const dx = Math.max(box.left - at.x, 0, at.x - box.right);
      const dy = Math.max(box.top - at.y, 0, at.y - box.bottom);
      const distance = Math.hypot(dx, dy);
      const strength = distance === 0 ? 1 : Math.max(0, 1 - distance / spill) * 0.55;
      card.style.setProperty("--spot-o", strength.toFixed(3));
    }
  };

  const schedule = () => {
    // Coalesced to one write per frame. A pointermove can fire far more often
    // than the display refreshes, and the extra calls would be style
    // recalculations nobody ever sees.
    if (queued.current === undefined) queued.current = requestAnimationFrame(paint);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    // A coarse pointer has no hover position to track. The stylesheet already
    // hides the layers; bailing here also skips the work.
    if (event.pointerType === "touch") return;
    point.current = {x: event.clientX, y: event.clientY};
    schedule();
  };

  const onPointerLeave = () => {
    point.current = null;
    schedule();
  };

  useEffect(
    () => () => {
      if (queued.current !== undefined) cancelAnimationFrame(queued.current);
    },
    [],
  );

  return (
    <Tag
      ref={host as never}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className={className}
    >
      {children}
    </Tag>
  );
}

/**
 * Staggered entry for a list, and a one-off highlight for rows that are
 * genuinely new.
 *
 * The distinction matters here. The activity feed polls, so rows arrive while
 * the reader is looking at the page — and a capture landing is the single most
 * interesting thing that can happen on this screen. Rows present on first
 * paint get a short stagger; rows that appear later get the stagger *and* a
 * wash of brand colour, because those are the ones worth noticing.
 *
 * @param as The feed is reverse-chronological, so its order carries meaning
 *        and `ol` is the honest element. Defaults to `ul` for the genuinely
 *        unordered caller.
 * @param itemKey Stable identity per row — a transaction hash, not an index.
 *        An index would mark every row as new the moment one is prepended.
 */
export function StaggerList<T>({
  items,
  itemKey,
  children,
  as: Tag = "ul",
  stepMs = 28,
  maxStaggered = 12,
  className = "",
}: {
  items: readonly T[];
  itemKey: (item: T) => string;
  children: (item: T, isNew: boolean) => ReactNode;
  as?: "ul" | "ol";
  stepMs?: number;
  maxStaggered?: number;
  className?: string;
}) {
  // State rather than a ref, because this is seeded during render: a ref
  // written in a render React then discards keeps the write, so an interrupted
  // render could seed this from rows that never committed. State from a
  // discarded render is discarded with it.
  //
  // Everything present on the first render counts as already seen, so a full
  // page load does not flash twenty rows as if they had all just happened.
  const [known] = useState(() => new Set(items.map(itemKey)));

  /**
   * The verdict per key, decided once.
   *
   * `known` grows after every commit, so re-deriving `isNew` from it would
   * flip a row back to "not new" on the very next render — and `/holds`
   * re-renders every second from `useNowSeconds`, plus again whenever a live
   * event invalidates the queries. That truncated the 520ms `land` wash at
   * roughly 500ms and, because the highlight wrapper appeared and then
   * vanished, changed the row's element tree and remounted its whole subtree:
   * a keyboard user who had tabbed to that row's explorer link lost focus to
   * `<body>`. So the decision is remembered, and the wrapper is now always
   * rendered with only its `style` varying.
   *
   * This one *is* a ref written during render, unlike `known` above, and that
   * is deliberate rather than an oversight. The semantics being frozen are
   * "was this key new the first time anything observed it", so an entry
   * surviving a discarded render is the correct answer and not a stale one —
   * the key genuinely was absent from `known` at that moment. Keeping it also
   * means an interrupted render cannot change a row's verdict on retry.
   */
  const decided = useRef(new Map<string, boolean>());

  const rows = items.map((item) => {
    const key = itemKey(item);
    let isNew = decided.current.get(key);
    if (isNew === undefined) {
      isNew = !known.has(key);
      decided.current.set(key, isNew);
    }
    return {item, key, isNew};
  });

  useEffect(() => {
    for (const row of rows) known.add(row.key);
    // Pruned to what is on screen. `items` is capped by the caller, so this
    // map stays the size of the visible list instead of growing all session.
    const live = new Set(rows.map((row) => row.key));
    for (const key of [...decided.current.keys()]) {
      if (!live.has(key)) decided.current.delete(key);
    }
  });

  return (
    <Tag className={className}>
      {rows.map((row, index) => (
        <li
          key={row.key}
          // Capped: staggering the hundredth row by three seconds is a bug, not
          // an effect. Attached unconditionally — the stylesheet zeroes the
          // duration under `prefers-reduced-motion`, and gating on an effect
          // would blank the list for a frame on every mount.
          style={
            {
              animation: "rise-in var(--motion-base) var(--ease-out) both",
              animationDelay: `${Math.min(index, maxStaggered) * stepMs}ms`,
            } as CSSProperties
          }
        >
          {/* Always present, so a row never changes shape and never remounts.
              Only the `style` tells the new rows apart. `land` ends on
              `transparent`, and `both` holds that, so a highlighted row does
              not stay lit. */}
          <div style={row.isNew ? {animation: "land var(--motion-slow) var(--ease-out) both"} : undefined}>
            {children(row.item, row.isNew)}
          </div>
        </li>
      ))}
    </Tag>
  );
}

/**
 * Reveals a section as it scrolls into view.
 *
 * The obvious implementation — render at `opacity: 0`, then show when an
 * observer fires — has two failure modes this one refuses. If JavaScript never
 * runs, or `IntersectionObserver` is missing, the page is **permanently
 * blank**; and anything already on screen at first paint visibly blinks out
 * before animating back, which is the same defect the components above were
 * fixed for.
 *
 * So nothing is ever hidden during render. On mount, a section is hidden *only
 * if it is below the fold* — where, by definition, nobody can see it being
 * hidden — and then revealed when it arrives. A section already in view simply
 * stays as it is. With no JavaScript, every section renders visible, which is
 * the correct degradation for a page whose job is to be read.
 */
export function Reveal({
  children,
  className = "",
  delayMs = 0,
  as: Tag = "div",
}: {
  children: ReactNode;
  className?: string;
  delayMs?: number;
  as?: "div" | "section";
}) {
  const ref = useRef<HTMLElement | null>(null);
  /** `null` = never armed, so render untouched. */
  const [state, setState] = useState<null | "hidden" | "shown">(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // Only arm for content the reader cannot currently see.
    if (node.getBoundingClientRect().top < window.innerHeight) return;
    setState("hidden");

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setState("shown");
            observer.disconnect();
          }
        }
      },
      // Fires a little before the edge, so the motion reads as the section
      // arriving rather than as it catching up.
      {rootMargin: "0px 0px -72px 0px"},
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <Tag
      ref={ref as never}
      className={className}
      style={
        state === "hidden"
          ? {opacity: 0}
          : state === "shown"
            ? {
                animation: "rise-in var(--motion-slow) var(--ease-out) both",
                animationDelay: `${delayMs}ms`,
              }
            : undefined
      }
    >
      {children}
    </Tag>
  );
}

/**
 * A confirmation mark that draws itself and settles.
 *
 * Used where a transaction has actually confirmed. Deliberately not used for
 * "submitted" or "pending": a mark that appears before the chain has agreed
 * would be the app telling a comfortable lie, which is the one thing a
 * payments UI must never do.
 *
 * Both animations are attached unconditionally and left to the stylesheet. An
 * effect-gated version paints the finished mark, then blanks it and draws it
 * again — so "Confirmed ✓" appeared, vanished and came back on every receipt.
 */
export function ConfirmMark({
  label = "Confirmed",
  className = "",
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-ok ${className}`}
      style={{animation: "settle-in var(--motion-base) var(--ease-settle) both"}}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 shrink-0">
        <path
          d="M4 12.5l5 5L20 6.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray="24"
          style={{animation: "draw-check var(--motion-base) var(--ease-out) both"}}
        />
      </svg>
      {label}
    </span>
  );
}
