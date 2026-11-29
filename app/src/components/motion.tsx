"use client";

import {formatTusd8, TUSD8} from "@aevum/sdk";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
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
 *   - **A money counter must land on the exact value.** Interpolating toward a
 *     target and rounding each frame can display a number that was never true,
 *     and the final frame must be the real amount, not `Math.round` of an
 *     easing curve. So the animation drives a *display* value and the final
 *     frame is assigned, not computed.
 *
 *   - **It must animate on change, not on render.** The vault is polled every
 *     second. A counter that restarts whenever its parent re-renders would
 *     leave the page permanently in motion and the numbers permanently
 *     untrustworthy.
 *
 *   - **`prefers-reduced-motion` is honoured, not approximated.** Every effect
 *     resolves to its final state instantly. Nothing is merely faster.
 *
 *   - **No dependency.** `/merchant` already ships 380 kB of first-load
 *     JavaScript; a motion library to move three numbers would be a poor trade.
 *     Everything here is `requestAnimationFrame` and two CSS custom properties.
 */

/** Honours the OS preference, and keeps honouring it if the user changes it. */
export function useReducedMotion(): boolean {
  // Starts `true` so the very first paint is the still one. Guessing "animate"
  // and correcting after mount is how a reduced-motion reader sees exactly the
  // flash of movement they asked not to see.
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
  // The value the last animation was asked to reach. Compared against `units`
  // so a re-render with an unchanged amount does nothing at all.
  const target = useRef(units);
  const frame = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (target.current === units) return;
    const from = target.current;
    target.current = units;

    if (reduced) {
      setShown(units);
      return;
    }

    // bigint cannot be interpolated, and Number loses precision above 2^53.
    // Interpolating the *delta* keeps the arithmetic small even when the
    // balances are not, and the delta between two readings of one vault is
    // always tiny.
    const delta = Number(units - from);
    if (!Number.isFinite(delta)) {
      setShown(units);
      return;
    }

    const started = performance.now();
    const duration = Math.min(Math.max(durationMs, 120), 800);

    const step = (now: number) => {
      const t = Math.min((now - started) / duration, 1);
      if (t >= 1) {
        // The last frame is the real number, assigned rather than computed.
        // Rounding an easing curve at t=1 is usually exact and occasionally
        // one unit out, and "occasionally wrong" is not a property a balance
        // may have.
        setShown(units);
        return;
      }
      setShown(from + BigInt(Math.round(delta * EASE_OUT_CUBIC(t))));
      frame.current = requestAnimationFrame(step);
    };

    frame.current = requestAnimationFrame(step);
    return () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, [units, durationMs, reduced]);

  return (
    <span className={`tabular ${className}`}>
      {/* The accessible value is always the real one. A screen reader reads
          the amount, never a frame of the animation. */}
      <span aria-hidden="true">{formatTusd8(shown)}</span>
      <span className="sr-only">{formatTusd8(units)}</span>
      {symbol ? <span className="ml-1 text-xs text-ink-soft">{TUSD8.symbol}</span> : null}
    </span>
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
 * @param itemKey Stable identity per row — a transaction hash, not an index.
 *        An index would mark every row as new the moment one is prepended.
 */
export function StaggerList<T>({
  items,
  itemKey,
  children,
  stepMs = 28,
  maxStaggered = 12,
  className = "",
}: {
  items: readonly T[];
  itemKey: (item: T) => string;
  children: (item: T, isNew: boolean) => ReactNode;
  stepMs?: number;
  maxStaggered?: number;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const seen = useRef<Set<string> | null>(null);

  // Everything present on the first render counts as already seen, so a full
  // page load does not flash twenty rows as if they had all just happened.
  if (seen.current === null) {
    seen.current = new Set(items.map(itemKey));
  }

  const known = seen.current;
  const rows = items.map((item) => {
    const key = itemKey(item);
    const isNew = !known.has(key);
    return {item, key, isNew};
  });

  useEffect(() => {
    for (const row of rows) known.add(row.key);
  });

  return (
    <ul className={className}>
      {rows.map((row, index) => (
        <li
          key={row.key}
          // Capped: staggering the hundredth row by three seconds is a bug, not
          // an effect.
          style={
            reduced
              ? undefined
              : ({
                  animation: `rise-in var(--motion-base) var(--ease-out) both`,
                  animationDelay: `${Math.min(index, maxStaggered) * stepMs}ms`,
                } as CSSProperties)
          }
        >
          {row.isNew && !reduced ? (
            <div style={{animation: "land var(--motion-slow) var(--ease-out) both"}}>
              {children(row.item, true)}
            </div>
          ) : (
            children(row.item, row.isNew)
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * A confirmation mark that draws itself and settles.
 *
 * Used where a transaction has actually confirmed. Deliberately not used for
 * "submitted" or "pending": a mark that appears before the chain has agreed
 * would be the app telling a comfortable lie, which is the one thing a
 * payments UI must never do.
 */
export function ConfirmMark({
  label = "Confirmed",
  className = "",
}: {
  label?: string;
  className?: string;
}) {
  const reduced = useReducedMotion();

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-ok ${className}`}
      style={reduced ? undefined : {animation: "settle-in var(--motion-base) var(--ease-settle) both"}}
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
          style={
            reduced
              ? undefined
              : {animation: "draw-check var(--motion-base) var(--ease-out) both"}
          }
        />
      </svg>
      {label}
    </span>
  );
}
