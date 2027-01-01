export const MAX_VIDEO_BYTES = 1024 ** 3;
export const MAX_DURATION_SECONDS = 300;
export type VideoMime = "video/mp4" | "video/webm" | "video/quicktime";
export type VideoPreset = "optimize" | "smaller";
export type VideoMode = VideoPreset | "original";

export const PRESETS = {
  optimize: { shortEdge: 1080, longEdge: 1920, crf: 22, typicalBitsPerPixel: 0.065 },
  smaller: { shortEdge: 720, longEdge: 1280, crf: 25, typicalBitsPerPixel: 0.055 },
} as const;

export interface VideoInfo {
  width: number;
  height: number;
  durationSeconds: number;
  audioPresent?: boolean;
}

export interface OptimizedVideo {
  file: File;
  info: VideoInfo;
  source: VideoInfo;
  elapsedMs: number;
  toneMapped: boolean;
}

export type PreparationRequest = { file: File; task: "hash" | "inspect" | VideoPreset };
export type PreparationResponse =
  | { type: "progress"; phase: "loading" | "encoding" | "hashing"; fraction?: number }
  | { type: "hash"; sha256: string }
  | { type: "inspection"; info: VideoInfo }
  | { type: "optimized"; result: OptimizedVideo }
  | { type: "error"; message: string };

export function videoMime(file: File): VideoMime | null {
  if (file.type === "video/quicktime" || /\.mov$/i.test(file.name)) return "video/quicktime";
  if (file.type === "video/mp4" || /\.mp4$/i.test(file.name)) return "video/mp4";
  if (file.type === "video/webm" || /\.webm$/i.test(file.name)) return "video/webm";
  return null;
}

export function estimateOutputRange(info: VideoInfo, preset: VideoPreset): [number, number] {
  const { shortEdge, longEdge, typicalBitsPerPixel } = PRESETS[preset];
  const scale = Math.min(1, longEdge / Math.max(info.width, info.height),
    shortEdge / Math.min(info.width, info.height));
  // CRF targets quality. This is a planning range using 30 fps, not a byte cap.
  const typicalVideo = info.width * info.height * scale ** 2 * 30 * typicalBitsPerPixel;
  const audio = info.audioPresent === false ? 0 : 128_000;
  return [
    (typicalVideo * 0.55 + audio) * info.durationSeconds / 8,
    (typicalVideo * 1.8 + audio) * info.durationSeconds / 8,
  ];
}

export function formatVideoBytes(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` :
    `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

export function inspectVideo(file: File, signal: AbortSignal): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    const cleanup = () => {
      clearTimeout(timer);
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    const unreadable = () => {
      cleanup();
      reject(new Error("This browser could not read the video metadata. Local optimization can try to open it."));
    };
    const timer = window.setTimeout(unreadable, 10_000);
    signal.addEventListener("abort", abort, { once: true });
    video.onloadedmetadata = () => {
      const tracks = (video as HTMLVideoElement & { audioTracks?: { length: number }; mozHasAudio?: boolean });
      const info = {
        durationSeconds: video.duration, width: video.videoWidth, height: video.videoHeight,
        audioPresent: tracks.audioTracks ? tracks.audioTracks.length > 0 : tracks.mozHasAudio,
      };
      cleanup();
      if (!Number.isFinite(info.durationSeconds) || info.durationSeconds <= 0 || !info.width || !info.height) {
        reject(new Error("Could not read usable video dimensions and duration."));
        return;
      }
      resolve(info);
    };
    video.onerror = unreadable;
    video.src = url;
  });
}

export function prepareVideo(
  request: PreparationRequest,
  signal: AbortSignal,
  progress: (value: Extract<PreparationResponse, { type: "progress" }>) => void,
): Promise<string | OptimizedVideo | VideoInfo> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./videoPreparation.worker.ts", import.meta.url), { type: "module" });
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<PreparationResponse>) => {
      if (data.type === "progress") { progress(data); return; }
      cleanup();
      if (data.type === "error") reject(new Error(data.message));
      else if (data.type === "hash") resolve(data.sha256);
      else if (data.type === "inspection") resolve(data.info);
      else resolve(data.result);
    };
    worker.onerror = () => {
      cleanup();
      reject(new Error("The browser stopped the video worker. You can use the original or try a smaller preset."));
    };
    try {
      worker.postMessage(request);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
