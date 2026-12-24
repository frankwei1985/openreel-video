import { Hono } from "hono";
import type { Context } from "hono";
import type { Bindings } from "../marketplace/types";
import { isResponse, requireUser } from "../marketplace/auth";
import { isSupportedMediaType, sharedFile } from "../shared-file";
import { formatContentRange, parseRange } from "./range";

/**
 * Media vault: user media lives in R2 (`MEDIA_BUCKET`) and is streamed back with
 * HTTP Range support, so MediaBunny's `UrlSource` can seek without pulling whole
 * files into the browser.
 *
 * SECURITY: `requireUser` is still the dev shim from `../marketplace/auth` — it
 * trusts `Authorization: Bearer <userId>` / `X-User-Id` without verifying
 * anything. It MUST be replaced by real session/JWT verification before this
 * vault is exposed; the owner checks below only mean something once identities
 * cannot be forged.
 */
const media = new Hono<{ Bindings: Bindings }>();

/** R2 refuses parts below 5 MiB (the final part may be smaller). */
const MIN_PART_SIZE = 5 * 1024 * 1024;
const PART_SIZE = Math.max(MIN_PART_SIZE, 16 * 1024 * 1024);
/** S3-compatible multipart limit; also bounds the accepted part numbers. */
const MAX_PARTS = 10_000;
const DEFAULT_MEDIA_MAX_BYTES = 5 * 1024 * 1024 * 1024;
const MAX_SHA256_LENGTH = 128;

function requireBucket(c: Context<{ Bindings: Bindings }>): R2Bucket | Response {
  const bucket = c.env.MEDIA_BUCKET;
  if (!bucket) return c.json({ error: "media_unavailable" }, 503);
  return bucket;
}

function resolveMaxBytes(env: Bindings): number {
  const configured = Number(env.MEDIA_MAX_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : DEFAULT_MEDIA_MAX_BYTES;
}

/** Key segment for a user id; the owner itself is kept in `customMetadata.owner`. */
function userSegment(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "anonymous";
}

function isValidMediaKey(key: string): boolean {
  if (!key.startsWith("media/")) return false;
  const segments = key.split("/");
  return segments.length >= 3 && segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function ownsKeyPrefix(key: string, userId: string): boolean {
  return key.startsWith(`media/${userSegment(userId)}/`);
}

function isOwner(object: R2Object, userId: string): boolean {
  return object.customMetadata?.owner === userId;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** R2 needs both the key and its upload id to resume; the key travels base64url-encoded. */
function encodeUploadId(key: string, r2UploadId: string): string {
  return `${toBase64Url(new TextEncoder().encode(key))}.${r2UploadId}`;
}

function decodeUploadId(raw: string): { key: string; r2UploadId: string } | null {
  const separator = raw.indexOf(".");
  if (separator <= 0 || separator === raw.length - 1) return null;
  try {
    const key = new TextDecoder().decode(fromBase64Url(raw.slice(0, separator)));
    if (!isValidMediaKey(key)) return null;
    return { key, r2UploadId: raw.slice(separator + 1) };
  } catch {
    return null;
  }
}

media.post("/uploads", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object") return c.json({ error: "invalid_payload" }, 400);

  const { name, type, size, sha256 } = body;
  if (typeof name !== "string" || !name.trim()) return c.json({ error: "name_required" }, 400);
  if (typeof type !== "string" || !isSupportedMediaType(type)) return c.json({ error: "unsupported_type" }, 400);
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) return c.json({ error: "invalid_size" }, 400);
  const maxBytes = resolveMaxBytes(c.env);
  if (size > maxBytes) return c.json({ error: "size_too_large", maxBytes }, 400);
  if (sha256 !== undefined && (typeof sha256 !== "string" || sha256.length > MAX_SHA256_LENGTH)) {
    return c.json({ error: "invalid_sha256" }, 400);
  }

  const attachment = sharedFile(name, type);
  const key = `media/${userSegment(identity.userId)}/${crypto.randomUUID()}-${attachment.name}`;
  const upload = await bucket.createMultipartUpload(key, {
    httpMetadata: { contentType: attachment.type },
    customMetadata: {
      owner: identity.userId,
      name: attachment.name,
      type: attachment.type,
      size: String(size),
      sha256: typeof sha256 === "string" ? sha256 : "",
      uploadedAt: new Date().toISOString(),
    },
  });

  return c.json(
    { uploadId: encodeUploadId(key, upload.uploadId), key, partSize: PART_SIZE, maxParts: MAX_PARTS },
    201,
  );
});

media.put("/uploads/:uploadId/parts/:partNumber", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  const target = decodeUploadId(c.req.param("uploadId"));
  if (!target) return c.json({ error: "invalid_upload_id" }, 400);
  if (!ownsKeyPrefix(target.key, identity.userId)) return c.json({ error: "forbidden" }, 403);

  const rawPartNumber = c.req.param("partNumber");
  if (!/^[0-9]+$/.test(rawPartNumber)) return c.json({ error: "invalid_part_number" }, 400);
  const partNumber = Number(rawPartNumber);
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
    return c.json({ error: "invalid_part_number" }, 400);
  }

  const body = c.req.raw.body;
  if (!body) return c.json({ error: "empty_part" }, 400);
  if (Number(c.req.header("content-length") ?? "0") > PART_SIZE) {
    return c.json({ error: "part_too_large", partSize: PART_SIZE }, 413);
  }

  const upload = bucket.resumeMultipartUpload(target.key, target.r2UploadId);
  const part = await upload.uploadPart(partNumber, body);
  return c.json({ partNumber: part.partNumber, etag: part.etag });
});

