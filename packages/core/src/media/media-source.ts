import { BlobSource, UrlSource, type Source, type UrlSourceOptions } from "mediabunny";
import { isMediaSourceRef, type MediaSourceInput } from "../types/media-source";

/**
 * Options for {@link createMediaSource}.
 *
 * `requestInit` / `fetchFn` / `getRetryDelay` only apply to remote references (MediaBunny `UrlSource`);
 * `maxCacheSize` applies to both kinds and keeps MediaBunny's own default when omitted.
 */
export interface MediaSourceOptions {
  requestInit?: RequestInit;
  fetchFn?: typeof fetch;
  maxCacheSize?: number;
  getRetryDelay?: (attempts: number, error: unknown, url: string) => number | null;
}

/**
 * Options every remote (object-storage) source needs — the media vault requires an identity header.
 * Registered once by the host app (apps/web), so call sites can keep calling `createMediaSource(source)`
 * with no vault-specific arguments.
 */
let remoteSourceOptionsProvider: (() => MediaSourceOptions) | null = null;

export function setRemoteSourceOptions(provider: (() => MediaSourceOptions) | null): void {
  remoteSourceOptionsProvider = provider;
}

function mergeHeaders(
  base: HeadersInit | undefined,
  override: HeadersInit | undefined,
): HeadersInit | undefined {
  if (!base && !override) return undefined;
  const merged = new Headers(base);
  new Headers(override).forEach((value, key) => merged.set(key, value));
  return merged;
}

/**
 * Single entry point for media byte sources: a local `Blob` (or `File`) reads exactly as before through
 * MediaBunny's `BlobSource`, a remote reference streams HTTP ranges through `UrlSource` with caching
 * disabled so no byte of the response is kept in the browser's HTTP cache.
 */
export function createMediaSource(
  source: MediaSourceInput,
  options: MediaSourceOptions = {},
): Source {
  if (isMediaSourceRef(source)) {
    const provided = remoteSourceOptionsProvider?.() ?? {};
    const urlOptions: UrlSourceOptions = {
      requestInit: {
        cache: "no-store",
        ...provided.requestInit,
        ...options.requestInit,
        headers: mergeHeaders(provided.requestInit?.headers, options.requestInit?.headers),
      },
    };
    // Only forward what was actually provided: UrlSource validates every key it is given.
    const fetchFn = options.fetchFn ?? provided.fetchFn;
    if (fetchFn !== undefined) urlOptions.fetchFn = fetchFn;
    const maxCacheSize = options.maxCacheSize ?? provided.maxCacheSize;
    if (maxCacheSize !== undefined) urlOptions.maxCacheSize = maxCacheSize;
    const getRetryDelay = options.getRetryDelay ?? provided.getRetryDelay;
    if (getRetryDelay !== undefined) {
      // The source is always built from a string URL here, so this only narrows MediaBunny's wider type.
      urlOptions.getRetryDelay = (attempts, error, url) => getRetryDelay(attempts, error, String(url));
    }
    return new UrlSource(source.url, urlOptions);
  }

  return options.maxCacheSize !== undefined
    ? new BlobSource(source, { maxCacheSize: options.maxCacheSize })
    : new BlobSource(source);
}

/**
 * Reads a source as one Blob. Local Blobs pass straight through; a remote reference is fetched with the
 * registered remote options (identity header, no HTTP cache). Only for decoders that cannot stream —
 * video frames and audio go through `createMediaSource()` (HTTP Range) instead, so the whole file is
 * never buffered for them.
 */
export async function readMediaSourceBlob(source: MediaSourceInput): Promise<Blob> {
  if (!isMediaSourceRef(source)) return source;
  const provided = remoteSourceOptionsProvider?.() ?? {};
  const fetchFn = provided.fetchFn ?? fetch;
  const response = await fetchFn(source.url, {
    cache: "no-store",
    ...provided.requestInit,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch remote media (${response.status})`);
  }
  return response.blob();
}
