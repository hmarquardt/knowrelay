/**
 * Canonical TypeScript contracts matching packages/knowrelay_types/contract.d.ts
 * and schemas/app-contract.v1.schema.json.
 */

export type EpistemicStatus =
  | "observed_action"
  | "spoken_instruction"
  | "model_inference"
  | "independently_verified_fact";

export type ReviewStatus =
  | "unreviewed"
  | "preliminary_self_review"
  | "bilingual_reviewed"
  | "domain_expert_verified";

export type ExcerptType = "verbatim_quotation" | "reconstructed_summary" | "none";

export interface TranslationProvenance {
  generator_type: "model" | "human";
  model_id?: string | null;
  prompt_version?: string | null;
  created_at: string;
  review_status: ReviewStatus;
  reviewer_note?: string | null;
}

export interface TranslationEntry {
  language: string;
  literal_translation: string;
  technical_meaning: string;
  visual_context_notes?: string | null;
  ambiguities: string[];
  provenance: TranslationProvenance;
}

export interface LocalizedText {
  source_language: string;
  source_text: string;
  translations: Record<string, TranslationEntry>;
}

export interface EvidenceTranslationEntry {
  language: string;
  /** Faithful transcript translation of source_excerpt. */
  literal_translation?: string | null;
  /** Context-enhanced procedural interpretation, kept separate from the transcript. */
  procedural_interpretation?: string | null;
  /** Target-language rendering of the visible action observation. */
  visual_observation?: string | null;
  /** Target-language explanation of why this video moment matters. */
  why_video_matters?: string | null;
  ambiguities?: string[];
  provenance?: TranslationProvenance | null;
}

export type TranscriptIntelligibility = "clear" | "partial" | "unintelligible";

export interface TranscriptTranslationEntry {
  language: string;
  text?: string | null;
  provenance: TranslationProvenance;
}

export interface TranscriptInferenceRun {
  model_id: string;
  prompt_version: string;
  created_at: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
}

export interface TranscriptTranslationRun {
  language: string;
  inference: TranscriptInferenceRun;
}

export interface TranscriptSegment {
  segment_id: string;
  media_id: string;
  start_ms: number;
  end_ms: number;
  speaker_label?: string | null;
  intelligibility: TranscriptIntelligibility;
  source_text?: string | null;
  note?: string | null;
  translations: Record<string, TranscriptTranslationEntry>;
}

export interface TranscriptArtifact {
  artifact_version: "1.0.0";
  media_id: string;
  source_language: string;
  available_languages: string[];
  speech_present: boolean;
  coverage_notes?: string | null;
  segments: TranscriptSegment[];
  transcription: TranscriptInferenceRun;
  translation_runs: TranscriptTranslationRun[];
}

export interface SourceMediaRecord {
  media_id: string;
  title: string;
  creator: string;
  attribution_text: string;
  source_url: string;
  download_url: string;
  sha256: string;
  sha1_upstream?: string | null;
  license_id: string;
  license_url: string;
  media_format: string;
  duration_seconds: number;
  width?: number | null;
  height?: number | null;
  audio_present: boolean;
  audio_languages_observed: string[];
  provenance_notes: string;
  third_party_rights_notes: string;
}

export interface AtomicClaim {
  claim_id: string;
  claim_type: string;
  statement: LocalizedText;
  epistemic_status: EpistemicStatus;
  evidence_ids: string[];
  verification_source?: string | null;
  uncertainty_note?: string | null;
}

export interface SafetyNote {
  safety_id: string;
  description: LocalizedText;
  severity: "caution" | "warning" | "critical";
  evidence_ids: string[];
  epistemic_status: EpistemicStatus;
  verification_source?: string | null;
}

export interface LanguageOption {
  code: string;
  is_source: boolean;
  display_label: string;
}

export interface MediaPlayerCue {
  cue_id: string;
  media_id: string;
  start_ms: number;
  end_ms: number;
  start_label: string;
  end_label: string;
  label: string;
  epistemic_status: EpistemicStatus;
  linked_action_ids: string[];
}

export interface EvidenceExplorerEntry {
  evidence_id: string;
  media_id: string;
  start_ms: number;
  end_ms: number;
  timestamp_label: string;
  modality: "visual" | "audio" | "audiovisual";
  epistemic_status: EpistemicStatus;
  excerpt_type: ExcerptType;
  speaker_label?: string | null;
  source_excerpt?: string | null;
  english_gloss?: string | null;
  translations?: Record<string, EvidenceTranslationEntry>;
  visual_observation: string;
  verification_source?: string | null;
  linked_action_ids: string[];
  linked_claim_ids: string[];
}

export interface ProcedureOutlineItem {
  stage_id: string;
  stage_order: number;
  stage_title: LocalizedText;
  action_id: string;
  action_order: number;
  action_title: LocalizedText;
  instruction: LocalizedText;
  epistemic_status: EpistemicStatus;
  claims: AtomicClaim[];
  depends_on_action_ids: string[];
  recovery_target_action_ids: string[];
  evidence_ids: string[];
  uncertainty_ids: string[];
  first_timestamp_ms?: number | null;
  first_media_id?: string | null;
}

export interface CoachingCheckpoint {
  checkpoint_id: string;
  action_id: string;
  prompt_text: LocalizedText;
  completion_cues: string[];
  status: "pending" | "in_progress" | "completed" | "needs_retry" | "skipped";
  attempt_count: number;
  learner_note?: string | null;
}

export interface CoachingSessionState {
  session_id: string;
  package_id: string;
  active_language: string;
  current_action_id?: string | null;
  mode: "guided_review" | "live_coaching";
  checkpoints: CoachingCheckpoint[];
  open_uncertainty_ids: string[];
}

