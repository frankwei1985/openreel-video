import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { MediaItem, Project } from "@openreel/core";
import type { ProjectState } from "../project-store";
import { createEmptyProject } from "./project-helpers";
import { createMediaSlice } from "./media-slice";

const { bridge, saveMediaBlob, warning, errorToast, uploadMediaToVault, rawImport, objectStorage, privacy } = vi.hoisted(() => ({
  bridge: {
    isInitialized: vi.fn(() => true),
    importFile: vi.fn(),
    generateThumbnailsForMedia: vi.fn(async () => []),
  },
  saveMediaBlob: vi.fn(async () => {}),
  warning: vi.fn(),
  errorToast: vi.fn(),
  uploadMediaToVault: vi.fn(),
  rawImport: vi.fn(),
  objectStorage: { enabled: false },
  privacy: { enabled: false },
}));

vi.mock("../../bridges/media-bridge", () => ({
  getMediaBridge: () => bridge,
  initializeMediaBridge: vi.fn(async () => {}),
}));
vi.mock("../../services/media-storage", () => ({
  saveMediaBlob,
  deleteMediaBlob: vi.fn(async () => {}),
}));
vi.mock("../notification-store", () => ({ toast: { warning, error: errorToast } }));
vi.mock("../../services/media-vault", () => ({
  uploadMediaToVault: (...args: unknown[]) => uploadMediaToVault(...args),
}));
vi.mock("../../services/object-storage-mode", () => ({
  isObjectStorageMediaEnabled: () => objectStorage.enabled,
}));
vi.mock("../../services/privacy-mode", () => ({
  isPrivacyMode: () => privacy.enabled,
}));
vi.mock("../../services/raw-import", () => ({
  buildRawMediaItem: (...args: unknown[]) => rawImport(...args),
}));

