import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAllLocalData } from "./clear-local-data";

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("store");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function databaseNames(factory: IDBFactory): Promise<string[]> {
  const list = await factory.databases();
  return list.map((info) => info.name ?? "").sort();
}

function opfsRoot(removed: string[]) {
  return {
    async *entries() {
      yield ["openreel-render-cache", { kind: "directory" }] as [string, FileSystemHandle];
      yield [".openreel-export-1-abc.tmp", { kind: "file" }] as [string, FileSystemHandle];
    },
    removeEntry: async (name: string) => {
      removed.push(name);
    },
  };
}

const serviceWorker = {
  getRegistrations: async () => [
    { scope: "https://openreel.video/", unregister: async () => true },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("clearAllLocalData", () => {
  it("deletes the app's databases, OPFS entries, caches and service workers, keeping the language and privacy keys", async () => {
    const factory = new IDBFactory();
    for (const name of ["openreel-db", "openreel-autosave", "someone-elses-db"]) {
      (await openDatabase(factory, name)).close();
    }
    localStorage.setItem("openreel.language", "zh-CN");
    localStorage.setItem("openreel-settings", "{}");
    localStorage.setItem("openreel.collab.userId", "u1");
    sessionStorage.setItem("openreel.privacy", "1");
    sessionStorage.setItem("openreel.other", "x");

    const removed: string[] = [];
    vi.stubGlobal("indexedDB", factory);
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => opfsRoot(removed) }, serviceWorker });
    vi.stubGlobal("caches", {
      keys: async () => ["openreel-static-v2", "transformers-cache"],
      delete: async () => true,
    });

    const report = await clearAllLocalData();

    expect(report.indexedDb.sort()).toEqual(["openreel-autosave", "openreel-db"]);
    expect(await databaseNames(factory)).toEqual(["someone-elses-db"]);
    expect(removed).toEqual(["openreel-render-cache", ".openreel-export-1-abc.tmp"]);
    expect(report.opfs).toEqual(removed);
    expect(report.caches).toEqual(["openreel-static-v2", "transformers-cache"]);
    expect(report.serviceWorkers).toBe(1);
    expect(report.localStorageKeys).toBe(2);
    expect(localStorage.getItem("openreel.language")).toBe("zh-CN");
    expect(localStorage.getItem("openreel-settings")).toBeNull();
    expect(report.sessionStorageKeys).toBe(1);
    expect(sessionStorage.getItem("openreel.privacy")).toBe("1");
    expect(sessionStorage.getItem("openreel.other")).toBeNull();
    expect(report.errors).toEqual([]);
  });

  it("deletes the language preference too when keepLanguage is false", async () => {
    const factory = new IDBFactory();
    localStorage.setItem("openreel.language", "zh-CN");
    vi.stubGlobal("indexedDB", factory);
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => opfsRoot([]) }, serviceWorker });
    vi.stubGlobal("caches", { keys: async () => [], delete: async () => true });

    const report = await clearAllLocalData({ keepLanguage: false });

    expect(report.localStorageKeys).toBe(1);
    expect(localStorage.getItem("openreel.language")).toBeNull();
  });

  it("records a blocked database in errors and keeps clearing the others", async () => {
    const factory = new IDBFactory();
    for (const name of ["openreel-db", "openreel-autosave"]) {
      (await openDatabase(factory, name)).close();
    }
    const deleteDatabase = factory.deleteDatabase.bind(factory);
    vi.spyOn(factory, "deleteDatabase").mockImplementation((name: string) => {
      if (name !== "openreel-db") return deleteDatabase(name);
      const stalled = { onsuccess: null, onerror: null, onblocked: null } as unknown as IDBOpenDBRequest;
      queueMicrotask(() => stalled.onblocked?.(new Event("blocked") as IDBVersionChangeEvent));
      return stalled;
    });
    vi.stubGlobal("indexedDB", factory);
    vi.stubGlobal("navigator", { storage: { getDirectory: async () => opfsRoot([]) }, serviceWorker });
    vi.stubGlobal("caches", { keys: async () => [], delete: async () => true });

    const report = await clearAllLocalData();

    expect(report.errors).toContain("indexedDB openreel-db: blocked by an open connection");
    expect(report.indexedDb).toEqual(["openreel-autosave"]);
    expect(await databaseNames(factory)).toEqual(["openreel-db"]);
  });

  it("skips missing capabilities without throwing", async () => {
    localStorage.setItem("openreel-settings", "{}");
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("caches", undefined);

    const report = await clearAllLocalData();

    expect(report.indexedDb).toEqual([]);
    expect(report.opfs).toEqual([]);
    expect(report.caches).toEqual([]);
    expect(report.serviceWorkers).toBe(0);
    expect(report.localStorageKeys).toBe(1);
    expect(report.errors).toEqual([
      "indexedDB: unavailable",
      "OPFS: navigator.storage.getDirectory unavailable",
      "Cache Storage: unavailable",
      "Service Worker: navigator.serviceWorker unavailable",
    ]);
  });
});
