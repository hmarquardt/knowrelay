import assert from "node:assert/strict";
import test from "node:test";
import {
  isUnintelligibleSegment,
  resolveFullTranscriptText,
  transcriptLanguageOptions,
  unintelligiblePlaceholder,
} from "../src/lib/fullTranscript.ts";

const prov = {
  generator_type: "model",
  model_id: "gemini-3.8-flash",
  prompt_version: "transcript-translation-v1",
  created_at: "2027-01-01T00:00:00Z",
  review_status: "unreviewed",
};

test("full transcript resolves original, translated, missing, and unintelligible segments", () => {
  const clear = {
    segment_id: "tseg_001",
    media_id: "m1",
    start_ms: 0,
    end_ms: 4000,
    speaker_label: "demonstrator",
    intelligibility: "clear",
    source_text: "Olá, hoje vamos enxertar.",
    translations: {
      en: { language: "en", text: "Hello, today we are going to graft.", provenance: prov },
    },
  };
  const unintelligible = {
    segment_id: "tseg_002",
    media_id: "m1",
    start_ms: 5000,
    end_ms: 7000,
    speaker_label: "demonstrator",
    intelligibility: "unintelligible",
    source_text: null,
    note: "Audio obscured.",
    translations: {},
  };
  assert.equal(resolveFullTranscriptText(clear, "pt-BR", "pt-BR"), "Olá, hoje vamos enxertar.");
  assert.equal(
    resolveFullTranscriptText(clear, "en", "pt-BR"),
    "Hello, today we are going to graft.",
  );
  assert.match(resolveFullTranscriptText(clear, "es", "pt-BR"), /no disponible/);
  assert.equal(isUnintelligibleSegment(unintelligible), true);
  assert.equal(
    resolveFullTranscriptText(unintelligible, "en", "pt-BR"),
    unintelligiblePlaceholder("en"),
  );
  assert.equal(
    resolveFullTranscriptText(unintelligible, "pt-BR", "pt-BR"),
    unintelligiblePlaceholder("pt-BR"),
  );
  const options = transcriptLanguageOptions("pt-BR", ["pt-BR", "en", "en"]);
  assert.deepEqual(options, [
    { code: "pt-BR", isSource: true },
    { code: "en", isSource: false },
  ]);
});
