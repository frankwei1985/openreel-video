/**
 * Privacy mode: no user content may be persisted on this machine.
 *
 * Every persistence gate in the app reads {@link isPrivacyMode} and no-ops instead of writing
 * (fail-closed). The flag itself is never persisted: it comes from a launch flag or, when the user
 * toggles it in Settings, from `sessionStorage` (tab-scoped, gone when the tab closes).
 *
 * See docs/privacy-mode-plan.md (§3 判定层, §4 Web 端改造清单).
 */

const SESSION_KEY = "openreel.privacy";

interface PrivacyCapableWindow {
  openreel?: { privacy?: unknown };
}

let cached: boolean | null = null;
const listeners = new Set<(on: boolean) => void>();
const blockedWrites = new Map<string, number>();

function readDesktopFlag(): boolean {
  try {
    const injected = (window as unknown as PrivacyCapableWindow).openreel?.privacy;
    return injected === true || injected === "1" || injected === "true";
  } catch {
    return false;
  }
}

function readUrlFlag(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("privacy") === "1";
  } catch {
    return false;
  }
}

function readSessionFlag(): boolean {
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

/** True when a launch flag forces privacy mode on (desktop `--privacy` / URL `?privacy=1`). */
export function isPrivacyForced(): boolean {
  return readDesktopFlag() || readUrlFlag();
}

export function isPrivacyMode(): boolean {
  if (cached === null) cached = isPrivacyForced() || readSessionFlag();
  return cached;
}

/**
 * Toggle privacy mode for this tab. A launch flag cannot be turned off here: the session flag is
 * cleared, but `isPrivacyMode()` keeps reporting the forced value.
 */
export function setPrivacyMode(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(SESSION_KEY, "1");
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable: the flag stays in memory for this call */
  }
  cached = isPrivacyForced() || on;
  for (const listener of listeners) listener(cached);
}

export function onPrivacyModeChange(listener: (on: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Self-check counter: gates call this whenever they refuse a write, so the Settings panel can show
 * what would have been persisted. Kept in memory only.
 */
export function recordBlockedWrite(site: string): void {
  blockedWrites.set(site, (blockedWrites.get(site) ?? 0) + 1);
}

export function getBlockedWrites(): Array<{ site: string; count: number }> {
  return [...blockedWrites.entries()]
    .map(([site, count]) => ({ site, count }))
    .sort((a, b) => b.count - a.count);
}

export function resetBlockedWrites(): void {
  blockedWrites.clear();
}
