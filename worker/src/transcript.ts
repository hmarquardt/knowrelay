/**
 * Dedicated full-transcript ingestion pass.
 *
 * Produces a complete, timestamped transcript artifact separate from procedural
 * knowledge extraction. Unintelligible speech is preserved as an explicit
 * segment status rather than guessed word-for-word.
 */

import {
  parseElapsedTimestampMs,
  transcriptOutputTokens,
  transcriptTranslationOutputTokens,
  TRANSCRIPTION_FPS,
} from "./extraction.ts";

export const TRANSCRIPTION_PROMPT_VERSION = "transcript-v1";
export const TRANSCRIPT_TRANSLATION_PROMPT_VERSION = "transcript-translation-v1";

export type TranscriptIntelligibility = "clear" | "partial" | "unintelligible";

export interface TranscriptTranslationEntry {
  language: string;
  text: string | null;
  provenance: {
    generator_type: "model" | "human";
    model_id: string | null;
    prompt_version: string | null;
    created_at: string;
    review_status: "unreviewed" | "preliminary_self_review" | "bilingual_reviewed" | "domain_expert_verified";
    reviewer_note: string | null;
  };
}

export interface TranscriptSegmentRecord {
  segment_id: string;
  media_id: string;
  start_ms: number;
  end_ms: number;
  speaker_label: string | null;
  intelligibility: TranscriptIntelligibility;
  source_text: string | null;
  note: string | null;
  translations: Record<string, TranscriptTranslationEntry>;
}

export interface TranscriptInferenceRunRecord {
  model_id: string;
  prompt_version: string;
  created_at: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
}

export interface TranscriptArtifactRecord {
  artifact_version: "1.0.0";
  media_id: string;
  source_language: string;
  available_languages: string[];
  speech_present: boolean;
  coverage_notes: string | null;
  segments: TranscriptSegmentRecord[];
  transcription: TranscriptInferenceRunRecord;
  translation_runs: Array<{ language: string; inference: TranscriptInferenceRunRecord }>;
}

export interface TranscriptUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

export interface CompiledTranscriptPayload {
  source_language: string;
  speech_present: boolean;
  coverage_notes: string | null;
  segments: TranscriptSegmentRecord[];
  warnings: string[];
}

export const TRANSCRIPTION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    source_language: {
      type: "STRING",
      description: "Detected primary spoken language BCP-47 tag, or 'und' if no audible speech.",
    },
    speech_present: { type: "BOOLEAN" },
    coverage_notes: { type: "STRING" },
    segments: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          segment_id: { type: "STRING" },
          start_time: { type: "STRING" },
          end_time: { type: "STRING" },
          speaker_label: { type: "STRING" },
          intelligibility: { type: "STRING", enum: ["clear", "partial", "unintelligible"] },
          source_text: { type: "STRING" },
          uncertainty_note: { type: "STRING" },
        },
        required: ["start_time", "end_time", "intelligibility", "source_text"],
      },
    },
  },
  required: ["source_language", "speech_present", "segments"],
} as const;

export function buildTranscriptionPrompt(params: {
  sourceLanguageHint?: string;
  durationSeconds: number;
  domainContext?: string | null;
  audioPresent?: boolean;
}): string {
  const sourceHint = params.sourceLanguageHint && params.sourceLanguageHint !== "auto"
    ? `Source language hint: \`${params.sourceLanguageHint}\`.`
    : "Detect the primary spoken language automatically and report its BCP-47 tag (or `und` when there is no audible speech).";
  const duration = Math.max(0, params.durationSeconds);
  const domain = params.domainContext && params.domainContext.trim()
    ? `\nOptional domain context (spelling/vocabulary hint only — never add words that were not spoken):\n${params.domainContext.trim()}\n`
    : "";
  return `You are KnowRelay's dedicated full-transcript transcription pass.

Transcribe ALL audible speech in the attached recording from beginning to end into a strict JSON object
conforming to the provided schema.
${domain}
Completeness Rules (CRITICAL):
- Preserve every audible utterance, not only speech tied to procedural actions. Include greetings, introductions,
  sign-offs, asides, repetitions, false starts, self-corrections, questions, background comments, and multi-speaker turns.
- Do NOT summarize, paraphrase, omit repeated wording, or convert speech into procedural instructions.
- Preserve the speaker's original language verbatim. Do NOT translate in this pass.
- Segment speech by speaker turn or natural utterance with strict elapsed timestamps \`MM:SS\` or \`MM:SS.f\`
  (seconds 00-59) inside the recording duration (approximately ${duration.toFixed(1)} seconds).
- Use consistent \`speaker_label\` values (for example \`demonstrator\`, \`participant_1\`) when multiple speakers are audible.
- ${sourceHint}

Honesty Rules for Unclear Audio (CRITICAL):
- If audible speech cannot be confidently understood, still include its time interval with
  \`intelligibility\` = \`unintelligible\`, \`source_text\` = \`""\`, and an \`uncertainty_note\` explaining why.
  NEVER invent, guess, or reconstruct words that were not clearly heard.
- For partially understandable speech, use \`intelligibility\` = \`partial\`, transcribe only clear words, and mark
  unclear portions with \`[unintelligible]\`.
- Do not include intervals with only silence, music, or non-speech noise. If there is no audible speech anywhere,
  return \`speech_present\` = false, \`source_language\` = \`und\`, and \`segments\` = [].
`;
}

