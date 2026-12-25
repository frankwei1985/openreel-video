/**
 * Remote media source reference.
 *
 * When a media file lives in object storage, its only copy is remote: local memory and disk must not
 * hold the whole file. Consumers stream byte ranges from `url` (MediaBunny `UrlSource` / `StreamSource`).
 */
export interface MediaSourceRef {
  readonly kind: "remote";
  /** Object key inside the media bucket. Stable identity across URL changes. */
  readonly key: string;
  /** Read URL. Supports HTTP Range; may expire and be re-issued by the control plane. */
  readonly url: string;
  /** Immutable version marker (R2 ETag / versionId). Changes whenever the bytes change. */
  readonly version: string;
  readonly size: number;
  readonly type: string;
  readonly name: string;
  readonly lastModified?: number;
}

/** Anything the engines can read media bytes from. */
export type MediaSourceInput = Blob | MediaSourceRef;

export function isMediaSourceRef(value: unknown): value is MediaSourceRef {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<MediaSourceRef>;
  return (
    candidate.kind === "remote" &&
    typeof candidate.key === "string" &&
    typeof candidate.url === "string"
  );
}

/**
 * Stable identity string for caches that used to key on Blob object identity.
 * Remote sources are keyed by object key + version; local blobs keep their name/size/mtime fingerprint.
 */
export function mediaIdentityOf(source: MediaSourceInput): string {
  if (isMediaSourceRef(source)) return `remote:${source.key}@${source.version}`;
  const file = source as File;
  const name = typeof file.name === "string" ? file.name : "";
  const lastModified = typeof file.lastModified === "number" ? file.lastModified : 0;
  return `blob:${name}:${source.size}:${lastModified}:${source.type}`;
}

/** Anything that can point at media bytes: a local Blob and/or an object-storage reference. */
export interface MediaSourceCarrier {
  readonly blob?: Blob | null;
  readonly remoteSource?: MediaSourceRef;
}

/**
 * The bytes source a reader should use for a media item: the remote object-storage reference when
 * present (that is the source of truth), otherwise the local Blob. `null` means the media is offline
 * (neither a Blob nor a remote reference).
 */
export function mediaSourceOf(item: MediaSourceCarrier | null | undefined): MediaSourceInput | null {
  if (!item) return null;
  if (item.remoteSource) return item.remoteSource;
  return item.blob ?? null;
}

/** True when a media item can still be read: a local Blob or a remote reference exists. */
export function hasMediaSource(item: MediaSourceCarrier | null | undefined): boolean {
  return mediaSourceOf(item) !== null;
}
