import assert from "node:assert/strict";
import test from "node:test";
import { extractTacitMoments } from "../src/lib/tacit.ts";

test("extractTacitMoments identifies non-verbal steps, deictic speech, and skips credit slides", () => {
  const mockView = {
    evidence_explorer: [
      {
        evidence_id: "ev_credits",
        media_id: "m1",
        start_ms: 237000,
        end_ms: 248000,
        timestamp_label: "03:57–04:08",
        modality: "visual",
        excerpt_type: "none",
        epistemic_status: "observed_action",
        source_excerpt: null,
        visual_observation: "Green credit slide displaying institution name.",
        linked_action_ids: [],
      },
      {
        evidence_id: "ev_silent",
        media_id: "m1",
        start_ms: 140000,
        end_ms: 155000,
        timestamp_label: "02:20–02:35",
        modality: "visual",
        excerpt_type: "none",
        epistemic_status: "observed_action",
        source_excerpt: null,
        visual_observation: "Potter drags curved rib tool around inner clay wall while supporting the exterior with left hand.",
        linked_action_ids: ["act_scrape"],
      },
      {
        evidence_id: "ev_deictic",
        media_id: "m1",
        start_ms: 93000,
        end_ms: 100000,
        timestamp_label: "01:33–01:40",
        modality: "audiovisual",
        excerpt_type: "verbatim_quotation",
        epistemic_status: "observed_action",
        source_excerpt: "Você corta aqui, ó.",
        visual_observation: "Demonstrator places the knife blade at an acute angle against the scion base.",
        linked_action_ids: ["act_wedge"],
      },
    ],
  };
  const moments = extractTacitMoments(mockView);
  assert.equal(moments.length, 2);
  assert.equal(moments[0].evidence_id, "ev_silent");
  assert.equal(moments[0].category, "tool_manipulation");
  assert.match(moments[0].transcript_text, /No spoken instruction/);
  assert.equal(moments[1].evidence_id, "ev_deictic");
  assert.match(moments[1].why_beyond_transcript, /Speech points visually/);
});
