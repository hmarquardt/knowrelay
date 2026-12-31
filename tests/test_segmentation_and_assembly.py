"""Synthetic tests for Phase 1B segmentation, safe cropping, and multi-window/video assembly."""

from __future__ import annotations

from pathlib import Path

from knowrelay_core.assembly import WindowExtractionInput, assemble_window_packages
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import (
    DomainTerm,
    EvidenceReference,
    InferenceRunProvenance,
    KnowledgePackage,
    LocalizedText,
    ProceduralAction,
    ProceduralStage,
    RecoveryTransition,
    SourceMediaRecord,
    TaskOverview,
    TranslationEntry,
    TranslationProvenance,
)
from knowrelay_core.segmentation import compute_safe_union_crop, plan_segments

ROOT = Path(__file__).resolve().parents[1]


def test_compute_safe_union_crop_preserves_title_cards() -> None:
    # Active portrait stems 400x528 at x=280, plus wide title card 640x528 at x=180.
    crop = compute_safe_union_crop(
        [(400, 528, 280, 6), (640, 528, 180, 6)],
        frame_width=960,
        frame_height=540,
    )
    assert crop == "640:528:180:6"

    # Full 16:9 frame should NOT be cropped.
    assert compute_safe_union_crop([(1920, 1080, 0, 0)], 1920, 1080) is None


def test_plan_segments_overlap_and_tail_merge() -> None:
    plans = plan_segments(
        "enxertia_por_garfagem",
        248.815,
        window_seconds=55.0,
        overlap_seconds=10.0,
        min_tail_seconds=15.0,
    )
    assert len(plans) == 5
    assert plans[0].original_start_ms == 0
    assert plans[0].original_end_ms == 55000
    assert plans[1].original_start_ms == 45000  # 10s overlap
    assert plans[-1].original_end_ms == 248815
    # Deterministic IDs.
    assert plans[0].clip_id == "enxertia_por_garfagem_seg01_000000_055000"


def test_plan_segments_short_video_single_window() -> None:
    plans = plan_segments("short", 40.0, window_seconds=55.0, overlap_seconds=10.0)
    assert len(plans) == 1
    assert plans[0].duration_seconds == 40.0


def _make_window_pkg(
    *,
    media_id: str,
    title: str,
    duration_s: float,
    ev_id: str,
    start_ms: int,
    end_ms: int,
    vis_obs: str,
    act_id: str,
    act_title: str,
    term_src: str = "fold",
    term_tech: str = "valley fold",
    add_recovery: bool = False,
) -> KnowledgePackage:
    tx_prov = TranslationProvenance(
        generator_type="human",
        created_at="2026-12-31T21:00:00Z",
        review_status="unreviewed",
    )

    def lt(s: str) -> LocalizedText:
        return LocalizedText(
            source_language="en",
            source_text=s,
            translations={
                "en": TranslationEntry(
                    language="en",
                    literal_translation=s,
                    technical_meaning=s,
                    provenance=tx_prov,
                )
            },
        )

    recs = (
        [
            RecoveryTransition(
                transition_id="rec_retry",
                trigger_condition=lt("Crease is misaligned"),
                target_action_id=act_id,
                transition_type="retry_current",
                max_recommended_retries=2,
                evidence_ids=[ev_id],
                epistemic_status="model_inference",
            )
        ]
        if add_recovery
        else []
    )
    return KnowledgePackage(
        package_id=f"win-{media_id}-{start_ms}",
        schema_version="1.1.0",
        revision=1,
        created_at="2026-12-31T21:00:00Z",
        source_media=[
            SourceMediaRecord(
                media_id=media_id,
                title=title,
                creator="Creator",
                attribution_text="Creator, CC BY-SA 4.0",
                source_url="https://example.org/source",
                download_url="https://example.org/video.webm",
                sha256="a" * 64,
                license_id="CC-BY-SA-4.0",
                license_url="https://creativecommons.org/licenses/by-sa/4.0",
                media_format="video/webm",
                duration_seconds=duration_s,
                audio_present=True,
                provenance_notes="Synthetic window",
            )
        ],
        source_language="en",
        available_languages=["en"],
        task=TaskOverview(title=lt(title), description=lt(title), objectives=[lt("obj")]),
        stages=[
            ProceduralStage(
                stage_id="stg_1",
                order=1,
                title=lt("Stage"),
                summary=lt("Summary"),
                action_ids=[act_id],
            )
        ],
        actions=[
            ProceduralAction(
                action_id=act_id,
                stage_id="stg_1",
                order=1,
                title=lt(act_title),
                instruction=lt(act_title),
                recovery_transitions=recs,
                evidence_ids=[ev_id],
                epistemic_status="observed_action",
            )
        ],
        terminology=[
            DomainTerm(
                term_id="term_1",
                source_language="en",
                source_term=term_src,
                literal_translation=term_src,
                technical_equivalent=term_tech,
                evidence_ids=[ev_id],
            )
        ],
        evidence=[
            EvidenceReference(
                evidence_id=ev_id,
                media_id=media_id,
                start_ms=start_ms,
                end_ms=end_ms,
                modality="visual",
                epistemic_status="observed_action",
                visual_observation=vis_obs,
            )
        ],
        inference_provenance=[
            InferenceRunProvenance(
                run_id="r",
                provider="manual_fixture",
                model_id="none",
                prompt_version="test",
                input_tokens=0,
                output_tokens=0,
                estimated_cost_usd=0.0,
                latency_ms=0,
                timestamp_utc="2026-12-31T21:00:00Z",
            )
        ],
    )


