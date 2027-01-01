/**
 * Canonical Worker extraction compiler, strict timestamp parser, prompt builder,
 * and cost estimator sharing a single source of truth with Python `knowrelay_core`
 * via auto-generated `./generated/extractionSpec.ts`.
 */

import { EXTRACTION_SPEC } from "./generated/extractionSpec.ts";

export type ExtractionModelId = keyof typeof EXTRACTION_SPEC.model_rates_usd_per_1m;
export type MediaResolution = "low" | "high";
export type EpistemicStatus =
  | "observed_action"
  | "spoken_instruction"
  | "model_inference"
  | "independently_verified_fact";
export type ExcerptType = "verbatim_quotation" | "reconstructed_summary" | "none";

export interface CostEstimateResult {
  model_id: ExtractionModelId;
  duration_seconds: number;
  fps: number;
  media_resolution: MediaResolution;
  frame_tokens: number;
  audio_tokens: number;
  prompt_tokens: number;
  total_input_tokens: number;
  expected_output_tokens: number;
  input_cost_usd: number;
  output_cost_usd: number;
  extra_languages_count: number;
  extra_translation_cost_usd: number;
  structural_translation_cost_usd: number;
  evidence_translation_languages_count: number;
  evidence_translation_expected_items: number;
  evidence_translation_cost_usd: number;
  transcription_cost_usd: number;
  transcript_translation_languages_count: number;
  transcript_translation_cost_usd: number;
  total_estimated_cost_usd: number;
  pricing_note: string;
}

export const EXTRA_LANGUAGE_ESTIMATE_USD = 0.008;

// Dedicated full-transcript pass (audio-focused, low visual sampling).
export const TRANSCRIPTION_FPS = 0.5;
export const TRANSCRIPTION_PROMPT_TOKENS = 3500;
export const TRANSCRIPTION_MIN_OUTPUT_TOKENS = 4096;
export const TRANSCRIPTION_OUTPUT_TOKENS_PER_SECOND = 24;
export const TRANSCRIPTION_MAX_OUTPUT_TOKENS = 16384;
export const TRANSCRIPT_TRANSLATION_BASE_INPUT_TOKENS = 800;
export const TRANSCRIPT_TRANSLATION_INPUT_TOKENS_PER_SECOND = 12;
export const TRANSCRIPT_TRANSLATION_BASE_OUTPUT_TOKENS = 2048;
export const TRANSCRIPT_TRANSLATION_OUTPUT_TOKENS_PER_SECOND = 20;
export const TRANSCRIPT_TRANSLATION_MAX_OUTPUT_TOKENS = 16384;

// Conservative text-call allowances for structured translation requests.
// Reserved before each paid call so literal evidence translation can never be
// an unmetered add-on to video extraction.
export const EVIDENCE_TRANSLATION_BASE_INPUT_TOKENS = 500;
export const EVIDENCE_TRANSLATION_INPUT_TOKENS_PER_ITEM = 150;
export const EVIDENCE_TRANSLATION_BASE_OUTPUT_TOKENS = 2000;
export const EVIDENCE_TRANSLATION_OUTPUT_TOKENS_PER_ITEM = 400;
export const STRUCTURAL_TRANSLATION_INPUT_TOKENS = 2500;
export const STRUCTURAL_TRANSLATION_OUTPUT_TOKENS = 8192;

export function estimateExpectedEvidenceCount(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 1;
  return Math.max(1, Math.min(120, Math.ceil(durationSeconds / 3)));
}

function textCallCostUsd(
  modelId: ExtractionModelId,
  inputTokens: number,
  outputTokens: number,
): number {
  const rate = EXTRACTION_SPEC.model_rates_usd_per_1m[modelId];
  if (!rate) throw new Error(`Unknown model_id '${modelId}'.`);
  return round6(
    (inputTokens / 1_000_000) * rate.input_usd_per_1m +
      (outputTokens / 1_000_000) * rate.output_usd_per_1m,
  );
}

export function estimateStructuralTranslationCallUsd(modelId: ExtractionModelId): number {
  return textCallCostUsd(
    modelId,
    STRUCTURAL_TRANSLATION_INPUT_TOKENS,
    STRUCTURAL_TRANSLATION_OUTPUT_TOKENS,
  );
}

export function evidenceTranslationOutputTokens(itemCount: number): number {
  return Math.min(16384, EVIDENCE_TRANSLATION_BASE_OUTPUT_TOKENS +
    Math.max(1, Math.floor(itemCount)) * EVIDENCE_TRANSLATION_OUTPUT_TOKENS_PER_ITEM);
}

export function transcriptOutputTokens(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return TRANSCRIPTION_MIN_OUTPUT_TOKENS;
  return Math.min(
    TRANSCRIPTION_MAX_OUTPUT_TOKENS,
    Math.max(
      TRANSCRIPTION_MIN_OUTPUT_TOKENS,
      Math.ceil(durationSeconds * TRANSCRIPTION_OUTPUT_TOKENS_PER_SECOND),
    ),
  );
}

export function transcriptTranslationInputTokens(durationSeconds: number): number {
  return TRANSCRIPT_TRANSLATION_BASE_INPUT_TOKENS +
    Math.ceil(Math.max(0, durationSeconds) * TRANSCRIPT_TRANSLATION_INPUT_TOKENS_PER_SECOND);
}

export function transcriptTranslationOutputTokens(durationSeconds: number): number {
  return Math.min(
    TRANSCRIPT_TRANSLATION_MAX_OUTPUT_TOKENS,
    Math.max(
      TRANSCRIPT_TRANSLATION_BASE_OUTPUT_TOKENS,
      Math.ceil(Math.max(0, durationSeconds) * TRANSCRIPT_TRANSLATION_OUTPUT_TOKENS_PER_SECOND),
    ),
  );
}

export function estimateTranscriptionCallUsd(
  modelId: ExtractionModelId,
  durationSeconds: number,
  includeAudio = true,
): number {
  if (!includeAudio || !(durationSeconds > 0)) return 0;
  const frameTokens = Math.ceil(durationSeconds * TRANSCRIPTION_FPS) *
    EXTRACTION_SPEC.tokens_per_frame_low;
  const audioTokens = Math.ceil(durationSeconds * EXTRACTION_SPEC.audio_tokens_per_second);
  return textCallCostUsd(
    modelId,
    frameTokens + audioTokens + TRANSCRIPTION_PROMPT_TOKENS,
    transcriptOutputTokens(durationSeconds),
  );
}

export function estimateTranscriptTranslationCallUsd(
  modelId: ExtractionModelId,
  durationSeconds: number,
): number {
  return textCallCostUsd(
    modelId,
    transcriptTranslationInputTokens(durationSeconds),
    transcriptTranslationOutputTokens(durationSeconds),
  );
}

export function estimateEvidenceTranslationCallUsd(
  modelId: ExtractionModelId,
  evidenceItemCount: number,
): number {
  const items = Math.max(1, Math.floor(evidenceItemCount));
  return textCallCostUsd(
    modelId,
    EVIDENCE_TRANSLATION_BASE_INPUT_TOKENS + items * EVIDENCE_TRANSLATION_INPUT_TOKENS_PER_ITEM,
    evidenceTranslationOutputTokens(items),
  );
}

export const ALLOWED_EXTRACTION_MODELS = new Set<string>(
  Object.keys(EXTRACTION_SPEC.model_rates_usd_per_1m),
);

