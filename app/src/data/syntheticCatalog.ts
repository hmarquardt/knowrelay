import type { AppPackageView, LibraryIndexEntry } from "../types/contract";

/**
 * Committed synthetic development fixtures ONLY.
 * Real Phase 1 packages live in git-ignored reports/local/phase2/studio-views/
 * and are served solely by the local Vite dev middleware (/api/packages/*).
 */
const now = "2026-12-31T21:00:00Z";
const synthProv = {
  generator_type: "human" as const,
  model_id: null,
  prompt_version: "synthetic-demo-v1",
  created_at: now,
  review_status: "preliminary_self_review" as const,
  reviewer_note: "Synthetic preview fixture (not a live model extraction).",
};

const SYNTHETIC_VIEW: AppPackageView = {
  contract_version: "1.0.0",
  package_id: "synthetic-example-v1-1",
  schema_version: "1.1.0",
  title: {
    source_language: "pt-BR",
    source_text: "Enxertia por garfagem (exemplo sintético)",
    translations: {
      en: {
        language: "en",
        literal_translation: "Grafting by scion (synthetic example)",
        technical_meaning: "Sample Splice Graft Structure (Synthetic Preview Fixture)",
        visual_context_notes: "Committed placeholder fixture used only when local /api/packages/ is unavailable.",
        ambiguities: [],
        provenance: synthProv,
      },
    },
  },
  description: {
    source_language: "pt-BR",
    source_text: "Pacote sintético de demonstração para navegação estática sem mídia de terceiros.",
    translations: {
      en: {
        language: "en",
        literal_translation: "Synthetic demonstration package for static navigation without third-party media.",
        technical_meaning: "Static preview fixture showing KnowRelay's schema, claims, and uncertainty structure without bundling unreviewed Phase 1 outputs.",
        ambiguities: [],
        provenance: synthProv,
      },
    },
  },
  source_media: [
    {
      media_id: "synthetic_ref_01",
      title: "Synthetic Reference Placeholder",
      creator: "KnowRelay Fixture",
      attribution_text: "Synthetic test fixture (no external video bundled).",
      source_url: "https://commons.wikimedia.org/wiki/File:Enxertia_por_garfagem.webm",
      download_url: "https://upload.wikimedia.org/wikipedia/commons/f/fa/Enxertia_por_garfagem.webm",
      sha256: "0".repeat(64),
      license_id: "CC-BY-SA-3.0",
      license_url: "https://creativecommons.org/licenses/by-sa/3.0",
      media_format: "video/webm",
      duration_seconds: 248.815,
      audio_present: true,
      audio_languages_observed: ["pt-BR"],
      provenance_notes: "Synthetic fixture for static build verification.",
      third_party_rights_notes: "No third-party video binary committed.",
    },
  ],
  languages: [
    { code: "pt-BR", is_source: true, display_label: "Português (Brasil)" },
    { code: "en", is_source: false, display_label: "English" },
  ],
  safety_considerations: [],
  procedure_outline: [
    {
      stage_id: "stage_wrap_demo",
      stage_order: 1,
      stage_title: {
        source_language: "pt-BR",
        source_text: "Amarração e proteção",
        translations: {
          en: {
            language: "en",
            literal_translation: "Tying and protection",
            technical_meaning: "Binding & Protection (Synthetic)",
            ambiguities: [],
            provenance: synthProv,
          },
        },
      },
      action_id: "act_align_bark",
      action_order: 1,
      action_title: {
        source_language: "pt-BR",
        source_text: "Alinhar cascas e amarrar",
        translations: {
          en: {
            language: "en",
            literal_translation: "Match barks and tie",
            technical_meaning: "Align bark/cambium layers and bind",
            ambiguities: [],
            provenance: synthProv,
          },
        },
      },
      instruction: {
        source_language: "pt-BR",
        source_text: "As cascas devem coincidir para haver transferência de seiva.",
        translations: {
          en: {
            language: "en",
            literal_translation: "The barks must coincide for sap transfer.",
            technical_meaning: "Align bark layers on at least one side so vascular flow can resume.",
            ambiguities: [],
            provenance: synthProv,
          },
        },
      },
      epistemic_status: "spoken_instruction",
      claims: [
        {
          claim_id: "clm_synth_obs",
          claim_type: "action_step",
          statement: {
            source_language: "pt-BR",
            source_text: "Enrolar fita plástica sobre a junção.",
            translations: {
              en: {
                language: "en",
                literal_translation: "Wrap plastic tape over the junction.",
                technical_meaning: "Bind the joint with clear grafting tape.",
                ambiguities: [],
                provenance: synthProv,
              },
            },
          },
          epistemic_status: "observed_action",
          evidence_ids: ["ev_synth_01"],
        },
        {
          claim_id: "clm_synth_inf",
          claim_type: "causal_explanation",
          statement: {
            source_language: "pt-BR",
            source_text: "Pode reduzir entrada de patógenos.",
            translations: {
              en: {
                language: "en",
                literal_translation: "May reduce pathogen entry.",
                technical_meaning: "Inferred rationale not directly stated by the instructor.",
                ambiguities: [],
                provenance: synthProv,
              },
            },
          },
          epistemic_status: "model_inference",
          evidence_ids: [],
          uncertainty_note: "Demonstrates claim-level epistemic separation.",
        },
      ],
      depends_on_action_ids: [],
      recovery_target_action_ids: ["act_align_bark"],
      evidence_ids: ["ev_synth_01"],
      uncertainty_ids: ["unc_synth_angle"],
      first_timestamp_ms: 204000,
      first_media_id: "synthetic_ref_01",
    },
  ],
  media_cues: [
    {
      cue_id: "cue_synth_01",
      media_id: "synthetic_ref_01",
      start_ms: 204000,
      end_ms: 213000,
      start_label: "03:24",
      end_label: "03:33",
      label: "Synthetic wrap interval",
      epistemic_status: "spoken_instruction",
      linked_action_ids: ["act_align_bark"],
    },
  ],
  evidence_explorer: [
    {
      evidence_id: "ev_synth_01",
      media_id: "synthetic_ref_01",
      start_ms: 204000,
      end_ms: 213000,
      timestamp_label: "03:24–03:33",
      modality: "audiovisual",
      epistemic_status: "spoken_instruction",
      excerpt_type: "reconstructed_summary",
      speaker_label: "demonstrator",
      source_excerpt: "Exemplo sintético — não é transcrição ao vivo.",
      english_gloss: "Synthetic example — run local dev server to explore real Phase 1 extractions.",
      translations: {
        en: {
          language: "en",
          literal_translation: "Synthetic example — not a live transcription.",
          visual_observation: "Synthetic fixture representing a bound stem union.",
          why_video_matters: "Shows exact orientation and placement of the working material.",
          ambiguities: [],
          provenance: synthProv,
        },
      },
      visual_observation: "Synthetic fixture representing a bound stem union.",
      linked_action_ids: ["act_align_bark"],
      linked_claim_ids: ["clm_synth_obs"],
    },
  ],
  glossary: [
    {
      term_id: "term_synth_fitilho",
      source_language: "pt-BR",
      source_term: "fitilho",
      literal_translation: "thin plastic ribbon",
      technical_equivalent: "grafting tape / budding strip",
      evidence_ids: ["ev_synth_01"],
      review_status: "preliminary_self_review",
    },
  ],
  uncertainties: [
    {
      uncertainty_id: "unc_synth_angle",
      category: "sampling_limitation",
      question: "What exact tension should be applied while wrapping?",
      why_unresolved: "Tactile tension cannot be verified from video frames alone.",
      related_node_ids: ["act_align_bark"],
      evidence_ids: ["ev_synth_01"],
      resolution_status: "unresolved",
    },
  ],
  conflicts: [],
  quarantined_evidence: [],
  review_summary: {
    overall_status: "preliminary_self_review",
    review_record: {
      status: "preliminary_self_review",
      reviewers: [],
      notes: "Synthetic preview fixture committed to Git.",
    },
    unresolved_uncertainty_count: 1,
    unresolved_conflict_count: 0,
    quarantined_evidence_count: 0,
    claim_epistemic_counts: {
      observed_action: 1,
      model_inference: 1,
    },
  },
  initial_coaching_state: {
    session_id: "session_synthetic",
    package_id: "synthetic-example-v1-1",
    active_language: "en",
    current_action_id: "act_align_bark",
    mode: "guided_review",
    checkpoints: [
      {
        checkpoint_id: "chk_synth_01",
        action_id: "act_align_bark",
        prompt_text: {
          source_language: "pt-BR",
          source_text: "Alinhar cascas e amarrar",
          translations: {
            en: {
              language: "en",
              literal_translation: "Match barks and tie",
              technical_meaning: "Align bark layers and bind securely (synthetic fixture).",
              ambiguities: [],
              provenance: synthProv,
            },
          },
        },
        completion_cues: ["Joint held snugly without slipping"],
        status: "pending",
        attempt_count: 0,
      },
    ],
    open_uncertainty_ids: ["unc_synth_angle"],
  },
};

export const SYNTHETIC_INDEX: LibraryIndexEntry[] = [
  {
    package_id: SYNTHETIC_VIEW.package_id,
    schema_version: SYNTHETIC_VIEW.schema_version,
    source_kind: "synthetic_fixture",
    title: SYNTHETIC_VIEW.title,
    description: SYNTHETIC_VIEW.description,
    languages: SYNTHETIC_VIEW.languages,
    source_media_count: 1,
    action_count: 1,
    evidence_count: 1,
    uncertainty_count: 1,
    conflict_count: 0,
    review_status: "preliminary_self_review",
    claim_epistemic_counts: { observed_action: 1, model_inference: 1 },
  },
];

export function getSyntheticPackage(id: string): AppPackageView | null {
  return id === SYNTHETIC_VIEW.package_id ? SYNTHETIC_VIEW : null;
}
