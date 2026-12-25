import { afterEach, describe, expect, it, vi } from "vitest";
import { createMediaSource, setRemoteSourceOptions } from "./media-source";
import {
  hasMediaSource,
  mediaIdentityOf,
  mediaSourceOf,
  type MediaSourceRef,
} from "../types/media-source";

const remoteRef: MediaSourceRef = {
  kind: "remote",
  key: "media/user-1/clip.mp4",
  url: "https://vault.test/v1/media/object/media/user-1/clip.mp4",
  version: "etag-1",
  size: 1024,
  type: "video/mp4",
  name: "clip.mp4",
};

interface UrlSourceInternals {
  _options: { requestInit?: RequestInit; fetchFn?: unknown };
}

describe("media source resolution", () => {
  it("prefers the remote reference over a local blob", () => {
    const blob = new Blob(["bytes"]);
    expect(mediaSourceOf({ blob, remoteSource: remoteRef })).toBe(remoteRef);
    expect(mediaSourceOf({ blob })).toBe(blob);
    expect(mediaSourceOf({ blob: null, remoteSource: remoteRef })).toBe(remoteRef);
    expect(mediaSourceOf({ blob: null })).toBeNull();
    expect(mediaSourceOf(null)).toBeNull();
  });

  it("reports online media for either source and offline otherwise", () => {
    expect(hasMediaSource({ blob: new Blob(["x"]) })).toBe(true);
    expect(hasMediaSource({ remoteSource: remoteRef })).toBe(true);
    expect(hasMediaSource({ blob: null })).toBe(false);
    expect(hasMediaSource(undefined)).toBe(false);
  });

  it("keys remote identity by object key and version", () => {
    expect(mediaIdentityOf(remoteRef)).toBe("remote:media/user-1/clip.mp4@etag-1");
  });
});

describe("createMediaSource remote options", () => {
  afterEach(() => {
    setRemoteSourceOptions(null);
  });

  it("applies the registered remote options to a remote reference", () => {
    const fetchFn = vi.fn();
    setRemoteSourceOptions(() => ({
      requestInit: { headers: { Authorization: "Bearer session" } },
      fetchFn: fetchFn as unknown as typeof fetch,
    }));

    const source = createMediaSource(remoteRef);
    const options = (source as unknown as UrlSourceInternals)._options;

    expect(options.fetchFn).toBe(fetchFn);
    expect(new Headers(options.requestInit?.headers).get("authorization")).toBe("Bearer session");
    expect(options.requestInit?.cache).toBe("no-store");
  });

  it("lets per-call options override the registered ones", () => {
    const providerFetch = vi.fn();
    const callFetch = vi.fn();
    setRemoteSourceOptions(() => ({ fetchFn: providerFetch as unknown as typeof fetch }));

    const source = createMediaSource(remoteRef, {
      requestInit: { headers: { "X-Extra": "1" } },
      fetchFn: callFetch as unknown as typeof fetch,
    });
    const options = (source as unknown as UrlSourceInternals)._options;

    expect(options.fetchFn).toBe(callFetch);
    expect(new Headers(options.requestInit?.headers).get("x-extra")).toBe("1");
  });

  it("keeps local blobs on the BlobSource path regardless of remote options", () => {
    const fetchFn = vi.fn();
    setRemoteSourceOptions(() => ({ fetchFn: fetchFn as unknown as typeof fetch }));

    const source = createMediaSource(new Blob(["bytes"]));

    expect(fetchFn).not.toHaveBeenCalled();
    expect((source as unknown as UrlSourceInternals)._options).toBeUndefined();
  });
});
