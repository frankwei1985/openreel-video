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
 * Single entry point for media byte sources: a local `Blob` (or `File`) reads exactly as before through
 * MediaBunny's `BlobSource`, a remote reference streams HTTP ranges through `UrlSource` with caching
 * disabled so no byte of the response is kept in the browser's HTTP cache.
 */
export function createMediaSource(
  source: MediaSourceInput,
  options: MediaSourceOptions = {},
): Source {
  if (isMediaSourceRef(source)) {
    const urlOptions: UrlSourceOptions = {
      requestInit: { cache: "no-store", ...options.requestInit },
    };
    // Only forward what was actually provided: UrlSource validates every key it is given.
    if (options.fetchFn !== undefined) urlOptions.fetchFn = options.fetchFn;
    if (options.maxCacheSize !== undefined) urlOptions.maxCacheSize = options.maxCacheSize;
    if (options.getRetryDelay !== undefined) {
      const getRetryDelay = options.getRetryDelay;
      // The source is always built from a string URL here, so this only narrows MediaBunny's wider type.
      urlOptions.getRetryDelay = (attempts, error, url) => getRetryDelay(attempts, error, String(url));
    }
    return new UrlSource(source.url, urlOptions);
  }

  return options.maxCacheSize !== undefined
    ? new BlobSource(source, { maxCacheSize: options.maxCacheSize })
    : new BlobSource(source);
}
