import type { D1DatabaseLike } from "./db";
import type { R2BucketLike } from "./index";

export const MAX_VIDEO_BYTES = 1024 ** 3;
const PART_BYTES = 8 * 1024 ** 2;
const SHA256 = /^[\da-f]{64}$/;

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

type R2Transfer = {
  uploadId: string;
  createdAt: number;
  parts: Array<UploadedPart & { sha256: string }>;
};

type GeminiTransfer = {
  uploadUrl: string;
  offset: number;
  granularity: number;
  uncertain?: boolean;
};

type PublishedFile = { name?: string; uri?: string; state?: string; mimeType?: string; videoMetadata?: { videoDuration?: string } };
type MediaJob = { job_id: string; file_size_bytes: number; sha256: string; mime_type: string; status: string };

export class MediaTransferError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function videoUploadLimit(configured: string | undefined): number {
  const value = Number(configured);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, MAX_VIDEO_BYTES) : MAX_VIDEO_BYTES;
}

const toHex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (byte) =>
  byte.toString(16).padStart(2, "0")).join("");

async function readTransfer<T>(db: D1DatabaseLike, jobId: string, stage: "r2" | "gemini"): Promise<T | null> {
  const row = await db.prepare("SELECT state_json FROM media_transfers WHERE job_id = ? AND stage = ?")
    .bind(jobId, stage).first<{ state_json: string }>();
  return row ? JSON.parse(row.state_json) as T : null;
}

async function saveTransfer(db: D1DatabaseLike, jobId: string, stage: "r2" | "gemini", state: unknown) {
  await db.prepare(
    `INSERT INTO media_transfers (job_id, stage, state_json) VALUES (?, ?, ?)
     ON CONFLICT(job_id, stage) DO UPDATE SET state_json = excluded.state_json`,
  ).bind(jobId, stage, JSON.stringify(state)).run();
}

export async function forgetTransfer(db: D1DatabaseLike, jobId: string, stage: "r2" | "gemini") {
  await db.prepare("DELETE FROM media_transfers WHERE job_id = ? AND stage = ?").bind(jobId, stage).run();
}

async function exactBody(body: ReadableStream<Uint8Array> | null, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const error = () => new MediaTransferError("invalid_part_length", 400, "The upload part has an unexpected size.");
  if (!body) throw error();
  const bytes = new Uint8Array(length);
  const reader = body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > length) throw error();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== length) throw error();
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function abortMediaParts(db: D1DatabaseLike, bucket: R2BucketLike, jobId: string, key: string) {
  const transfer = await readTransfer<R2Transfer>(db, jobId, "r2");
  if (!transfer) return;
  await bucket.resumeMultipartUpload(key, transfer.uploadId).abort().catch((error: unknown) => {
    if (!String(error).includes("10024")) throw error;
  });
  await forgetTransfer(db, jobId, "r2");
}