export interface DomainTerm {
  term_id: string;
  source_language: string;
  source_term: string;
  literal_translation: string;
  technical_equivalent: string;
  visual_context?: string | null;
  evidence_ids: string[];
  uncertainty_note?: string | null;
  review_status: ReviewStatus;
}

export interface UncertaintyItem {
  uncertainty_id: string;
  category: string;
  question: string;
  why_unresolved: string;
  related_node_ids: string[];
  evidence_ids: string[];
  resolution_status: "unresolved" | "partially_resolved" | "resolved_by_human_expert";
  resolution_note?: string | null;
}

export interface ConflictingObservation {
  conflict_id: string;
  topic: string;
  window_a_id: string;
  window_b_id: string;
  observation_a: string;
  observation_b: string;
  related_node_ids: string[];
  evidence_ids: string[];
  resolution_status: "unresolved" | "resolved_by_human_expert";
  resolution_note?: string | null;
}

export interface QuarantinedEvidenceRecord {
  raw_evidence_id: string;
  start_raw: string;
  end_raw: string;
  reason: string;
  window_id?: string | null;
  visual_observation?: string | null;
  source_excerpt?: string | null;
}

export interface ReviewStatusSummary {
  overall_status: ReviewStatus;
  review_record: {
    status: ReviewStatus;
    reviewers: string[];
    last_reviewed_at?: string | null;
    notes?: string | null;
  };
  unresolved_uncertainty_count: number;
  unresolved_conflict_count: number;
  quarantined_evidence_count: number;
  claim_epistemic_counts: Record<string, number>;
}

export interface AppPackageView {
  contract_version: "1.0.0";
  package_id: string;
  schema_version: "1.0.0" | "1.1.0";
  title: LocalizedText;
  description: LocalizedText;
  source_media: SourceMediaRecord[];
  languages: LanguageOption[];
  safety_considerations: SafetyNote[];
  procedure_outline: ProcedureOutlineItem[];
  media_cues: MediaPlayerCue[];
  evidence_explorer: EvidenceExplorerEntry[];
  glossary: DomainTerm[];
  uncertainties: UncertaintyItem[];
  conflicts: ConflictingObservation[];
  quarantined_evidence: QuarantinedEvidenceRecord[];
  review_summary: ReviewStatusSummary;
  initial_coaching_state: CoachingSessionState;
  transcript?: TranscriptArtifact | null;
}

export interface LibraryIndexEntry {
  package_id: string;
  schema_version: string;
  source_kind: "published_extraction" | "local_phase1_evaluation" | "synthetic_fixture";
  title: LocalizedText;
  description: LocalizedText;
  languages: LanguageOption[];
  source_media_count: number;
  action_count: number;
  evidence_count: number;
  uncertainty_count: number;
  conflict_count: number;
  review_status: ReviewStatus;
  claim_epistemic_counts: Record<string, number>;
}

/** Future Phase 3 adapter interface for Gemini Live audiovisual observation. */
export interface CoachingObserverAdapter {
  readonly mode: "deterministic_self_report" | "gemini_live";
  readonly available: boolean;
  startSession?: (packageId: string, actionId: string) => Promise<void>;
  stopSession?: () => Promise<void>;
}

export type LiveObservationCategory =
  | "consistent_with_expected_state"
  | "possible_mismatch"
  | "insufficient_visibility"
  | "unable_to_determine"
  | "learner_question"
  | "recovery_suggested";

export interface LiveObservation {
  schema_version: "1.0.0";
  session_id: string;
  current_action_id: string;
  observed_at_utc: string;
  category: LiveObservationCategory;
  observation_summary: string;
  expected_conditions_checked: string[];
  likely_mismatches: string[];
  evidence_ids: string[];
  uncertainty_note?: string | null;
  recommended_feedback: string;
  requested_camera_view?: string | null;
  proposed_next_action_id?: string | null;
  proposed_recovery_action_id?: string | null;
  source: "live_model" | "replay_eval" | "synthetic_test";
}

export interface ValidatedObservationResult {
  accepted: boolean;
  observation: LiveObservation;
  valid_evidence_ids: string[];
  rejected_evidence_ids: string[];
  valid_proposed_next_action_id: string | null;
  valid_proposed_recovery_action_id: string | null;
  rejection_reasons: string[];
  requires_learner_confirmation: true;
  advisory_ai_consistent: boolean;
}

export interface NeighborActionBrief {
  action_id: string;
  title: string;
  order_index: number;
  depends_on_action_ids: string[];
  completed: boolean;
}

export interface StepCoachingContext {
  package_id: string;
  package_title: string;
  current_action_id: string;
  current_action_title: string;
  stage_title: string;
  instruction: string;
  expected_completion_cues: string[];
  prerequisites: NeighborActionBrief[];
  missing_prerequisites: string[];
  next_actions: NeighborActionBrief[];
  recovery_targets: NeighborActionBrief[];
  allowed_evidence_ids: string[];
  evidence_summaries: Array<{
    evidence_id: string;
    timestamp_label: string;
    media_id: string;
    visual_observation: string;
  }>;
  open_uncertainties: string[];
  safety_notes: string[];
  completed_action_ids: string[];
}

export interface LiveSessionGrant {
  session_id: string;
  interaction_id: string;
  auth_token: string;
  model: "gemini-live-1" | "gemini-live-duplex-1";
  expires_at: string;
  max_duration_seconds: number;
  server_termination_supported: boolean;
  reserved_cost_usd: number;
}
