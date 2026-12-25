import { readMediaSourceBlob, type MediaSourceRef } from "@openreel/core";

/**
 * Small in-memory cache for object-storage blobs that are read as a whole
 * (camera RAW development, image decoding). Keeps the latest few objects so a
 * slider drag or a thumbnail refresh does not re-download the same source.
 */
const MAX_ENTRIES = 4;
const cache = new Map<string, Promise<Blob>>();

export function readCachedRemoteBlob(source: MediaSourceRef): Promise<Blob> {
  const key = `${source.key}@${source.version}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const pending = readMediaSourceBlob(source).catch((error) => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, pending);
  while (cache.size > MAX_ENTRIES) {
    cache.delete(cache.keys().next().value as string);
  }
  return pending;
}

/** Drops cached bytes (tests, or after deleting media). */
export function clearRemoteBlobCache(): void {
  cache.clear();
}
