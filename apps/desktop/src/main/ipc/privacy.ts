/**
 * "Clear all local data" on the desktop side: the Chromium profile storage plus every business file this
 * app keeps under `userData`. The renderer calls it after clearing its own storage (services/clear-local-data.ts),
 * so one button removes both halves of the trace.
 *
 * Never throws: a failed item is recorded in `errors` and the rest continues. Files the user saved
 * themselves (project files, exported videos) are never touched, and no network request is made.
 *
 * See docs/privacy-mode-plan.md (§4.8 收尾 B, §5 桌面端改造清单).
 */
import { app, session } from "electron";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { CHANNELS } from "../../shared/channels";
import { endpointFilePath } from "../../shared/mcp";
import { isPrivacyMode } from "../privacy-mode";
import { handle } from "./index";

export interface ClearLocalDataResult {
  ok: boolean;
  errors: string[];
}

/** Files and folders this app owns under `userData`; everything else in the profile belongs to Chromium. */
const USER_DATA_ENTRIES: readonly string[] = [
  "render-cache",
  "render-cache-settings.json",
  "proxy-queue.json",
  "watch-folders.json",
  "watch-folders-ledger.json",
  "media-browser",
  "openreel-keys.json",
  "mcp-policy.json",
  "onboarding.json",
  "language.json",
  "plugins",
  "plugin-blocklist.json",
  "Ingest",
];

/** Prefix of every file the watch folders module writes into `userData` (config, ledger, ...). */
const WATCH_PREFIX = "watch-folders";

/** Leftovers in the OS temp dir that hold user content; only swept in privacy mode. */
const TMP_PREFIXES: readonly string[] = ["openreel-export-", "openreel-temp", "openreel-rigging-"];

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function remove(target: string, errors: string[]): Promise<void> {
  try {
    await fs.rm(target, { recursive: true, force: true });
  } catch (error) {
    errors.push(`${target}: ${reasonOf(error)}`);
  }
}

async function clearChromiumStorage(errors: string[]): Promise<void> {
  try {
    await session.defaultSession.clearStorageData();
  } catch (error) {
    errors.push(`session.clearStorageData: ${reasonOf(error)}`);
  }
  try {
    await session.defaultSession.clearCache();
  } catch (error) {
    errors.push(`session.clearCache: ${reasonOf(error)}`);
  }
}

async function clearUserData(errors: string[]): Promise<void> {
  let dir: string;
  try {
    dir = app.getPath("userData");
  } catch (error) {
    errors.push(`userData: ${reasonOf(error)}`);
    return;
  }
  for (const name of USER_DATA_ENTRIES) {
    await remove(path.join(dir, name), errors);
  }
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    // The profile directory is gone (or unreadable): nothing of ours is left in it.
    return;
  }
  for (const name of names) {
    if (name.startsWith(WATCH_PREFIX)) await remove(path.join(dir, name), errors);
  }
}

/** Privacy mode only: the MCP endpoint file holds a bearer token in clear text and lives outside userData. */
async function clearPrivacyExtras(errors: string[]): Promise<void> {
  await remove(endpointFilePath(), errors);
  let names: string[];
  try {
    names = await fs.readdir(os.tmpdir());
  } catch (error) {
    errors.push(`tmpdir: ${reasonOf(error)}`);
    return;
  }
  for (const name of names) {
    if (TMP_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      await remove(path.join(os.tmpdir(), name), errors);
    }
  }
}

/** Delete the desktop side of the app's local data. Never throws. */
export async function clearDesktopLocalData(): Promise<ClearLocalDataResult> {
  const errors: string[] = [];
  try {
    await clearChromiumStorage(errors);
    await clearUserData(errors);
    if (isPrivacyMode()) await clearPrivacyExtras(errors);
  } catch (error) {
    errors.push(`clear local data: ${reasonOf(error)}`);
  }
  return { ok: errors.length === 0, errors };
}

export function registerPrivacyIpc(): void {
  handle(CHANNELS.privacyClearLocalData, z.undefined(), () => clearDesktopLocalData());
}
