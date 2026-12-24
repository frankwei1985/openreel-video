import { StorageEngine } from "@openreel/core";
import type {
  CacheRecord,
  IStorageEngine,
  MediaRecord,
  MediaMetadata,
  Project,
  ProjectSummary,
  StorageUsage,
  WaveformRecord,
} from "@openreel/core";
import { isPrivacyMode, recordBlockedWrite } from "./privacy-mode";

/**
 * Privacy mode: every write is refused and every read answers "nothing stored".
 * The real engine is never touched, so `openreel-db` is not even opened (opening it
 * would create the database file on disk).
 */
class NoopStorageEngine implements IStorageEngine {
  async saveProject(): Promise<void> {}
  async loadProject(): Promise<Project | null> {
    return null;
  }
  async listProjects(): Promise<ProjectSummary[]> {
    return [];
  }
  async deleteProject(): Promise<void> {}
  async saveMedia(): Promise<void> {}
  async loadMedia(): Promise<MediaRecord | null> {
    return null;
  }
  async deleteMedia(): Promise<void> {}
  async getMediaByProject(): Promise<MediaRecord[]> {
    return [];
  }
  async saveCache(): Promise<void> {}
  async loadCache(): Promise<CacheRecord | null> {
    return null;
  }
  async deleteCache(): Promise<void> {}
  async clearCache(): Promise<void> {}
  async saveWaveform(): Promise<void> {}
  async loadWaveform(): Promise<WaveformRecord | null> {
    return null;
  }
  async deleteWaveform(): Promise<void> {}
  async saveFileHandle(): Promise<void> {}
  async loadFileHandle(): Promise<FileSystemFileHandle | null> {
    return null;
  }
  async saveDirectoryHandle(): Promise<void> {}
  async loadDirectoryHandle(): Promise<{
    handle: FileSystemDirectoryHandle;
    folderName: string;
  } | null> {
    return null;
  }
  async getStorageUsage(): Promise<StorageUsage> {
    return { used: 0, quota: 0, projects: 0, mediaItems: 0 };
  }
  async clearAllData(): Promise<void> {}
  close(): void {}
}

const storage = new StorageEngine();
const noopStorage = new NoopStorageEngine();

/** The engine for this call: the empty one in privacy mode, with refused writes counted. */
function activeStorage(write = false): IStorageEngine {
  if (!isPrivacyMode()) return storage;
  if (write) recordBlockedWrite("media-storage");
  return noopStorage;
}

export async function saveMediaBlob(
  projectId: string,
  mediaId: string,
  blob: Blob,
  metadata: MediaMetadata,
): Promise<void> {
  const record: MediaRecord = {
    id: mediaId,
    projectId,
    blob,
    metadata,
  };

  await activeStorage(true).saveMedia(record);
}

export async function loadMediaBlob(mediaId: string): Promise<Blob | null> {
  const record = await activeStorage().loadMedia(mediaId);
  return record?.blob || null;
}

export async function loadMediaRecord(
  mediaId: string,
): Promise<MediaRecord | null> {
  return activeStorage().loadMedia(mediaId);
}

export async function loadProjectMedia(
  projectId: string,
): Promise<MediaRecord[]> {
  return activeStorage().getMediaByProject(projectId);
}

export async function deleteMediaBlob(mediaId: string): Promise<void> {
  await activeStorage().deleteMedia(mediaId);
}

export async function saveFileHandle(name: string, size: number, handle: FileSystemFileHandle): Promise<void> {
  await activeStorage(true).saveFileHandle(name, size, handle);
}

export async function loadFileHandle(name: string, size: number): Promise<FileSystemFileHandle | null> {
  return activeStorage().loadFileHandle(name, size);
}

export async function saveDirectoryHandle(projectId: string, handle: FileSystemDirectoryHandle): Promise<void> {
  await activeStorage(true).saveDirectoryHandle(projectId, handle);
}

export async function loadDirectoryHandle(projectId: string): Promise<{ handle: FileSystemDirectoryHandle; folderName: string } | null> {
  return activeStorage().loadDirectoryHandle(projectId);
}