const decodedAudio = () => ({
  success: true,
  media: {
    metadata: {
      duration: 12,
      width: 0,
      height: 0,
      frameRate: 0,
      codec: "pcm",
      sampleRate: 48_000,
      channels: 2,
      hasVideo: false,
      hasAudio: true,
    },
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function createMediaStore(initial: Project = createEmptyProject("Original")) {
  return createStore<ProjectState>((set, get) => ({
    project: initial,
    ...createMediaSlice(set, get),
  } as ProjectState));
}

function originalMedia(): MediaItem {
  return {
    id: "existing-media",
    name: "missing.wav",
    type: "audio",
    blob: null,
    fileHandle: null,
    metadata: { ...decodedAudio().media.metadata, fileSize: 3 },
    thumbnailUrl: null,
    waveformData: null,
    isPlaceholder: true,
  };
}

describe("Media slice asynchronous imports", () => {
  it("owns saved stock credits independently of the mutable search result", async () => {
    bridge.importFile.mockResolvedValue(decodedAudio());
    const store = createMediaStore();
    const stockSource = { provider: "wikimedia-commons" as const, id: "commons-1", title: "Ocean", creator: "Creator", pageUrl: "https://commons.wikimedia.org/wiki/File:Ocean.webm", license: "CC BY 4.0" };
    const imported = await store.getState().importMedia(new File(["a"], "Ocean.webm"), undefined, { stockSource });
    stockSource.creator = "Changed search result";
    expect(imported.success).toBe(true);
    expect(JSON.parse(JSON.stringify(store.getState().project)).mediaLibrary.items[0].metadata.stockSource.creator).toBe("Creator");
    expect(saveMediaBlob).toHaveBeenCalledWith(store.getState().project.id, imported.actionId, expect.any(File), expect.objectContaining({ stockSource: expect.objectContaining({ creator: "Creator" }) }));
  });
  it.each(["abort", "ownership"])("does not publish or persist cancelled decoding (%s)", async reason => {
    const decoding = deferred<ReturnType<typeof decodedAudio>>(); bridge.importFile.mockReturnValue(decoding.promise);
    const store = createMediaStore(); const before = store.getState().project;
    const controller = new AbortController(); let current = true;
    const pending = store.getState().importMedia(new File(["a"], "Ocean.webm"), undefined, undefined, { signal: controller.signal, isCurrent: () => current });
    if (reason === "abort") controller.abort(); else current = false;
    decoding.resolve(decodedAudio()); expect((await pending).success).toBe(false);
    expect(store.getState().project).toBe(before); expect(saveMediaBlob).not.toHaveBeenCalled();
  });
  it("does no decoding for an already cancelled import", async () => {
    const store = createMediaStore(), controller = new AbortController(); controller.abort();
    expect((await store.getState().importMedia(new File(["a"], "Ocean.webm"), undefined, undefined, { signal: controller.signal })).success).toBe(false);
    expect(bridge.importFile).not.toHaveBeenCalled();
  });
  it("persists sound-library provenance independently of the imported file name", async () => {
    bridge.importFile.mockResolvedValue(decodedAudio());
    const store = createMediaStore();
    const imported = await store.getState().importMedia(new File(["a"], "renamed.wav"), undefined, { soundLibraryId: "music-cinematic-bed" });
    expect(imported.success).toBe(true);
    expect(store.getState().project.mediaLibrary.items[0].metadata.soundLibraryId).toBe("music-cinematic-bed");
    expect(JSON.parse(JSON.stringify(store.getState().project)).mediaLibrary.items[0].metadata.soundLibraryId).toBe("music-cinematic-bed");
    expect(saveMediaBlob).toHaveBeenCalledWith(store.getState().project.id, imported.actionId, expect.any(File), expect.objectContaining({ soundLibraryId: "music-cinematic-bed" }));
  });
  beforeEach(() => {
    vi.clearAllMocks();
    bridge.importFile.mockReset();
    saveMediaBlob.mockReset().mockResolvedValue(undefined);
    uploadMediaToVault.mockReset();
    rawImport.mockReset();
    objectStorage.enabled = false;
    privacy.enabled = false;
  });

  it("retains the recorded audio stream count on import and replacement", async () => {
    const media = decodedAudio();
    Object.assign(media.media.metadata, { audioTrackCount: 3 });
    bridge.importFile.mockResolvedValue(media);
    const store = createMediaStore();
    const imported = await store.getState().importMedia(new File(["a"], "recording.wav"));
    expect(store.getState().project.mediaLibrary.items[0].metadata.audioTrackCount).toBe(3);
    await store.getState().replaceMediaAsset(imported.actionId!, new File(["b"], "replacement.wav"));
    expect(store.getState().project.mediaLibrary.items[0].metadata.audioTrackCount).toBe(3);
  });

  it("retains every concurrent import and edits made while files decode", async () => {
    const first = deferred<ReturnType<typeof decodedAudio>>();
    const second = deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const store = createMediaStore();
    const importingFirst = store.getState().importMedia(new File(["a"], "first.wav"));
    const importingSecond = store.getState().importMedia(new File(["b"], "second.wav"));
    store.setState({ project: { ...store.getState().project, name: "Edited while importing" } });

    second.resolve(decodedAudio());
    expect((await importingSecond).success).toBe(true);
    first.resolve(decodedAudio());
    expect((await importingFirst).success).toBe(true);

    expect(store.getState().project.name).toBe("Edited while importing");
    expect(store.getState().project.mediaLibrary.items.map((item) => item.name))
      .toEqual(["second.wav", "first.wav"]);
    expect(saveMediaBlob).toHaveBeenCalledTimes(2);
  });

  it("does not reopen an old project when its media finishes importing", async () => {
    const decoding = deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile.mockReturnValueOnce(decoding.promise);
    const store = createMediaStore();
    const importing = store.getState().importMedia(new File(["a"], "first.wav"));
    const newProject = createEmptyProject("New project");
    store.setState({ project: newProject });
    decoding.resolve(decodedAudio());

    expect((await importing).success).toBe(false);
    expect(store.getState().project).toBe(newProject);
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("persists replacement media and retains edits made while relinking", async () => {
    const decoding = deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile.mockReturnValueOnce(decoding.promise);
    const initial = createEmptyProject("Relink");
    initial.mediaLibrary.items.push(originalMedia());
    const store = createMediaStore(initial);
    const file = new File(["replacement"], "relinked.wav");
    const replacing = store.getState().replaceMediaAsset("existing-media", file);
    store.setState({ project: { ...store.getState().project, name: "Renamed while relinking" } });
    decoding.resolve(decodedAudio());

    expect((await replacing).success).toBe(true);
    expect(store.getState().project.name).toBe("Renamed while relinking");
    expect(store.getState().project.mediaLibrary.items[0]).toMatchObject({
      name: "relinked.wav",
      blob: file,
      isPlaceholder: false,
    });
    expect(saveMediaBlob).toHaveBeenCalledWith(
      initial.id,
      "existing-media",
      file,
      expect.objectContaining({ fileSize: file.size }),
    );
  });

  it("reconnecting offline media keeps its bin, label, proxy and copy provenance and records the path", async () => {
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    const initial = createEmptyProject("Reconnect");
    const proxy = { storage: "path", path: "/p/x_half_proxy.mov", status: "ready" } as unknown as MediaItem["proxy"];
    const copiedFrom = { path: "/orig/a.wav", sha256: "ab", copiedAt: 1 };
    initial.mediaLibrary.items.push({ ...originalMedia(), isPlaceholder: true, binId: "bin-1", label: "rose", comment: "keep", proxy, copiedFrom, keywords: ["night", "drive"], reel: "A007", logComment: "good take", xmpSource: "sidecar" });
    const store = createMediaStore(initial);
    const result = await store.getState().replaceMediaAsset("existing-media", new File(["x"], "relinked.wav"), undefined, { restorePlaceholder: true, sourcePath: "/found/relinked.wav" });
    expect(result.success).toBe(true);
    expect(store.getState().project.mediaLibrary.items[0]).toMatchObject({
      isPlaceholder: false,
      binId: "bin-1",
      label: "rose",
      comment: "keep",
      proxy,
      copiedFrom,
      keywords: ["night", "drive"],
      reel: "A007",
      logComment: "good take",
      xmpSource: "sidecar",
      sourceFile: { path: "/found/relinked.wav" },
    });
  });

  it("does not resurrect media removed while a replacement decodes", async () => {
    const decoding = deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile.mockReturnValueOnce(decoding.promise);
    const initial = createEmptyProject("Relink");
    initial.mediaLibrary.items.push(originalMedia());
    const store = createMediaStore(initial);
    const replacing = store.getState().replaceMediaAsset(
      "existing-media",
      new File(["replacement"], "relinked.wav"),
    );
    store.setState({ project: { ...initial, mediaLibrary: { items: [] } } });
    decoding.resolve(decodedAudio());

    expect((await replacing).success).toBe(false);
    expect(store.getState().project.mediaLibrary.items).toEqual([]);
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("keeps the most recently requested replacement when decoding completes out of order", async () => {
    const older = deferred<ReturnType<typeof decodedAudio>>();
    const newer = deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    const initial = createEmptyProject("Relink");
    initial.mediaLibrary.items.push(originalMedia());
    const store = createMediaStore(initial);
    const replacingOlder = store.getState().replaceMediaAsset(
      "existing-media", new File(["older"], "older.wav"),
    );
    const replacingNewer = store.getState().replaceMediaAsset(
      "existing-media", new File(["newer"], "newer.wav"),
    );
    newer.resolve(decodedAudio());
    expect((await replacingNewer).success).toBe(true);
    older.resolve(decodedAudio());
    expect((await replacingOlder).success).toBe(false);

    expect(store.getState().project.mediaLibrary.items[0].name).toBe("newer.wav");
    expect(saveMediaBlob).toHaveBeenCalledOnce();
  });

  it("does not let an automatic restore supersede a manual replacement already decoding", async () => {
    const decoding=deferred<ReturnType<typeof decodedAudio>>();
    bridge.importFile.mockReturnValueOnce(decoding.promise);
    const initial=createEmptyProject("Relink");initial.mediaLibrary.items.push(originalMedia());
    const store=createMediaStore(initial);
    const manual=store.getState().replaceMediaAsset("existing-media",new File(["new"],"Manual.wav"));
    const automatic=await store.getState().replaceMediaAsset("existing-media",new File(["old"],"Saved.wav"),undefined,{restorePlaceholder:true});
    expect(automatic.success).toBe(false);expect(bridge.importFile).toHaveBeenCalledOnce();
    decoding.resolve(decodedAudio());expect((await manual).success).toBe(true);
    expect(store.getState().project.mediaLibrary.items[0].name).toBe("Manual.wav");
  });

  it("rejects pending replacement after the same project ID is loaded into a new editing session", async () => {
    const decoding=deferred<ReturnType<typeof decodedAudio>>();bridge.importFile.mockReturnValueOnce(decoding.promise);
    const initial=createEmptyProject("Relink");initial.mediaLibrary.items.push(originalMedia());
    const store=createMediaStore(initial);
    const replacing=store.getState().replaceMediaAsset("existing-media",new File(["new"],"Late.wav"));
    store.setState({actionExecutor:{} as ProjectState["actionExecutor"],project:{...initial}});
    decoding.resolve(decodedAudio());expect((await replacing).success).toBe(false);
    expect(store.getState().project.mediaLibrary.items[0].isPlaceholder).toBe(true);
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("does not cancel source replacement for a waveform-only metadata update", async () => {
    const decoding=deferred<ReturnType<typeof decodedAudio>>();bridge.importFile.mockReturnValueOnce(decoding.promise);
    const initial=createEmptyProject("Relink");initial.mediaLibrary.items.push(originalMedia());
    const store=createMediaStore(initial);
    const replacing=store.getState().replaceMediaAsset("existing-media",new File(["new"],"Replacement.wav"));
    store.setState({project:{...initial,mediaLibrary:{...initial.mediaLibrary,items:[{...initial.mediaLibrary.items[0],waveformData:new Float32Array([.2,.4])}]}}});
    decoding.resolve(decodedAudio());expect((await replacing).success).toBe(true);
    expect(store.getState().project.mediaLibrary.items[0].name).toBe("Replacement.wav");
  });

  it("warns when media is usable but cannot survive a reload", async () => {
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    saveMediaBlob.mockRejectedValueOnce(new Error("Storage quota exceeded"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMediaStore();

    const result = await store.getState().importMedia(new File(["a"], "clip.wav"));

    expect(result.success).toBe(true);
    expect(store.getState().project.mediaLibrary.items).toHaveLength(1);
    expect(warning).toHaveBeenCalledWith(
      "Media could not be saved in browser storage",
      expect.stringContaining("clip.wav"),
    );
    consoleError.mockRestore();
  });

  it("keeps object-storage media remote-only without a local blob copy", async () => {
    objectStorage.enabled = true;
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    uploadMediaToVault.mockResolvedValueOnce({
      kind: "remote",
      key: "media/abc",
      url: "/v1/media/media/abc",
      version: 1,
      size: 3,
      type: "audio/wav",
      name: "ocean.wav",
    });
    const store = createMediaStore();

    const imported = await store.getState().importMedia(new File(["a"], "ocean.wav"));

    expect(imported.success).toBe(true);
    expect(uploadMediaToVault).toHaveBeenCalledOnce();
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeNull();
    expect(item.remoteSource).toMatchObject({ kind: "remote", key: "media/abc", version: 1 });
    expect(saveMediaBlob).not.toHaveBeenCalled();
    // The remote reference survives a project JSON round trip so restoration stays online.
    const restored = JSON.parse(JSON.stringify(store.getState().project)).mediaLibrary.items[0];
    expect(restored.remoteSource).toMatchObject({ key: "media/abc", version: 1 });
    expect(restored.blob).not.toBeInstanceOf(Blob);
  });

  it("fails closed in privacy mode when object storage upload fails", async () => {
    objectStorage.enabled = true;
    privacy.enabled = true;
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMediaStore();
    const before = store.getState().project;

    const result = await store.getState().importMedia(new File(["a"], "secret.wav"));

    expect(result.success).toBe(false);
    expect(store.getState().project).toBe(before);
    expect(saveMediaBlob).not.toHaveBeenCalled();
    expect(errorToast).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("falls back to local media when object storage upload fails outside privacy mode", async () => {
    objectStorage.enabled = true;
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMediaStore();
    const file = new File(["a"], "clip.wav");

    const result = await store.getState().importMedia(file);

    expect(result.success).toBe(true);
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBe(file);
    expect(item.remoteSource).toBeUndefined();
    expect(saveMediaBlob).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("uploads replacement media and clears the local blob in object-storage mode", async () => {
    objectStorage.enabled = true;
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    uploadMediaToVault.mockResolvedValueOnce({
      kind: "remote",
      key: "media/replaced",
      url: "/v1/media/media/replaced",
      version: 1,
      size: 11,
      type: "audio/wav",
      name: "relinked.wav",
    });
    const initial = createEmptyProject("Relink");
    initial.mediaLibrary.items.push(originalMedia());
    const store = createMediaStore(initial);

    const result = await store.getState().replaceMediaAsset("existing-media", new File(["replacement"], "relinked.wav"));

    expect(result.success).toBe(true);
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeNull();
    expect(item.remoteSource).toMatchObject({ key: "media/replaced" });
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("keeps sound-library imports remote-only while preserving provenance", async () => {
    objectStorage.enabled = true;
    bridge.importFile.mockResolvedValueOnce(decodedAudio());
    uploadMediaToVault.mockResolvedValueOnce({
      kind: "remote",
      key: "media/sound",
      url: "/v1/media/media/sound",
      version: 2,
      size: 1,
      type: "audio/wav",
      name: "bed.wav",
    });
    const store = createMediaStore();

    const imported = await store.getState().importMedia(new File(["a"], "bed.wav"), undefined, { soundLibraryId: "music-cinematic-bed" });

    expect(imported.success).toBe(true);
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeNull();
    expect(item.remoteSource).toMatchObject({ key: "media/sound", version: 2 });
    expect(item.metadata.soundLibraryId).toBe("music-cinematic-bed");
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  const rawItem = (blob: File) => ({
    id: "raw-id",
    name: "photo.dng",
    type: "image",
    fileHandle: null,
    blob,
    raw: { developedBy: "openreel", settings: {} },
    metadata: {
      duration: 0,
      width: 64,
      height: 48,
      frameRate: 0,
      codec: "dng",
      sampleRate: 0,
      channels: 0,
      fileSize: blob.size,
    },
    thumbnailUrl: null,
    waveformData: null,
    isPlaceholder: false,
  });

  it("uploads camera RAW to object storage and keeps it remote-only", async () => {
    objectStorage.enabled = true;
    const rawBlob = new File([new Uint8Array([1, 2, 3])], "photo.dng");
    rawImport.mockResolvedValueOnce({ item: rawItem(rawBlob) });
    uploadMediaToVault.mockResolvedValueOnce({
      kind: "remote",
      key: "media/raw",
      url: "/v1/media/media/raw",
      version: 1,
      size: 3,
      type: "image/x-adobe-dng",
      name: "photo.dng",
    });
    const store = createMediaStore();

    const result = await store.getState().importMedia(rawBlob);

    expect(result.success).toBe(true);
    expect(uploadMediaToVault).toHaveBeenCalledWith(rawBlob, expect.objectContaining({ name: "photo.dng" }));
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeNull();
    expect(item.remoteSource).toMatchObject({ key: "media/raw", type: "image/x-adobe-dng" });
    expect(item.raw?.developedBy).toBe("openreel");
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("aborts RAW import in privacy mode when object storage upload fails", async () => {
    objectStorage.enabled = true;
    privacy.enabled = true;
    const rawBlob = new File([new Uint8Array([1, 2, 3])], "photo.dng");
    rawImport.mockResolvedValueOnce({ item: rawItem(rawBlob) });
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMediaStore();

    const result = await store.getState().importMedia(rawBlob);

    expect(result.success).toBe(false);
    expect(store.getState().project.mediaLibrary.items).toHaveLength(0);
    expect(saveMediaBlob).not.toHaveBeenCalled();
    expect(errorToast).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });

  it("keeps RAW local when object storage upload fails outside privacy mode", async () => {
    objectStorage.enabled = true;
    const rawBlob = new File([new Uint8Array([1, 2, 3])], "photo.dng");
    rawImport.mockResolvedValueOnce({ item: rawItem(rawBlob) });
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = createMediaStore();

    const result = await store.getState().importMedia(rawBlob);

    expect(result.success).toBe(true);
    const item = store.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBe(rawBlob);
    expect(item.remoteSource).toBeUndefined();
    expect(saveMediaBlob).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledOnce();
    consoleError.mockRestore();
  });
});
