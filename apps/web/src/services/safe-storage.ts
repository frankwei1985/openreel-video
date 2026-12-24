/**
 * `localStorage` wrapper for the privacy-mode gates.
 *
 * In privacy mode nothing may be written to disk: reads answer `null` (so persisted stores fall back
 * to their defaults) and writes are refused and counted for the Settings self-check. Deletes are
 * always allowed — they only remove traces.
 *
 * Usage:
 * - zustand `persist`: `createJSONStorage(() => safeLocalStorage)`
 * - direct calls: `safeGetItem` / `safeSetItem` / `safeRemoveItem`
 *
 * Note: the privacy flag itself lives in `sessionStorage` and must NOT go through this module.
 */
import { isPrivacyMode, recordBlockedWrite } from "./privacy-mode";

const BLOCKED_SITE = "localStorage";

export const safeLocalStorage: Storage = {
  get length(): number {
    return isPrivacyMode() ? 0 : localStorage.length;
  },
  key(index: number): string | null {
    return isPrivacyMode() ? null : localStorage.key(index);
  },
  getItem(key: string): string | null {
    return isPrivacyMode() ? null : localStorage.getItem(key);
  },
  setItem(key: string, value: string): void {
    if (isPrivacyMode()) {
      recordBlockedWrite(BLOCKED_SITE);
      return;
    }
    localStorage.setItem(key, value);
  },
  removeItem(key: string): void {
    localStorage.removeItem(key);
  },
  clear(): void {
    localStorage.clear();
  },
};

export function safeGetItem(key: string): string | null {
  return safeLocalStorage.getItem(key);
}

export function safeSetItem(key: string, value: string): void {
  safeLocalStorage.setItem(key, value);
}

export function safeRemoveItem(key: string): void {
  safeLocalStorage.removeItem(key);
}
