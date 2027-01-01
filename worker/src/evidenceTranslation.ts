import { evidenceTranslationOutputTokens } from "./extraction.ts";

/**
 * Faithful transcript translations for Beyond the Transcript.
 *
 * Shared by the Worker's owner-authorized persisted translation workflow, the
 * ingestion pipeline, and offline maintenance tools. Prompts preserve source
 * wording, ambiguity, incomplete speech, repetitions, and deictic references
 * ("here", "like this") while allowing justified domain vocabulary when the
 * spoken transcript itself invokes that domain. Context-enhanced procedural
 * interpretation is kept in a separate field, never substituted for speech.
 */

export const EVIDENCE_TRANSLATION_PROMPT_VERSION = "evidence-translation-v2";

export interface EvidenceTranslationEntry {
  language: string;
  literal_translation?: string | null;
  procedural_interpretation?: string | null;
  visual_observation?: string | null;
  why_video_matters?: string | null;
  ambiguities?: string[];
  provenance?: {
    generator_type: "model" | "human";
    model_id?: string | null;
    prompt_version?: string | null;
    created_at: string;
    review_status:
      | "unreviewed"
      | "preliminary_self_review"
      | "bilingual_reviewed"
      | "domain_expert_verified";
    reviewer_note?: string | null;
  } | null;
}

export interface EvidenceForTranslation {
  evidence_id: string;
  modality?: string;
  excerpt_type?: string;
  source_excerpt?: string | null;
  visual_observation?: string | null;
  linked_action_ids?: string[];
}

export interface EvidenceTranslationInputItem {
  id: string;
  source_excerpt: string | null;
  visual_observation: string;
  why_video_matters: string | null;
}

export const EVIDENCE_TRANSLATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          literal_translation: { type: "STRING" },
          procedural_interpretation: { type: "STRING" },
          visual_observation: { type: "STRING" },
          why_video_matters: { type: "STRING" },
          ambiguities: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
        },
        required: [
          "id",
          "literal_translation",
          "procedural_interpretation",
          "visual_observation",
          "why_video_matters",
        ],
      },
    },
  },
  required: ["items"],
} as const;

const DEICTIC_RE =
  /\b(aqui|ali|lá|assim|desse jeito|olha|ó|tá vendo|esse|essa|isto|isso|here|there|like this|this way|look|watch|see)\b/i;

const VISUAL_RULES: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(align|angle|adjacent|flush|parallel|diagonal|thickness|diameter|caliper|center|edge|margin|corner|headroom|slack|opposite|symmetric|matched?)\b/i,
    reason: "Shows exact spatial geometry, angle, or alignment that words alone leave vague.",
  },
  {
    pattern:
      /\b(knife|shears|blade|razor|scraper|rib|tool|bevel|slice|carv|split|snip|drag|scrape|press)\b/i,
    reason: "Captures how the tool is gripped, angled, and drawn across the material.",
  },
  {
    pattern:
      /\b(hand|finger|thumb|palm|grip|support|hold|pinch|curl|stabilize|steady|brace|press)\b/i,
    reason: "Reveals hand placement, stabilizing support, or finger positioning omitted from speech.",
  },
  {
    pattern:
      /\b(inspect|check|compare|examine|look|smooth|ready|verify|shows? completed|displays?)\b/i,
    reason: "Documents what visual state the demonstrator inspects before moving forward.",
  },
  {
    pattern:
      /\b(bag|sleeve|tape|ribbon|wrap|pouch|sheet|paper|clay|branch|stem|scion|rootstock|budstick|fold|crease|tear|roll|massage|slide)\b/i,
    reason: "Shows exact orientation and placement of the working material.",
  },
];

/** Mirrors app/src/lib/tacit.ts classification so translation prompts match UI reasons. */
export function computeWhyVideoMatters(ev: EvidenceForTranslation): string | null {
  const vis = (ev.visual_observation || "").trim();
  if (!vis || vis.length < 24) return null;
  if (
    /\b(title screen|credit slide|green title|white bold letters)\b/i.test(vis) &&
    (ev.linked_action_ids || []).length === 0
  ) {
    return null;
  }
  const src = (ev.source_excerpt || "").trim();
  const isNonVerbal = ev.modality === "visual" || ev.excerpt_type === "none" || !src;
  const hasDeictic = Boolean(src && DEICTIC_RE.test(src));
  const matchedRule = VISUAL_RULES.find((r) => r.pattern.test(vis));
  if (isNonVerbal) {
    return matchedRule
      ? `No spoken narration here. ${matchedRule.reason}`
      : "Performed silently with no spoken instruction to transcribe.";
  }
  if (hasDeictic) {
    return matchedRule
      ? `Speech points visually (“here / like this / ó”). ${matchedRule.reason}`
      : "Speaker refers directly to what is happening on screen without naming exact positioning.";
  }
  if (matchedRule) return matchedRule.reason;
  return null;
}