export const LANGUAGE_LABELS: Record<string, string> = {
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

export function isAllowedExtractionModel(id: string): id is ExtractionModelId {
  return ALLOWED_EXTRACTION_MODELS.has(id);
}

export function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function estimateVideoExtractionCost(params: {
  durationSeconds: number;
  modelId: ExtractionModelId;
  mediaResolution?: MediaResolution;
  fps?: number;
  includeAudio?: boolean;
  promptTokens?: number;
  expectedOutputTokens?: number;
  extraTargetLanguagesCount?: number;
  evidenceTranslationLanguagesCount?: number;
  expectedEvidenceCount?: number;
  includeTranscript?: boolean;
  transcriptTranslationLanguagesCount?: number;
}): CostEstimateResult {
  const {
    durationSeconds,
    modelId,
    mediaResolution = "high",
    fps = 1.0,
    includeAudio = true,
    promptTokens = 3000,
    expectedOutputTokens = 16384,
    extraTargetLanguagesCount = 0,
    evidenceTranslationLanguagesCount = 0,
    expectedEvidenceCount = estimateExpectedEvidenceCount(durationSeconds),
    includeTranscript = true,
  } = params;
  if (!(durationSeconds > 0)) {
    throw new Error("duration_seconds must be positive.");
  }
  if (!(fps > 0)) {
    throw new Error("fps must be positive.");
  }
  const rate = EXTRACTION_SPEC.model_rates_usd_per_1m[modelId];
  if (!rate) {
    throw new Error(`Unknown model_id '${modelId}'.`);
  }
  const frameCount = Math.ceil(durationSeconds * fps);
  const tokensPerFrame =
    mediaResolution === "low"
      ? EXTRACTION_SPEC.tokens_per_frame_low
      : EXTRACTION_SPEC.tokens_per_frame_high;
  const frameTokens = frameCount * tokensPerFrame;
  const audioTokens = includeAudio
    ? Math.ceil(durationSeconds * EXTRACTION_SPEC.audio_tokens_per_second)
    : 0;
  const totalInputTokens = frameTokens + audioTokens + promptTokens;
  const inputCostUsd = (totalInputTokens / 1_000_000) * rate.input_usd_per_1m;
  const outputCostUsd = (expectedOutputTokens / 1_000_000) * rate.output_usd_per_1m;
  const extraCount = Math.max(0, Math.floor(extraTargetLanguagesCount));
  const structuralTranslationUsd = round6(
    extraCount * estimateStructuralTranslationCallUsd(modelId),
  );
  const evidenceTranslationCount = Math.max(0, Math.floor(evidenceTranslationLanguagesCount));
  const evidenceItems = Math.max(1, Math.floor(expectedEvidenceCount));
  const evidenceTranslationUsd = round6(
    evidenceTranslationCount * estimateEvidenceTranslationCallUsd(modelId, evidenceItems),
  );
  const transcriptionUsd = includeTranscript
    ? estimateTranscriptionCallUsd(modelId, durationSeconds, includeAudio)
    : 0;
  const transcriptTranslationCountRaw = params.transcriptTranslationLanguagesCount ??
    evidenceTranslationCount;
  const transcriptTranslationCount = includeTranscript && includeAudio
    ? Math.max(0, Math.floor(transcriptTranslationCountRaw))
    : 0;
  const transcriptTranslationUsd = round6(
    transcriptTranslationCount * estimateTranscriptTranslationCallUsd(modelId, durationSeconds),
  );
  const extraTranslationUsd = round6(
    structuralTranslationUsd + evidenceTranslationUsd + transcriptTranslationUsd,
  );
  const totalUsd = round6(
    inputCostUsd + outputCostUsd + extraTranslationUsd + transcriptionUsd,
  );

  return {
    model_id: modelId,
    duration_seconds: Math.round(durationSeconds * 1000) / 1000,
    fps,
    media_resolution: mediaResolution,
    frame_tokens: frameTokens,
    audio_tokens: audioTokens,
    prompt_tokens: promptTokens,
    total_input_tokens: totalInputTokens,
    expected_output_tokens: expectedOutputTokens,
    input_cost_usd: round6(inputCostUsd),
    output_cost_usd: round6(outputCostUsd),
    extra_languages_count: extraCount,
    extra_translation_cost_usd: extraTranslationUsd,
    structural_translation_cost_usd: structuralTranslationUsd,
    evidence_translation_languages_count: evidenceTranslationCount,
    evidence_translation_expected_items: evidenceItems,
    evidence_translation_cost_usd: evidenceTranslationUsd,
    transcription_cost_usd: transcriptionUsd,
    transcript_translation_languages_count: transcriptTranslationCount,
    transcript_translation_cost_usd: transcriptTranslationUsd,
    total_estimated_cost_usd: totalUsd,
    pricing_note: rate.pricing_note,
  };
}

export function computeActualExtractionCostUsd(
  modelId: ExtractionModelId,
  inputTokens: number,
  outputTokens: number,
  thinkingTokens = 0,
): number {
  const rate = EXTRACTION_SPEC.model_rates_usd_per_1m[modelId];
  if (!rate) {
    throw new Error(`Unknown model_id '${modelId}'.`);
  }
  const billableOut = outputTokens + thinkingTokens;
  return round6(
    (inputTokens / 1_000_000) * rate.input_usd_per_1m +
      (billableOut / 1_000_000) * rate.output_usd_per_1m,
  );
}

// ---------- Strict elapsed clock timestamp parser (matches timestamps.py) ----------

const MMSS_RE = /^(?<minutes>\d{2,}):(?<seconds>[0-5]\d)(?:\.(?<frac>\d{1,3}))?$/;
const HHMMSS_RE =
  /^(?<hours>\d{1,2}):(?<minutes>[0-5]\d):(?<seconds>[0-5]\d)(?:\.(?<frac>\d{1,3}))?$/;
const PROSE_TS_RE = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b/g;

export class TimestampParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimestampParseError";
  }
}

export class TimestampValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimestampValidationError";
  }
}

export function parseElapsedTimestampMs(raw: string): number {
  if (typeof raw !== "string") {
    throw new TimestampParseError(`Expected string timestamp, got ${typeof raw}.`);
  }
  const text = raw.trim();
  if (!text) {
    throw new TimestampParseError("Timestamp string is empty.");
  }
  if (text.startsWith("-")) {
    throw new TimestampParseError(`Negative timestamp is invalid: '${raw}'.`);
  }
  const colonCount = (text.match(/:/g) || []).length;
  if (colonCount === 2) {
    const m = HHMMSS_RE.exec(text);
    if (!m?.groups) {
      throw new TimestampParseError(
        `Malformed HH:MM:SS timestamp (must have 00-59 minutes/seconds): '${raw}'.`,
      );
    }
    const hours = Number.parseInt(m.groups.hours, 10);
    const minutes = Number.parseInt(m.groups.minutes, 10);
    const seconds = Number.parseInt(m.groups.seconds, 10);
    const fracStr = m.groups.frac || "";
    const fracMs = fracStr ? Number.parseInt(fracStr.padEnd(3, "0"), 10) : 0;
    return (hours * 3600 + minutes * 60 + seconds) * 1000 + fracMs;
  }
  if (colonCount === 1) {
    const m = MMSS_RE.exec(text);
    if (!m?.groups) {
      throw new TimestampParseError(
        `Malformed MM:SS timestamp (>=2-digit min, 00-59 sec required): '${raw}'.`,
      );
    }
    const minutes = Number.parseInt(m.groups.minutes, 10);
    const seconds = Number.parseInt(m.groups.seconds, 10);
    const fracStr = m.groups.frac || "";
    const fracMs = fracStr ? Number.parseInt(fracStr.padEnd(3, "0"), 10) : 0;
    return (minutes * 60 + seconds) * 1000 + fracMs;
  }
  throw new TimestampParseError(
    `Unrecognized timestamp format (expected MM:SS or HH:MM:SS, never bare ms): '${raw}'.`,
  );
}

