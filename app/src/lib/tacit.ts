/**
 * Deterministic tacit-knowledge detector for KnowRelay Evidence Explorer ("Beyond the transcript").
 *
 * Surfaces real moments where video captures hands, tools, spatial alignment, inspection,
 * material positioning, or non-verbal steps that spoken words alone leave incomplete —
 * without fabricating differences.
 */

import type {
  AppPackageView,
  EpistemicStatus,
  EvidenceExplorerEntry,
  EvidenceTranslationEntry,
} from "../types/contract";

export type TacitCategory =
  | "non_verbal"
  | "hand_placement"
  | "tool_manipulation"
  | "spatial_alignment"
  | "visual_inspection"
  | "material_positioning"
  | "deictic_gesture";

export interface TacitMoment {
  evidence_id: string;
  media_id: string;
  timestamp_label: string;
  start_ms: number;
  end_ms: number;
  category: TacitCategory;
  category_label: string;
  epistemic_status: EpistemicStatus;
  transcript_text: string;
  source_excerpt: string | null;
  has_spoken_transcript: boolean;
  transcript_source_language?: string | null;
  translations: Record<string, EvidenceTranslationEntry>;
  visual_observation: string;
  why_beyond_transcript: string;
  linked_action_id: string | null;
}

const CATEGORY_LABELS: Record<TacitCategory, string> = {
  non_verbal: "Non-Verbal Step",
  hand_placement: "Hand Placement",
  tool_manipulation: "Tool Manipulation",
  spatial_alignment: "Spatial Alignment",
  visual_inspection: "Visual Inspection",
  material_positioning: "Material Positioning",
  deictic_gesture: "Spoken Pointer (“here / like this”)",
};

const DEICTIC_RE =
  /\b(aqui|ali|lá|assim|desse jeito|olha|ó|tá vendo|esse|essa|isto|isso|here|there|like this|this way|look|watch|see)\b/i;

const VISUAL_RULES: Array<{ category: TacitCategory; pattern: RegExp; reason: string }> = [
  {
    category: "spatial_alignment",
    pattern: /\b(align|angle|adjacent|flush|parallel|diagonal|thickness|diameter|caliper|center|edge|margin|corner|headroom|slack|opposite|symmetric|matched?)\b/i,
    reason: "Shows exact spatial geometry, angle, or alignment that words alone leave vague.",
  },
  {
    category: "tool_manipulation",
    pattern: /\b(knife|shears|blade|razor|scraper|rib|tool|bevel|slice|carv|split|snip|drag|scrape|press)\b/i,
    reason: "Captures how the tool is gripped, angled, and drawn across the material.",
  },
  {
    category: "hand_placement",
    pattern: /\b(hand|finger|thumb|palm|grip|support|hold|pinch|curl|stabilize|steady|brace|press)\b/i,
    reason: "Reveals hand placement, stabilizing support, or finger positioning omitted from speech.",
  },
  {
    category: "visual_inspection",
    pattern: /\b(inspect|check|compare|examine|look|smooth|ready|verify|shows? completed|displays?)\b/i,
    reason: "Documents what visual state the demonstrator inspects before moving forward.",
  },
  {
    category: "material_positioning",
    pattern: /\b(bag|sleeve|tape|ribbon|wrap|pouch|sheet|paper|clay|branch|stem|scion|rootstock|budstick|fold|crease|tear|roll|massage|slide)\b/i,
    reason: "Shows exact orientation and placement of the working material.",
  },
];

function classifyEvidence(ev: EvidenceExplorerEntry): { category: TacitCategory; reason: string } | null {
  const vis = (ev.visual_observation || "").trim();
  if (!vis || vis.length < 24) return null;
  // Skip pure title/credit cards
  if (/\b(title screen|credit slide|green title|white bold letters)\b/i.test(vis) && ev.linked_action_ids.length === 0) {
    return null;
  }

  const src = (ev.source_excerpt || "").trim();
  const isNonVerbal = ev.modality === "visual" || ev.excerpt_type === "none" || !src;
  const hasDeictic = Boolean(src && DEICTIC_RE.test(src));

  const matchedRule = VISUAL_RULES.find((r) => r.pattern.test(vis));
  if (isNonVerbal) {
    return {
      category: matchedRule?.category || "non_verbal",
      reason: matchedRule
        ? `No spoken narration here. ${matchedRule.reason}`
        : "Performed silently with no spoken instruction to transcribe.",
    };
  }
  if (hasDeictic) {
    return {
      category: matchedRule?.category || "deictic_gesture",
      reason: matchedRule
        ? `Speech points visually (“here / like this / ó”). ${matchedRule.reason}`
        : "Speaker refers directly to what is happening on screen without naming exact positioning.",
    };
  }
  if (matchedRule) {
    return {
      category: matchedRule.category,
      reason: matchedRule.reason,
    };
  }
  return null;
}

export function extractTacitMoments(view: AppPackageView): TacitMoment[] {
  const out: TacitMoment[] = [];
  for (const ev of view.evidence_explorer) {
    const cls = classifyEvidence(ev);
    if (!cls) continue;
    const src = (ev.source_excerpt || "").trim();
    const hasSpoken = Boolean(src) && ev.excerpt_type !== "none";
    out.push({
      evidence_id: ev.evidence_id,
      media_id: ev.media_id,
      timestamp_label: ev.timestamp_label,
      start_ms: ev.start_ms,
      end_ms: ev.end_ms,
      category: cls.category,
      category_label: CATEGORY_LABELS[cls.category],
      epistemic_status: ev.epistemic_status,
      transcript_text: src || "(No spoken instruction in this interval)",
      source_excerpt: ev.source_excerpt ?? null,
      has_spoken_transcript: hasSpoken,
      translations: ev.translations || {},
      visual_observation: ev.visual_observation,
      why_beyond_transcript: cls.reason,
      linked_action_id: ev.linked_action_ids?.[0] || null,
    });
  }
  return out;
}
