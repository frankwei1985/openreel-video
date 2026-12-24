/**
 * "Clear all local data": removes every local trace of this app from the browser, whether or not
 * privacy mode is on.
 *
 * The business storage APIs (`StorageEngine.clearAllData()`, `autoSaveManager.clearAllSaves()`,
 * `clearRecentProjects()`, `deleteAllOpfsRenderFiles()`, `deleteBrowserOutput()`) are no-ops in
 * privacy mode because their gates never open the database, so this module never calls them: it
 * deletes the underlying storage directly (`indexedDB.deleteDatabase`, OPFS `removeEntry`, Cache
 * Storage, the Service Worker registry, Web Storage). The same path serves both modes.
 *
 * Nothing here throws: a missing capability or a failed item is recorded in `errors` and the rest
 * of the cleanup continues. No network request is made and no key is written.
 *
 * See docs/privacy-mode-plan.md (§4.8 收尾 B, 附录 A 本地留痕清单).
 */
import { LANGUAGE_STORAGE_KEY } from "@openreel/i18n";

export interface ClearLocalDataReport {
  indexedDb: string[];
  opfs: string[];
  caches: string[];
  serviceWorkers: number;
  localStorageKeys: number;
  sessionStorageKeys: number;
  errors: string[];
}

/** Budget for one `deleteDatabase`: a delete blocked by an open connection must not stall the rest. */
const DELETE_TIMEOUT_MS = 3_000;

/**
 * Every database this app opens, as verified in the code that opens it. `indexedDB.databases()` is
 * the primary source; this list covers browsers without it and databases the enumeration misses.
 */
const KNOWN_DATABASES: readonly string[] = [
  "openreel-db", // packages/core/src/storage/types.ts (projects, media bytes, waveforms, handles)
  "openreel-templates", // packages/core/src/template/template-engine.ts
  "openreel-effect-plugins", // packages/core/src/plugins/indexeddb-store.ts
  "openreel-render-cache", // packages/core/src/render-cache/chunk-store.ts (legacy shared store)
  "openreel-render-cache-v2", // services/render-cache-backends.ts (IndexedDB fallback)
  "openreel-autosave", // services/auto-save.ts (snapshots + preview thumbnails)
  "openreel-versions", // services/project-versions.ts
  "openreel-projects", // services/project-manager.ts (recent projects)
  "openreel-export-queue", // services/export-queue/export-queue-storage.ts
  "openreel-secure", // services/secure-storage.ts (encrypted API keys)
  "openreel-source-transcripts", // services/source-transcripts/storage.ts
  "openreel-content-fill", // services/content-fill-cache.ts
  "openreel-motion-presets", // services/motion-presets.ts
  "openreel-color-library", // services/color-library.ts
  "openreel-custom-fonts", // components/editor/inspector/font-options.ts
  "openreel-multicam-analysis", // services/multicam-analysis-store.ts
  "openreel-transition-presets", // services/global-transition-presets.ts
];

/** The privacy flag itself (services/privacy-mode.ts): removing it would silently drop privacy mode. */
const PRIVACY_SESSION_KEY = "openreel.privacy";

type DeleteOutcome = { ok: true } | { ok: false; reason: string };

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function indexedDbFactory(): IDBFactory | null {
  try {
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    return factory && typeof factory.deleteDatabase === "function" ? factory : null;
  } catch {
    return null;
  }
}

/**
 * Delete one database. `blocked` (an open connection) is remembered rather than settled, so a
 * connection that closes in time still counts as deleted; otherwise the timeout reports it.
 */
function deleteDatabase(factory: IDBFactory, name: string): Promise<DeleteOutcome> {
  return new Promise<DeleteOutcome>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.deleteDatabase(name);
    } catch (error) {
      resolve({ ok: false, reason: reasonOf(error) });
      return;
    }

    let settled = false;
    let blocked = false;
    const settle = (outcome: DeleteOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      settle({
        ok: false,
        reason: blocked
          ? "blocked by an open connection"
          : `timed out after ${DELETE_TIMEOUT_MS} ms`,
      });
    }, DELETE_TIMEOUT_MS);

    request.onsuccess = () => settle({ ok: true });
    request.onerror = () =>
      settle({ ok: false, reason: request.error?.message ?? "delete request failed" });
    request.onblocked = () => {
      blocked = true;
    };
  });
}