media.post("/uploads/:uploadId/complete", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  const target = decodeUploadId(c.req.param("uploadId"));
  if (!target) return c.json({ error: "invalid_upload_id" }, 400);
  if (!ownsKeyPrefix(target.key, identity.userId)) return c.json({ error: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || !Array.isArray(body.parts) || body.parts.length === 0) {
    return c.json({ error: "invalid_parts" }, 400);
  }

  const parts: R2UploadedPart[] = [];
  for (const entry of body.parts) {
    if (!entry || typeof entry !== "object") return c.json({ error: "invalid_parts" }, 400);
    const { partNumber, etag } = entry as { partNumber?: unknown; etag?: unknown };
    if (typeof partNumber !== "number" || !Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > MAX_PARTS) {
      return c.json({ error: "invalid_parts" }, 400);
    }
    if (typeof etag !== "string" || !etag) return c.json({ error: "invalid_parts" }, 400);
    parts.push({ partNumber, etag });
  }
  parts.sort((a, b) => a.partNumber - b.partNumber);

  const upload = bucket.resumeMultipartUpload(target.key, target.r2UploadId);
  await upload.complete(parts);

  const object = await bucket.head(target.key);
  if (!object) return c.json({ error: "upload_not_found" }, 404);
  if (!isOwner(object, identity.userId)) return c.json({ error: "forbidden" }, 403);

  const origin = new URL(c.req.url).origin;
  return c.json({
    kind: "remote",
    key: target.key,
    url: new URL(`/v1/media/object/${target.key}`, origin).toString(),
    version: object.etag,
    size: object.size,
    type: object.httpMetadata?.contentType ?? object.customMetadata?.type ?? "application/octet-stream",
    name: object.customMetadata?.name ?? target.key.split("/").pop(),
    // MediaSourceRef.lastModified is epoch milliseconds (packages/core/src/types/media-source.ts).
    lastModified: object.uploaded.getTime(),
  });
});

media.delete("/uploads/:uploadId", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  const target = decodeUploadId(c.req.param("uploadId"));
  if (!target) return c.json({ error: "invalid_upload_id" }, 400);
  if (!ownsKeyPrefix(target.key, identity.userId)) return c.json({ error: "forbidden" }, 403);

  await bucket.resumeMultipartUpload(target.key, target.r2UploadId).abort();
  return c.json({ ok: true });
});

media.get("/object/:key{.+}", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  const key = c.req.param("key");
  if (!isValidMediaKey(key)) return c.json({ error: "invalid_key" }, 400);

  const head = await bucket.head(key);
  if (!head) return c.json({ error: "not_found" }, 404);
  if (!isOwner(head, identity.userId)) return c.json({ error: "forbidden" }, 403);

  const headers = new Headers({
    "Content-Type": head.httpMetadata?.contentType ?? "application/octet-stream",
    ETag: head.httpEtag,
    "Last-Modified": head.uploaded.toUTCString(),
    "Accept-Ranges": "bytes",
    // Media must never be cached by a browser or proxy: the whole point is that
    // no copy of it stays on the machine.
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });

  // Hono answers HEAD by re-dispatching to this handler and dropping the body.
  if (c.req.method === "HEAD") {
    headers.set("Content-Length", String(head.size));
    return new Response(null, { status: 200, headers });
  }

  const range = parseRange(c.req.header("range"), head.size);
  if (range.kind === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }

  if (range.kind === "none") {
    const object = await bucket.get(key);
    if (!object) return c.json({ error: "not_found" }, 404);
    headers.set("Content-Length", String(object.size));
    return new Response(object.body, { status: 200, headers });
  }

  const object = await bucket.get(key, { range: { offset: range.offset, length: range.length } });
  if (!object) return c.json({ error: "not_found" }, 404);
  headers.set("Content-Length", String(range.length));
  headers.set("Content-Range", formatContentRange(range.start, range.end, head.size));
  return new Response(object.body, { status: 206, headers });
});

media.delete("/object/:key{.+}", async (c) => {
  const identity = requireUser(c);
  if (isResponse(identity)) return identity;
  const bucket = requireBucket(c);
  if (isResponse(bucket)) return bucket;

  const key = c.req.param("key");
  if (!isValidMediaKey(key)) return c.json({ error: "invalid_key" }, 400);

  const head = await bucket.head(key);
  if (!head) return c.json({ error: "not_found" }, 404);
  if (!isOwner(head, identity.userId)) return c.json({ error: "forbidden" }, 403);

  await bucket.delete(key);
  return c.json({ ok: true, key });
});

export default media;