export async function uploadMediaParts(
  request: Request, db: D1DatabaseLike, bucket: R2BucketLike, job: MediaJob, key: string,
): Promise<{ partSize: number; received: number[]; complete?: boolean }> {
  const params = new URL(request.url).searchParams;
  const action = params.get("action");
  if (job.status !== "created") {
    if (request.method === "POST" && (action === "start" || action === "complete")) {
      return { partSize: PART_BYTES, received: [], complete: true };
    }
    throw new MediaTransferError("upload_closed", 409, "This draft already received its video.");
  }
  if (request.method === "DELETE") {
    await abortMediaParts(db, bucket, job.job_id, key);
    await bucket.delete(key);
    return { partSize: PART_BYTES, received: [] };
  }

  let state = await readTransfer<R2Transfer>(db, job.job_id, "r2");
  if (request.method === "POST" && action === "start") {
    if (state && Date.now() - state.createdAt > 6 * 24 * 60 * 60 * 1000) {
      await abortMediaParts(db, bucket, job.job_id, key);
      state = null;
    }
    if (!state) {
      const upload = await bucket.createMultipartUpload(key, {
        httpMetadata: { contentType: job.mime_type },
        customMetadata: { knowrelay_upload_sha256: job.sha256 },
      });
      state = { uploadId: upload.uploadId, createdAt: Date.now(), parts: [] };
      await saveTransfer(db, job.job_id, "r2", state);
    }
    return { partSize: PART_BYTES, received: state.parts.map(({ partNumber }) => partNumber) };
  }
  if (!state) throw new MediaTransferError("upload_not_started", 409, "Start or resume the upload first.");
  const upload = bucket.resumeMultipartUpload(key, state.uploadId);
  const partCount = Math.ceil(job.file_size_bytes / PART_BYTES);

  if (request.method === "PUT") {
    const part = Number(params.get("part"));
    const sha256 = request.headers.get("X-KnowRelay-Part-SHA256") || "";
    if (!Number.isSafeInteger(part) || part < 1 || part > partCount || !SHA256.test(sha256)) {
      throw new MediaTransferError("invalid_part", 400, "Invalid upload part number or checksum.");
    }
    const length = Math.min(PART_BYTES, job.file_size_bytes - (part - 1) * PART_BYTES);
    const advertisedLength = request.headers.get("Content-Length");
    if (advertisedLength !== null && Number(advertisedLength) !== length) {
      throw new MediaTransferError("invalid_part_length", 400, "The upload part has an unexpected size.");
    }
    if (!state.parts.some((p) => p.partNumber === part && p.sha256 === sha256)) {
      const bytes = await exactBody(request.body, length);
      if (toHex(await crypto.subtle.digest("SHA-256", bytes)) !== sha256) {
        throw new MediaTransferError("part_checksum_mismatch", 422, "An upload part failed its integrity check.");
      }
      const uploaded = await upload.uploadPart(part, bytes);
      state.parts = state.parts.filter((p) => p.partNumber !== part);
      state.parts.push({ ...uploaded, sha256 });
      await saveTransfer(db, job.job_id, "r2", state);
    }
    return { partSize: PART_BYTES, received: [part] };
  }

  if (request.method === "POST" && action === "complete") {
    if (state.parts.length !== partCount) {
      throw new MediaTransferError("parts_missing", 409, "Upload all parts before completing.");
    }
    const existing = await bucket.head(key);
    if (existing?.customMetadata?.knowrelay_upload_sha256 !== job.sha256) {
      const parts = [...state.parts].sort((a, b) => a.partNumber - b.partNumber);
      await upload.complete(parts.map(({ etag, partNumber }) => ({ etag, partNumber })));
    }
    const data = await bucket.get(key);
    if (!data?.body || data.size !== job.file_size_bytes) {
      throw new MediaTransferError("upload_size_mismatch", 422, "The assembled upload size differs from the selected file.");
    }
    const { DigestStream } = crypto as Crypto & {
      DigestStream: new (algorithm: string) => WritableStream<Uint8Array> & { digest: Promise<ArrayBuffer> };
    };
    const verifier = new DigestStream("SHA-256");
    const [, checksum] = await Promise.all([data.body.pipeTo(verifier), verifier.digest]);
    if (toHex(checksum) !== job.sha256) {
      await bucket.delete(key);
      await forgetTransfer(db, job.job_id, "r2");
      throw new MediaTransferError("file_checksum_mismatch", 422, "The assembled file failed its integrity check. Please restart the upload.");
    }
    return { partSize: PART_BYTES, received: [], complete: true };
  }
  throw new MediaTransferError("method_not_allowed", 405, "Unsupported upload operation.");
}

function validUploadUrl(value: string | null, base: string): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === new URL(base).origin && url.pathname.startsWith("/upload/") && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function abortGeminiTransfer(
  db: D1DatabaseLike, jobId: string, uploadBase: string, fetchImpl: typeof fetch,
): Promise<void> {
  const state = await readTransfer<GeminiTransfer>(db, jobId, "gemini");
  if (state && validUploadUrl(state.uploadUrl, uploadBase)) {
    await fetchImpl(state.uploadUrl, {
      method: "POST", redirect: "manual", headers: { "X-Goog-Upload-Command": "cancel" },
    }).catch(() => {});
  }
  await forgetTransfer(db, jobId, "gemini");
}