async function clearIndexedDb(report: ClearLocalDataReport): Promise<void> {
  const factory = indexedDbFactory();
  if (!factory) {
    report.errors.push("indexedDB: unavailable");
    return;
  }

  let existing: Set<string> | null = null;
  const enumerate = (
    factory as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }
  ).databases;
  if (typeof enumerate === "function") {
    try {
      const infos = await enumerate.call(factory);
      existing = new Set(
        infos
          .map((info) => info.name)
          .filter((name): name is string => typeof name === "string" && name !== ""),
      );
    } catch (error) {
      report.errors.push(`indexedDB.databases(): ${reasonOf(error)}`);
    }
  } else {
    report.errors.push("indexedDB.databases(): unavailable, using the known database list");
  }

  const candidates: string[] = [];
  if (existing) {
    for (const name of existing) {
      if (name.toLowerCase().includes("openreel")) candidates.push(name);
    }
  }
  for (const name of KNOWN_DATABASES) {
    if (!candidates.includes(name)) candidates.push(name);
  }

  // In parallel: a database blocked by an open connection only costs the timeout once, not per name.
  const outcomes = await Promise.all(candidates.map((name) => deleteDatabase(factory, name)));
  candidates.forEach((name, index) => {
    const outcome = outcomes[index];
    if (!outcome.ok) {
      report.errors.push(`indexedDB ${name}: ${outcome.reason}`);
      return;
    }
    // Deleting a database that never existed succeeds as a no-op, so without an enumeration every
    // successful delete counts, and with one only the databases it actually saw are reported.
    if (!existing || existing.has(name)) report.indexedDb.push(name);
  });
}

type IterableDirectory = FileSystemDirectoryHandle & {
  keys?: () => AsyncIterableIterator<string>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

/** Names of the entries directly under a directory handle (OPFS is not typed as iterable). */
async function listEntryNames(root: FileSystemDirectoryHandle): Promise<string[]> {
  const directory = root as IterableDirectory;
  const names: string[] = [];
  if (typeof directory.entries === "function") {
    for await (const [name] of directory.entries()) names.push(name);
    return names;
  }
  if (typeof directory.keys === "function") {
    for await (const name of directory.keys()) names.push(name);
    return names;
  }
  for await (const [name] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
    names.push(name);
  }
  return names;
}

async function clearOpfs(report: ClearLocalDataReport): Promise<void> {
  const storage =
    typeof navigator === "undefined"
      ? undefined
      : (navigator.storage as
          | (StorageManager & { getDirectory?: () => Promise<FileSystemDirectoryHandle> })
          | undefined);
  if (!storage || typeof storage.getDirectory !== "function") {
    report.errors.push("OPFS: navigator.storage.getDirectory unavailable");
    return;
  }

  let root: FileSystemDirectoryHandle;
  try {
    root = await storage.getDirectory();
  } catch (error) {
    report.errors.push(`OPFS: ${reasonOf(error)}`);
    return;
  }

  let names: string[];
  try {
    names = await listEntryNames(root);
  } catch (error) {
    report.errors.push(`OPFS: cannot list the root directory (${reasonOf(error)})`);
    return;
  }

  // Every top-level entry: the render-cache directory, `export-queue/`, `.openreel-export-*.tmp`...
  for (const name of names) {
    try {
      await root.removeEntry(name, { recursive: true });
      report.opfs.push(name);
    } catch (error) {
      report.errors.push(`OPFS ${name}: ${reasonOf(error)}`);
    }
  }
}

async function clearCaches(report: ClearLocalDataReport): Promise<void> {
  const cacheStorage = (globalThis as { caches?: CacheStorage }).caches;
  if (
    !cacheStorage ||
    typeof cacheStorage.keys !== "function" ||
    typeof cacheStorage.delete !== "function"
  ) {
    report.errors.push("Cache Storage: unavailable");
    return;
  }

  let names: string[];
  try {
    names = await cacheStorage.keys();
  } catch (error) {
    report.errors.push(`Cache Storage: ${reasonOf(error)}`);
    return;
  }

  for (const name of names) {
    try {
      if (await cacheStorage.delete(name)) report.caches.push(name);
      else report.errors.push(`Cache Storage ${name}: delete returned false`);
    } catch (error) {
      report.errors.push(`Cache Storage ${name}: ${reasonOf(error)}`);
    }
  }
}

async function unregisterServiceWorkers(report: ClearLocalDataReport): Promise<void> {
  const container =
    typeof navigator === "undefined" ? undefined : navigator.serviceWorker;
  if (!container || typeof container.getRegistrations !== "function") {
    report.errors.push("Service Worker: navigator.serviceWorker unavailable");
    return;
  }

  let registrations: readonly ServiceWorkerRegistration[];
  try {
    registrations = await container.getRegistrations();
  } catch (error) {
    report.errors.push(`Service Worker: ${reasonOf(error)}`);
    return;
  }

  for (const registration of registrations) {
    try {
      if (await registration.unregister()) report.serviceWorkers++;
      else report.errors.push(`Service Worker ${registration.scope}: unregister returned false`);
    } catch (error) {
      report.errors.push(`Service Worker ${registration.scope}: ${reasonOf(error)}`);
    }
  }
}

function webStorage(kind: "localStorage" | "sessionStorage"): Storage | null {
  try {
    return (kind === "localStorage" ? globalThis.localStorage : globalThis.sessionStorage) ?? null;
  } catch {
    // Reading the property itself throws when storage is blocked.
    return null;
  }
}

/** Remove every key except `keep`; returns how many keys were actually removed. */
function removeAllKeys(
  storage: Storage | null,
  keep: ReadonlySet<string>,
  label: string,
  report: ClearLocalDataReport,
): number {
  if (!storage) {
    report.errors.push(`${label}: unavailable`);
    return 0;
  }

  let keys: string[];
  try {
    keys = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null) keys.push(key);
    }
  } catch (error) {
    report.errors.push(`${label}: ${reasonOf(error)}`);
    return 0;
  }

  let removed = 0;
  for (const key of keys) {
    if (keep.has(key)) continue;
    try {
      storage.removeItem(key);
      removed++;
    } catch (error) {
      report.errors.push(`${label} ${key}: ${reasonOf(error)}`);
    }
  }
  return removed;
}

