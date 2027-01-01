import { sha256 } from "js-sha256";
import {
  MAX_DURATION_SECONDS, PRESETS, type PreparationRequest, type PreparationResponse, type VideoInfo,
} from "./videoPreparation";

const RUNTIME = "/video-tools/ffmpeg/0.12.10/";
const MAX_OUTPUT_BYTES = 160 * 1024 ** 2;
const post = (message: PreparationResponse) => self.postMessage(message);

type Stream = {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  start_time?: string;
  color_transfer?: string;
  disposition?: { attached_pic?: number };
  tags?: { rotate?: string };
  side_data_list?: Array<{ rotation?: number }>;
};
type Probe = { streams: Stream[]; format: { duration: string } };

interface Core {
  FS: {
    filesystems: { WORKERFS: unknown };
    mkdir(path: string): void;
    mount(type: unknown, options: { blobs: Array<{ name: string; data: Blob }> }, path: string): void;
    readFile(path: string, options: { encoding: "utf8" }): string;
    readFile(path: string): Uint8Array<ArrayBuffer>;
    unlink(path: string): void;
    unmount(path: string): void;
  };
  ffprobe(...args: string[]): number;
  exec(...args: string[]): number;
  reset(): void;
  setProgress(callback: (event: { progress: number; time: number }) => void): void;
  setLogger(callback: (event: { type: string; message: string }) => void): void;
}

function videoStream(probe: Probe): Stream {
  const video = probe.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new Error("The recording does not contain a supported video stream.");
  return video;
}

function describe(probe: Probe): VideoInfo {
  const video = videoStream(probe);
  const angle = Number(video.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ??
    video.tags?.rotate ?? 0);
  const rotated = Math.abs(angle % 180) === 90;
  return {
    width: (rotated ? video.height : video.width)!,
    height: (rotated ? video.width : video.height)!,
    durationSeconds: Number(probe.format.duration),
    audioPresent: probe.streams.some((track) => track.codec_type === "audio"),
  };
}

function probeVideo(core: Core, path: string): Probe {
  const report = "/probe.json";
  core.ffprobe("-v", "error", "-show_streams", "-show_format", "-of", "json", "-o", report, path);
  core.reset();
  try {
    const result = JSON.parse(core.FS.readFile(report, { encoding: "utf8" })) as Probe;
    if (!Array.isArray(result.streams) || !result.format) throw new Error("Missing video metadata.");
    return result;
  } catch {
    throw new Error("FFmpeg could not inspect the recording.");
  } finally {
    try { core.FS.unlink(report); } catch { /* A failed probe may leave no report. */ }
  }
}

