/**
 * Deterministic coaching engine (browser mirror of packages/knowrelay_core/live_coaching.py).
 *
 * Gemini may observe, explain, and propose; only this deterministic engine and explicit
 * learner confirmation may advance canonical procedural state.
 */

import type {
  AppPackageView,
  LiveObservation,
  LiveObservationCategory,
  LocalizedText,
  NeighborActionBrief,
  StepCoachingContext,
  ValidatedObservationResult,
} from "../types/contract";

function pickEnglish(loc: LocalizedText): string {
  const en = loc.translations?.en;
  if (en?.technical_meaning) return en.technical_meaning;
  if (en?.literal_translation) return en.literal_translation;
  return loc.source_text;
}

export function observationCategoryLabel(cat: LiveObservationCategory): string {
  switch (cat) {
    case "consistent_with_expected_state":
      return "AI-Observed: Consistent";
    case "possible_mismatch":
      return "Possible Mismatch";
    case "insufficient_visibility":
      return "Insufficient Visibility";
    case "unable_to_determine":
      return "Unable to Determine";
    case "learner_question":
      return "Answering Question";
    case "recovery_suggested":
      return "Recovery Suggested";
  }
}

export function buildBoundedStepContext(
  view: AppPackageView,
  currentActionId: string,
  completedActionIds: Iterable<string>,
): StepCoachingContext {
  const actions = view.procedure_outline;
  const byId = new Map(actions.map((a) => [a.action_id, a]));
  const idxMap = new Map(actions.map((a, i) => [a.action_id, i]));
  const cur = byId.get(currentActionId);
  if (!cur) {
    throw new Error(`Unknown action_id "${currentActionId}" in package "${view.package_id}".`);
  }
  const curIdx = idxMap.get(currentActionId) ?? 0;
  const completed = new Set(completedActionIds);
  const chkByAction = new Map(
    view.initial_coaching_state.checkpoints.map((c) => [c.action_id, c]),
  );
  const evById = new Map(view.evidence_explorer.map((e) => [e.evidence_id, e]));
  const uncById = new Map(view.uncertainties.map((u) => [u.uncertainty_id, u]));

  const prerequisites: NeighborActionBrief[] = [];
  const missingPrerequisites: string[] = [];
  for (const depId of cur.depends_on_action_ids) {
    const dep = byId.get(depId);
    if (!dep) continue;
    const isDone = completed.has(depId);
    if (!isDone) missingPrerequisites.push(depId);
    prerequisites.push({
      action_id: depId,
      title: pickEnglish(dep.action_title),
      order_index: idxMap.get(depId) ?? 0,
      depends_on_action_ids: [...dep.depends_on_action_ids],
      completed: isDone,
    });
  }

  const nextActions: NeighborActionBrief[] = actions
    .slice(curIdx + 1, curIdx + 3)
    .map((n) => ({
      action_id: n.action_id,
      title: pickEnglish(n.action_title),
      order_index: idxMap.get(n.action_id) ?? 0,
      depends_on_action_ids: [...n.depends_on_action_ids],
      completed: completed.has(n.action_id),
    }));

  const recoveryTargets: NeighborActionBrief[] = [];
  for (const recId of cur.recovery_target_action_ids) {
    const rec = byId.get(recId);
    if (!rec) continue;
    recoveryTargets.push({
      action_id: recId,
      title: pickEnglish(rec.action_title),
      order_index: idxMap.get(recId) ?? 0,
      depends_on_action_ids: [...rec.depends_on_action_ids],
      completed: completed.has(recId),
    });
  }

  const evidenceSummaries = cur.evidence_ids
    .map((eid) => evById.get(eid))
    .filter((e): e is NonNullable<typeof e> => Boolean(e))
    .map((ev) => ({
      evidence_id: ev.evidence_id,
      timestamp_label: ev.timestamp_label,
      media_id: ev.media_id,
      visual_observation: ev.visual_observation.slice(0, 300),
    }));

  const openUncertainties = cur.uncertainty_ids
    .map((uid) => uncById.get(uid))
    .filter((u): u is NonNullable<typeof u> => Boolean(u))
    .map((u) => `${u.question} (${u.why_unresolved})`);

  const safetyNotes = view.safety_considerations
    .map((s) => pickEnglish(s.description))
    .slice(0, 4);

  return {
    package_id: view.package_id,
    package_title: pickEnglish(view.title),
    current_action_id: cur.action_id,
    current_action_title: pickEnglish(cur.action_title),
    stage_title: pickEnglish(cur.stage_title),
    instruction: pickEnglish(cur.instruction),
    expected_completion_cues: [...(chkByAction.get(cur.action_id)?.completion_cues || [])],
    prerequisites,
    missing_prerequisites: missingPrerequisites,
    next_actions: nextActions,
    recovery_targets: recoveryTargets,
    allowed_evidence_ids: cur.evidence_ids.filter((id) => evById.has(id)),
    evidence_summaries: evidenceSummaries,
    open_uncertainties: openUncertainties,
    safety_notes: safetyNotes,
    completed_action_ids: [...completed].sort(),
  };
}