export function buildEvidenceTranslationInputItem(
  ev: EvidenceForTranslation,
): EvidenceTranslationInputItem | null {
  const sourceExcerpt = (ev.source_excerpt || "").trim();
  const visualObservation = (ev.visual_observation || "").trim();
  const why = computeWhyVideoMatters(ev);
  return {
    id: String(ev.evidence_id),
    source_excerpt: sourceExcerpt || null,
    visual_observation: visualObservation,
    why_video_matters: why,
  };
}

export function collectEvidenceTranslationInput(
  evidence: EvidenceForTranslation[],
): EvidenceTranslationInputItem[] {
  const items: EvidenceTranslationInputItem[] = [];
  for (const ev of evidence) {
    const item = buildEvidenceTranslationInputItem(ev);
    if (item) items.push(item);
  }
  return items;
}

export function buildEvidenceTranslationPrompt(
  items: EvidenceTranslationInputItem[],
  targetLanguage: string,
): string {
  return `You translate spoken evidence from archival video demonstrations into BCP-47 language \`${targetLanguage}\`.
Separate faithful transcript translation from context-enhanced procedural interpretation.

RULES:
1. \`literal_translation\` = faithful transcript translation of the spoken \`source_excerpt\` ONLY.
   - Preserve the speaker's wording and meaning: ambiguity, hedges, fragments, repetitions, unfinished sentences, colloquial speech, and omitted visual details.
   - Preserve deictic and visual references faithfully ("here", "there", "this one", "like this", "look", "see"). Never invent what a reference points to or add missing visual details.
   - Use natural, accurate vocabulary. Standard domain vocabulary is allowed when the spoken transcript itself clearly invokes that domain and the term faithfully conveys the spoken sense (for example, in a grafting lesson that explicitly says "enxertia" and "garfagem", "grafting" or the accepted domain rendering may be appropriate rather than an obscure literal calque). Do not intentionally degrade translation quality or choose awkward literalisms to manufacture a contrast with multimodal video.
   - Do not replace an ambiguous spoken term with a more confident technical explanation the speaker did not state. If a term is genuinely ambiguous, keep the closest faithful wording and record the ambiguity in \`ambiguities\`.
   - Do not add procedural steps, explanations, facts, or corrections that were not spoken.
   - If no \`source_excerpt\` is present, return an empty string for \`literal_translation\`.
   - If the source excerpt is already in \`${targetLanguage}\`, return it unchanged.
2. \`procedural_interpretation\` = optional concise context-enhanced procedural interpretation for a learner, clearly separate from \`literal_translation\`. It may use the visible/domain context to explain technical intent, but it must never be presented as a verbatim translation. Return an empty string if no enhancement is useful.
3. \`visual_observation\` = faithful translation of the supplied visible-action description into \`${targetLanguage}\`, without adding unseen details.
4. \`why_video_matters\` = faithful translation of the supplied explanation into \`${targetLanguage}\`; return an empty string if none was provided.
5. \`ambiguities\` = short notes in \`${targetLanguage}\` when wording has a genuine translation ambiguity; otherwise [].
6. Keep every \`id\` unchanged and return one item per input id.

Items (JSON):
${JSON.stringify(items)}
`;
}

export function parseEvidenceTranslationPayload(
  raw: {
    items?: Array<{
      id?: string;
      literal_translation?: string;
      procedural_interpretation?: string;
      visual_observation?: string;
      why_video_matters?: string;
      ambiguities?: string[];
    }>;
  },
  language: string,
  modelId: string,
  createdAt: string,
): Record<string, EvidenceTranslationEntry> {
  const out: Record<string, EvidenceTranslationEntry> = Object.create(null);
  const provenance = {
    generator_type: "model" as const,
    model_id: modelId,
    prompt_version: EVIDENCE_TRANSLATION_PROMPT_VERSION,
    created_at: createdAt,
    review_status: "unreviewed" as const,
    reviewer_note:
      "Automated transcript translation with separated procedural interpretation; requires bilingual review.",
  };
  const items = raw && Array.isArray(raw.items) ? raw.items : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id) continue;
    const lit = String(item.literal_translation || "").trim();
    const interp = String(item.procedural_interpretation || "").trim();
    const vis = String(item.visual_observation || "").trim();
    const why = String(item.why_video_matters || "").trim();
    const ambiguities = Array.isArray(item.ambiguities)
      ? item.ambiguities.map((a) => String(a || "").trim()).filter(Boolean)
      : [];
    out[id] = {
      language,
      literal_translation: lit || null,
      procedural_interpretation: interp || null,
      visual_observation: vis || null,
      why_video_matters: why || null,
      ambiguities,
      provenance,
    };
  }
  return out;
}