function normalizeLanguageTag(raw: unknown): string {
  if (typeof raw !== "string") return "und";
  const clean = raw.trim();
  if (!clean || clean.toLowerCase() === "auto") return "und";
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(clean)) return "und";
  return clean.length <= 2 ? clean.toLowerCase() : `${clean.split("-")[0].toLowerCase()}-${clean.split("-").slice(1).join("-")}`;
}

function normalizeSegmentId(raw: unknown, index: number, used: Set<string>): string {
  const cleaned = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const base = /^[a-z0-9][a-z0-9_-]{1,63}$/.test(cleaned)
    ? cleaned
    : `tseg_${String(index + 1).padStart(3, "0")}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix}`;
    candidate = `${base.slice(0, 64 - tail.length)}${tail}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function compileTranscriptPayload(
  raw: Record<string, unknown>,
  options: { mediaId: string; durationSeconds: number },
): CompiledTranscriptPayload {
  const durationMs = Math.max(0, Math.round(options.durationSeconds * 1000));
  const warnings: string[] = [];
  const used = new Set<string>();
  const compiled: TranscriptSegmentRecord[] = [];
  const rawSegments = Array.isArray(raw.segments)
    ? (raw.segments as Array<Record<string, unknown>>)
    : [];
  rawSegments.forEach((segment, index) => {
    if (!segment || typeof segment !== "object") return;
    let startMs: number;
    let endMs: number;
    try {
      startMs = parseElapsedTimestampMs(String(segment.start_time ?? ""));
      endMs = parseElapsedTimestampMs(String(segment.end_time ?? ""));
    } catch (error) {
      warnings.push(
        `Skipped transcript segment with invalid timestamp (${error instanceof Error ? error.message : "invalid"}).`,
      );
      return;
    }
    if (endMs < startMs) {
      warnings.push(`Skipped transcript segment with reversed timestamps (${startMs}-${endMs} ms).`);
      return;
    }
    if (durationMs > 0 && startMs > durationMs + 1000) {
      warnings.push(`Skipped transcript segment starting after media duration (${startMs} ms).`);
      return;
    }
    if (durationMs > 0 && endMs > durationMs) {
      warnings.push(`Trimmed transcript segment end to media duration (${endMs} -> ${durationMs} ms).`);
      endMs = durationMs;
    }
    if (endMs < startMs) endMs = startMs;
    const rawIntelligibility = String(segment.intelligibility || "clear").toLowerCase();
    let intelligibility: TranscriptIntelligibility =
      rawIntelligibility === "partial" || rawIntelligibility === "unintelligible"
        ? rawIntelligibility
        : "clear";
    let sourceText = typeof segment.source_text === "string" ? segment.source_text.trim() : "";
    let note = typeof segment.uncertainty_note === "string" && segment.uncertainty_note.trim()
      ? segment.uncertainty_note.trim()
      : null;
    if (intelligibility === "unintelligible") {
      if (sourceText) {
        warnings.push("Discarded text returned for an unintelligible transcript segment.");
      }
      sourceText = "";
      note = note || "Audible speech marked unintelligible; no words were inferred.";
    } else if (!sourceText) {
      intelligibility = "unintelligible";
      note = note || "No intelligible words were returned for this audible interval.";
    }
    compiled.push({
      segment_id: normalizeSegmentId(segment.segment_id, index, used),
      media_id: options.mediaId,
      start_ms: startMs,
      end_ms: endMs,
      speaker_label:
        typeof segment.speaker_label === "string" && segment.speaker_label.trim()
          ? segment.speaker_label.trim()
          : null,
      intelligibility,
      source_text: intelligibility === "unintelligible" ? null : sourceText,
      note,
      translations: {},
    });
  });
  compiled.sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms || a.segment_id.localeCompare(b.segment_id));
  const sourceLanguage = normalizeLanguageTag(raw.source_language);
  const speechPresent = raw.speech_present === true || compiled.length > 0;
  const rawNotes = typeof raw.coverage_notes === "string" && raw.coverage_notes.trim()
    ? raw.coverage_notes.trim()
    : "";
  const coverageParts = [rawNotes, ...warnings].filter(Boolean);
  return {
    source_language: speechPresent ? (sourceLanguage === "und" ? "und" : sourceLanguage) : sourceLanguage,
    speech_present: speechPresent,
    coverage_notes: coverageParts.length > 0 ? coverageParts.join(" ") : null,
    segments: compiled,
    warnings,
  };
}

export const TRANSCRIPT_TRANSLATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          translated_text: { type: "STRING" },
        },
        required: ["id", "translated_text"],
      },
    },
  },
  required: ["items"],
} as const;

export interface TranscriptTranslationInputItem {
  id: string;
  source_text: string;
  intelligibility: TranscriptIntelligibility;
}

export function buildTranscriptTranslationPrompt(
  items: TranscriptTranslationInputItem[],
  targetLanguage: string,
): string {
  return `You faithfully translate a complete timestamped transcript segment by segment into BCP-47 language \`${targetLanguage}\`.

RULES:
1. Translate each supplied \`source_text\` faithfully. Preserve meaning, hedges, fragments, repetitions, self-corrections,
   colloquial speech, and unfinished sentences.
2. Do NOT add explanations, procedures, corrections, or facts that were not spoken.
3. Preserve every \`[unintelligible]\` marker exactly as written. Never guess or invent words represented by that marker.
4. Keep every \`id\` unchanged and return exactly one item per input id. Return an empty string only if the source is empty.
5. Segments already in \`${targetLanguage}\` may be returned unchanged.

Items (JSON):
${JSON.stringify(items)}
`;
}

