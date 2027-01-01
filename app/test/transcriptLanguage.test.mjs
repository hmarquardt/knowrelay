import assert from "node:assert/strict";
import test from "node:test";
import {
  hasSpokenTranscript,
  languageDisplayName,
  resolveSourceLanguage,
  resolveTargetLanguage,
  resolveTargetObservedText,
  resolveTargetWhyVideoMatters,
  resolveTranscriptText,
  shouldShowTranscriptToggle,
} from "../src/lib/transcriptLanguage.ts";
import { extractTacitMoments } from "../src/lib/tacit.ts";

const prov = {
  generator_type: "model",
  model_id: "gemini-3.8-flash",
  created_at: "2027-01-01T00:00:00Z",
  review_status: "unreviewed",
};

function makeView(overrides = {}) {
  return {
    title: { source_language: "pt-BR", source_text: "Enxertia", translations: {} },
    languages: [
      { code: "pt-BR", is_source: true, display_label: "Português (Brasil)" },
      { code: "en", is_source: false, display_label: "English" },
    ],
    evidence_explorer: [
      {
        evidence_id: "ev_spoken",
        media_id: "m1",
        start_ms: 10000,
        end_ms: 16000,
        timestamp_label: "00:10–00:16",
        modality: "audiovisual",
        excerpt_type: "verbatim_quotation",
        epistemic_status: "spoken_instruction",
        source_excerpt: "Inglês simples, você pega aqui, ó...",
        english_gloss: "Simple whip graft, you take it here, look...",
        visual_observation: "Demonstrator slices a diagonal bevel with a flat razor blade.",
        translations: {
          en: {
            language: "en",
            literal_translation: "Simple English, you take here, look...",
            visual_observation: "Demonstrator slices a diagonal bevel with a flat razor blade.",
            why_video_matters:
              "Speech points visually (“here / like this / ó”). Shows exact spatial geometry, angle, or alignment that words alone leave vague.",
            ambiguities: [],
            provenance: prov,
          },
        },
        linked_action_ids: ["act_1"],
        linked_claim_ids: [],
      },
      {
        evidence_id: "ev_silent",
        media_id: "m1",
        start_ms: 60000,
        end_ms: 62000,
        timestamp_label: "01:00–01:02",
        modality: "visual",
        excerpt_type: "none",
        epistemic_status: "observed_action",
        source_excerpt: null,
        visual_observation: "Demonstrator holds the wrapped graft and inspects alignment closely.",
        translations: {
          en: {
            language: "en",
            literal_translation: null,
            visual_observation:
              "Demonstrator holds the wrapped graft and inspects alignment closely.",
            why_video_matters:
              "No spoken narration here. Documents what visual state the demonstrator inspects before moving forward.",
            ambiguities: [],
            provenance: prov,
          },
        },
        linked_action_ids: ["act_1"],
        linked_claim_ids: [],
      },
    ],
    ...overrides,
  };
}

test("single transcript toggle appears for distinct source/target languages with spoken transcript", () => {
  const view = makeView();
  const moments = extractTacitMoments(view);
  const source = resolveSourceLanguage(view);
  const target = resolveTargetLanguage(view, "side-by-side");
  assert.equal(source, "pt-BR");
  assert.equal(target, "en");
  assert.equal(hasSpokenTranscript(moments), true);
  assert.equal(shouldShowTranscriptToggle(moments, source, target), true);
  assert.equal(languageDisplayName(source, view), "Português (Brasil)");
  assert.equal(languageDisplayName(target, view), "English");

  const spoken = moments.find((m) => m.evidence_id === "ev_spoken");
  assert.equal(resolveTranscriptText(spoken, "en", "pt-BR"), "Simple English, you take here, look...");
  assert.equal(resolveTranscriptText(spoken, "pt-BR", "pt-BR"), "Inglês simples, você pega aqui, ó...");
  // Observed in Video + Why Video Matters stay in selected target language even in source transcript mode.
  assert.match(resolveTargetObservedText(spoken, "en"), /diagonal bevel/);
  assert.match(resolveTargetWhyVideoMatters(spoken, "en"), /Speech points visually/);
});

test("toggle hides when source and target are identical or no spoken transcript exists", () => {
  const same = makeView({
    languages: [{ code: "en", is_source: true, display_label: "English" }],
    title: { source_language: "en", source_text: "Origami", translations: {} },
  });
  const sameMoments = extractTacitMoments(same);
  assert.equal(shouldShowTranscriptToggle(sameMoments, "en", "en"), false);

  const silentView = makeView({
    evidence_explorer: makeView().evidence_explorer.map((ev) => ({
      ...ev,
      source_excerpt: null,
      excerpt_type: "none",
      modality: "visual",
      translations: { en: { ...ev.translations.en, literal_translation: null } },
    })),
  });
  const silentMoments = extractTacitMoments(silentView);
  assert.equal(hasSpokenTranscript(silentMoments), false);
  assert.equal(shouldShowTranscriptToggle(silentMoments, "pt-BR", "en"), false);
});

test("language pairs resolve dynamically and missing literal never falls back to technical gloss", () => {
  const view = makeView({
    title: { source_language: "es", source_text: "Injerto", translations: {} },
    languages: [
      { code: "es", is_source: true, display_label: "Español" },
      { code: "fr", is_source: false, display_label: "Français" },
      { code: "ja", is_source: false, display_label: "日本語" },
    ],
  });
  assert.equal(resolveTargetLanguage(view, "side-by-side"), "fr");
  assert.equal(resolveTargetLanguage(view, "ja"), "ja");
  assert.equal(resolveTargetLanguage(view, "es"), "fr");
  const moment = extractTacitMoments(view)[0];
  // No fr translation yet: must not substitute english_gloss technical wording.
  assert.match(resolveTranscriptText(moment, "fr", "es"), /indisponible|unavailable/i);
});
