/**
 * Pure playback-synchronization resolver for KnowRelay Evidence Explorer Studio.
 * Handles exact intervals, overlapping/nested intervals, gaps, and multi-video switching.
 */

import type { AppPackageView, EvidenceExplorerEntry } from "../types/contract";

export interface PlaybackSyncMatch {
  mediaId: string;
  currentTimeMs: number;
  inGap: boolean;
  primaryEvidenceId: string | null;
  activeEvidenceIds: string[];
  primaryActionId: string | null;
  activeActionIds: string[];
  nearestPriorEvidenceId: string | null;
  nearestPriorActionId: string | null;
}

const MIN_INTERVAL_MS = 500;

function effectiveEndMs(ev: EvidenceExplorerEntry): number {
  return Math.max(ev.end_ms, ev.start_ms + MIN_INTERVAL_MS);
}

/**
 * Given a package view, active source video ID, and current playback time (ms),
 * return all overlapping active evidence items and linked procedural actions.
 *
 * Specificity rule for primary highlight when intervals overlap:
 * 1. Latest `start_ms` (most recently entered interval)
 * 2. Smallest span (`end_ms - start_ms`, most focused interval)
 * 3. Deterministic tie-break by `evidence_id`
 */
export function resolvePlaybackSync(
  view: AppPackageView,
  activeMediaId: string,
  currentTimeMs: number,
): PlaybackSyncMatch {
  const t = Number.isFinite(currentTimeMs) && currentTimeMs >= 0 ? currentTimeMs : 0;
  const mediaEvidence = view.evidence_explorer.filter((ev) => ev.media_id === activeMediaId);

  const containing = mediaEvidence.filter(
    (ev) => ev.start_ms <= t && t <= effectiveEndMs(ev),
  );

  if (containing.length > 0) {
    const sorted = [...containing].sort((a, b) => {
      if (b.start_ms !== a.start_ms) return b.start_ms - a.start_ms;
      const spanA = effectiveEndMs(a) - a.start_ms;
      const spanB = effectiveEndMs(b) - b.start_ms;
      if (spanA !== spanB) return spanA - spanB;
      return a.evidence_id.localeCompare(b.evidence_id);
    });
    const activeEvidenceIds = sorted.map((e) => e.evidence_id);
    const activeActionIds: string[] = [];
    for (const ev of sorted) {
      for (const aid of ev.linked_action_ids || []) {
        if (!activeActionIds.includes(aid)) activeActionIds.push(aid);
      }
    }
    return {
      mediaId: activeMediaId,
      currentTimeMs: t,
      inGap: false,
      primaryEvidenceId: sorted[0].evidence_id,
      activeEvidenceIds,
      primaryActionId: activeActionIds[0] || null,
      activeActionIds,
      nearestPriorEvidenceId: sorted[0].evidence_id,
      nearestPriorActionId: activeActionIds[0] || null,
    };
  }

  // Gap between intervals: locate nearest prior evidence without jumping forward prematurely.
  let prior: EvidenceExplorerEntry | null = null;
  for (const ev of mediaEvidence) {
    if (effectiveEndMs(ev) < t) {
      if (
        !prior ||
        ev.end_ms > prior.end_ms ||
        (ev.end_ms === prior.end_ms && ev.start_ms > prior.start_ms)
      ) {
        prior = ev;
      }
    }
  }
  return {
    mediaId: activeMediaId,
    currentTimeMs: t,
    inGap: true,
    primaryEvidenceId: null,
    activeEvidenceIds: [],
    primaryActionId: null,
    activeActionIds: [],
    nearestPriorEvidenceId: prior?.evidence_id || null,
    nearestPriorActionId: prior?.linked_action_ids?.[0] || null,
  };
}

/**
 * Compute deterministic scrollTop inside the instruction scroll container so the
 * top edge of `card` aligns strictly with `anchorTop` (e.g., the top edge of
 * the stationary video player on desktop, or the top of the scroll panel on mobile).
 */
export function computeAlignedScrollTop(params: {
  currentScrollTop: number;
  cardTop: number;
  anchorTop: number;
  maxScrollTop: number;
}): number {
  const delta = params.cardTop - params.anchorTop;
  const rawTarget = params.currentScrollTop + delta;
  const ceiling = Math.max(0, params.maxScrollTop);
  return Math.max(0, Math.min(ceiling, Math.round(rawTarget)));
}