/** Advance the provider session by at most one bounded chunk per request. */
export async function sendVideoToGemini(options: {
  db: D1DatabaseLike; bucket: R2BucketLike; job: MediaJob; key: string;
  apiKey: string; uploadBase: string; fetchImpl: typeof fetch;
}): Promise<{ uploadedBytes: number; file?: PublishedFile }> {
  const { db, bucket, job, key, apiKey, uploadBase, fetchImpl } = options;
  const size = job.file_size_bytes;
  let state = await readTransfer<GeminiTransfer>(db, job.job_id, "gemini");
  if (!state) {
    let response: Response;
    try {
      response = await fetchImpl(`${uploadBase}/files`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "x-goog-api-key": apiKey,
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(size),
          "X-Goog-Upload-Header-Content-Type": job.mime_type === "video/quicktime" ? "video/mov" : job.mime_type,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ file: { display_name: job.job_id } }),
      });
    } catch {
      throw new MediaTransferError("gemini_upload_start_unreachable", 502, "KnowRelay could not reach the Gemini Files upload service.");
    }
    const uploadUrl = response.headers.get("X-Goog-Upload-URL");
    if (!response.ok || !validUploadUrl(uploadUrl, uploadBase)) {
      throw new MediaTransferError("gemini_upload_start_failed", 502, "Gemini could not start the file transfer.");
    }
    const granularity = Number(response.headers.get("X-Goog-Upload-Chunk-Granularity") || 262144);
    if (!Number.isSafeInteger(granularity) || granularity <= 0 || granularity > PART_BYTES) {
      throw new MediaTransferError("gemini_chunk_size_unsupported", 502, "Gemini returned an unsupported chunk size.");
    }
    state = { uploadUrl, offset: 0, granularity };
    try {
      await saveTransfer(db, job.job_id, "gemini", state);
    } catch {
      throw new MediaTransferError("gemini_upload_state_unavailable", 503, "KnowRelay could not save the Gemini upload session.");
    }
  }
  if (state.uncertain) {
    const query = await fetchImpl(state.uploadUrl, {
      method: "POST", redirect: "manual", headers: { "X-Goog-Upload-Command": "query" },
    });
    if ([404, 410].includes(query.status) || query.headers.get("X-Goog-Upload-Status") === "final") {
      await forgetTransfer(db, job.job_id, "gemini");
      throw new MediaTransferError("gemini_upload_retry", 503, "The Gemini file transfer will restart.");
    }
    const received = query.headers.get("X-Goog-Upload-Size-Received");
    const offset = received === null ? NaN : Number(received);
    if (!query.ok || !Number.isSafeInteger(offset) || offset < 0 || offset > size) {
      throw new MediaTransferError("gemini_upload_query_failed", 502, "Gemini could not confirm the transfer offset.");
    }
    state.offset = offset;
  }
  const length = Math.min(size - state.offset, Math.floor(PART_BYTES / state.granularity) * state.granularity);
  const final = state.offset + length === size;
  const media = length ? await bucket.get(key, { range: { offset: state.offset, length } }) : null;
  if (length && !media?.body) {
    throw new MediaTransferError("draft_media_missing", 409, "The verified video is missing from storage.");
  }
  // Cloudflare derives Content-Length from the body. Materialize only this
  // bounded range so the provider sees the exact length of each resumable part.
  const chunk = length ? await exactBody(media!.body, length) : new Uint8Array(0);
  await saveTransfer(db, job.job_id, "gemini", { ...state, uncertain: true });
  let response: Response;
  try {
    response = await fetchImpl(state.uploadUrl, {
      method: "POST", redirect: "manual",
      headers: {
        "Content-Length": String(length),
        "X-Goog-Upload-Offset": String(state.offset),
        "X-Goog-Upload-Command": final ? (length ? "upload, finalize" : "finalize") : "upload",
      },
      body: chunk,
    });
  } catch {
    throw new MediaTransferError("gemini_chunk_request_failed", 502, "Gemini did not receive the upload chunk. Retry to resume.");
  }
  if (!response.ok) {
    throw new MediaTransferError("gemini_transfer_failed", 502, "Gemini interrupted the file transfer. Retry to resume.");
  }
  const uploadedBytes = state.offset + length;
  if (final) {
    const result = await response.json() as { file?: PublishedFile };
    if (!result.file?.name || !result.file.uri) {
      throw new MediaTransferError("gemini_file_missing", 502, "Gemini did not return a file reference.");
    }
    return { uploadedBytes, file: result.file };
  }
  await saveTransfer(db, job.job_id, "gemini", { ...state, offset: uploadedBytes, uncertain: false });
  return { uploadedBytes };
}