export function formatMsToMmss(ms: number): string {
  if (ms < 0) throw new Error(`ms must be non-negative, got ${ms}.`);
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const rem = totalSec % 3600;
  const minutes = Math.floor(rem / 60);
  const seconds = rem % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function parseAndValidateRange(
  startRaw: string,
  endRaw: string,
  options: {
    clipOffsetMs: number;
    clipDurationMs: number;
    sourceDurationMs: number;
    toleranceMs?: number;
  },
): [number, number] {
  const toleranceMs = options.toleranceMs ?? 500;
  if (options.clipOffsetMs < 0) throw new TimestampValidationError("clipOffsetMs must be >= 0.");
  if (options.clipDurationMs <= 0) throw new TimestampValidationError("clipDurationMs must be > 0.");
  if (options.sourceDurationMs <= 0) throw new TimestampValidationError("sourceDurationMs must be > 0.");

  const relStartMs = parseElapsedTimestampMs(startRaw);
  const relEndMs = parseElapsedTimestampMs(endRaw);
  if (relEndMs < relStartMs) {
    throw new TimestampValidationError(
      `Reversed timestamp range: start '${startRaw}' (${relStartMs} ms) > end '${endRaw}' (${relEndMs} ms).`,
    );
  }
  if (relStartMs > options.clipDurationMs + toleranceMs) {
    throw new TimestampValidationError(
      `start '${startRaw}' (${relStartMs} ms) exceeds clip duration (${options.clipDurationMs} ms + ${toleranceMs} ms tolerance).`,
    );
  }
  if (relEndMs > options.clipDurationMs + toleranceMs) {
    throw new TimestampValidationError(
      `end '${endRaw}' (${relEndMs} ms) exceeds clip duration (${options.clipDurationMs} ms + ${toleranceMs} ms tolerance).`,
    );
  }
  const srcStartMs = options.clipOffsetMs + relStartMs;
  const srcEndMs = options.clipOffsetMs + relEndMs;
  if (srcEndMs > options.sourceDurationMs + toleranceMs) {
    throw new TimestampValidationError(
      `Mapped source end (${srcEndMs} ms) exceeds source duration (${options.sourceDurationMs} ms + ${toleranceMs} ms tolerance).`,
    );
  }
  return [srcStartMs, srcEndMs];
}

export function detectAndReplaceProseTimestamps(
  text: string,
  evidenceIds: string[],
): { text: string; replaced: string[] } {
  if (!text) return { text, replaced: [] };
  const found = text.match(PROSE_TS_RE);
  if (!found || found.length === 0) return { text, replaced: [] };
  if (evidenceIds.length === 0) return { text, replaced: found };
  const marker = evidenceIds
    .slice(0, 2)
    .map((eid) => `[${eid}]`)
    .join(" ");
  return { text: text.replace(PROSE_TS_RE, marker), replaced: found };
}

// ---------- Canonical prompt builder (matches prompts.py phase1-general-v1) ----------

export function buildExtractionPrompt(params: {
  sourceLanguage?: string;
  targetLanguage?: string;
  domainContext?: string | null;
  audioPresent?: boolean;
  clipDurationSeconds?: number | null;
}): string {
  const sourceLanguage = params.sourceLanguage || "auto";
  const targetLanguage = params.targetLanguage || "en";
  const audioPresent = params.audioPresent ?? true;
  const clipDur = params.clipDurationSeconds ?? null;

  const langClause =
    sourceLanguage === "auto"
      ? "Detect the primary spoken or on-screen language automatically (set `source_language` to its BCP-47 tag, or 'und' if silent / non-verbal / undetermined)."
      : `Source language hint: \`${sourceLanguage}\` (if silent or clearly different, report what is actually observed/heard in \`source_language\`).`;

  const audioClause = audioPresent
    ? "Audio stream is present: listen carefully for speech, ambient sound, multiple speakers, questions, or silence. If speech is absent, unintelligible, or in an unknown language, do NOT invent dialogue or narration — record `excerpt_type = 'none'` and note the gap."
    : "No audio stream is declared: rely solely on visible actions and on-screen text; set `excerpt_type = 'none'` and `source_excerpt = null` on visual evidence.";

  const durationClause =
    clipDur && clipDur > 0
      ? `The attached video clip is approximately \`${formatMsToMmss(Math.floor(clipDur * 1000))}\` long (\`00:00\` is the start of this clip).`
      : "`00:00` is the start of the attached video file.";

  const domainClause =
    params.domainContext && params.domainContext.trim()
      ? `\nOptional domain context (configuration hint only — never assume unseen facts):\n${params.domainContext.trim()}\n`
      : "";

  return `You are KnowRelay's domain-independent multimodal procedural knowledge extractor.

Analyze the attached demonstration recording carefully and output a strict JSON object
conforming to the provided schema.
${domainClause}
Language & Audio Rules:
- ${langClause}
- Target explanation language: \`${targetLanguage}\`.
- ${audioClause}
- Distinguish \`excerpt_type\` honestly on every evidence item:
  - "verbatim_quotation": exact words clearly heard in audio
  - "reconstructed_summary": paraphrased/summarized speech when exact phrasing is uncertain
  - "none": silent, ambient-only, or visual-only segment
- Identify distinct speakers with \`speaker_label\` (e.g., "demonstrator", "participant_1") when
  multiple speakers are audible.

Timestamp Rules (CRITICAL):
- ${durationClause}
- Emit ALL \`start_time\` and \`end_time\` values as strict elapsed clock strings \`MM:SS\`
  (or \`MM:SS.f\` for sub-second precision, e.g. \`00:09\`, \`00:42.5\`, \`01:05\`).
- NEVER emit integer milliseconds or base-100 numbers. Seconds MUST always be \`00\`–\`59\`.
- NEVER write raw clock timestamps (\`00:12\`, \`01:05\`) inside prose fields (\`why_unresolved\`,
  \`instruction\`, \`visual_context_notes\`, etc.). Refer to evidence IDs (e.g. \`[ev_01_step]\`).

Claim-Level Epistemic Integrity Rules:
- Do NOT lump observed actions, spoken claims, and model inferences under a single status.
- For every action, populate \`claims\` with atomic assertions, each carrying its own
  \`claim_type\`, \`evidence_ids\`, and \`epistemic_status\`:
  - "observed_action": directly visible physical motion, tool use, or on-screen text
  - "spoken_instruction": directly stated aloud in audio
  - "model_inference": ANY inferred rationale, causal explanation, unverified brand name,
    material identification not confirmed by speech/label, or unstated domain knowledge
  - NEVER emit "independently_verified_fact" (no external source is attached).
- Keep source-language text and \`${targetLanguage}\` literal + technical renderings side by side
  on the SAME stable lowercase snake_case node IDs (\`stage_id\`, \`action_id\`, \`term_id\`,
  \`evidence_id\`, \`claim_id\`, \`uncertainty_id\`).

Procedural Coverage & Honesty Rules:
- Capture observable task/objective, materials & tools (\`material_claims\`), physical actions,
  starting & completion conditions, decisions & alternatives, rationale, common errors,
  safety considerations, procedural dependencies, recovery transitions (\`recovery_transitions\`),
  and domain terminology.
- Respect cultural and undocumented context: if a traditional craft or silent demonstration
  does not explain why a step is performed, leave the rationale out or mark it clearly as
  \`model_inference\` AND add an explicit \`uncertainty\` (\`cultural_context_unknown\`,
  \`unspoken_tacit_step\`, \`occlusion\`, \`audio_clarity\`, or \`sampling_limitation\`).
- Ensure every referenced ID exists (\`stage_id\`, \`evidence_ids\`, \`uncertainty_ids\`,
  \`depends_on_action_id\`, \`target_action_id\`, \`related_node_ids\`).
`;
}

// ---------- Wire DTO types ----------

export interface WireLocalizedText {
  source_text: string;
  english_literal: string;
  english_technical: string;
  visual_context_notes?: string | null;
  ambiguities?: string[];
}

export interface WireEvidence {
  evidence_id: string;
  start_time: string;
  end_time: string;
  modality: "visual" | "audio" | "audiovisual";
  epistemic_status: EpistemicStatus;
  excerpt_type?: ExcerptType;
  speaker_label?: string | null;
  source_excerpt?: string | null;
  visual_observation: string;
  english_gloss?: string | null;
}

export interface WireClaim {
  claim_id: string;
  claim_type: string;
  statement_source: string;
  statement_english: string;
  epistemic_status: EpistemicStatus;
  evidence_ids?: string[];
  uncertainty_note?: string | null;
}

export interface WireSafetyNote {
  safety_id: string;
  description_source: string;
  description_english: string;
  severity?: "caution" | "warning" | "critical";
  evidence_ids?: string[];
  epistemic_status?: EpistemicStatus;
}

export interface WireRecoveryTransition {
  transition_id: string;
  trigger_source: string;
  trigger_english: string;
  target_action_id: string;
  transition_type?: "retry_current" | "return_to_earlier_step" | "branch_alternative";
  max_recommended_retries?: number | null;
  evidence_ids?: string[];
  epistemic_status?: EpistemicStatus;
}

export interface WireCondition {
  condition_id: string;
  description: string;
  observable_cues?: string[];
  evidence_ids?: string[];
  epistemic_status?: EpistemicStatus;
}

export interface WireDependency {
  depends_on_action_id: string;
  dependency_type?: "prerequisite" | "sequential" | "conditional" | "material_state";
  rationale?: string | null;
}

export interface WireDecisionBranch {
  branch_id: string;
  label: string;
  condition_summary: string;
  target_action_id?: string | null;
  technique_name?: string | null;
  evidence_ids?: string[];
}

export interface WireDecisionPoint {
  decision_id: string;
  prompt: string;
  branches?: WireDecisionBranch[];
  evidence_ids?: string[];
  epistemic_status?: EpistemicStatus;
}

export interface WireErrorRecovery {
  error_id: string;
  description: string;
  recovery_path: string;
  evidence_ids?: string[];
  epistemic_status?: EpistemicStatus;
}

export interface WireStage {
  stage_id: string;
  order: number;
  title: WireLocalizedText;
  summary: string;
  action_ids?: string[];
}

export interface WireAction {
  action_id: string;
  stage_id: string;
  order: number;
  title: WireLocalizedText;
  instruction: WireLocalizedText;
  claims?: WireClaim[];
  starting_conditions?: WireCondition[];
  completion_conditions?: WireCondition[];
  dependencies?: WireDependency[];
  recovery_transitions?: WireRecoveryTransition[];
  decision_points?: WireDecisionPoint[];
  common_errors?: WireErrorRecovery[];
  evidence_ids?: string[];
  uncertainty_ids?: string[];
  epistemic_status: EpistemicStatus;
}

export interface WireTerm {
  term_id: string;
  source_term: string;
  literal_translation: string;
  technical_equivalent: string;
  visual_context?: string | null;
  evidence_ids?: string[];
  uncertainty_note?: string | null;
}

export interface WireUncertainty {
  uncertainty_id: string;
  category: string;
  question: string;
  why_unresolved: string;
  related_node_ids?: string[];
  evidence_ids?: string[];
}

export interface WireDraftPackage {
  source_language?: string;
  target_language?: string;
  task: {
    title: WireLocalizedText;
    description: WireLocalizedText;
    objectives: string[];
    prerequisites?: string[];
    required_materials?: string[];
    material_claims?: WireClaim[];
    safety_considerations?: WireSafetyNote[];
    domain_tags?: string[];
  };
  stages: WireStage[];
  actions: WireAction[];
  terminology?: WireTerm[];
  evidence?: WireEvidence[];
  uncertainties?: WireUncertainty[];
}

export interface ExtraTranslationBundle {
  language: string;
  model_id: string;
  prompt_version?: string;
  created_at: string;
  task_title?: string;
  task_description?: string;
  stage_titles?: Record<string, string>;
  action_titles?: Record<string, string>;
  action_instructions?: Record<string, string>;
  claim_statements?: Record<string, string>;
  safety_descriptions?: Record<string, string>;
}

export interface IngestMediaMetadata {
  media_id: string;
  title: string;
  creator: string;
  attribution_text: string;
  source_url: string;
  download_url: string;
  sha256: string;
  license_id: string;
  license_url: string;
  mime_type: string;
  duration_seconds: number;
  width?: number | null;
  height?: number | null;
  audio_present: boolean;
  provenance_notes: string;
  third_party_rights_notes: string;
}

export interface RunProvenanceInput {
  run_id: string;
  model_id: string;
  prompt_version: string;
  video_fps: number;
  media_resolution: MediaResolution;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  timestamp_utc: string;
}

// ---------- Extra text-only translation prompt & schema ----------

export const EXTRA_TRANSLATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    task_title: { type: "STRING" },
    task_description: { type: "STRING" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          kind: {
            type: "STRING",
            enum: ["stage_title", "action_title", "action_instruction", "claim_statement", "safety_description"],
          },
          id: { type: "STRING" },
          translated: { type: "STRING" },
        },
        required: ["kind", "id", "translated"],
      },
    },
  },
  required: ["task_title", "task_description", "items"],
} as const;