export function validateLiveObservation(
  observation: LiveObservation,
  view: AppPackageView,
  currentActionId: string,
  completedActionIds: Iterable<string>,
): ValidatedObservationResult {
  const actionMap = new Map(view.procedure_outline.map((a) => [a.action_id, a]));
  const evidenceSet = new Set(view.evidence_explorer.map((e) => e.evidence_id));
  const completed = new Set(completedActionIds);
  const reasons: string[] = [];

  if (!actionMap.has(observation.current_action_id)) {
    reasons.push(`Unknown current_action_id "${observation.current_action_id}".`);
  } else if (observation.current_action_id !== currentActionId) {
    reasons.push(
      `Observation action "${observation.current_action_id}" does not match active action "${currentActionId}".`,
    );
  }

  const validEvidenceIds: string[] = [];
  const rejectedEvidenceIds: string[] = [];
  for (const eid of observation.evidence_ids || []) {
    if (evidenceSet.has(eid)) {
      validEvidenceIds.push(eid);
    } else {
      rejectedEvidenceIds.push(eid);
    }
  }
  if (rejectedEvidenceIds.length > 0) {
    reasons.push(`Rejected unknown evidence_ids: ${rejectedEvidenceIds.join(", ")}.`);
  }

  let validNext: string | null = null;
  if (observation.proposed_next_action_id) {
    const nxtId = observation.proposed_next_action_id;
    const nxt = actionMap.get(nxtId);
    if (!nxt) {
      reasons.push(`Rejected fabricated proposed_next_action_id "${nxtId}".`);
    } else {
      const unmet = nxt.depends_on_action_ids.filter(
        (dep) => !completed.has(dep) && dep !== currentActionId,
      );
      if (unmet.length > 0) {
        reasons.push(
          `Blocked prerequisite-skipping transition to "${nxtId}"; unmet prerequisites: ${unmet.join(", ")}.`,
        );
      } else if (
        nxt.depends_on_action_ids.includes(currentActionId) &&
        observation.category !== "consistent_with_expected_state"
      ) {
        reasons.push(
          `Blocked transition proposal to "${nxtId}" while current action "${currentActionId}" is not observed consistent.`,
        );
      } else {
        validNext = nxtId;
      }
    }
  }

  let validRec: string | null = null;
  if (observation.proposed_recovery_action_id) {
    const recId = observation.proposed_recovery_action_id;
    if (!actionMap.has(recId)) {
      reasons.push(`Rejected fabricated proposed_recovery_action_id "${recId}".`);
    } else {
      validRec = recId;
    }
  }

  const accepted =
    observation.current_action_id === currentActionId &&
    actionMap.has(observation.current_action_id);

  return {
    accepted,
    observation,
    valid_evidence_ids: validEvidenceIds,
    rejected_evidence_ids: rejectedEvidenceIds,
    valid_proposed_next_action_id: validNext,
    valid_proposed_recovery_action_id: validRec,
    rejection_reasons: reasons,
    requires_learner_confirmation: true,
    advisory_ai_consistent:
      accepted && observation.category === "consistent_with_expected_state",
  };
}

export interface CoachingReadiness {
  level: "ready" | "limited" | "insufficient";
  headline: string;
  reasons: string[];
  actionCount: number;
  actionsWithEvidence: number;
  actionsWithCues: number;
  recoveryEdges: number;
}

/**
 * Assess honestly whether a package contains enough observable state, evidence links,
 * and step structure for responsible interactive coaching (works for ANY domain).
 */