def test_assembly_dedups_conflicts_gaps_and_multi_video() -> None:
    # Window 1 & Window 2 overlap on media_a with a DUPLICATE observation (merged),
    # Window 3 overlaps with a CONFLICTING observation (preserved + conflict recorded),
    # Window 4 is far later on media_a (gap uncertainty detected),
    # Window 5 is on media_b (multi-video assembled, colliding raw IDs safely namespaced).
    w1 = _make_window_pkg(
        media_id="media_a",
        title="Part A",
        duration_s=150.0,
        ev_id="ev_dup",
        start_ms=10000,
        end_ms=20000,
        vis_obs="Demonstrator folds right corner neatly to center crease line",
        act_id="act_1",
        act_title="Fold right corner to center line",
        term_src="crease",
        term_tech="valley crease",
        add_recovery=True,
    )
    w2 = _make_window_pkg(
        media_id="media_a",
        title="Part A",
        duration_s=150.0,
        ev_id="ev_dup",
        start_ms=10500,
        end_ms=20500,
        vis_obs="Demonstrator folds right corner neatly to center crease line",
        act_id="act_1",
        act_title="Fold right corner to center line",
        term_src="crease",
        term_tech="mountain crease",  # conflicting translation!
    )
    w3 = _make_window_pkg(
        media_id="media_a",
        title="Part A",
        duration_s=150.0,
        ev_id="ev_conflict",
        start_ms=11000,
        end_ms=20000,
        vis_obs="Paper is rotated upside down and torn along bottom edge",
        act_id="act_2",
        act_title="Tear bottom edge away",
    )
    w4 = _make_window_pkg(
        media_id="media_a",
        title="Part A",
        duration_s=150.0,
        ev_id="ev_later",
        start_ms=70000,
        end_ms=80000,
        vis_obs="Finished hexagonal base is flattened firmly on table",
        act_id="act_1",
        act_title="Flatten hexagonal base on table",
    )
    w5 = _make_window_pkg(
        media_id="media_b",
        title="Part B",
        duration_s=60.0,
        ev_id="ev_dup",
        start_ms=5000,
        end_ms=15000,
        vis_obs="Second sheet is aligned beside the first folded base",
        act_id="act_1",
        act_title="Align second sheet beside first base",
    )

    assembled, audit = assemble_window_packages(
        [
            WindowExtractionInput("w1", w1, 0, 55000, "media_a"),
            WindowExtractionInput("w2", w2, 45000, 55000, "media_a"),
            WindowExtractionInput("w3", w3, 45000, 55000, "media_a"),
            WindowExtractionInput("w4", w4, 65000, 55000, "media_a"),
            WindowExtractionInput("w5", w5, 0, 55000, "media_b"),
        ],
        package_id="assembled-multi-video-test",
    )
    assert assembled.schema_version == "1.1.0"
    assert assembled.assembly_metadata is not None
    assert assembled.assembly_metadata.mode == "multi_video_assembled"
    assert len(assembled.source_media) == 2
    assert len(audit.merged_duplicate_evidence) == 1
    assert len(audit.merged_duplicate_actions) == 1
    assert len(audit.conflicts_recorded) == 2  # divergent observation + conflicting term
    assert len(audit.gaps_detected) == 1
    # Both conflicting evidence items preserved (4 unique evidence total: dup, conflict, later, b)
    assert len(assembled.evidence) == 4
    # Forward DAG remains valid and recovery transition preserved.
    assert any(a.recovery_transitions for a in assembled.actions)
    assert audit.cross_window_dependencies_added >= 1


