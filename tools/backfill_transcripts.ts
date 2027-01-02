/**
 * One-time full-transcript backfill for existing demonstration packages.
 *
 * Uses the canonical Worker transcription/translation prompts and Gemini
 * model, with a fail-closed local spending ledger and explicit spending
 * ceiling. Existing procedural knowledge and evidence are never modified;
 * only the optional `transcript` artifact and language availability are added.
 *
 * Usage:
 *   node tools/backfill_transcripts.ts --dry-run --authorize-spend-usd 1.00 --max-requests 8 \
 *     --media-dir /path/to/r2-media
 *   node tools/backfill_transcripts.ts --authorize-spend-usd 1.00 --max-requests 8 \
 *     --media-dir /path/to/r2-media
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildTranscriptArtifact,
  mergeTranscriptTranslations,
  requestTranscriptTranslations,
  requestTranscription,
  TRANSCRIPTION_PROMPT_VERSION,
  TRANSCRIPT_TRANSLATION_PROMPT_VERSION,
  type TranscriptArtifactRecord,
  type TranscriptSegmentRecord,
} from "../worker/src/transcript.ts";
import {
  computeActualExtractionCostUsd,
  estimateTranscriptTranslationCallUsd,
  estimateTranscriptionCallUsd,
  type ExtractionModelId,
} from "../worker/src/extraction.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER_PATH = path.join(ROOT, "reports", "local", "transcript-backfill-ledger.json");
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";
const CHUNK_BYTES = 8 * 1024 * 1024;
const CORE_VIEW_DIR = path.join(ROOT, "reports", "local", "phase4", "published-packages");

interface Args {
  dryRun: boolean;
  authorizeSpendUsd: number;
  maxRequests: number;
  model: ExtractionModelId;
  mediaDir: string;
  packages: string[];
}

interface Ledger {
  cumulative_spend_usd: number;
  request_count: number;
  entries: Array<Record<string, unknown>>;
}

interface GeminiFile {
  name: string;
  uri: string;
  state?: string;
  mimeType?: string;
}

interface MediaPlan {
  media_id: string;
  file: string;
  duration_seconds: number;
  mime_type: string;
  audio_present: boolean;
}

interface PackagePlan {
  package_id: string;
  source_language: string;
  target_languages: string[];
  total_duration_seconds: number;
  media: MediaPlan[];
  has_speech_media: boolean;
  estimated_transcription_usd: number;
  estimated_translation_usd: number;
  estimated_total_usd: number;
  estimated_requests: number;
  view_files: string[];
  package_files: string[];
}

const LABELS: Record<string, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  pt: "Português",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  ja: "日本語",
  it: "Italiano",
  und: "Undetermined / Non-verbal",
};

function parseArgs(argv: string[]): Args {
  let dryRun = false;
  let authorizeSpendUsd = 0;
  let maxRequests = 0;
  let model = "gemini-3.8-flash";
  let mediaDir = "";
  const packages: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--authorize-spend-usd") authorizeSpendUsd = Number(argv[++i] || 0);
    else if (arg === "--max-requests") maxRequests = Number(argv[++i] || 0);
    else if (arg === "--model") model = String(argv[++i] || model);
    else if (arg === "--media-dir") mediaDir = String(argv[++i] || "");
    else if (arg === "--package") packages.push(String(argv[++i] || ""));
  }
  return { dryRun, authorizeSpendUsd, maxRequests, model: model as ExtractionModelId, mediaDir, packages };
}

function loadLocalEnv(): void {
  for (const file of [path.join(ROOT, ".env"), path.join(process.env.HOME || "", ".config", "secrets", "knowrelay.env")]) {
    if (!fs.existsSync(file)) continue;
    for (const raw of fs.readFileSync(file, "utf-8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const key = line.slice(0, idx).replace(/^export\s+/, "").trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (key && val && !process.env[key]?.trim()) process.env[key] = val;
    }
  }
}

function walk(dir: string, predicate: (file: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf-8");
}

function readLedger(): Ledger {
  if (!fs.existsSync(LEDGER_PATH)) return { cumulative_spend_usd: 0, request_count: 0, entries: [] };
  return readJson<Ledger>(LEDGER_PATH);
}

function writeLedger(ledger: Ledger): void {
  writeJson(LEDGER_PATH, ledger);
}

function resolveMediaFile(mediaDir: string, mediaId: string, format: string): { file: string; mime: string } {
  const candidates: Array<[string, string]> = [];
  if (format === "video/mp4") candidates.push([`${mediaId}.mp4`, "video/mp4"]);
  if (format === "video/quicktime") candidates.push([`${mediaId}.mov`, "video/quicktime"]);
  candidates.push([`${mediaId}.webm`, "video/webm"]);
  candidates.push([`${mediaId}.mp4`, "video/mp4"]);
  candidates.push([`${mediaId}.ogv`, "video/ogg"]);
  for (const [name, mime] of candidates) {
    const file = path.join(mediaDir, name);
    if (fs.existsSync(file)) return { file, mime };
  }
  return { file: path.join(mediaDir, `${mediaId}.webm`), mime: format || "video/webm" };
}

function packageSourceLanguage(view: Record<string, unknown>): string {
  const languages = (view.languages || []) as Array<{ code?: string; is_source?: boolean }>;
  const title = (view.title || {}) as { source_language?: string };
  return languages.find((l) => l.is_source)?.code || title.source_language || "und";
}

function packageLanguages(view: Record<string, unknown>): string[] {
  return ((view.languages || []) as Array<{ code?: string }>)
    .map((l) => String(l.code || ""))
    .filter(Boolean);
}

function discoverPlans(args: Args): PackagePlan[] {
  const targetViews = args.packages.length > 0
    ? args.packages.map((id) => path.join(CORE_VIEW_DIR, `${id}.view.json`))
    : fs.readdirSync(CORE_VIEW_DIR).filter((name) => name.endsWith(".view.json")).sort()
      .map((name) => path.join(CORE_VIEW_DIR, name));
  const allViewFiles = walk(path.join(ROOT, "reports", "local"), (f) => f.endsWith(".view.json"));
  const allPackageFiles = walk(path.join(ROOT, "reports", "local"), (f) => f.endsWith(".package.json"));
  const packageFilesById = new Map<string, string[]>();
  for (const file of allPackageFiles) {
    try {
      const data = readJson<Record<string, unknown>>(file);
      const id = String(data.package_id || "");
      if (!id) continue;
      const list = packageFilesById.get(id) || [];
      list.push(file);
      packageFilesById.set(id, list);
    } catch {
      // Ignore malformed local reports.
    }
  }
  const plans: PackagePlan[] = [];
  for (const file of targetViews) {
    if (!fs.existsSync(file)) throw new Error(`Missing target view: ${file}`);
    const view = readJson<Record<string, unknown>>(file);
    const packageId = String(view.package_id || "");
    if (!packageId) continue;
    if (view.transcript) {
      console.log(JSON.stringify({ skipped: packageId, reason: "transcript already present" }));
      continue;
    }
    const matchingPackageFiles = packageFilesById.get(packageId) || [];
    const pkg = matchingPackageFiles.length > 0
      ? readJson<Record<string, unknown>>(matchingPackageFiles[0])
      : {};
    if (pkg.transcript) {
      console.log(JSON.stringify({ skipped: packageId, reason: "package transcript already present" }));
      continue;
    }
    const sourceLang = String(pkg.source_language || packageSourceLanguage(view));
    const langs = [...new Set([
      ...packageLanguages(view),
      ...((pkg.available_languages || []) as string[]),
    ])];
    const targetLanguages = langs.filter((code) => code && code !== "und" && code !== sourceLang);
    const sourceMedia = (view.source_media || []) as Array<Record<string, unknown>>;
    const media: MediaPlan[] = [];
    let totalDuration = 0;
    let estimatedTranscription = 0;
    let estimatedRequests = 0;
    let hasSpeechMedia = false;
    for (const item of sourceMedia) {
      const mediaId = String(item.media_id || "");
      const format = String(item.media_format || "video/webm");
      const resolved = resolveMediaFile(args.mediaDir, mediaId, format);
      const duration = Number(item.duration_seconds || 0);
      const audioPresent = item.audio_present !== false;
      media.push({
        media_id: mediaId,
        file: resolved.file,
        duration_seconds: duration,
        mime_type: resolved.mime,
        audio_present: audioPresent,
      });
      totalDuration += duration;
      if (audioPresent) {
        estimatedTranscription += estimateTranscriptionCallUsd(args.model, duration, true);
        estimatedRequests += 1;
        hasSpeechMedia = true;
      }
    }
    const estimatedTranslation = hasSpeechMedia && sourceLang !== "und"
      ? targetLanguages.length * estimateTranscriptTranslationCallUsd(args.model, totalDuration)
      : 0;
    if (hasSpeechMedia && sourceLang !== "und") {
      estimatedRequests += targetLanguages.length;
    }
    const viewFiles = allViewFiles.filter((candidate) => {
      try {
        return String(readJson<Record<string, unknown>>(candidate).package_id || "") === packageId;
      } catch {
        return false;
      }
    });
    plans.push({
      package_id: packageId,
      source_language: sourceLang,
      target_languages: targetLanguages,
      total_duration_seconds: totalDuration,
      media,
      has_speech_media: hasSpeechMedia,
      estimated_transcription_usd: Math.round(estimatedTranscription * 1_000_000) / 1_000_000,
      estimated_translation_usd: Math.round(estimatedTranslation * 1_000_000) / 1_000_000,
      estimated_total_usd: Math.round((estimatedTranscription + estimatedTranslation) * 1_000_000) / 1_000_000,
      estimated_requests: estimatedRequests,
      view_files: viewFiles,
      package_files: matchingPackageFiles,
    });
  }
  return plans;
}

function enforceBudget(
  ledger: Ledger,
  args: Args,
  estimatedUsd: number,
  label: string,
): void {
  if (!(args.authorizeSpendUsd > 0)) {
    throw new Error("Paid inference is fail-closed: require --authorize-spend-usd > 0.");
  }
  if (!(args.maxRequests > 0)) {
    throw new Error("Paid inference is fail-closed: require --max-requests > 0.");
  }
  if (ledger.request_count + 1 > args.maxRequests) {
    throw new Error(`Request ${ledger.request_count + 1} exceeds --max-requests ${args.maxRequests}.`);
  }
  const projected = Math.round((ledger.cumulative_spend_usd + estimatedUsd) * 1_000_000) / 1_000_000;
  if (projected > args.authorizeSpendUsd) {
    throw new Error(`${label}: projected spend $${projected.toFixed(6)} exceeds authorized ceiling $${args.authorizeSpendUsd.toFixed(6)}.`);
  }
}

function recordLedger(
  ledger: Ledger,
  entry: Record<string, unknown>,
  costUsd: number,
): void {
  ledger.entries.push({ timestamp_utc: new Date().toISOString(), ...entry, cost_usd: costUsd });
  ledger.request_count += 1;
  ledger.cumulative_spend_usd = Math.round((ledger.cumulative_spend_usd + costUsd) * 1_000_000) / 1_000_000;
  writeLedger(ledger);
}

async function uploadGeminiFile(
  filePath: string,
  mimeType: string,
  apiKey: string,
  displayName: string,
): Promise<GeminiFile> {
  const size = fs.statSync(filePath).size;
  const startRes = await fetch(`${GEMINI_UPLOAD_BASE}/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(size),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
  });
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!startRes.ok || !uploadUrl) {
    throw new Error(`Gemini upload start failed: HTTP ${startRes.status} ${await startRes.text()}`);
  }
  const fd = fs.openSync(filePath, "r");
  let offset = 0;
  let file: GeminiFile | null = null;
  try {
    while (offset < size) {
      const length = Math.min(CHUNK_BYTES, size - offset);
      const buf = Buffer.allocUnsafe(length);
      const read = fs.readSync(fd, buf, 0, length, offset);
      if (read !== length) throw new Error(`Short read at offset ${offset}`);
      const final = offset + length === size;
      let res: Response | null = null;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        res = await fetch(uploadUrl, {
          method: "POST",
          headers: {
            "Content-Length": String(length),
            "X-Goog-Upload-Offset": String(offset),
            "X-Goog-Upload-Command": final ? "upload, finalize" : "upload",
          },
          body: new Uint8Array(buf.buffer, buf.byteOffset, length),
        });
        if (res.ok) break;
        if (attempt === 3) throw new Error(`Gemini upload chunk failed: HTTP ${res.status} ${await res.text()}`);
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      }
      if (!res?.ok) throw new Error("Gemini upload chunk failed.");
      offset += length;
      if (final) {
        const data = (await res.json()) as { file?: GeminiFile };
        if (!data.file?.name || !data.file.uri) throw new Error("Gemini upload finalize returned no file.");
        file = data.file;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!file) throw new Error("Gemini upload did not return a file.");
  let state = file.state || "PROCESSING";
  const deadline = Date.now() + 10 * 60 * 1000;
  while (state === "PROCESSING") {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for Gemini file ${file.name}`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const statusRes = await fetch(`${GEMINI_API_BASE}/${file.name}`, {
      headers: { "x-goog-api-key": apiKey },
    });
    if (!statusRes.ok) throw new Error(`Gemini file status failed: HTTP ${statusRes.status}`);
    const status = (await statusRes.json()) as GeminiFile;
    file = { ...file, ...status };
    state = status.state || "PROCESSING";
  }
  if (state !== "ACTIVE") throw new Error(`Gemini file ${file.name} ended in state ${state}`);
  return file;
}

async function deleteGeminiFile(fileName: string, apiKey: string): Promise<void> {
  await fetch(`${GEMINI_API_BASE}/${fileName}`, {
    method: "DELETE",
    headers: { "x-goog-api-key": apiKey },
  }).catch(() => {});
}

function applyTranscriptToPackageAndView(
  packageData: Record<string, unknown>,
  viewData: Record<string, unknown>,
  transcript: TranscriptArtifactRecord,
): void {
  const languages = new Set<string>();
  for (const code of (packageData.available_languages || []) as string[]) if (code) languages.add(code);
  if (packageData.source_language) languages.add(String(packageData.source_language));
  languages.add(transcript.source_language);
  for (const code of transcript.available_languages) languages.add(code);
  for (const code of packageLanguages(viewData)) languages.add(code);
  const ordered = [...languages];
  packageData.available_languages = ordered;
  packageData.transcript = transcript;
  viewData.transcript = transcript;
  const sourceLang = String(packageData.source_language || transcript.source_language || "und");
  const existingLabels: Record<string, string> = {};
  for (const l of ((viewData.languages || []) as Array<{ code?: string; display_label?: string }>)) {
    if (l.code && l.display_label) existingLabels[l.code] = l.display_label;
  }
  viewData.languages = ordered.map((code) => ({
    code,
    is_source: code === sourceLang,
    display_label: existingLabels[code] || LABELS[code] || code,
  }));
}

async function main(): Promise<void> {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  if (!args.mediaDir) throw new Error("--media-dir is required.");
  const plans = discoverPlans(args);
  const ledger = readLedger();
  const totalEstimate = plans.reduce((sum, plan) => sum + plan.estimated_total_usd, 0);
  const totalRequests = plans.reduce((sum, plan) => sum + plan.estimated_requests, 0);
  const dry = {
    mode: args.dryRun ? "dry_run" : "live",
    model: args.model,
    packages: plans.map((p) => ({
      package_id: p.package_id,
      source_language: p.source_language,
      target_languages: p.target_languages,
      media: p.media.map((m) => ({
        media_id: m.media_id,
        duration_seconds: m.duration_seconds,
        file: m.file,
        file_exists: fs.existsSync(m.file),
        audio_present: m.audio_present,
      })),
      estimated_transcription_usd: p.estimated_transcription_usd,
      estimated_translation_usd: p.estimated_translation_usd,
      estimated_total_usd: p.estimated_total_usd,
      estimated_requests: p.estimated_requests,
      view_files: p.view_files.map((f) => path.relative(ROOT, f)),
      package_files: p.package_files.map((f) => path.relative(ROOT, f)),
    })),
    request_count: totalRequests,
    total_estimated_cost_usd: Math.round(totalEstimate * 1_000_000) / 1_000_000,
    cumulative_spend_usd: ledger.cumulative_spend_usd,
    authorized_ceiling_usd: args.authorizeSpendUsd,
    max_requests: args.maxRequests,
    credential_gemini_available: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };
  console.log(JSON.stringify(dry, null, 2));
  if (args.dryRun) return;

  if (!(args.authorizeSpendUsd > 0) || !(args.maxRequests > 0)) {
    throw new Error("Paid inference is fail-closed: require explicit positive spend ceiling and max requests.");
  }
  if (totalRequests > args.maxRequests) {
    throw new Error(`Planned request count ${totalRequests} exceeds --max-requests ${args.maxRequests}.`);
  }
  if (Math.round((ledger.cumulative_spend_usd + totalEstimate) * 1_000_000) / 1_000_000 > args.authorizeSpendUsd) {
    throw new Error("Projected cumulative spend exceeds authorized ceiling.");
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY unavailable.");
  for (const plan of plans) {
    for (const media of plan.media) {
      if (!fs.existsSync(media.file)) throw new Error(`Missing media file for ${media.media_id}: ${media.file}`);
    }
  }

  for (const plan of plans) {
    console.log(JSON.stringify({ starting: plan.package_id }));
    const segments: TranscriptSegmentRecord[] = [];
    let speechPresent = false;
    let detectedLanguage = plan.source_language;
    let coverageNotes: string[] = [];
    let totalInput = 0;
    let totalOutput = 0;
    let totalThinking = 0;
    let totalCost = 0;
    let totalLatency = 0;
    let createdAt = new Date().toISOString();
    let mediaIndex = 0;
    for (const media of plan.media) {
      if (!media.audio_present) continue;
      mediaIndex += 1;
      const estimate = estimateTranscriptionCallUsd(args.model, media.duration_seconds, true);
      enforceBudget(ledger, args, estimate, `transcription:${plan.package_id}/${media.media_id}`);
      const started = Date.now();
      const uploaded = await uploadGeminiFile(media.file, media.mime_type, apiKey, `${plan.package_id}-${media.media_id}`);
      try {
        const result = await requestTranscription({
          fileUri: uploaded.uri,
          mimeType: media.mime_type,
          durationSeconds: media.duration_seconds,
          mediaId: media.media_id,
          sourceLanguageHint: plan.source_language,
          domainContext: null,
          modelId: args.model,
          apiKey,
          fetchImpl: fetch,
          apiBase: GEMINI_API_BASE,
          timeoutMs: 600_000,
        });
        const cost = result.usageKnown
          ? computeActualExtractionCostUsd(
              args.model,
              result.usage.inputTokens,
              result.usage.outputTokens,
              result.usage.thinkingTokens,
            )
          : estimate;
        recordLedger(ledger, {
          package_id: plan.package_id,
          media_id: media.media_id,
          operation: "transcription",
          model_id: args.model,
          input_tokens: result.usage.inputTokens,
          output_tokens: result.usage.outputTokens,
          thinking_tokens: result.usage.thinkingTokens,
          estimated_cost_usd: estimate,
          ok: result.ok,
          complete: Boolean(result.compiled),
          latency_ms: result.latencyMs || Date.now() - started,
          ...(result.error ? { error: result.error } : {}),
        }, cost);
        if (!result.ok || !result.compiled) {
          throw new Error(`Transcription failed for ${plan.package_id}/${media.media_id}: ${result.error || "unknown"}`);
        }
        const compiled = result.compiled;
        if (compiled.source_language && compiled.source_language !== "und") {
          if (!speechPresent || detectedLanguage === "und") detectedLanguage = compiled.source_language;
        }
        speechPresent = speechPresent || compiled.speech_present;
        if (compiled.coverage_notes) {
          coverageNotes.push(plan.media.length > 1 ? `${media.media_id}: ${compiled.coverage_notes}` : compiled.coverage_notes);
        }
        for (const segment of compiled.segments) segments.push(segment);
        totalInput += result.usage.inputTokens;
        totalOutput += result.usage.outputTokens;
        totalThinking += result.usage.thinkingTokens;
        totalCost = Math.round((totalCost + cost) * 1_000_000) / 1_000_000;
        totalLatency += result.latencyMs || Date.now() - started;
        createdAt = result.createdAt;
      } finally {
        await deleteGeminiFile(uploaded.name, apiKey);
      }
    }
    segments.sort((a, b) => {
      const mediaOrder = plan.media.findIndex((m) => m.media_id === a.media_id) - plan.media.findIndex((m) => m.media_id === b.media_id);
      return mediaOrder || a.start_ms - b.start_ms || a.end_ms - b.end_ms;
    });
    segments.forEach((segment, index) => {
      segment.segment_id = `tseg_${String(index + 1).padStart(3, "0")}`;
    });
    const sourceLanguage = speechPresent && detectedLanguage
      ? detectedLanguage
      : (plan.source_language || "und");
    const artifact = buildTranscriptArtifact({
      mediaId: String((plan.media[0] || {}).media_id || ""),
      sourceLanguage,
      compiled: {
        source_language: sourceLanguage,
        speech_present: speechPresent,
        coverage_notes: coverageNotes.length > 0 ? coverageNotes.join(" ") : null,
        segments,
        warnings: [],
      },
      transcription: {
        model_id: args.model,
        prompt_version: TRANSCRIPTION_PROMPT_VERSION,
        created_at: createdAt,
        input_tokens: totalInput,
        output_tokens: totalOutput,
        thinking_tokens: totalThinking,
        estimated_cost_usd: totalCost,
        latency_ms: totalLatency,
      },
    });
    const targets = plan.target_languages.filter((lang) => lang !== sourceLanguage && speechPresent);
    for (const lang of targets) {
      if (!segments.some((segment) => segment.source_text?.trim())) continue;
      const estimate = estimateTranscriptTranslationCallUsd(args.model, plan.total_duration_seconds);
      enforceBudget(ledger, args, estimate, `transcript_translation:${plan.package_id}/${lang}`);
      const result = await requestTranscriptTranslations({
        segments: artifact.segments,
        targetLanguage: lang,
        modelId: args.model,
        apiKey,
        fetchImpl: fetch,
        apiBase: GEMINI_API_BASE,
      });
      const cost = result.usageKnown
        ? computeActualExtractionCostUsd(
            args.model,
            result.usage.inputTokens,
            result.usage.outputTokens,
            result.usage.thinkingTokens,
          )
        : estimate;
      recordLedger(ledger, {
        package_id: plan.package_id,
        operation: "transcript_translation",
        target_language: lang,
        model_id: args.model,
        input_tokens: result.usage.inputTokens,
        output_tokens: result.usage.outputTokens,
        thinking_tokens: result.usage.thinkingTokens,
        estimated_cost_usd: estimate,
        ok: result.ok,
        complete: result.complete,
        latency_ms: result.latencyMs,
        ...(result.error ? { error: result.error } : {}),
      }, cost);
      if (!result.ok || !result.complete) {
        throw new Error(`Transcript translation failed for ${plan.package_id}/${lang}: ${result.error || "incomplete"}`);
      }
      mergeTranscriptTranslations(artifact, result.entries, lang);
      artifact.translation_runs.push({
        language: lang,
        inference: {
          model_id: args.model,
          prompt_version: TRANSCRIPT_TRANSLATION_PROMPT_VERSION,
          created_at: result.createdAt,
          input_tokens: result.usage.inputTokens,
          output_tokens: result.usage.outputTokens,
          thinking_tokens: result.usage.thinkingTokens,
          estimated_cost_usd: cost,
          latency_ms: result.latencyMs,
        },
      });
    }
    const viewFiles = plan.view_files;
    for (const viewFile of viewFiles) {
      const viewData = readJson<Record<string, unknown>>(viewFile);
      const packageFileForValidation = plan.package_files[0]
        ? readJson<Record<string, unknown>>(plan.package_files[0])
        : {};
      applyTranscriptToPackageAndView(packageFileForValidation, viewData, artifact);
      writeJson(viewFile, viewData);
    }
    for (const packageFile of plan.package_files) {
      const packageData = readJson<Record<string, unknown>>(packageFile);
      const viewForValidation = viewFiles.length > 0 ? readJson<Record<string, unknown>>(viewFiles[0]) : {};
      applyTranscriptToPackageAndView(packageData, viewForValidation, artifact);
      writeJson(packageFile, packageData);
    }
    for (const dir of new Set([
      ...viewFiles.map((file) => path.dirname(file)),
      CORE_VIEW_DIR,
    ])) {
      writeJson(path.join(dir, `${plan.package_id}.transcript.json`), artifact);
    }
    console.log(JSON.stringify({
      completed: plan.package_id,
      segments: artifact.segments.length,
      source_language: artifact.source_language,
      available_languages: artifact.available_languages,
      speech_present: artifact.speech_present,
      transcription_cost_usd: artifact.transcription.estimated_cost_usd,
      translation_languages: artifact.translation_runs.map((r) => r.language),
    }));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
