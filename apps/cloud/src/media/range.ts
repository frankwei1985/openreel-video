/**
 * Single-range `Range` parsing for the media vault (RFC 9110 §14.1.2).
 * Kept pure so the rules can be tested without an R2 binding.
 */

export type ParsedRange =
  /** No usable Range header: answer 200 with the whole object. */
  | { kind: "none" }
  /** One satisfiable range, inclusive on both ends. */
  | { kind: "ok"; start: number; end: number; offset: number; length: number }
  /** Well formed but outside the object: answer 416. */
  | { kind: "unsatisfiable" };

const SINGLE_RANGE = /^(\d*)-(\d*)$/;

/**
 * `bytes=a-b`, `bytes=a-` and `bytes=-n` are served; multi-range requests and
 * headers we cannot read fall back to the full body, which RFC 9110 allows.
 */
export function parseRange(header: string | null | undefined, size: number): ParsedRange {
  if (!header) return { kind: "none" };
  const spec = header.trim();
  if (!/^bytes\s*=/i.test(spec)) return { kind: "none" };
  const specs = spec.slice(spec.indexOf("=") + 1).split(",");
  if (specs.length !== 1) return { kind: "none" };

  const match = SINGLE_RANGE.exec(specs[0].trim());
  if (!match) return { kind: "none" };
  const [, first, last] = match;
  if (!first && !last) return { kind: "none" };

  if (!first) {
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, size - suffix);
    return { kind: "ok", start, end: size - 1, offset: start, length: size - start };
  }

  const start = Number(first);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
  const requestedEnd = last ? Number(last) : size - 1;
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) return { kind: "unsatisfiable" };
  const end = Math.min(requestedEnd, size - 1);
  return { kind: "ok", start, end, offset: start, length: end - start + 1 };
}

export function formatContentRange(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`;
}
