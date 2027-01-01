const HEADERS = { "X-KnowRelay-CSRF": "1" };
const CSRF_OPTIONS = { credentials: "same-origin" as const, headers: HEADERS };

export interface UploadProgress { bytes: number; total: number }

export async function retryTransfer<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    try { return await operation(); } catch (error) {
      if (attempt >= 3 || !(error instanceof TypeError || (error instanceof TransferError && error.retryable))) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 450 * 2 ** attempt));
    }
  }
}

export class TransferError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
  }

  get retryable(): boolean {
    return this.status >= 500 || this.status === 429 || this.code === "transfer_in_progress";
  }
}

export async function transferResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { message?: string; error?: string };
  if (!response.ok) {
    throw new TransferError(data.message || data.error || `Transfer failed (HTTP ${response.status}).`,
      response.status, data.error);
  }
  return data;
}

export async function uploadVideo(
  jobId: string, file: File, signal: AbortSignal, report: (progress: UploadProgress) => void,
): Promise<void> {
  const endpoint = `/api/create/jobs/${encodeURIComponent(jobId)}/upload`;
  const state = await retryTransfer(async () => transferResponse<{
    partSize: number; received: number[]; complete?: boolean;
  }>(await fetch(`${endpoint}?action=start`, { ...CSRF_OPTIONS, method: "POST", signal })), signal);
  if (state.complete) { report({ bytes: file.size, total: file.size }); return; }
  const partCount = Math.ceil(file.size / state.partSize);
  if (!Number.isSafeInteger(partCount) || partCount <= 0 || !Array.isArray(state.received)) {
    throw new Error("KnowRelay could not initialize the resumable upload.");
  }
  const uploaded = new Set(state.received);
  let bytes = [...uploaded].reduce((sum, part) =>
    sum + Math.min(state.partSize, file.size - (part - 1) * state.partSize), 0);
  report({ bytes, total: file.size });
  for (let part = 1; part <= partCount; part += 1) {
    if (uploaded.has(part)) continue;
    signal.throwIfAborted();
    const start = (part - 1) * state.partSize;
    const chunk = file.slice(start, start + state.partSize);
    const digest = await crypto.subtle.digest("SHA-256", await chunk.arrayBuffer());
    const checksum = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    await retryTransfer(async () => transferResponse(await fetch(`${endpoint}?part=${part}`, {
      ...CSRF_OPTIONS, method: "PUT", signal, body: chunk,
      headers: { ...HEADERS, "Content-Type": "application/octet-stream", "X-KnowRelay-Part-SHA256": checksum },
    })), signal);
    bytes += chunk.size;
    report({ bytes, total: file.size });
  }
  await retryTransfer(async () => transferResponse(await fetch(`${endpoint}?action=complete`, {
    ...CSRF_OPTIONS, method: "POST", signal,
  })), signal);
}

export async function discardUpload(jobId: string, signal: AbortSignal): Promise<void> {
  await retryTransfer(async () => transferResponse(await fetch(`/api/create/jobs/${encodeURIComponent(jobId)}`, {
    ...CSRF_OPTIONS, method: "DELETE", signal,
  })), signal);
}

export async function transferToGemini(
  jobId: string, total: number, signal: AbortSignal, report: (progress: UploadProgress) => void,
): Promise<string> {
  let offset = 0;
  for (;;) {
    const progress = await retryTransfer(async () => transferResponse<{ state: string; uploadedBytes: number }>(
      await fetch(`/api/create/jobs/${encodeURIComponent(jobId)}/gemini-upload`, {
        ...CSRF_OPTIONS, method: "POST", signal,
      }),
    ), signal);
    if (progress.state !== "UPLOADING") return progress.state;
    if (!Number.isSafeInteger(progress.uploadedBytes) || progress.uploadedBytes <= offset ||
        progress.uploadedBytes > total) throw new Error("Gemini returned an invalid upload offset.");
    offset = progress.uploadedBytes;
    report({ bytes: offset, total });
  }
}
