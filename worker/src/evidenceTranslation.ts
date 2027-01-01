/**
 * Faithful literal evidence/transcript translations for Beyond the Transcript.
 *
 * Shared by the Worker's one-time persisted translation endpoint, the extraction
 * pipeline, and offline maintenance tools. Prompts deliberately demand literal
 * renderings that preserve ambiguity and deictic visual references ("here",
 * "like this"), never technical/domain interpretation substituted for speech.
 */

export const EVIDENCE_TRANSLATION_PROMPT_VERSION = "evidence-translation-v1";

export interface EvidenceTranslationEntry {
  language: string;
  literal_translation?: string | null;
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
          visual_observation: { type: "STRING" },
          why_video_matters: { type: "STRING" },
          ambiguities: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
        },
        required: ["id", "literal_translation", "visual_observation", "why_video_matters"],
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
  return `You produce faithful, literal translations of archival video evidence into BCP-47 language \`${targetLanguage}\`.

STRICT RULES:
1. For \`literal_translation\`, translate ONLY the spoken \`source_excerpt\` literally, word-for-word in natural phrasing.
   - Preserve ambiguity, hedges, fragments, repetitions, unfinished sentences, and colloquial speech.
   - Preserve deictic / visual references literally: "here", "there", "this one", "like this", "look", "see" must stay literal references to what is shown on screen — never invent what they point to.
   - NEVER substitute a technical, horticultural, origami, or other domain interpretation for the literal words. Example: Portuguese "inglês simples" MUST translate literally as "simple English" (not "simple whip graft"). Example: "garfo" must remain "fork" in the literal transcript (not "scion").
   - Do not add explanations, facts, steps, or corrections that were not spoken.
   - If no \`source_excerpt\` is present, return an empty string for \`literal_translation\`.
   - If the source excerpt is already in \`${targetLanguage}\`, return it unchanged.
2. For \`visual_observation\`, translate the visible-action description faithfully into \`${targetLanguage}\` without adding unseen details.
3. For \`why_video_matters\`, translate the supplied explanation faithfully into \`${targetLanguage}\`; return an empty string if none was provided.
4. For \`ambiguities\`, list short notes in \`${targetLanguage}\` only when the literal wording has a genuine translation ambiguity; otherwise [].
5. Keep every \`id\` unchanged.

Items (JSON):
${JSON.stringify(items)}
`;
}

export function parseEvidenceTranslationPayload(
  raw: {
    items?: Array<{
      id?: string;
      literal_translation?: string;
      visual_observation?: string;
      why_video_matters?: string;
      ambiguities?: string[];
    }>;
  },
  language: string,
  modelId: string,
  createdAt: string,
): Record<string, EvidenceTranslationEntry> {
  const out: Record<string, EvidenceTranslationEntry> = {};
  const provenance = {
    generator_type: "model" as const,
    model_id: modelId,
    prompt_version: EVIDENCE_TRANSLATION_PROMPT_VERSION,
    created_at: createdAt,
    review_status: "unreviewed" as const,
    reviewer_note: "Automated literal model translation; requires bilingual review.",
  };
  for (const item of raw.items || []) {
    const id = String(item.id || "").trim();
    if (!id) continue;
    const lit = String(item.literal_translation || "").trim();
    const vis = String(item.visual_observation || "").trim();
    const why = String(item.why_video_matters || "").trim();
    const ambiguities = Array.isArray(item.ambiguities)
      ? item.ambiguities.map((a) => String(a || "").trim()).filter(Boolean)
      : [];
    out[id] = {
      language,
      literal_translation: lit || null,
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
  const existingLiteral = (previous?.literal_translation || "").trim();
  return {
    ...(previous || {}),
    ...next,
    language,
    literal_translation: existingLiteral || next.literal_translation || null,
    visual_observation:
      (next.visual_observation || "").trim() ? next.visual_observation : previous?.visual_observation || null,
    why_video_matters:
      (next.why_video_matters || "").trim() ? next.why_video_matters : previous?.why_video_matters || null,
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

/** Build translations for target view directly from an existing same-language view (no API). */
export function seedTranslationsFromExistingTarget(
  view: Record<string, unknown>,
  language: string,
  createdAt: string,
): Record<string, EvidenceTranslationEntry> {
  const out: Record<string, EvidenceTranslationEntry> = {};
  const evidence = (view.evidence_explorer || []) as Array<Record<string, unknown>>;
  const modelId = String(
    ((view as { translation_model_id?: string }).translation_model_id as string) ||
      "gemini-3.8-flash",
  );
  for (const ev of evidence) {
    const id = String(ev.evidence_id || "");
    if (!id) continue;
    const src = (ev.source_excerpt as string | null) || null;
    const gloss = (ev.english_gloss as string | null) || null;
    const vis = (ev.visual_observation as string) || "";
    const why = computeWhyVideoMatters({
      evidence_id: id,
      modality: String(ev.modality || ""),
      excerpt_type: String(ev.excerpt_type || ""),
      source_excerpt: src,
      visual_observation: vis,
      linked_action_ids: (ev.linked_action_ids as string[]) || [],
    });
    out[id] = {
      language,
      literal_translation: language === "en" ? gloss || src : src,
      visual_observation: vis || null,
      why_video_matters: why,
      ambiguities: [],
      provenance: {
        generator_type: "model",
        model_id: modelId,
        prompt_version: EVIDENCE_TRANSLATION_PROMPT_VERSION,
        created_at: createdAt,
        review_status: "unreviewed",
        reviewer_note: "Seeded from existing target-language evidence; requires bilingual review.",
      },
    };
  }
  return out;
}

export interface EvidenceTranslationUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
}

export async function requestEvidenceTranslations(opts: {
  evidence: EvidenceForTranslation[];
  targetLanguage: string;
  modelId: string;
  apiKey: string;
  fetchImpl: typeof fetch;
  apiBase?: string;
  nowIso?: string;
  timeoutMs?: number;
}): Promise<{
  entries: Record<string, EvidenceTranslationEntry>;
  usage: EvidenceTranslationUsage;
  createdAt: string;
}> {
  const items = collectEvidenceTranslationInput(opts.evidence);
  if (items.length === 0) {
    return { entries: {}, usage: { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 }, createdAt: opts.nowIso || new Date().toISOString() };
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
          maxOutputTokens: 16384,
        },
      }),
      signal: controller.signal,
    });
  } finally {
    controller.clear();
  }
  if (!res.ok) {
    throw new Error(`evidence_translation_failed_http_${res.status}`);
  }
  const data = (await res.json()) as Record<string, unknown>;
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
  const text = (candidates[0]?.content?.parts || [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  if (!text) {
    throw new Error(`evidence_translation_empty_output_${candidates[0]?.finishReason || "unknown"}`);
  }
  const parsed = JSON.parse(text) as {
    items?: Array<{
      id?: string;
      literal_translation?: string;
      visual_observation?: string;
      why_video_matters?: string;
      ambiguities?: string[];
    }>;
  };
  const createdAt = opts.nowIso || new Date().toISOString();
  return {
    entries: parseEvidenceTranslationPayload(parsed, opts.targetLanguage, opts.modelId, createdAt),
    usage,
    createdAt,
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