export function buildExtraTranslationPrompt(
  pkg: Record<string, unknown>,
  targetLanguage: string,
): string {
  const task = (pkg.task || {}) as {
    title?: { source_text?: string; translations?: Record<string, { technical_meaning?: string }> };
    description?: { source_text?: string; translations?: Record<string, { technical_meaning?: string }> };
    safety_considerations?: Array<{ safety_id: string; description: { source_text: string } }>;
  };
  const stages = (pkg.stages || []) as Array<{ stage_id: string; title: { source_text: string } }>;
  const actions = (pkg.actions || []) as Array<{
    action_id: string;
    title: { source_text: string };
    instruction: { source_text: string };
    claims?: Array<{ claim_id: string; statement: { source_text: string } }>;
  }>;

  const items: Array<{ kind: string; id: string; text: string }> = [];
  for (const s of stages) items.push({ kind: "stage_title", id: s.stage_id, text: s.title.source_text });
  for (const a of actions) {
    items.push({ kind: "action_title", id: a.action_id, text: a.title.source_text });
    items.push({ kind: "action_instruction", id: a.action_id, text: a.instruction.source_text });
    for (const c of a.claims || []) {
      items.push({ kind: "claim_statement", id: c.claim_id, text: c.statement.source_text });
    }
  }
  for (const sf of task.safety_considerations || []) {
    items.push({ kind: "safety_description", id: sf.safety_id, text: sf.description.source_text });
  }

  return `Translate the following procedural knowledge entries faithfully into BCP-47 language \`${targetLanguage}\`.
Preserve technical terminology accurately, keep node IDs unchanged, and never add new facts or clock timestamps.

Task title: ${task.title?.source_text || ""}
Task description: ${task.description?.source_text || ""}
Items (JSON):
${JSON.stringify(items)}
`;
}

export function parseExtraTranslationPayload(
  raw: {
    task_title?: string;
    task_description?: string;
    items?: Array<{ kind?: string; id?: string; translated?: string }>;
  },
  language: string,
  modelId: string,
  createdAt: string,
): ExtraTranslationBundle {
  const bundle: ExtraTranslationBundle = {
    language,
    model_id: modelId,
    prompt_version: "extra-translation-v1",
    created_at: createdAt,
    task_title: raw.task_title?.trim(),
    task_description: raw.task_description?.trim(),
    stage_titles: {},
    action_titles: {},
    action_instructions: {},
    claim_statements: {},
    safety_descriptions: {},
  };
  for (const item of raw.items || []) {
    const id = (item.id || "").trim();
    const tr = (item.translated || "").trim();
    if (!id || !tr) continue;
    if (item.kind === "stage_title") bundle.stage_titles![id] = tr;
    else if (item.kind === "action_title") bundle.action_titles![id] = tr;
    else if (item.kind === "action_instruction") bundle.action_instructions![id] = tr;
    else if (item.kind === "claim_statement") bundle.claim_statements![id] = tr;
    else if (item.kind === "safety_description") bundle.safety_descriptions![id] = tr;
  }
  return bundle;
}

// ---------- Compiler matching wire.py + app_contract.py ----------

export interface QuarantinedRecord {
  raw_evidence_id: string;
  start_raw: string;
  end_raw: string;
  reason: string;
  window_id: string | null;
  visual_observation: string | null;
  source_excerpt: string | null;
}

export interface CompilationAudit {
  clip_offset_ms: number;
  clip_duration_ms: number;
  id_renames: Record<string, string>;
  quarantined_evidence: QuarantinedRecord[];
  dropped_references: string[];
  downgraded_verified_claims: string[];
  broken_dependency_cycles: string[];
  sanitized_prose_timestamps: string[];
  warnings: string[];
}

export function slugifyNodeId(
  raw: string,
  prefix: string,
  index: number,
  used: Set<string>,
  renames: Record<string, string>,
): string {
  let cleaned = (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
  if (!cleaned || !/^[a-z0-9]/.test(cleaned) || cleaned.length < 2) {
    cleaned = `${prefix}_${String(index).padStart(2, "0")}`;
  }
  cleaned = cleaned.slice(0, 60);
  let candidate = cleaned;
  let suffix = 2;
  while (used.has(candidate)) {
    const tail = `_${suffix}`;
    candidate = `${cleaned.slice(0, 60 - tail.length)}${tail}`;
    suffix += 1;
  }
  used.add(candidate);
  if (candidate !== raw) renames[raw] = candidate;
  return candidate;
}

export function slugifyPackageId(title: string, suffix: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const head = base && /^[a-z0-9]/.test(base) ? base : "video";
  return `${head}-${suffix}`.slice(0, 72);
}

function createsCycle(adj: Map<string, string[]>, src: string, target: string): boolean {
  const stack = [target];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node === src) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    const nexts = adj.get(node) || [];
    for (const n of nexts) stack.push(n);
  }
  return false;
}

function filterRefs(
  refs: string[] | undefined,
  mapping: Map<string, string>,
  valid: Set<string>,
  owner: string,
  label: string,
  audit: CompilationAudit,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const ref of refs || []) {
    const mapped = mapping.get(ref) || ref;
    if (valid.has(mapped) && !seen.has(mapped)) {
      out.push(mapped);
      seen.add(mapped);
    } else if (!valid.has(mapped)) {
      audit.dropped_references.push(`${owner}->${label}:${ref}`);
    }
  }
  return out;
}

function safeEpistemic(
  ep: EpistemicStatus | undefined,
  owner: string,
  audit: CompilationAudit,
): EpistemicStatus {
  const value = ep || "model_inference";
  if (value === "independently_verified_fact") {
    audit.downgraded_verified_claims.push(
      `${owner} downgraded independently_verified_fact -> model_inference`,
    );
    return "model_inference";
  }
  return value;
}

