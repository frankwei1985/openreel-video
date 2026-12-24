/**
 * Core-side persistence master switch.
 *
 * Core must not import the host app's privacy-mode module, so the host flips this flag once at
 * startup, before any store or database module is evaluated. While it is on, every core module that
 * would open IndexedDB refuses instead: the database is never opened (opening it creates the file on
 * disk), writes are no-ops and reads answer "nothing stored".
 *
 * The flag starts off, so behaviour is unchanged unless the host disables persistence.
 */

let disabled = false;
let blockedWriteReporter: ((site: string) => void) | null = null;

export function setPersistenceDisabled(value: boolean): void {
  disabled = value;
}

export function isPersistenceDisabled(): boolean {
  return disabled;
}

/** Lets the host count the writes core refuses (the privacy self-check). */
export function setBlockedWriteReporter(reporter: ((site: string) => void) | null): void {
  blockedWriteReporter = reporter;
}

/** Called by a gated core module whenever it refuses a write. */
export function reportBlockedWrite(site: string): void {
  blockedWriteReporter?.(site);
}
