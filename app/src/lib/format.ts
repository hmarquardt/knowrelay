import type { EpistemicStatus, ReviewStatus } from "../types/contract";

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function epistemicLabel(status: EpistemicStatus): string {
  switch (status) {
    case "observed_action":
      return "Observed Action";
    case "spoken_instruction":
      return "Spoken Instruction";
    case "model_inference":
      return "Model Inference";
    case "independently_verified_fact":
      return "Independently Verified Fact";
  }
}

export function reviewStatusLabel(status: ReviewStatus): string {
  switch (status) {
    case "unreviewed":
      return "Preliminary — Unreviewed";
    case "preliminary_self_review":
      return "Preliminary Self-Review";
    case "bilingual_reviewed":
      return "Bilingual Reviewed";
    case "domain_expert_verified":
      return "Domain Expert Verified";
  }
}

export function uncertaintyCategoryLabel(cat: string): string {
  const map: Record<string, string> = {
    occlusion: "View Obscured",
    audio_clarity: "Audio Clarity",
    terminology_ambiguity: "Ambiguous Term",
    unspoken_tacit_step: "Unspoken Detail",
    sampling_limitation: "Sampling Limit",
    missing_prerequisite: "Missing Prerequisite",
    missing_intermediate_step: "Coverage Gap",
    cultural_context_unknown: "Cultural Context Unknown",
    other: "Open Question",
  };
  return map[cat] || "Open Question";
}