function normalizeClaimType(raw: string | undefined): string {
  const allowed = new Set([
    "action_step",
    "tool_or_material",
    "rationale",
    "causal_explanation",
    "terminology",
    "safety",
    "condition",
    "cultural_context",
  ]);
  return raw && allowed.has(raw) ? raw : "action_step";
}

function normalizeUncertaintyCategory(raw: string | undefined): string {
  const allowed = new Set([
    "occlusion",
    "audio_clarity",
    "terminology_ambiguity",
    "unspoken_tacit_step",
    "sampling_limitation",
    "missing_prerequisite",
    "missing_intermediate_step",
    "cultural_context_unknown",
    "other",
  ]);
  return raw && allowed.has(raw) ? raw : "other";
}

function normalizeDepType(raw: string | undefined): string {
  const allowed = new Set(["prerequisite", "sequential", "conditional", "material_state"]);
  return raw && allowed.has(raw) ? raw : "sequential";
}

function normalizeSeverity(raw: string | undefined): "caution" | "warning" | "critical" {
  return raw === "warning" || raw === "critical" ? raw : "caution";
}

function normalizeTransitionType(raw: string | undefined): string {
  const allowed = new Set(["retry_current", "return_to_earlier_step", "branch_alternative"]);
  return raw && allowed.has(raw) ? raw : "retry_current";
}

export function attachExtraTranslationsToPackage(
  pkg: Record<string, unknown>,
  bundles: ExtraTranslationBundle[],
): void {
  if (bundles.length === 0) return;
  const avail = (pkg.available_languages || []) as string[];
  for (const b of bundles) {
    if (!b.language || avail.includes(b.language)) continue;
    avail.push(b.language);
    const prov = {
      generator_type: "model",
      model_id: b.model_id,
      prompt_version: b.prompt_version || EXTRACTION_SPEC.prompt_version,
      created_at: b.created_at,
      review_status: "unreviewed",
      reviewer_note: "Automated model translation; requires bilingual review.",
    };
    const putTr = (loc: { translations: Record<string, unknown> } | undefined, text?: string) => {
      if (!loc || !text) return;
      loc.translations[b.language] = {
        language: b.language,
        literal_translation: text,
        technical_meaning: text,
        visual_context_notes: null,
        ambiguities: [],
        provenance: prov,
      };
    };
    const task = pkg.task as {
      title: { translations: Record<string, unknown> };
      description: { translations: Record<string, unknown> };
      safety_considerations: Array<{ safety_id: string; description: { translations: Record<string, unknown> } }>;
    };
    putTr(task.title, b.task_title);
    putTr(task.description, b.task_description);
    for (const s of (pkg.stages || []) as Array<{ stage_id: string; title: { translations: Record<string, unknown> } }>) {
      putTr(s.title, b.stage_titles?.[s.stage_id]);
    }
    for (const a of (pkg.actions || []) as Array<{
      action_id: string;
      title: { translations: Record<string, unknown> };
      instruction: { translations: Record<string, unknown> };
      claims: Array<{ claim_id: string; statement: { translations: Record<string, unknown> } }>;
    }>) {
      putTr(a.title, b.action_titles?.[a.action_id]);
      putTr(a.instruction, b.action_instructions?.[a.action_id]);
      for (const c of a.claims || []) {
        putTr(c.statement, b.claim_statements?.[c.claim_id]);
      }
    }
    for (const sf of task.safety_considerations || []) {
      putTr(sf.description, b.safety_descriptions?.[sf.safety_id]);
    }
  }
  pkg.available_languages = avail;
}

export function buildAppPackageViewFromPackage(
  pkg: Record<string, unknown>,
  extraSourceKind: "published_extraction" | "synthetic_fixture" = "published_extraction",
): { appPackageView: Record<string, unknown>; libraryEntry: Record<string, unknown> } {
  const evidence = (pkg.evidence || []) as Array<Record<string, unknown>>;
  const stages = (pkg.stages || []) as Array<Record<string, unknown>>;
  const actions = (pkg.actions || []) as Array<Record<string, unknown>>;
  const task = pkg.task as Record<string, unknown>;
  const uncertainties = (pkg.uncertainties || []) as Array<Record<string, unknown>>;
  const conflicts = (pkg.conflicts || []) as Array<Record<string, unknown>>;
  const quarantined = (pkg.quarantined_evidence || []) as Array<Record<string, unknown>>;
  const sourceMedia = (pkg.source_media || []) as Array<Record<string, unknown>>;
  const availLangs = (pkg.available_languages || ["en"]) as string[];
  const sourceLang = String(pkg.source_language || "en");

  const evById = new Map<string, Record<string, unknown>>();
  const evToActions = new Map<string, string[]>();
  const evToClaims = new Map<string, string[]>();
  for (const ev of evidence) {
    const eid = String(ev.evidence_id);
    evById.set(eid, ev);
    evToActions.set(eid, []);
    evToClaims.set(eid, []);
  }

  const claimCounts: Record<string, number> = {};
  for (const clm of (task.material_claims || []) as Array<Record<string, unknown>>) {
    const ep = String(clm.epistemic_status);
    claimCounts[ep] = (claimCounts[ep] || 0) + 1;
    for (const eid of (clm.evidence_ids || []) as string[]) {
      evToClaims.get(eid)?.push(String(clm.claim_id));
    }
  }
  for (const act of actions) {
    const aid = String(act.action_id);
    for (const eid of (act.evidence_ids || []) as string[]) {
      const list = evToActions.get(eid);
      if (list && !list.includes(aid)) list.push(aid);
    }
    for (const clm of (act.claims || []) as Array<Record<string, unknown>>) {
      const ep = String(clm.epistemic_status);
      claimCounts[ep] = (claimCounts[ep] || 0) + 1;
      for (const eid of (clm.evidence_ids || []) as string[]) {
        evToClaims.get(eid)?.push(String(clm.claim_id));
      }
    }
  }

  const stageById = new Map<string, Record<string, unknown>>();
  for (const s of stages) stageById.set(String(s.stage_id), s);
  const orderedActions = [...actions].sort((a, b) => {
    const soA = Number(stageById.get(String(a.stage_id))?.order || 0);
    const soB = Number(stageById.get(String(b.stage_id))?.order || 0);
    if (soA !== soB) return soA - soB;
    const aoA = Number(a.order || 0);
    const aoB = Number(b.order || 0);
    if (aoA !== aoB) return aoA - aoB;
    return String(a.action_id).localeCompare(String(b.action_id));
  });

  const outline = orderedActions.map((act) => {
    const stage = stageById.get(String(act.stage_id))!;
    const linkedEvs = ((act.evidence_ids || []) as string[])
      .map((id) => evById.get(id))
      .filter((x): x is Record<string, unknown> => Boolean(x));
    const firstEv = linkedEvs.reduce<Record<string, unknown> | null>(
      (best, cur) => (!best || Number(cur.start_ms) < Number(best.start_ms) ? cur : best),
      null,
    );
    const deps = ((act.dependencies || []) as Array<{ depends_on_action_id: string }>).map(
      (d) => d.depends_on_action_id,
    );
    const recs = ((act.recovery_transitions || []) as Array<{ target_action_id: string }>).map(
      (t) => t.target_action_id,
    );
    return {
      stage_id: stage.stage_id,
      stage_order: stage.order,
      stage_title: stage.title,
      action_id: act.action_id,
      action_order: act.order,
      action_title: act.title,
      instruction: act.instruction,
      epistemic_status: act.epistemic_status,
      claims: act.claims || [],
      depends_on_action_ids: deps,
      recovery_target_action_ids: recs,
      evidence_ids: act.evidence_ids || [],
      uncertainty_ids: act.uncertainty_ids || [],
      first_timestamp_ms: firstEv ? firstEv.start_ms : null,
      first_media_id: firstEv ? firstEv.media_id : null,
    };
  });

  const checkpoints = orderedActions.map((act) => {
    const completionCues = (
      (act.completion_conditions || []) as Array<{ observable_cues?: string[] }>
    ).flatMap((c) => c.observable_cues || []);
    return {
      checkpoint_id: `chk_${act.action_id}`,
      action_id: act.action_id,
      prompt_text: act.instruction,
      completion_cues: completionCues,
      status: "pending",
      attempt_count: 0,
      learner_note: null,
    };
  });

  const sortedEvs = [...evidence].sort((a, b) => {
    const mCmp = String(a.media_id).localeCompare(String(b.media_id));
    if (mCmp !== 0) return mCmp;
    const sCmp = Number(a.start_ms) - Number(b.start_ms);
    if (sCmp !== 0) return sCmp;
    return String(a.evidence_id).localeCompare(String(b.evidence_id));
  });

  const mediaCues = sortedEvs.map((ev) => {
    const sLbl = formatMsToMmss(Number(ev.start_ms));
    const eLbl = formatMsToMmss(Number(ev.end_ms));
    const obs = String(ev.visual_observation || "");
    return {
      cue_id: `cue_${ev.evidence_id}`,
      media_id: ev.media_id,
      start_ms: ev.start_ms,
      end_ms: ev.end_ms,
      start_label: sLbl,
      end_label: eLbl,
      label: String(ev.english_gloss || obs.slice(0, 80)),
      epistemic_status: ev.epistemic_status,
      linked_action_ids: evToActions.get(String(ev.evidence_id)) || [],
    };
  });

  const evidenceExplorer = sortedEvs.map((ev) => {
    const sLbl = formatMsToMmss(Number(ev.start_ms));
    const eLbl = formatMsToMmss(Number(ev.end_ms));
    return {
      evidence_id: ev.evidence_id,
      media_id: ev.media_id,
      start_ms: ev.start_ms,
      end_ms: ev.end_ms,
      timestamp_label: `${sLbl}–${eLbl}`,
      modality: ev.modality,
      epistemic_status: ev.epistemic_status,
      excerpt_type: ev.excerpt_type || "none",
      speaker_label: ev.speaker_label ?? null,
      source_excerpt: ev.source_excerpt ?? null,
      english_gloss: ev.english_gloss ?? null,
      translations: (ev.translations as Record<string, unknown>) || {},
      visual_observation: ev.visual_observation,
      verification_source: ev.verification_source ?? null,
      linked_action_ids: evToActions.get(String(ev.evidence_id)) || [],
      linked_claim_ids: evToClaims.get(String(ev.evidence_id)) || [],
    };
  });

  const languages = availLangs.map((code) => ({
    code,
    is_source: code === sourceLang,
    display_label: LANGUAGE_LABELS[code] || code,
  }));

  const unresolvedUncIds = uncertainties
    .filter((u) => u.resolution_status === "unresolved")
    .map((u) => String(u.uncertainty_id));
  const unresolvedConfCount = conflicts.filter((c) => c.resolution_status === "unresolved").length;
  const reviewRecord = (pkg.human_review || { status: "unreviewed", reviewers: [] }) as Record<
    string,
    unknown
  >;

  const appPackageView: Record<string, unknown> = {
    contract_version: "1.0.0",
    package_id: pkg.package_id,
    schema_version: pkg.schema_version,
    title: task.title,
    description: task.description,
    source_media: sourceMedia,
    languages,
    safety_considerations: task.safety_considerations || [],
    procedure_outline: outline,
    media_cues: mediaCues,
    evidence_explorer: evidenceExplorer,
    glossary: pkg.terminology || [],
    uncertainties,
    conflicts,
    quarantined_evidence: quarantined,
    review_summary: {
      overall_status: reviewRecord.status || "unreviewed",
      review_record: reviewRecord,
      unresolved_uncertainty_count: unresolvedUncIds.length,
      unresolved_conflict_count: unresolvedConfCount,
      quarantined_evidence_count: quarantined.length,
      claim_epistemic_counts: claimCounts,
    },
    initial_coaching_state: {
      session_id: `session_${pkg.package_id}`,
      package_id: pkg.package_id,
      active_language: availLangs[0],
      current_action_id: outline[0]?.action_id ?? null,
      mode: "guided_review",
      checkpoints,
      open_uncertainty_ids: unresolvedUncIds,
    },
    transcript: pkg.transcript ?? null,
  };

  const libraryEntry: Record<string, unknown> = {
    package_id: pkg.package_id,
    schema_version: pkg.schema_version,
    source_kind: extraSourceKind,
    title: task.title,
    description: task.description,
    languages,
    source_media_count: sourceMedia.length,
    action_count: outline.length,
    evidence_count: evidenceExplorer.length,
    uncertainty_count: unresolvedUncIds.length,
    conflict_count: unresolvedConfCount,
    review_status: reviewRecord.status || "unreviewed",
    claim_epistemic_counts: claimCounts,
    ...(pkg.transcript
      ? {
          transcript_segment_count: (((pkg.transcript as Record<string, unknown>).segments || []) as unknown[])
            .length,
        }
      : {}),
  };

  return { appPackageView, libraryEntry };
}