export function parseTranscriptTranslationPayload(
  raw: { items?: Array<{ id?: string; translated_text?: string }> },
  language: string,
  modelId: string,
  createdAt: string,
): Record<string, TranscriptTranslationEntry> {
  const out: Record<string, TranscriptTranslationEntry> = Object.create(null);
  const provenance = {
    generator_type: "model" as const,
    model_id: modelId,
    prompt_version: TRANSCRIPT_TRANSLATION_PROMPT_VERSION,
    created_at: createdAt,
    review_status: "unreviewed" as const,
    reviewer_note:
      "Automated faithful transcript translation; preserves unintelligible markers and requires bilingual review.",
  };
  for (const item of raw.items || []) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id) continue;
    const text = String(item.translated_text ?? "").trim();
    out[id] = {
      language,
      text: text || null,
      provenance,
    };
  }
  return out;
}

export interface TranscriptRequestResult {
  ok: boolean;
  error?: string;
  finishReason: string | null;
  usage: TranscriptUsage;
  usageKnown: boolean;
  latencyMs: number;
  createdAt: string;
  compiled: CompiledTranscriptPayload | null;
}

function emptyUsage(): TranscriptUsage {
  return { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
}

function responseUsage(data: Record<string, unknown>): TranscriptUsage {
  const raw = (data.usageMetadata || {}) as Record<string, unknown>;
  return {
    inputTokens: Number(raw.promptTokenCount || 0) || 0,
    outputTokens: Number(raw.candidatesTokenCount || 0) || 0,
    thinkingTokens: Number(raw.thoughtsTokenCount || 0) || 0,
  };
}

function responseText(data: Record<string, unknown>): { text: string; finishReason: string | null } {
  const candidates = (data.candidates || []) as Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  const first = candidates[0];
  const text = (first?.content?.parts || [])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
  return { text, finishReason: first?.finishReason || null };
}

function createAbortTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

export async function requestTranscription(opts: {
  fileUri: string;
  mimeType: string;
  durationSeconds: number;
  mediaId: string;
  sourceLanguageHint?: string;
  domainContext?: string | null;
  modelId: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  apiBase?: string;
  nowIso?: string;
  timeoutMs?: number;
}): Promise<TranscriptRequestResult> {
  const apiBase = opts.apiBase || "https://generativelanguage.googleapis.com/v1beta";
  const createdAt = opts.nowIso || new Date().toISOString();
  const startedMs = Date.now();
  const prompt = buildTranscriptionPrompt({
    sourceLanguageHint: opts.sourceLanguageHint,
    durationSeconds: opts.durationSeconds,
    domainContext: opts.domainContext,
    audioPresent: true,
  });
  const controller = createAbortTimeout(opts.timeoutMs ?? 180_000);
  const fetchImpl = opts.fetchImpl;
  let res: Response;
  try {
    res = await fetchImpl(`${apiBase}/models/${encodeURIComponent(opts.modelId)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                fileData: { fileUri: opts.fileUri, mimeType: opts.mimeType },
                videoMetadata: { fps: TRANSCRIPTION_FPS },
              },
              { text: prompt },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: TRANSCRIPTION_RESPONSE_SCHEMA,
          mediaResolution: "MEDIA_RESOLUTION_LOW",
          maxOutputTokens: transcriptOutputTokens(opts.durationSeconds),
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "network_error",
      finishReason: null,
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs: Date.now() - startedMs,
      createdAt,
      compiled: null,
    };
  } finally {
    controller.clear();
  }
  const latencyMs = Date.now() - startedMs;
  if (!res.ok) {
    return {
      ok: false,
      error: `transcription_failed_http_${res.status}`,
      finishReason: null,
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs,
      createdAt,
      compiled: null,
    };
  }
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      error: "transcription_invalid_json_response",
      finishReason: null,
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs,
      createdAt,
      compiled: null,
    };
  }
  const usage = responseUsage(data);
  const { text, finishReason } = responseText(data);
  if (!text) {
    return {
      ok: false,
      error: `transcription_empty_output_${finishReason || "unknown"}`,
      finishReason,
      usage,
      usageKnown: Boolean(data.usageMetadata),
      latencyMs,
      createdAt,
      compiled: null,
    };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      error: `transcription_invalid_json_output_${finishReason || "unknown"}`,
      finishReason,
      usage,
      usageKnown: Boolean(data.usageMetadata),
      latencyMs,
      createdAt,
      compiled: null,
    };
  }
  const compiled = compileTranscriptPayload(parsed, {
    mediaId: opts.mediaId,
    durationSeconds: opts.durationSeconds,
  });
  return {
    ok: true,
    finishReason,
    usage,
    usageKnown: Boolean(data.usageMetadata),
    latencyMs,
    createdAt,
    compiled,
  };
}

export interface TranscriptTranslationResult {
  entries: Record<string, TranscriptTranslationEntry>;
  usage: TranscriptUsage;
  usageKnown: boolean;
  latencyMs: number;
  createdAt: string;
  ok: boolean;
  complete: boolean;
  missingIds: string[];
  finishReason: string | null;
  error?: string;
}

export async function requestTranscriptTranslations(opts: {
  segments: TranscriptSegmentRecord[];
  targetLanguage: string;
  modelId: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  apiBase?: string;
  nowIso?: string;
  timeoutMs?: number;
}): Promise<TranscriptTranslationResult> {
  const apiBase = opts.apiBase || "https://generativelanguage.googleapis.com/v1beta";
  const createdAt = opts.nowIso || new Date().toISOString();
  const startedMs = Date.now();
  const items: TranscriptTranslationInputItem[] = opts.segments
    .filter((segment) => segment.intelligibility !== "unintelligible" && Boolean(segment.source_text?.trim()))
    .map((segment) => ({
      id: segment.segment_id,
      source_text: segment.source_text!.trim(),
      intelligibility: segment.intelligibility,
    }));
  const allIds = items.map((item) => item.id);
  if (items.length === 0) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs: 0,
      createdAt,
      ok: true,
      complete: true,
      missingIds: [],
      finishReason: null,
    };
  }
  const prompt = buildTranscriptTranslationPrompt(items, opts.targetLanguage);
  const maxOutputTokens = Math.min(
    16384,
    Math.max(2048, Math.ceil(items.reduce((sum, item) => sum + item.source_text.length, 0) / 2)),
  );
  const controller = createAbortTimeout(opts.timeoutMs ?? 90_000);
  const fetchImpl = opts.fetchImpl;
  let res: Response;
  try {
    res = await fetchImpl(`${apiBase}/models/${encodeURIComponent(opts.modelId)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: TRANSCRIPT_TRANSLATION_RESPONSE_SCHEMA,
          maxOutputTokens,
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs: Date.now() - startedMs,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason: null,
      error: err instanceof Error ? err.message : "network_error",
    };
  } finally {
    controller.clear();
  }
  const latencyMs = Date.now() - startedMs;
  if (!res.ok) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason: null,
      error: `transcript_translation_failed_http_${res.status}`,
    };
  }
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
      latencyMs,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason: null,
      error: "transcript_translation_invalid_json_response",
    };
  }
  const usage = responseUsage(data);
  const { text, finishReason } = responseText(data);
  if (!text) {
    return {
      entries: {},
      usage,
      usageKnown: Boolean(data.usageMetadata),
      latencyMs,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason,
      error: `transcript_translation_empty_output_${finishReason || "unknown"}`,
    };
  }
  let parsed: { items?: Array<{ id?: string; translated_text?: string }> };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return {
      entries: {},
      usage,
      usageKnown: Boolean(data.usageMetadata),
      latencyMs,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason,
      error: `transcript_translation_invalid_json_output_${finishReason || "unknown"}`,
    };
  }
  const entries = parseTranscriptTranslationPayload(parsed, opts.targetLanguage, opts.modelId, createdAt);
  const missingIds = items
    .filter((item) => !(entries[item.id]?.text || "").trim())
    .map((item) => item.id);
  const complete = missingIds.length === 0;
  const requestedEntries = Object.fromEntries(
    allIds.filter((id) => Object.hasOwn(entries, id)).map((id) => [id, entries[id]]),
  );
  return {
    entries: requestedEntries,
    usage,
    usageKnown: Boolean(data.usageMetadata),
    latencyMs,
    createdAt,
    ok: true,
    complete,
    missingIds,
    finishReason,
    ...(complete ? {} : { error: "transcript_translation_incomplete_output" }),
  };
}