function clearWebStorage(report: ClearLocalDataReport, keepLanguage: boolean): void {
  // The raw storages, never `safeLocalStorage`: its reads are gated off in privacy mode.
  report.localStorageKeys = removeAllKeys(
    webStorage("localStorage"),
    new Set(keepLanguage ? [LANGUAGE_STORAGE_KEY] : []),
    "localStorage",
    report,
  );
  report.sessionStorageKeys = removeAllKeys(
    webStorage("sessionStorage"),
    new Set([PRIVACY_SESSION_KEY]),
    "sessionStorage",
    report,
  );
}

/** The desktop app clears its own half (Chromium profile, userData files) through the preload bridge. */
interface DesktopClearBridge {
  clearLocalData?: () => Promise<{ ok?: boolean; errors?: string[] }>;
}

async function clearDesktopData(report: ClearLocalDataReport): Promise<void> {
  let clear: DesktopClearBridge["clearLocalData"];
  try {
    if (typeof window !== "undefined") {
      clear = (window as unknown as { openreel?: DesktopClearBridge }).openreel?.clearLocalData;
    }
  } catch {
    return;
  }
  if (typeof clear !== "function") return;
  try {
    const result = await clear();
    for (const message of result?.errors ?? []) {
      if (typeof message === "string" && message !== "") report.errors.push(`desktop: ${message}`);
    }
  } catch (error) {
    report.errors.push(`desktop: ${reasonOf(error)}`);
  }
}

/**
 * Delete every local trace of this app: IndexedDB, OPFS, Cache Storage, Service Workers and Web
 * Storage. Remote data (the R2 media vault) is never touched.
 *
 * @param options.keepLanguage keep the language preference (`openreel.language`); default `true`.
 */
export async function clearAllLocalData(
  options: { keepLanguage?: boolean } = {},
): Promise<ClearLocalDataReport> {
  const report: ClearLocalDataReport = {
    indexedDb: [],
    opfs: [],
    caches: [],
    serviceWorkers: 0,
    localStorageKeys: 0,
    sessionStorageKeys: 0,
    errors: [],
  };

  await clearIndexedDb(report);
  await clearOpfs(report);
  await clearCaches(report);
  await unregisterServiceWorkers(report);
  clearWebStorage(report, options.keepLanguage ?? true);
  await clearDesktopData(report);

  return report;
}