export function evidenceHasSpokenTranscript(
  ev: Pick<EvidenceForTranslation, "source_excerpt" | "excerpt_type">,
): boolean {
  const src = (ev.source_excerpt || "").trim();
  if (!src) return false;
  return ev.excerpt_type !== "none";
}

export function missingEvidenceTranslationIds(
  evidence: EvidenceForTranslation[],
  language: string,
): string[] {
  const missing: string[] = [];
  for (const ev of evidence) {
    const translations = (
      ev as EvidenceForTranslation & {
        translations?: Record<string, EvidenceTranslationEntry>;
      }
    ).translations;
    const entry = translations?.[language];
    if (evidenceHasSpokenTranscript(ev) && !(entry?.literal_translation || "").trim()) {
      missing.push(ev.evidence_id);
      continue;
    }
    if (!(entry?.visual_observation || "").trim()) {
      missing.push(ev.evidence_id);
      continue;
    }
    const why = computeWhyVideoMatters(ev);
    if (why && !(entry?.why_video_matters || "").trim()) {
      missing.push(ev.evidence_id);
    }
  }
  return [...new Set(missing)];
}

export function collectEvidenceTranslations(
  evidence: Array<
    EvidenceForTranslation & { translations?: Record<string, EvidenceTranslationEntry> }
  >,
  language: string,
): Record<string, EvidenceTranslationEntry> {
  const out: Record<string, EvidenceTranslationEntry> = {};
  for (const ev of evidence) {
    const entry = ev.translations?.[language];
    if (entry) out[ev.evidence_id] = entry;
  }
  return out;
}

function mergeEntryReusingExistingLiteral(
  previous: EvidenceTranslationEntry | undefined,
  next: EvidenceTranslationEntry,
  language: string,
): EvidenceTranslationEntry {
  const existingLiteral = previous?.literal_translation;
  return {
    ...(previous || {}),
    ...next,
    language,
    provenance: previous?.provenance || next.provenance,
    ambiguities: previous?.ambiguities ?? next.ambiguities,
    literal_translation: existingLiteral?.trim() ? existingLiteral : next.literal_translation || null,
    procedural_interpretation:
      previous?.procedural_interpretation || next.procedural_interpretation || null,
    visual_observation:
      previous?.visual_observation || next.visual_observation || null,
    why_video_matters:
      previous?.why_video_matters || next.why_video_matters || null,
  };
}

export function mergeEvidenceTranslationsIntoView(
  view: Record<string, unknown>,
  entries: Record<string, EvidenceTranslationEntry>,
  language: string,
): number {
  const evidence = (view.evidence_explorer || []) as Array<Record<string, unknown>>;
  let updated = 0;
  for (const ev of evidence) {
    const id = String(ev.evidence_id || "");
    const entry = entries[id];
    if (!entry) continue;
    const existing = (ev.translations || {}) as Record<string, EvidenceTranslationEntry>;
    existing[language] = mergeEntryReusingExistingLiteral(
      existing[language],
      entry,
      language,
    );
    ev.translations = existing;
    updated += 1;
  }
  return updated;
}

export function mergeEvidenceTranslationsIntoPackage(
  pkg: Record<string, unknown>,
  entries: Record<string, EvidenceTranslationEntry>,
  language: string,
): number {
  const evidence = (pkg.evidence || []) as Array<Record<string, unknown>>;
  let updated = 0;
  for (const ev of evidence) {
    const id = String(ev.evidence_id || "");
    const entry = entries[id];
    if (!entry) continue;
    const existing = (ev.translations || {}) as Record<string, EvidenceTranslationEntry>;
    existing[language] = mergeEntryReusingExistingLiteral(
      existing[language],
      entry,
      language,
    );
    ev.translations = existing;
    updated += 1;
  }
  return updated;
}

export interface EvidenceTranslationUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