export function mergeTranscriptTranslations(
  artifact: TranscriptArtifactRecord,
  entries: Record<string, TranscriptTranslationEntry>,
  language: string,
): number {
  let updated = 0;
  for (const segment of artifact.segments) {
    const entry = entries[segment.segment_id];
    if (!entry) continue;
    segment.translations = { ...(segment.translations || {}), [language]: entry };
    updated += 1;
  }
  if (updated > 0 && !artifact.available_languages.includes(language)) {
    artifact.available_languages.push(language);
  }
  return updated;
}

export function transcriptTranslationMaxOutputTokens(segments: TranscriptSegmentRecord[]): number {
  const chars = segments.reduce((sum, segment) => sum + (segment.source_text?.length || 0), 0);
  return Math.min(16384, Math.max(2048, Math.ceil(chars / 2)));
}

export function buildTranscriptArtifact(options: {
  mediaId: string;
  sourceLanguage: string;
  compiled: CompiledTranscriptPayload;
  transcription: TranscriptInferenceRunRecord;
}): TranscriptArtifactRecord {
  const available = [options.sourceLanguage];
  return {
    artifact_version: "1.0.0",
    media_id: options.mediaId,
    source_language: options.sourceLanguage,
    available_languages: available,
    speech_present: options.compiled.speech_present,
    coverage_notes: options.compiled.coverage_notes,
    segments: options.compiled.segments,
    transcription: options.transcription,
    translation_runs: [],
  };
}

