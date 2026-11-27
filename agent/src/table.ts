/**
 * Output formatting, shared by `pnpm demo:mandate` and the worker log.
 *
 * ## Why this is a module and not a few template literals
 *
 * Column widths are **computed**, never hand-aligned. Hand-aligned columns look
 * fine exactly once: the first time an amount gains a digit or an error name
 * gets longer, every row below it drifts by one character. This output is
 * quoted verbatim in the README and committed under `proof/`, so a cosmetic
 * drift turns into a diff nobody can review.
 *
 * ## Why the recorder exists
 *
 * `--save` has to write *the exact stdout*, not a reconstruction of it. So
 * every line goes through {@link createRecorder}, which prints and appends in
 * the same call. There is no second code path that could disagree with what
 * the reviewer saw on their terminal.
 */

/*//////////////////////////////////////////////////////////////
                             RECORDER
//////////////////////////////////////////////////////////////*/

/** Prints and remembers, so `table.txt` is byte-for-byte what stdout was. */
export type Recorder = {
  line: (text?: string) => void;
  lines: (text: readonly string[]) => void;
  /** Everything printed so far, newline-terminated. */
  text: () => string;
};

export function createRecorder(opts: {echo?: boolean} = {}): Recorder {
  const echo = opts.echo ?? true;
  const buffer: string[] = [];
  const line = (text = ""): void => {
    buffer.push(text);
    if (echo) console.log(text);
  };
  return {
    line,
    lines: (texts) => {
      for (const t of texts) line(t);
    },
    text: () => `${buffer.join("\n")}\n`,
  };
}

/*//////////////////////////////////////////////////////////////
                              TABLES
//////////////////////////////////////////////////////////////*/

export type Align = "left" | "right";

export type Column = {
  header: string;
  align?: Align;
  /** Hard ceiling; longer cells are elided with `…`. Omit for "as wide as needed". */
  max?: number;
};

/** A cell is a string. Format numbers before they get here, not inside. */
export type Row = readonly string[];

const H = "─";
const V = "│";

/**
 * Render a bordered table whose columns are exactly as wide as their widest
 * cell (clamped by `column.max`).
 *
 * Returns lines rather than a blob so a caller can indent them, interleave
 * them, or hand them straight to {@link Recorder.lines}.
 */
export function renderTable(columns: readonly Column[], rows: readonly Row[]): string[] {
  const widths = columns.map((col, i) => {
    const cells = rows.map((row) => displayWidth(row[i] ?? ""));
    const natural = Math.max(displayWidth(col.header), ...(cells.length > 0 ? cells : [0]));
    return col.max === undefined ? natural : Math.min(natural, col.max);
  });

  const border = (left: string, mid: string, right: string): string =>
    `${left}${widths.map((w) => H.repeat(w + 2)).join(mid)}${right}`;

  const renderRow = (cells: Row): string => {
    const padded = columns.map((col, i) => {
      const width = widths[i] ?? 0;
      return pad(elide(cells[i] ?? "", width), width, col.align ?? "left");
    });
    return `${V} ${padded.join(` ${V} `)} ${V}`;
  };

  return [
    border("┌", "┬", "┐"),
    renderRow(columns.map((c) => c.header)),
    border("├", "┼", "┤"),
    ...rows.map(renderRow),
    border("└", "┴", "┘"),
  ];
}

/**
 * Two-column `label  value` block, labels right-padded to a common width.
 *
 * For the headers above a table — vault address, chain, block height, the
 * actors — where a full table would be more furniture than information.
 *
 * A pair that is empty on both sides becomes a genuinely empty line, not a line
 * of padding: these files are committed, and trailing whitespace is the kind of
 * diff noise that makes a real change harder to see.
 */
export function renderKeyValues(pairs: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(0, ...pairs.map(([k]) => displayWidth(k)));
  return pairs.map(([k, v]) => (k === "" && v === "" ? "" : `${pad(k, width, "left")}  ${v}`.trimEnd()));
}

/** A horizontal rule as wide as the widest of `lines`. For section breaks. */
export function ruleFor(lines: readonly string[], char = H): string {
  return char.repeat(Math.max(0, ...lines.map(displayWidth)));
}

/** A horizontal rule of an explicit width. */
export function rule(width: number, char = H): string {
  return char.repeat(Math.max(0, width));
}

/** `Section title` with an underline exactly as long as the title. */
export function heading(title: string, char = H): string[] {
  return [title, char.repeat(displayWidth(title))];
}

/*//////////////////////////////////////////////////////////////
                             INTERNALS
//////////////////////////////////////////////////////////////*/

/**
 * Column width in terminal cells.
 *
 * `String.length` counts UTF-16 code units, so an astral character counts as
 * two and an accented pair counts as one too many. The cells here are ASCII
 * plus a handful of symbols (`…`, `≤`, `→`, `✓`), all single-width and all on
 * the BMP, so counting code points — not code units — is both correct and
 * cheap. Anything wider than that is out of scope on purpose: a width table
 * for CJK and emoji is a library, not a helper.
 */
function displayWidth(value: string): number {
  return [...value].length;
}

function pad(value: string, width: number, align: Align): string {
  const gap = width - displayWidth(value);
  if (gap <= 0) return value;
  return align === "right" ? `${" ".repeat(gap)}${value}` : `${value}${" ".repeat(gap)}`;
}

function elide(value: string, width: number): string {
  if (displayWidth(value) <= width) return value;
  if (width <= 1) return "…".slice(0, width);
  return `${[...value].slice(0, width - 1).join("")}…`;
}
