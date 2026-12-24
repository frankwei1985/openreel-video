/**
 * Desktop privacy sandbox.
 *
 * When privacy mode is on, the whole Chromium profile (IndexedDB, OPFS, localStorage, cookies, HTTP
 * and code caches, GPU caches, crash dumps, logs) plus every `app.getPath("userData")` business file
 * is redirected into a fresh temporary directory, which is deleted when the app exits. Nothing of the
 * user's content stays in the real profile.
 *
 * `initPrivacySandbox()` MUST run before anything reads `app.getPath("userData")` — import and call it
 * at the very top of main/index.ts.
 *
 * See docs/privacy-mode-plan.md (§5.1 userData 全量重定向).
 */
import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { argvHasPrivacy, envHasPrivacy } from "../shared/privacy";

const ROOT_PREFIX = "openreel-privacy-";
const REDIRECTED_PATHS = ["userData", "sessionData", "crashDumps", "logs"] as const;
/** PID of the instance that owns a root; a root whose owner still runs must survive a sweep. */
const OWNER_FILE = ".openreel-privacy-owner";

let enabled: boolean | null = null;
let rootDir: string | null = null;

export function isPrivacyMode(): boolean {
  if (enabled === null) enabled = argvHasPrivacy(process.argv) || envHasPrivacy(process.env);
  return enabled;
}

/** Redirect the profile paths into a fresh temp root. Idempotent; a no-op outside privacy mode. */
export function initPrivacySandbox(): void {
  if (!isPrivacyMode() || rootDir) return;
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), ROOT_PREFIX));
  try {
    fs.writeFileSync(path.join(rootDir, OWNER_FILE), String(process.pid), "utf8");
  } catch {
    /* without a marker the next launch treats the root as stale, which is the safe default */
  }
  for (const key of REDIRECTED_PATHS) {
    app.setPath(key, path.join(rootDir, key));
  }
}

/** The temporary root, or `null` outside privacy mode. */
export function privacyRootDir(): string | null {
  return rootDir;
}

/** A path inside the temporary root, or `null` outside privacy mode. */
export function privacyPath(...segments: string[]): string | null {
  return rootDir ? path.join(rootDir, ...segments) : null;
}

/** Delete the temporary root. Idempotent and best-effort: never throws. */
export function cleanupPrivacyRoot(): void {
  if (!rootDir) return;
  try {
    fs.rmSync(rootDir, { recursive: true, force: true });
  } catch {
    /* a forced kill or a locked file leaves it behind; the next startup sweep removes it */
  }
  rootDir = null;
}

/**
 * Remove privacy roots left behind by crashes and forced kills (`will-quit` does not run then).
 * Only directories with the privacy prefix and owned by this user are touched, and a root whose
 * owner process is still alive is kept: privacy launches skip the single-instance lock, so another
 * one may be running right now.
 */
export function sweepStalePrivacyRoots(): string[] {
  const removed: string[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(os.tmpdir());
  } catch {
    return removed;
  }
  for (const entry of entries) {
    if (!entry.startsWith(ROOT_PREFIX)) continue;
    const target = path.join(os.tmpdir(), entry);
    try {
      if (!fs.lstatSync(target).isDirectory()) continue;
      if (target !== rootDir && !isLiveRoot(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {
      /* in use by another instance or already gone */
    }
  }
  return removed;
}

function isLiveRoot(target: string): boolean {
  let pid: number;
  try {
    pid = Number(fs.readFileSync(path.join(target, OWNER_FILE), "utf8").trim());
  } catch {
    return false;
  }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