export function buildEmptyTranscriptArtifact(options: {
  mediaId: string;
  sourceLanguage: string;
  modelId: string;
  createdAt: string;
  note: string;
}): TranscriptArtifactRecord {
  const sourceLanguage = options.sourceLanguage && options.sourceLanguage !== "auto"
    ? options.sourceLanguage
    : "und";
  return {
    artifact_version: "1.0.0",
    media_id: options.mediaId,
    source_language: sourceLanguage,
    available_languages: [sourceLanguage],
    speech_present: false,
    coverage_notes: options.note,
    segments: [],
    transcription: {
      model_id: options.modelId,
      prompt_version: TRANSCRIPTION_PROMPT_VERSION,
      created_at: options.createdAt,
      input_tokens: 0,
      output_tokens: 0,
      thinking_tokens: 0,
      estimated_cost_usd: 0,
      latency_ms: 0,
    },
    translation_runs: [],
  };
}

export function attachTranscriptToCompiled(
  knowledgePackage: Record<string, unknown>,
  appPackageView: Record<string, unknown>,
  libraryEntry: Record<string, unknown>,
  transcript: TranscriptArtifactRecord,
): void {
  const languages = new Set<string>(
    ((knowledgePackage.available_languages || []) as string[]).filter(Boolean),
  );
  languages.add(String(knowledgePackage.source_language || "en"));
  languages.add(transcript.source_language);
  for (const lang of transcript.available_languages) languages.add(lang);
  const available = [...languages];
  knowledgePackage.available_languages = available;
  knowledgePackage.transcript = transcript;
  const languageLabels: Record<string, string> = {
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
  const sourceLang = String(knowledgePackage.source_language || "en");
  const languageOptions = available.map((code) => ({
    code,
    is_source: code === sourceLang,
    display_label: languageLabels[code] || code,
  }));
  appPackageView.languages = languageOptions;
  appPackageView.transcript = transcript;
  libraryEntry.languages = languageOptions;
  libraryEntry.transcript_segment_count = transcript.segments.length;
}
