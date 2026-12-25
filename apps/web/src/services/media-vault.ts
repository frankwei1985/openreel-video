/**
 * Media Vault client SDK (object-storage media vault, privacy-mode-plan §10).
 *
 * Multipart upload (create → part PUTs → complete), object metadata refresh and
 * object deletion against `{OPENREEL_CLOUD_URL}/v1/media`.
 *
 * Opt-in: nothing in the import flow calls this module yet.
 *
 * Contract:
 *   POST   {base}/uploads                          { name, type, size, sha256? } → 201 { uploadId, key, partSize, maxParts }
 *   PUT    {base}/uploads/{uploadId}/parts/{n}     raw part bytes              → { partNumber, etag }
 *   POST   {base}/uploads/{uploadId}/complete      { parts: [{ partNumber, etag }] } → 200 MediaSourceRef
 *   DELETE {base}/uploads/{uploadId}               abort
 *   GET    {base}/object/{key}                     Range-capable, `Cache-Control: no-store`
 *   HEAD   {base}/object/{key}                     object metadata
 *   DELETE {base}/object/{key}
 */

import { isMediaSourceRef, type MediaSourceRef } from "@openreel/core";

import { MEDIA_VAULT_URL } from "../config/api-endpoints";
import { isPrivacyMode } from "./privacy-mode";
import { safeGetItem } from "./safe-storage";

/** Fallback when the server does not return a usable `partSize`. */
const DEFAULT_PART_SIZE = 16 * 1024 * 1024;

/** Parallel part PUTs. */
const DEFAULT_CONCURRENCY = 3;

/** Same anonymous id the collaboration session uses, so both surfaces share one identity. */
const USER_ID_KEY = "openreel.collab.userId";

export interface MediaVaultUploadOptions {
  /** Object name; defaults to the `File.name` of the blob. */
  name?: string;
  signal?: AbortSignal;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  /** Parallel part uploads, default 3. */
  concurrency?: number;
  /** Part size in bytes; defaults to the server's `partSize`, then 16 MiB. */
  partSize?: number;
}

interface CreateUploadResponse {
  uploadId: string;
  key: string;
  partSize?: number;
  maxParts?: number;
}

interface UploadPartResponse {
  partNumber: number;
  etag: string;
}

/**
 * 阶段 0 临时方案，必须替换为真实鉴权：
 * 服务端仍是开发态 shim（apps/cloud/src/marketplace/auth.ts），接受
 * `Authorization: Bearer <userId>` 或 `X-User-Id`。这里与
 * services/collab/collab-session.ts 的房间创建调用保持一致，复用同一个
 * localStorage 匿名 id；仓库里没有可复用的真实用户 ID。
 */
function authHeaders(): Record<string, string> {
  const userId = readUserId();
  return userId ? { Authorization: `Bearer ${userId}` } : {};
}

/** Session-scoped id, used when privacy mode keeps the stored id off disk. */
let memoryUserId: string | null = null;

function readUserId(): string | null {
  if (memoryUserId) return memoryUserId;
  try {
    const stored = safeGetItem(USER_ID_KEY);
    if (stored) {
      memoryUserId = stored;
      return stored;
    }
  } catch {
    /* storage unavailable */
  }
  // Outside privacy mode nothing changes: no stored id means no identity header (the vault answers 401).
  if (!isPrivacyMode()) return null;
  // Privacy mode: collaboration no longer persists an id, so mint a session-scoped one in memory.
  // Objects uploaded under it are owned by this session only — real authentication must replace this.
  memoryUserId = crypto.randomUUID();
  return memoryUserId;
}

/**
 * RequestInit for reading a vault object through MediaBunny `UrlSource`
 * (`createMediaSource(ref, { requestInit })`): carries the identity header the vault requires and
 * keeps the response out of the browser HTTP cache.
 */
export function vaultRequestInit(): globalThis.RequestInit {
  return { cache: "no-store", headers: authHeaders() };
}

/** `fetchFn` for `createMediaSource(ref, { fetchFn })`: same identity header, no HTTP cache. */
export const vaultFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(authHeaders())) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return fetch(input, { ...init, cache: "no-store", headers });
};

function defaultName(file: Blob): string {
  return (file instanceof File && file.name) || "media";
}

/** Mirrors the vault's accepted MIME types (apps/cloud/src/shared-file.ts). */
const EXTENSION_MIME: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  dng: "image/x-adobe-dng",
};

/** The vault rejects unknown MIME types, so fall back to the extension when the browser reports none. */
function mediaTypeOf(file: Blob, name: string): string {
  const declared = file.type.split(";")[0].trim().toLowerCase();
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  // Camera RAW DNG is stored byte-for-byte; its MIME type varies between browsers, so normalise it.
  if (extension === "dng" && (!declared || declared === "image/dng" || declared === "image/x-adobe-dng" || declared === "application/octet-stream")) {
    return "image/x-adobe-dng";
  }
  if (declared) return declared;
  return EXTENSION_MIME[extension] ?? "application/octet-stream";
}

function stripQuotes(value: string): string {
  return value.trim().replace(/^"(.*)"$/, "$1");
}