export function assessCoachingReadiness(view: AppPackageView): CoachingReadiness {
  const actions = view.procedure_outline || [];
  const evSet = new Set((view.evidence_explorer || []).map((e) => e.evidence_id));
  const chkByAction = new Map(
    (view.initial_coaching_state?.checkpoints || []).map((c) => [c.action_id, c]),
  );
  const actionsWithEvidence = actions.filter((a) =>
    (a.evidence_ids || []).some((eid) => evSet.has(eid)),
  ).length;
  const actionsWithCues = actions.filter(
    (a) => (chkByAction.get(a.action_id)?.completion_cues || []).length > 0,
  ).length;
  const recoveryEdges = actions.reduce(
    (sum, a) => sum + (a.recovery_target_action_ids || []).length,
    0,
  );
  const reasons: string[] = [];
  if (actions.length === 0) {
    return {
      level: "insufficient",
      headline: "No extracted procedural steps available for coaching.",
      reasons: ["This package contains zero structured procedural actions."],
      actionCount: 0,
      actionsWithEvidence: 0,
      actionsWithCues: 0,
      recoveryEdges: 0,
    };
  }
  const evRatio = actionsWithEvidence / actions.length;
  if (evRatio < 0.5) {
    reasons.push(
      `Only ${actionsWithEvidence} of ${actions.length} steps link to video evidence; AI observations will stay cautious.`,
    );
  }
  if (actionsWithCues === 0) {
    reasons.push(
      "No explicit observable completion cues were extracted; the coach will compare your work against visual evidence descriptions instead.",
    );
  }
  if ((view.uncertainties || []).length > 0) {
    reasons.push(
      `${view.uncertainties.length} open uncertainty note(s) remain unresolved and will be flagged rather than guessed.`,
    );
  }
  if (recoveryEdges === 0) {
    reasons.push(
      "No explicit rollback/recovery transitions were extracted; recovery advice will reference the current demonstration clip.",
    );
  }
  const level: CoachingReadiness["level"] =
    evRatio < 0.35 ? "insufficient" : actionsWithCues > 0 && evRatio >= 0.75 ? "ready" : "limited";
  const headline =
    level === "ready"
      ? "Grounded for interactive coaching (advisory only)"
      : level === "limited"
        ? "Supported with limited completion cues — video-guided practice recommended alongside AI feedback"
        : "Limited evidence coverage — best suited for video-guided practice rather than live visual checking";
  return {
    level,
    headline,
    reasons,
    actionCount: actions.length,
    actionsWithEvidence,
    actionsWithCues,
    recoveryEdges,
  };
}

export function buildCoachSystemInstruction(ctx: StepCoachingContext): string {
  const cues =
    ctx.expected_completion_cues.length > 0
      ? ctx.expected_completion_cues.map((c) => `- ${c}`).join("\n")
      : "- Confirm against the reference clip visual cues.";
  const prereqs =
    ctx.prerequisites.length > 0
      ? ctx.prerequisites
          .map((p) => `- ${p.action_id}: ${p.title} (${p.completed ? "completed" : "not yet confirmed"})`)
          .join("\n")
      : "- None (entry step).";
  const nextList =
    ctx.next_actions.length > 0
      ? ctx.next_actions.map((n) => `- ${n.action_id}: ${n.title}`).join("\n")
      : "- End of extracted sequence.";
  const recList =
    ctx.recovery_targets.length > 0
      ? ctx.recovery_targets.map((r) => `- ${r.action_id}: ${r.title}`).join("\n")
      : "- No explicit rollback target documented; suggest rewatching the reference clip.";
  const evList =
    ctx.evidence_summaries.length > 0
      ? ctx.evidence_summaries
          .map((e) => `- ${e.evidence_id} (${e.timestamp_label}): ${e.visual_observation}`)
          .join("\n")
      : "- No evidence interval attached.";
  const uncs =
    ctx.open_uncertainties.length > 0
      ? ctx.open_uncertainties.map((u) => `- ${u}`).join("\n")
      : "- None recorded for this step.";

  return [
    "You are KnowRelay's generalized hands-on apprenticeship coach helping a learner perform ANY preserved human demonstration.",
    "You are NOT the original demonstrator. Never impersonate the creator, clone their voice, or invent quotations.",
    "Follow this coaching loop honestly on every visual check:",
    "1. Identify the learner's current action and observable physical state.",
    "2. Compare what is visibly shown against the source demonstration cues and evidence.",
    "3. If you see a deviation, name it gently and give one specific, understandable correction grounded in this package.",
    "4. On follow-up checks after an adjustment, reassess the updated state clearly before suggesting advancement.",
    "5. If the camera view is occluded, blurry, poorly lit, or out of frame, emit `insufficient_visibility` and ask for a better angle rather than guessing.",
    "Speak concisely, warmly, and practically (1-3 sentences per turn). Always call `report_observation` when evaluating the learner's workspace.",
    "Never invent new action IDs or evidence IDs. Only the learner may confirm step completion.",
    "",
    `PROCEDURE: ${ctx.package_title} (${ctx.package_id})`,
    `STAGE: ${ctx.stage_title}`,
    `CURRENT ACTION: ${ctx.current_action_id} — ${ctx.current_action_title}`,
    `INSTRUCTION: ${ctx.instruction}`,
    `EXPECTED COMPLETION CUES:\n${cues}`,
    `PREREQUISITES:\n${prereqs}`,
    `UPCOMING ACTIONS (do not skip prerequisites):\n${nextList}`,
    `DOCUMENTED RECOVERY TARGETS:\n${recList}`,
    `ALLOWED EVIDENCE IDS:\n${evList}`,
    `OPEN UNCERTAINTIES:\n${uncs}`,
  ].join("\n");
}