export interface EvidenceTranslationResult {
  entries: Record<string, EvidenceTranslationEntry>;
  usage: EvidenceTranslationUsage;
  usageKnown: boolean;
  createdAt: string;
  ok: boolean;
  complete: boolean;
  missingIds: string[];
  finishReason: string | null;
  error?: string;
}

function emptyUsage(): EvidenceTranslationUsage {
  return { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
}

/**
 * Perform one Gemini translation call and return a metered result even for
 * HTTP failures, malformed/empty outputs, or incomplete item coverage.
 * Never throws for upstream/parse failures so callers can account usage.
 */
export async function requestEvidenceTranslations(opts: {
  evidence: EvidenceForTranslation[];
  targetLanguage: string;
  modelId: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  apiBase?: string;
  nowIso?: string;
  timeoutMs?: number;
}): Promise<EvidenceTranslationResult> {
  const items = collectEvidenceTranslationInput(opts.evidence);
  const createdAt = opts.nowIso || new Date().toISOString();
  const allIds = items.map((item) => item.id);
  if (items.length === 0) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
      createdAt,
      ok: true,
      complete: true,
      missingIds: [],
      finishReason: null,
    };
  }
  const apiBase = opts.apiBase || "https://generativelanguage.googleapis.com/v1beta";
  const prompt = buildEvidenceTranslationPrompt(items, opts.targetLanguage);
  const controller = createAbortTimeout(opts.timeoutMs ?? 60_000);
  let res: Response;
  try {
    res = await opts.fetchImpl(`${apiBase}/models/${encodeURIComponent(opts.modelId)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: EVIDENCE_TRANSLATION_RESPONSE_SCHEMA,
          maxOutputTokens: evidenceTranslationOutputTokens(items.length),
        },
      }),
      signal: controller.signal,
    });
  } catch (err) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: false,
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
  if (!res.ok) {
    return {
      entries: {},
      usage: emptyUsage(),
      usageKnown: res.status >= 400 && res.status < 500,
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason: null,
      error: `evidence_translation_failed_http_${res.status}`,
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
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason: null,
      error: "evidence_translation_invalid_json_response",
    };
  }
  const usageRaw = (data.usageMetadata || {}) as Record<string, unknown>;
  const usage: EvidenceTranslationUsage = {
    inputTokens: Number(usageRaw.promptTokenCount || 0) || 0,
    outputTokens: Number(usageRaw.candidatesTokenCount || 0) || 0,
    thinkingTokens: Number(usageRaw.thoughtsTokenCount || 0) || 0,
  };
  const candidates = (data.candidates || []) as Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  const finishReason = candidates[0]?.finishReason || null;
  const text = (candidates[0]?.content?.parts || [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  if (!text) {
    return {
      entries: {},
      usage,
      usageKnown: Boolean(data.usageMetadata),
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason,
      error: `evidence_translation_empty_output_${finishReason || "unknown"}`,
    };
  }
  let parsed: {
    items?: Array<{
      id?: string;
      literal_translation?: string;
      procedural_interpretation?: string;
      visual_observation?: string;
      why_video_matters?: string;
      ambiguities?: string[];
    }>;
  };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return {
      entries: {},
      usage,
      usageKnown: Boolean(data.usageMetadata),
      createdAt,
      ok: false,
      complete: false,
      missingIds: allIds,
      finishReason,
      error: `evidence_translation_invalid_json_output_${finishReason || "unknown"}`,
    };
  }
  const entries = parseEvidenceTranslationPayload(
    parsed,
    opts.targetLanguage,
    opts.modelId,
    createdAt,
  );
  const missingIds = items
    .filter((item) => {
      const entry = entries[item.id];
      if (!entry) return true;
      if (item.source_excerpt && !(entry.literal_translation || "").trim()) return true;
      if (item.visual_observation && !(entry.visual_observation || "").trim()) return true;
      if (item.why_video_matters && !(entry.why_video_matters || "").trim()) return true;
      return false;
    })
    .map((item) => item.id);
  const complete = missingIds.length === 0;
  const requestedEntries = Object.fromEntries(
    allIds.filter((id) => Object.hasOwn(entries, id)).map((id) => [id, entries[id]]),
  );
  return {
    entries: requestedEntries,
    usage,
    usageKnown: Boolean(data.usageMetadata),
    createdAt,
    ok: true,
    complete,
    missingIds,
    finishReason,
    ...(complete ? {} : { error: "evidence_translation_incomplete_output" }),
  };
}

function createAbortTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}