function nameFromKey(key: string): string {
  const segment = key.split("/").pop() || key;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/** Best-effort cleanup; never masks the failure that triggered it. */
async function abortUpload(uploadId: string): Promise<void> {
  try {
    await fetch(`${MEDIA_VAULT_URL}/uploads/${encodeURIComponent(uploadId)}`, {
      method: "DELETE",
      cache: "no-store",
      headers: authHeaders(),
    });
  } catch {
    /* the upload is already broken; the caller gets the original error */
  }
}

/**
 * Upload a blob to the media vault and return the remote reference.
 *
 * The file is never read into memory as a whole: each part is a `file.slice()`
 * handed straight to `fetch`. Any failure after the upload is created aborts it
 * server-side (`DELETE /uploads/{uploadId}`) before the error is rethrown.
 */
export async function uploadMediaToVault(
  file: Blob,
  options?: MediaVaultUploadOptions,
): Promise<MediaSourceRef> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const totalBytes = file.size;

  let uploadId: string | null = null;
  const uploadName = options?.name ?? defaultName(file);
  try {
    const createResponse = await fetch(`${MEDIA_VAULT_URL}/uploads`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      // sha256 is omitted on purpose: hashing would require a full pass over the bytes.
      body: JSON.stringify({
        name: uploadName,
        type: mediaTypeOf(file, uploadName),
        size: totalBytes,
      }),
      signal,
    });
    if (!createResponse.ok) {
      throw new Error(`Media vault upload create failed: ${createResponse.status}`);
    }

    const created = (await createResponse.json()) as CreateUploadResponse;
    const activeUploadId = created.uploadId;
    uploadId = activeUploadId;

    const serverPartSize = positiveInt(created.partSize, DEFAULT_PART_SIZE);
    const requestedPartSize = positiveInt(options?.partSize, serverPartSize);
    const maxParts = positiveInt(created.maxParts, 0);
    const partSize =
      maxParts > 0
        ? Math.max(requestedPartSize, Math.ceil(totalBytes / maxParts))
        : requestedPartSize;
    const partCount = Math.max(1, Math.ceil(totalBytes / partSize));
    const concurrency = Math.min(
      positiveInt(options?.concurrency, DEFAULT_CONCURRENCY),
      partCount,
    );

    const parts = new Array<{ partNumber: number; etag: string }>(partCount);
    let nextIndex = 0;
    let uploadedBytes = 0;
    let failure: unknown = null;

    const uploadPart = async (index: number): Promise<{ partNumber: number; etag: string }> => {
      const partNumber = index + 1;
      const start = index * partSize;
      const end = Math.min(start + partSize, totalBytes);
      const response = await fetch(
        `${MEDIA_VAULT_URL}/uploads/${encodeURIComponent(activeUploadId)}/parts/${partNumber}`,
        {
          method: "PUT",
          cache: "no-store",
          headers: { "Content-Type": "application/octet-stream", ...authHeaders() },
          body: file.slice(start, end),
          signal,
        },
      );
      if (!response.ok) {
        throw new Error(`Media vault part ${partNumber} failed: ${response.status}`);
      }
      const result = (await response.json()) as UploadPartResponse;
      if (typeof result?.etag !== "string") {
        throw new Error(`Media vault part ${partNumber} returned no etag`);
      }
      return { partNumber, etag: result.etag };
    };

    const worker = async (): Promise<void> => {
      while (failure === null) {
        const index = nextIndex++;
        if (index >= partCount) return;
        try {
          parts[index] = await uploadPart(index);
          uploadedBytes += Math.min(partSize, totalBytes - index * partSize);
          onProgress?.(uploadedBytes, totalBytes);
        } catch (error) {
          if (failure === null) failure = error;
          return;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    if (failure !== null) throw failure;

    const completeResponse = await fetch(
      `${MEDIA_VAULT_URL}/uploads/${encodeURIComponent(activeUploadId)}/complete`,
      {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ parts }),
        signal,
      },
    );
    if (!completeResponse.ok) {
      throw new Error(`Media vault upload complete failed: ${completeResponse.status}`);
    }

    const ref = (await completeResponse.json()) as MediaSourceRef;
    if (!isMediaSourceRef(ref)) {
      throw new Error("Media vault upload complete returned an invalid reference");
    }
    return ref;
  } catch (error) {
    if (uploadId !== null) await abortUpload(uploadId);
    throw error;
  }
}

/**
 * Read object metadata for a key, to refresh or rebuild a `MediaSourceRef`.
 * Returns `null` when the object no longer exists.
 */
export async function headVaultObject(
  key: string,
  signal?: AbortSignal,
): Promise<MediaSourceRef | null> {
  const response = await fetch(vaultObjectUrl(key), {
    method: "HEAD",
    cache: "no-store",
    headers: authHeaders(),
    signal,
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Media vault HEAD failed: ${response.status}`);
  }

  const etag = response.headers.get("etag");
  if (!etag) {
    throw new Error("Media vault HEAD response carries no ETag");
  }
  const lastModifiedHeader = response.headers.get("last-modified");
  const lastModified = lastModifiedHeader ? Date.parse(lastModifiedHeader) : Number.NaN;
  const size = Number.parseInt(response.headers.get("content-length") ?? "", 10);

  return {
    kind: "remote",
    key,
    url: vaultObjectUrl(key),
    version: stripQuotes(etag),
    size: Number.isFinite(size) ? size : 0,
    type: response.headers.get("content-type") ?? "application/octet-stream",
    name: nameFromKey(key),
    ...(Number.isFinite(lastModified) ? { lastModified } : {}),
  };
}

/** Delete an object. A missing object (404) counts as already deleted. */
export async function deleteVaultObject(key: string, signal?: AbortSignal): Promise<void> {
  const response = await fetch(vaultObjectUrl(key), {
    method: "DELETE",
    cache: "no-store",
    headers: authHeaders(),
    signal,
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Media vault delete failed: ${response.status}`);
  }
}

/** Read URL of an object. Supports HTTP Range; callers must read it with `cache: "no-store"`. */
export function vaultObjectUrl(key: string): string {
  return `${MEDIA_VAULT_URL}/object/${key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}
