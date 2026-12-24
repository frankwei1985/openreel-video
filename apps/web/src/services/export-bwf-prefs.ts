/** The Broadcast WAV fields of the export dialog, kept per browser so the quick export and the dialog agree. */
import { isPrivacyMode } from "./privacy-mode";
import { safeGetItem, safeSetItem } from "./safe-storage";

export interface BwfPrefs {
  description: string;
  originator: string;
}

const KEY = "openreel.export.bwf";
const EMPTY: BwfPrefs = { description: "", originator: "" };

/** This session's fields while privacy mode refuses the write, so the quick export still matches the dialog. */
let sessionPrefs: BwfPrefs | null = null;

export function readBwfPrefs(): BwfPrefs {
  if (isPrivacyMode()) return sessionPrefs ?? { ...EMPTY };
  try {
    const raw = safeGetItem(KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<BwfPrefs>;
    return {
      description: typeof parsed.description === "string" ? parsed.description : "",
      originator: typeof parsed.originator === "string" ? parsed.originator : "",
    };
  } catch {
    return { ...EMPTY };
  }
}

export function writeBwfPrefs(prefs: BwfPrefs): void {
  sessionPrefs = prefs;
  try {
    safeSetItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage blocked: the fields still apply to this session's dialog only.
  }
}