def test_manifest_json_still_validates() -> None:
    m = MediaManifest.model_validate_json(
        (ROOT / "media" / "manifests" / "enxertia_por_garfagem.manifest.json").read_text()
    )
    assert m.sha1_local_verified is True


def test_assembly_language_normalization_and_regional_conflict() -> None:
    # Bare primary tag 'pt' safely normalizes to confirmed canonical 'pt-BR' while preserving
    # detected_source_languages; distinct regional 'pt-PT' is NEVER silently collapsed.
    w_br = _make_window_pkg(
        media_id="media_l",
        title="L1",
        duration_s=120.0,
        ev_id="ev_1",
        start_ms=0,
        end_ms=10000,
        vis_obs="First segment",
        act_id="act_1",
        act_title="First step",
    )
    w_br = w_br.model_copy(
        update={"source_language": "pt-BR", "available_languages": ["pt-BR", "en"]}
    )
    w_bare = _make_window_pkg(
        media_id="media_l",
        title="L2",
        duration_s=120.0,
        ev_id="ev_2",
        start_ms=20000,
        end_ms=30000,
        vis_obs="Second segment",
        act_id="act_2",
        act_title="Second step",
    )
    w_bare = w_bare.model_copy(
        update={"source_language": "pt", "available_languages": ["pt", "en"]}
    )
    w_ptpt = _make_window_pkg(
        media_id="media_l",
        title="L3",
        duration_s=120.0,
        ev_id="ev_3",
        start_ms=40000,
        end_ms=50000,
        vis_obs="Third segment",
        act_id="act_3",
        act_title="Third step",
    )
    w_ptpt = w_ptpt.model_copy(
        update={"source_language": "pt-PT", "available_languages": ["pt-PT", "en"]}
    )

    # Bare 'pt' + 'pt-BR' with canonical='pt-BR' -> ['pt-BR', 'en'], zero lang conflicts.
    ok_pkg, _ = assemble_window_packages(
        [
            WindowExtractionInput("wb", w_br, 0, 55000, "media_l"),
            WindowExtractionInput("w2", w_bare, 45000, 55000, "media_l"),
        ],
        package_id="lang-norm-ok",
        canonical_source_language="pt-BR",
    )
    assert ok_pkg.source_language == "pt-BR"
    assert ok_pkg.available_languages == ["pt-BR", "en"]
    assert ok_pkg.assembly_metadata is not None
    assert ok_pkg.assembly_metadata.detected_source_languages == ["pt-BR", "pt"]
    assert ok_pkg.conflicts == []

    # 'pt-PT' + 'pt-BR' with canonical='pt-BR' -> preserves BOTH + emits conflict!
    conflict_pkg, _ = assemble_window_packages(
        [
            WindowExtractionInput("wb", w_br, 0, 55000, "media_l"),
            WindowExtractionInput("w3", w_ptpt, 45000, 55000, "media_l"),
        ],
        package_id="lang-conflict",
        canonical_source_language="pt-BR",
    )
    assert "pt-BR" in conflict_pkg.available_languages
    assert "pt-PT" in conflict_pkg.available_languages
    assert any("pt-PT" in c.topic for c in conflict_pkg.conflicts)