async function processVideo(file: File, preset: keyof typeof PRESETS | "inspect") {
  const start = performance.now();
  post({ type: "progress", phase: "loading" });
  const coreUrl = new URL(`${RUNTIME}ffmpeg-core.js`, self.location.origin).href;
  const wasmURL = new URL(`${RUNTIME}ffmpeg-core.wasm`, self.location.origin).href;
  const module = await import(/* @vite-ignore */ coreUrl) as {
    default: (options: { mainScriptUrlOrBlob: string }) => Promise<Core>;
  };
  const core = await module.default({ mainScriptUrlOrBlob: `${coreUrl}#${btoa(JSON.stringify({ wasmURL }))}` });
  core.setLogger(() => {}); // The source metadata and filename stay out of application logs.
  const input = "/source/recording";
  const output = "/optimized.mp4";
  core.FS.mkdir("/source");
  // WORKERFS reads Blob slices on demand. The input is never copied into MEMFS.
  core.FS.mount(core.FS.filesystems.WORKERFS, { blobs: [{ name: "recording", data: file }] }, "/source");
  try {
    const inputProbe = probeVideo(core, input);
    const source = describe(inputProbe);
    if (!Number.isFinite(source.durationSeconds) || source.durationSeconds <= 0 ||
        source.durationSeconds > MAX_DURATION_SECONDS) {
      throw new Error("Choose a recording no longer than five minutes.");
    }
    if (preset === "inspect") {
      post({ type: "inspection", info: source });
      return;
    }
    const { shortEdge, longEdge, crf } = PRESETS[preset];
    const hdr = ["smpte2084", "arib-std-b67"].includes(videoStream(inputProbe).color_transfer || "");
    const scale = `scale=w='min(iw,if(gte(iw,ih),${longEdge},${shortEdge}))':` +
      `h='min(ih,if(gte(iw,ih),${shortEdge},${longEdge}))':` +
      "force_original_aspect_ratio=decrease:force_divisible_by=2";
    const filter = hdr
      ? scale + ",zscale=t=linear:npl=100,format=gbrpf32le,tonemap=tonemap=hable:desat=1.5," +
        "zscale=p=bt709:t=bt709:m=bt709:r=tv,format=yuv420p"
      : scale;
    let fraction = 0;
    post({ type: "progress", phase: "encoding", fraction });
    core.setProgress(({ time }) => {
      const next = Math.min(0.99, Math.max(fraction, time / (source.durationSeconds * 1_000_000)));
      if (next - fraction >= 0.01) {
        fraction = next;
        post({ type: "progress", phase: "encoding", fraction });
      }
    });
    const status = core.exec(
      "-hide_banner", "-i", input, "-map", "0:V:0", "-map", "0:a?", "-map_metadata", "-1",
      "-vf", filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf),
      "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-threads", "1",
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-fs", String(MAX_OUTPUT_BYTES), output,
    );
    core.reset();
    if (status !== 0) {
      throw new Error("Local encoding stopped. Try the smaller preset or upload your original.");
    }
    const encodedProbe = probeVideo(core, output);
    const info = describe(encodedProbe);
    const audio = (value: Probe) => value.streams.filter((track) => track.codec_type === "audio");
    const tolerance = 0.2;
    const relativeAudioStart = (track: Stream, video: Stream) => Number(track.start_time || 0) -
      Number(video.start_time || 0);
    const timingPreserved = audio(inputProbe).every((track, i) => audio(encodedProbe)[i] &&
      Math.abs(relativeAudioStart(track, videoStream(inputProbe)) -
        relativeAudioStart(audio(encodedProbe)[i], videoStream(encodedProbe))) <= tolerance);
    if (!Number.isFinite(info.durationSeconds) ||
        Math.abs(info.durationSeconds - source.durationSeconds) > tolerance || !timingPreserved ||
        info.width > source.width || info.height > source.height ||
        audio(inputProbe).length !== audio(encodedProbe).length) {
      throw new Error("The optimized copy did not preserve the whole timeline or its audio. Upload the original or try the smaller preset.");
    }
    const result = core.FS.readFile(output);
    if (!result.byteLength || result.byteLength >= MAX_OUTPUT_BYTES) {
      throw new Error("The optimized copy reached the browser output limit. Upload the original or try the smaller preset.");
    }
    post({ type: "optimized", result: {
      file: new File([result], file.name.replace(/\.[^.]+$/, "") + `-${preset}.mp4`, { type: "video/mp4" }),
      info, source, elapsedMs: performance.now() - start, toneMapped: hdr,
    } });
  } finally {
    core.FS.unmount("/source");
  }
}

self.addEventListener("message", async ({ data }: MessageEvent<PreparationRequest>) => {
  try {
    if (data.task === "hash") {
      const hash = sha256.create();
      let total = 0;
      const stream = data.file.stream().getReader();
      for (;;) {
        const { value, done } = await stream.read();
        if (done) break;
        hash.update(value);
        total += value.byteLength;
        post({ type: "progress", phase: "hashing", fraction: total / data.file.size });
      }
      post({ type: "hash", sha256: hash.hex() });
    } else {
      await processVideo(data.file, data.task);
    }
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : "Local video preparation failed." });
  }
});