export function compileDraftToPackageAndView(
  draft: WireDraftPackage,
  mediaMeta: IngestMediaMetadata,
  runProv: RunProvenanceInput,
  options: {
    packageId: string;
    sourceLanguageOverride?: string | null;
    targetLanguageOverride?: string | null;
    extraTranslations?: ExtraTranslationBundle[];
    clipOffsetMs?: number;
    clipDurationMs?: number;
  },
): {
  knowledgePackage: Record<string, unknown>;
  appPackageView: Record<string, unknown>;
  libraryEntry: Record<string, unknown>;
  audit: CompilationAudit;
} {
  const sourceDurationMs = Math.round(mediaMeta.duration_seconds * 1000);
  const clipOffsetMs = options.clipOffsetMs ?? 0;
  const clipDurationMs = options.clipDurationMs ?? sourceDurationMs - clipOffsetMs;
  const nowIso = runProv.timestamp_utc || new Date().toISOString();

  const audit: CompilationAudit = {
    clip_offset_ms: clipOffsetMs,
    clip_duration_ms: clipDurationMs,
    id_renames: {},
    quarantined_evidence: [],
    dropped_references: [],
    downgraded_verified_claims: [],
    broken_dependency_cycles: [],
    sanitized_prose_timestamps: [],
    warnings: [],
  };

  const srcLang =
    options.sourceLanguageOverride && options.sourceLanguageOverride !== "auto"
      ? options.sourceLanguageOverride
      : draft.source_language || "und";
  const tgtLang = options.targetLanguageOverride || draft.target_language || "en";
  const availLangs = tgtLang === srcLang ? [srcLang] : [srcLang, tgtLang];

  const txProv = {
    generator_type: "model",
    model_id: runProv.model_id,
    prompt_version: runProv.prompt_version,
    created_at: nowIso,
    review_status: "unreviewed",
    reviewer_note: "Automated model output; requires bilingual and domain-expert review.",
  };

  const sanitize = (text: string, evIds: string[], owner: string): string => {
    const res = detectAndReplaceProseTimestamps(text, evIds);
    if (res.replaced.length > 0) {
      audit.sanitized_prose_timestamps.push(`${owner}:${JSON.stringify(res.replaced)}`);
    }
    return res.text;
  };

  const compileText = (w: WireLocalizedText, owner: string, evIds: string[]) => {
    const src = sanitize((w.source_text || "").trim() || "(unspecified)", evIds, owner);
    const lit = sanitize(
      (w.english_literal || "").trim() || "(no literal translation returned)",
      evIds,
      owner,
    );
    const tech = sanitize((w.english_technical || "").trim() || lit, evIds, owner);
    const vis = w.visual_context_notes ? sanitize(w.visual_context_notes, evIds, owner) : null;
    return {
      source_language: srcLang,
      source_text: src,
      translations: {
        [tgtLang]: {
          language: tgtLang,
          literal_translation: lit,
          technical_meaning: tech,
          visual_context_notes: vis,
          ambiguities: Array.isArray(w.ambiguities) ? w.ambiguities : [],
          provenance: txProv,
        },
      },
    };
  };

  const compileSimpleText = (srcRaw: string, enRaw: string, owner: string, evIds: string[]) => {
    const src = sanitize((srcRaw || "").trim() || "(unspecified)", evIds, owner);
    const eng = sanitize((enRaw || "").trim() || src, evIds, owner);
    return {
      source_language: srcLang,
      source_text: src,
      translations: {
        [tgtLang]: {
          language: tgtLang,
          literal_translation: eng,
          technical_meaning: eng,
          visual_context_notes: null,
          ambiguities: [],
          provenance: txProv,
        },
      },
    };
  };

  // Evidence with strict timestamp parsing & quarantine (never clamped).
  const usedEv = new Set<string>();
  const evMap = new Map<string, string>();
  const evidenceRecords: Array<Record<string, unknown>> = [];
  const quarantined: QuarantinedRecord[] = [];
  (draft.evidence || []).forEach((ev, i) => {
    try {
      const [startMs, endMs] = parseAndValidateRange(ev.start_time, ev.end_time, {
        clipOffsetMs,
        clipDurationMs,
        sourceDurationMs,
        toleranceMs: 500,
      });
      const newId = slugifyNodeId(ev.evidence_id, "ev", i + 1, usedEv, audit.id_renames);
      evMap.set(ev.evidence_id, newId);
      evidenceRecords.push({
        evidence_id: newId,
        media_id: mediaMeta.media_id,
        start_ms: startMs,
        end_ms: endMs,
        modality: ev.modality || "audiovisual",
        epistemic_status: safeEpistemic(ev.epistemic_status, `evidence:${newId}`, audit),
        source_excerpt: ev.source_excerpt ?? null,
        excerpt_type: ev.excerpt_type || "none",
        speaker_label: ev.speaker_label ?? null,
        visual_observation: sanitize(
          ev.visual_observation || "(no visual observation provided)",
          [newId],
          `evidence:${newId}`,
        ),
        english_gloss: ev.english_gloss ? sanitize(ev.english_gloss, [newId], `evidence:${newId}`) : null,
        translations: {},
        derivative_clip_id: null,
        verification_source: null,
      });
    } catch (err) {
      const q: QuarantinedRecord = {
        raw_evidence_id: ev.evidence_id || `raw_ev_${i + 1}`,
        start_raw: String(ev.start_time ?? ""),
        end_raw: String(ev.end_time ?? ""),
        reason: err instanceof Error ? err.message : String(err),
        window_id: "full",
        visual_observation: ev.visual_observation ?? null,
        source_excerpt: ev.source_excerpt ?? null,
      };
      quarantined.push(q);
      audit.quarantined_evidence.push(q);
    }
  });
  const validEv = new Set<string>(evMap.values());

  const usedStages = new Set<string>();
  const stageMap = new Map<string, string>();
  (draft.stages || []).forEach((st, i) => {
    stageMap.set(st.stage_id, slugifyNodeId(st.stage_id, "stage", i + 1, usedStages, audit.id_renames));
  });
  if (stageMap.size === 0) {
    throw new Error("Extraction returned zero stages.");
  }
  const defaultStageId = [...stageMap.values()][0];

  const usedActions = new Set<string>();
  const actionMap = new Map<string, string>();
  (draft.actions || []).forEach((a, i) => {
    actionMap.set(a.action_id, slugifyNodeId(a.action_id, "action", i + 1, usedActions, audit.id_renames));
  });
  if (actionMap.size === 0) {
    throw new Error("Extraction returned zero actions.");
  }

  const usedTerms = new Set<string>();
  const termMap = new Map<string, string>();
  (draft.terminology || []).forEach((t, i) => {
    termMap.set(t.term_id, slugifyNodeId(t.term_id, "term", i + 1, usedTerms, audit.id_renames));
  });

  const usedUnc = new Set<string>();
  const uncMap = new Map<string, string>();
  (draft.uncertainties || []).forEach((u, i) => {
    uncMap.set(u.uncertainty_id, slugifyNodeId(u.uncertainty_id, "unc", i + 1, usedUnc, audit.id_renames));
  });
  const validUnc = new Set<string>(uncMap.values());

  const usedClaims = new Set<string>();
  const usedSafety = new Set<string>();
  const usedTrans = new Set<string>();
  const usedSub = new Set<string>();

  const compileClaims = (items: WireClaim[] | undefined, prefix: string) =>
    (items || []).map((clm, i) => {
      const cid = slugifyNodeId(clm.claim_id, prefix, i + 1, usedClaims, audit.id_renames);
      const cEvs = filterRefs(clm.evidence_ids, evMap, validEv, cid, "ev", audit);
      return {
        claim_id: cid,
        claim_type: normalizeClaimType(clm.claim_type),
        statement: compileSimpleText(clm.statement_source, clm.statement_english, cid, cEvs),
        epistemic_status: safeEpistemic(clm.epistemic_status, `claim:${cid}`, audit),
        evidence_ids: cEvs,
        verification_source: null,
        uncertainty_note: clm.uncertainty_note ?? null,
      };
    });

  const stageToActions = new Map<string, string[]>();
  for (const sid of stageMap.values()) stageToActions.set(sid, []);
  const compiledActions: Array<Record<string, unknown>> = [];
  const adj = new Map<string, string[]>();

  for (const act of draft.actions) {
    const aid = actionMap.get(act.action_id)!;
    let sid = stageMap.get(act.stage_id);
    if (!sid) {
      sid = defaultStageId;
      audit.warnings.push(`action:${aid} referenced unknown stage '${act.stage_id}'; mapped to '${sid}'.`);
    }
    stageToActions.get(sid)!.push(aid);

    const actEvs = filterRefs(act.evidence_ids, evMap, validEv, aid, "ev", audit);
    const actUncs = filterRefs(act.uncertainty_ids, uncMap, validUnc, aid, "unc", audit);
    const startConds = (act.starting_conditions || []).map((c, i) => ({
      condition_id: slugifyNodeId(c.condition_id, "cond", i + 1, usedSub, audit.id_renames),
      description: compileSimpleText(c.description, c.description, aid, actEvs),
      observable_cues: c.observable_cues || [],
      evidence_ids: filterRefs(c.evidence_ids, evMap, validEv, aid, "ev", audit),
      epistemic_status: safeEpistemic(c.epistemic_status, `cond:${aid}`, audit),
    }));
    const doneConds = (act.completion_conditions || []).map((c, i) => ({
      condition_id: slugifyNodeId(c.condition_id, "done", i + 1, usedSub, audit.id_renames),
      description: compileSimpleText(c.description, c.description, aid, actEvs),
      observable_cues: c.observable_cues || [],
      evidence_ids: filterRefs(c.evidence_ids, evMap, validEv, aid, "ev", audit),
      epistemic_status: safeEpistemic(c.epistemic_status, `done:${aid}`, audit),
    }));

    const decisionPoints = (act.decision_points || [])
      .filter((dp) => (dp.branches || []).length > 0)
      .map((dp, i) => {
        const dpId = slugifyNodeId(dp.decision_id, "dp", i + 1, usedSub, audit.id_renames);
        const dpEvs = filterRefs(dp.evidence_ids, evMap, validEv, dpId, "ev", audit);
        const branches = (dp.branches || []).map((br, j) => {
          const target = br.target_action_id ? actionMap.get(br.target_action_id) || null : null;
          if (br.target_action_id && !target) {
            audit.dropped_references.push(`${dpId}->target_action_id:${br.target_action_id}`);
          }
          const brEvs = filterRefs(br.evidence_ids, evMap, validEv, dpId, "ev", audit);
          return {
            branch_id: slugifyNodeId(br.branch_id, "br", j + 1, usedSub, audit.id_renames),
            label: compileSimpleText(br.label, br.label, dpId, brEvs.length ? brEvs : dpEvs),
            condition_summary: compileSimpleText(
              br.condition_summary,
              br.condition_summary,
              dpId,
              brEvs.length ? brEvs : dpEvs,
            ),
            target_action_id: target,
            technique_name: br.technique_name ?? null,
            evidence_ids: brEvs,
          };
        });
        return {
          decision_id: dpId,
          prompt: compileSimpleText(dp.prompt, dp.prompt, dpId, dpEvs),
          branches,
          evidence_ids: dpEvs,
          epistemic_status: safeEpistemic(dp.epistemic_status, `dp:${dpId}`, audit),
        };
      });

    const errors = (act.common_errors || []).map((e, i) => ({
      error_id: slugifyNodeId(e.error_id, "err", i + 1, usedSub, audit.id_renames),
      description: compileSimpleText(e.description, e.description, aid, actEvs),
      recovery_path: compileSimpleText(e.recovery_path, e.recovery_path, aid, actEvs),
      evidence_ids: filterRefs(e.evidence_ids, evMap, validEv, aid, "ev", audit),
      epistemic_status: safeEpistemic(e.epistemic_status, `err:${aid}`, audit),
    }));

    const recTransitions: Array<Record<string, unknown>> = [];
    (act.recovery_transitions || []).forEach((tr, i) => {
      const target = actionMap.get(tr.target_action_id);
      if (!target) {
        audit.dropped_references.push(`${aid}->recovery_target:${tr.target_action_id}`);
        return;
      }
      const trId = slugifyNodeId(tr.transition_id, "rec", i + 1, usedTrans, audit.id_renames);
      const trEvs = filterRefs(tr.evidence_ids, evMap, validEv, trId, "ev", audit);
      recTransitions.push({
        transition_id: trId,
        trigger_condition: compileSimpleText(
          tr.trigger_source,
          tr.trigger_english,
          trId,
          trEvs.length ? trEvs : actEvs,
        ),
        target_action_id: target,
        transition_type: normalizeTransitionType(tr.transition_type),
        max_recommended_retries: tr.max_recommended_retries && tr.max_recommended_retries >= 1
          ? tr.max_recommended_retries
          : null,
        evidence_ids: trEvs,
        epistemic_status: safeEpistemic(tr.epistemic_status, `rec:${trId}`, audit),
      });
    });

    const deps: Array<Record<string, unknown>> = [];
    const depTargets: string[] = [];
    for (const dep of act.dependencies || []) {
      const target = actionMap.get(dep.depends_on_action_id);
      if (!target || target === aid) {
        audit.dropped_references.push(`${aid}->depends_on:${dep.depends_on_action_id}`);
        continue;
      }
      if (createsCycle(adj, aid, target)) {
        audit.broken_dependency_cycles.push(`${aid}->${target}`);
        continue;
      }
      deps.push({
        depends_on_action_id: target,
        dependency_type: normalizeDepType(dep.dependency_type),
        rationale: dep.rationale ?? null,
      });
      depTargets.push(target);
    }
    adj.set(aid, depTargets);

    compiledActions.push({
      action_id: aid,
      stage_id: sid,
      order: Math.max(1, Number(act.order) || 1),
      title: compileText(act.title, aid, actEvs),
      instruction: compileText(act.instruction, aid, actEvs),
      claims: compileClaims(act.claims, "clm"),
      starting_conditions: startConds,
      completion_conditions: doneConds,
      dependencies: deps,
      recovery_transitions: recTransitions,
      decision_points: decisionPoints,
      common_errors: errors,
      evidence_ids: actEvs,
      uncertainty_ids: actUncs,
      epistemic_status: safeEpistemic(act.epistemic_status, `action:${aid}`, audit),
      verification_source: null,
    });
  }

  const compiledStages = draft.stages
    .map((st) => {
      const sid = stageMap.get(st.stage_id)!;
      const owned = stageToActions.get(sid) || [];
      if (owned.length === 0) {
        audit.warnings.push(`stage:${sid} had no actions attached and was omitted.`);
        return null;
      }
      return {
        stage_id: sid,
        order: Math.max(1, Number(st.order) || 1),
        title: compileText(st.title, sid, []),
        summary: compileSimpleText(st.summary, st.summary, sid, []),
        action_ids: owned,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const compiledTerms = (draft.terminology || []).map((t) => {
    const tid = termMap.get(t.term_id)!;
    const tEvs = filterRefs(t.evidence_ids, evMap, validEv, tid, "ev", audit);
    return {
      term_id: tid,
      source_language: srcLang,
      source_term: t.source_term,
      literal_translation: t.literal_translation || t.source_term,
      technical_equivalent: t.technical_equivalent || t.literal_translation || t.source_term,
      visual_context: t.visual_context ? sanitize(t.visual_context, tEvs, tid) : null,
      evidence_ids: tEvs,
      uncertainty_note: t.uncertainty_note ?? null,
      review_status: "unreviewed",
    };
  });

  const validNodes = new Set<string>([
    ...compiledStages.map((s) => s.stage_id),
    ...actionMap.values(),
    ...validEv,
    ...termMap.values(),
  ]);
  const nodeMap = new Map<string, string>([
    ...stageMap.entries(),
    ...actionMap.entries(),
    ...evMap.entries(),
    ...termMap.entries(),
  ]);

  const compiledUnc = (draft.uncertainties || []).map((u) => {
    const uid = uncMap.get(u.uncertainty_id)!;
    const uEvs = filterRefs(u.evidence_ids, evMap, validEv, uid, "ev", audit);
    return {
      uncertainty_id: uid,
      category: normalizeUncertaintyCategory(u.category),
      question: sanitize(u.question, uEvs, uid),
      why_unresolved: sanitize(u.why_unresolved, uEvs, uid),
      related_node_ids: filterRefs(u.related_node_ids, nodeMap, validNodes, uid, "node", audit),
      evidence_ids: uEvs,
      resolution_status: "unresolved",
      resolution_note: null,
    };
  });

  const materialClaims = compileClaims(draft.task.material_claims, "mclm");
  const safetyNotes = (draft.task.safety_considerations || []).map((s, i) => {
    const sId = slugifyNodeId(s.safety_id, "safe", i + 1, usedSafety, audit.id_renames);
    const sEvs = filterRefs(s.evidence_ids, evMap, validEv, sId, "ev", audit);
    return {
      safety_id: sId,
      description: compileSimpleText(s.description_source, s.description_english, sId, sEvs),
      severity: normalizeSeverity(s.severity),
      evidence_ids: sEvs,
      epistemic_status: safeEpistemic(s.epistemic_status, `safe:${sId}`, audit),
      verification_source: null,
    };
  });

  const objectives =
    (draft.task.objectives || []).length > 0
      ? draft.task.objectives.map((o) => compileSimpleText(o, o, "task_obj", []))
      : [compileText(draft.task.title, "task_obj", [])];

  const sourceMediaRecord = {
    media_id: mediaMeta.media_id,
    title: mediaMeta.title,
    creator: mediaMeta.creator,
    attribution_text: mediaMeta.attribution_text,
    source_url: mediaMeta.source_url,
    download_url: mediaMeta.download_url,
    sha256: mediaMeta.sha256,
    sha1_upstream: null,
    license_id: mediaMeta.license_id,
    license_url: mediaMeta.license_url,
    media_format: mediaMeta.mime_type,
    duration_seconds: mediaMeta.duration_seconds,
    width: mediaMeta.width ?? null,
    height: mediaMeta.height ?? null,
    audio_present: mediaMeta.audio_present,
    audio_languages_observed: mediaMeta.audio_present ? [srcLang] : [],
    provenance_notes: mediaMeta.provenance_notes,
    third_party_rights_notes: mediaMeta.third_party_rights_notes,
  };

  const knowledgePackage: Record<string, unknown> = {
    package_id: options.packageId,
    schema_version: "1.1.0",
    revision: 1,
    created_at: nowIso,
    source_media: [sourceMediaRecord],
    source_language: srcLang,
    available_languages: availLangs,
    task: {
      title: compileText(draft.task.title, "task_title", []),
      description: compileText(draft.task.description, "task_desc", []),
      objectives,
      prerequisites: (draft.task.prerequisites || []).map((p) =>
        compileSimpleText(p, p, "task_pre", []),
      ),
      required_materials: (draft.task.required_materials || []).map((m) =>
        compileSimpleText(m, m, "task_mat", []),
      ),
      material_claims: materialClaims,
      safety_considerations: safetyNotes,
      domain_tags: draft.task.domain_tags || [],
    },
    stages: compiledStages,
    actions: compiledActions,
    terminology: compiledTerms,
    evidence: evidenceRecords,
    uncertainties: compiledUnc,
    conflicts: [],
    quarantined_evidence: quarantined,
    assembly_metadata: {
      mode: "full_video",
      window_count: 1,
      overlap_seconds: 0.0,
      quarantined_evidence_count: quarantined.length,
      merged_duplicate_evidence_count: 0,
      merged_duplicate_action_count: 0,
      detected_gap_count: 0,
      detected_source_languages: [srcLang],
      segment_manifest_refs: [
        {
          window_id: "full",
          media_id: mediaMeta.media_id,
          derivative_clip_id: null,
          clip_offset_ms: clipOffsetMs,
          clip_duration_ms: clipDurationMs,
        },
      ],
    },
    human_review: {
      status: "unreviewed",
      reviewers: [],
      last_reviewed_at: null,
      notes:
        "Extracted via KnowRelay Create Knowledge Package workflow using the canonical strict-timestamp schema. Requires human bilingual and domain review.",
    },
    inference_provenance: [
      {
        run_id: runProv.run_id,
        provider: "gemini_direct",
        model_id: runProv.model_id,
        prompt_version: runProv.prompt_version,
        video_fps: runProv.video_fps,
        media_resolution: runProv.media_resolution,
        input_tokens: runProv.input_tokens,
        output_tokens: runProv.output_tokens,
        thinking_tokens: runProv.thinking_tokens,
        estimated_cost_usd: runProv.estimated_cost_usd,
        latency_ms: runProv.latency_ms,
        timestamp_utc: nowIso,
        verified_against_ground_truth: false,
      },
    ],
  };

  if (options.extraTranslations && options.extraTranslations.length > 0) {
    attachExtraTranslationsToPackage(knowledgePackage, options.extraTranslations);
  }

  const { appPackageView, libraryEntry } = buildAppPackageViewFromPackage(
    knowledgePackage,
    "published_extraction",
  );
  return { knowledgePackage, appPackageView, libraryEntry, audit };
}
