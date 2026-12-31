import { fetchLibraryIndex, fetchPackageView, resolveMediaSrc } from "../lib/api";
import { renderFooter, renderHeader } from "../lib/brand";
import {
  epistemicLabel,
  escapeHtml,
  formatMs,
  reviewStatusLabel,
  uncertaintyCategoryLabel,
} from "../lib/format";
import { extractPackageSlug } from "../lib/routing";
import { getEnglishTranslation, getSourceDisplay, packageTitleText, resolveText } from "../lib/text";
import type {
  AppPackageView,
  EvidenceExplorerEntry,
  LocalizedText,
  ProcedureOutlineItem,
} from "../types/contract";

type StudioTab = "procedure" | "claims" | "evidence" | "glossary" | "uncertainty";

interface ExplorerState {
  activeLang: string;
  activeMediaId: string;
  activeTab: StudioTab;
  selectedStageId: string | null;
  selectedActionId: string | null;
  selectedClaimId: string | null;
  selectedEvidenceId: string | null;
  claimFilter: string;
  mediaUnavailable: boolean;
}

const DEFAULT_LOCAL_SLUG = "enxertia-p1-full-segmented-v2";

function renderLocalizedBlock(loc: LocalizedText, activeLang: string, isUndMode: boolean): string {
  const src = getSourceDisplay(loc, "No spoken text recorded in this source.");
  const en = getEnglishTranslation(loc);

  if (isUndMode) {
    return `
      <div class="lang-pane">
        <div class="lang-pane-label">Visual observation (English summary — no spoken language)</div>
        <div>${escapeHtml(en.technical)}</div>
      </div>
    `;
  }

  if (loc.source_language.toLowerCase().startsWith("en") && !en.hasTranslation) {
    return `<p>${escapeHtml(src.text)}</p>`;
  }

  const ambiguitiesHtml =
    en.ambiguities.length > 0
      ? `<p class="muted"><strong>Translation notes:</strong> ${escapeHtml(en.ambiguities.join(" · "))}</p>`
      : "";

  if (activeLang === "side-by-side") {
    return `
      <div class="bilingual-grid">
        <div class="lang-pane">
          <div class="lang-pane-label">Original (${escapeHtml(loc.source_language)})</div>
          <div>${escapeHtml(src.text)}</div>
        </div>
        <div class="lang-pane">
          <div class="lang-pane-label">English interpretation</div>
          <div><strong>Technical:</strong> ${escapeHtml(en.technical)}</div>
          ${en.literal && en.literal !== en.technical ? `<div class="muted"><strong>Literal:</strong> ${escapeHtml(en.literal)}</div>` : ""}
          ${ambiguitiesHtml}
        </div>
      </div>
    `;
  }

  if (activeLang === loc.source_language) {
    return `
      <div class="lang-pane">
        <div class="lang-pane-label">Original (${escapeHtml(loc.source_language)})</div>
        <div>${escapeHtml(src.text)}</div>
      </div>
    `;
  }

  return `
    <div class="lang-pane">
      <div class="lang-pane-label">English interpretation (from ${escapeHtml(loc.source_language)})</div>
      <div>${escapeHtml(en.technical)}</div>
      ${en.literal && en.literal !== en.technical ? `<div class="muted"><strong>Literal:</strong> ${escapeHtml(en.literal)}</div>` : ""}
      ${ambiguitiesHtml}
    </div>
  `;
}

export async function renderExplore(root: HTMLElement): Promise<void> {
  const requestedSlug = extractPackageSlug("explore");
  root.innerHTML = `
    ${renderHeader("/explore/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Evidence Explorer Studio</p>
          <h1 id="studio-title">Loading knowledge package…</h1>
          <p id="studio-desc" class="lead">Inspect source footage, procedural steps, atomic claims, language views, and open questions.</p>
        </div>
      </section>
      <div class="container" id="studio-shell">
        <div class="notice" role="status" aria-live="polite"><p>Loading studio data…</p></div>
      </div>
    </main>
    ${renderFooter()}
  `;

  const titleEl = root.querySelector<HTMLElement>("#studio-title")!;
  const descEl = root.querySelector<HTMLElement>("#studio-desc")!;
  const shellEl = root.querySelector<HTMLElement>("#studio-shell")!;

  const library = await fetchLibraryIndex();
  const slugToLoad =
    requestedSlug ||
    (library.packages.some((p) => p.package_id === DEFAULT_LOCAL_SLUG)
      ? DEFAULT_LOCAL_SLUG
      : library.packages[0]?.package_id || "synthetic-example-v1-1");

  const fetched = await fetchPackageView(slugToLoad);
  if (fetched.status !== "ok") {
    titleEl.textContent =
      fetched.status === "invalid_id" ? "Invalid package identifier" : "Package not found";
    descEl.textContent =
      fetched.status === "invalid_id"
        ? "Package IDs must contain only lowercase letters, numbers, hyphens, or underscores."
        : `No knowledge package named "${slugToLoad}" is available in this environment.`;
    shellEl.innerHTML = `
      <div class="section-tight">
        <div class="notice notice-danger" role="alert">
          <p>${
            fetched.status === "invalid_id"
              ? escapeHtml(fetched.message)
              : `Could not load <span class="mono">${escapeHtml(slugToLoad)}</span>. Local Phase 1 packages are only served when running the local Vite dev server.`
          }</p>
        </div>
        <div class="act-actions">
          <a class="btn btn-primary" href="/library/">Return to Library</a>
          <a class="btn" href="/explore/synthetic-example-v1-1/">Open Synthetic Fixture</a>
        </div>
      </div>
    `;
    return;
  }

  const view: AppPackageView = fetched.view;
  const isUndMode = view.languages.some((l) => l.code === "und" && l.is_source);
  const isBilingual = !isUndMode && view.languages.length > 1;
  const firstAction = view.procedure_outline[0] || null;

  const state: ExplorerState = {
    activeLang: isBilingual ? "side-by-side" : isUndMode ? "en" : view.languages[0]?.code || "en",
    activeMediaId: view.source_media[0]?.media_id || "",
    activeTab: "procedure",
    selectedStageId: firstAction?.stage_id || null,
    selectedActionId: firstAction?.action_id || null,
    selectedClaimId: null,
    selectedEvidenceId: null,
    claimFilter: "all",
    mediaUnavailable: false,
  };

  titleEl.textContent = packageTitleText(view.title, "en");
  document.title = `${packageTitleText(view.title, "en")} — KnowRelay Studio`;
  descEl.textContent = packageTitleText(view.description, "en");

  const evidenceById = new Map<string, EvidenceExplorerEntry>();
  for (const ev of view.evidence_explorer) evidenceById.set(ev.evidence_id, ev);

  const actionById = new Map<string, ProcedureOutlineItem>();
  for (const act of view.procedure_outline) actionById.set(act.action_id, act);

  const stages: Array<{ stage_id: string; stage_order: number; title: LocalizedText; actions: ProcedureOutlineItem[] }> = [];
  for (const act of view.procedure_outline) {
    let bucket = stages.find((s) => s.stage_id === act.stage_id);
    if (!bucket) {
      bucket = { stage_id: act.stage_id, stage_order: act.stage_order, title: act.stage_title, actions: [] };
      stages.push(bucket);
    }
    bucket.actions.push(act);
  }
  stages.sort((a, b) => a.stage_order - b.stage_order);

  const packageOptionsHtml = library.packages
    .map(
      (p) =>
        `<option value="${escapeHtml(p.package_id)}"${p.package_id === view.package_id ? " selected" : ""}>${escapeHtml(packageTitleText(p.title, "en"))}</option>`,
    )
    .join("");

  const langOptionsHtml = isUndMode
    ? `<option value="en" selected>Visual Observation Mode (no spoken language)</option>`
    : [
        isBilingual ? `<option value="side-by-side"${state.activeLang === "side-by-side" ? " selected" : ""}>Side-by-side (${escapeHtml(view.languages.map((l) => l.code).join(" + "))})</option>` : "",
        ...view.languages.map(
          (l) =>
            `<option value="${escapeHtml(l.code)}"${state.activeLang === l.code ? " selected" : ""}>${escapeHtml(l.display_label)}${l.is_source ? " (source)" : ""}</option>`,
        ),
      ].join("");

  shellEl.innerHTML = `
    <div class="studio-toolbar">
      <div class="studio-controls">
        <div class="control-group">
          <label for="pkg-switcher">Package</label>
          <select id="pkg-switcher">${packageOptionsHtml}</select>
        </div>
        <div class="control-group">
          <label for="lang-switcher">Language view</label>
          <select id="lang-switcher"${isUndMode ? ' aria-describedby="und-mode-note"' : ""}>${langOptionsHtml}</select>
        </div>
      </div>
      <div class="tag-row">
        <span class="tag ${fetched.mode === "local_api" ? "tag-observed_action" : "tag-neutral"}">${
          fetched.mode === "local_api" ? "Local Phase 1 Extraction" : "Synthetic Preview Fixture"
        }</span>
        <span class="tag tag-neutral">${escapeHtml(reviewStatusLabel(view.review_summary.overall_status))}</span>
      </div>
    </div>

    ${
      isUndMode
        ? `<div id="und-mode-note" class="notice notice-warning">
             <p><strong>Visual observation mode:</strong> No spoken language was confirmed in this recording (<span class="mono">und</span>). KnowRelay displays visual observations in English and deliberately omits fabricated quotations, translations, or cultural explanations.</p>
           </div>`
        : ""
    }

    <div class="studio-layout">
      <section class="media-panel media-panel-sticky" aria-label="Source media player">
        <div class="video-stage" id="video-stage">
          <video id="source-video" controls preload="metadata" playsinline></video>
          <div id="video-fallback" class="video-unavailable" hidden>
            <p><strong>Source video unavailable locally</strong></p>
            <p id="video-fallback-msg" class="muted"></p>
            <a id="video-fallback-link" class="btn btn-light" href="#" target="_blank" rel="noopener noreferrer">Open original on Wikimedia Commons</a>
          </div>
        </div>
        <div class="media-body">
          ${
            view.source_media.length > 1
              ? `<div class="source-switcher" role="group" aria-label="Select source video" id="source-switcher"></div>`
              : ""
          }
          <div class="active-cue-box" id="active-cue-box" aria-live="polite">
            Select any timestamp or evidence link to seek the source video. Intervals are <strong>approximate observation windows</strong>, not frame-exact truth guarantees.
          </div>
          <div id="cue-timeline" class="cue-timeline" aria-label="Evidence interval markers"></div>
          <p class="credit-line" id="media-credit-line"></p>
        </div>
      </section>

      <section aria-label="Extracted knowledge inspector">
        <div class="tab-bar" role="tablist" aria-label="Inspector sections">
          <button type="button" class="tab-btn" role="tab" id="tab-procedure" data-tab="procedure" aria-controls="panel-inspector">Procedure (${view.procedure_outline.length})</button>
          <button type="button" class="tab-btn" role="tab" id="tab-claims" data-tab="claims" aria-controls="panel-inspector">Claims (${view.procedure_outline.reduce((n, a) => n + a.claims.length, 0)})</button>
          <button type="button" class="tab-btn" role="tab" id="tab-evidence" data-tab="evidence" aria-controls="panel-inspector">Evidence (${view.evidence_explorer.length})</button>
          <button type="button" class="tab-btn" role="tab" id="tab-glossary" data-tab="glossary" aria-controls="panel-inspector">Glossary (${view.glossary.length})</button>
          <button type="button" class="tab-btn" role="tab" id="tab-uncertainty" data-tab="uncertainty" aria-controls="panel-inspector">Uncertainty (${view.uncertainties.length + view.conflicts.length + view.quarantined_evidence.length})</button>
        </div>
        <div id="panel-inspector" role="tabpanel" aria-labelledby="tab-procedure"></div>
      </section>
    </div>
  `;

  const videoEl = shellEl.querySelector<HTMLVideoElement>("#source-video")!;
  const fallbackEl = shellEl.querySelector<HTMLElement>("#video-fallback")!;
  const fallbackMsg = shellEl.querySelector<HTMLElement>("#video-fallback-msg")!;
  const fallbackLink = shellEl.querySelector<HTMLAnchorElement>("#video-fallback-link")!;
  const activeCueBox = shellEl.querySelector<HTMLElement>("#active-cue-box")!;
  const cueTimeline = shellEl.querySelector<HTMLElement>("#cue-timeline")!;
  const creditLine = shellEl.querySelector<HTMLElement>("#media-credit-line")!;
  const panelEl = shellEl.querySelector<HTMLElement>("#panel-inspector")!;
  const sourceSwitcherEl = shellEl.querySelector<HTMLElement>("#source-switcher");

  let pendingSeekSeconds: number | null = null;

  function activeMediaRecord() {
    return view.source_media.find((m) => m.media_id === state.activeMediaId) || view.source_media[0];
  }

  function renderSourceBar(): void {
    if (!sourceSwitcherEl) return;
    sourceSwitcherEl.innerHTML = view.source_media
      .map(
        (m, i) =>
          `<button type="button" class="btn btn-sm${m.media_id === state.activeMediaId ? " btn-primary" : ""}" data-media-id="${escapeHtml(m.media_id)}">Source ${i + 1}: ${escapeHtml(m.title)} (${formatMs(m.duration_seconds * 1000)})</button>`,
      )
      .join("");
    sourceSwitcherEl.querySelectorAll<HTMLButtonElement>("button[data-media-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.dataset.mediaId;
        if (nextId && nextId !== state.activeMediaId) {
          switchSourceMedia(nextId, null);
        }
      });
    });
  }

  function renderCueTimeline(): void {
    const cues = view.media_cues.filter((c) => c.media_id === state.activeMediaId);
    if (cues.length === 0) {
      cueTimeline.innerHTML = `<span class="muted">No cue intervals mapped for this source video.</span>`;
      return;
    }
    cueTimeline.innerHTML = cues
      .map((c) => {
        const linkedEv = view.evidence_explorer.find(
          (e) => e.media_id === c.media_id && e.start_ms === c.start_ms,
        );
        const isActive = linkedEv && linkedEv.evidence_id === state.selectedEvidenceId;
        return `<button type="button" class="cue-btn${isActive ? " is-active" : ""}" data-media="${escapeHtml(c.media_id)}" data-start="${c.start_ms}" data-end="${c.end_ms}" data-ev="${escapeHtml(linkedEv?.evidence_id || "")}" title="${escapeHtml(c.label)}">${escapeHtml(c.start_label)}–${escapeHtml(c.end_label)}</button>`;
      })
      .join("");
    cueTimeline.querySelectorAll<HTMLButtonElement>(".cue-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const startMs = Number(btn.dataset.start || "0");
        const endMs = Number(btn.dataset.end || String(startMs));
        const evId = btn.dataset.ev || null;
        seekToEvidence(btn.dataset.media || state.activeMediaId, startMs, endMs, evId);
      });
    });
  }

  function updateCreditLine(): void {
    const media = activeMediaRecord();
    if (!media) return;
    creditLine.innerHTML = `<strong>${escapeHtml(media.title)}</strong> · Creator: ${escapeHtml(media.creator)} · License: <a href="${escapeHtml(media.license_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(media.license_id)}</a> · <a href="${escapeHtml(media.source_url)}" target="_blank" rel="noopener noreferrer">Source page</a>`;
  }

  function switchSourceMedia(mediaId: string, seekMs: number | null): void {
    const media = view.source_media.find((m) => m.media_id === mediaId);
    if (!media) return;
    state.activeMediaId = media.media_id;
    state.mediaUnavailable = false;
    videoEl.hidden = false;
    fallbackEl.hidden = true;
    const targetSrc = resolveMediaSrc(media.media_id, media.download_url);
    pendingSeekSeconds = seekMs !== null ? seekMs / 1000 : null;
    if (videoEl.getAttribute("src") !== targetSrc) {
      videoEl.setAttribute("src", targetSrc);
      videoEl.load();
    } else if (pendingSeekSeconds !== null) {
      try {
        videoEl.currentTime = pendingSeekSeconds;
        pendingSeekSeconds = null;
      } catch {
        // Defer to loadedmetadata
      }
    }
    renderSourceBar();
    renderCueTimeline();
    updateCreditLine();
  }

  videoEl.addEventListener("loadedmetadata", () => {
    if (pendingSeekSeconds !== null) {
      const clamped = Math.min(
        Math.max(0, pendingSeekSeconds),
        Number.isFinite(videoEl.duration) ? videoEl.duration : pendingSeekSeconds,
      );
      videoEl.currentTime = clamped;
      pendingSeekSeconds = null;
    }
  });

  videoEl.addEventListener("error", () => {
    const media = activeMediaRecord();
    state.mediaUnavailable = true;
    videoEl.hidden = true;
    fallbackEl.hidden = false;
    fallbackMsg.textContent =
      "The video stream could not be loaded in this environment. You can still inspect the entire procedure, claims, glossary, and uncertainty log, or open the original source directly.";
    fallbackLink.href = media?.source_url || "https://commons.wikimedia.org";
  });

  function seekToEvidence(mediaId: string, startMs: number, endMs: number, evId: string | null): void {
    state.selectedEvidenceId = evId;
    const ev = evId ? evidenceById.get(evId) : null;
    if (ev?.linked_action_ids?.[0]) {
      const act = actionById.get(ev.linked_action_ids[0]);
      if (act) {
        state.selectedActionId = act.action_id;
        state.selectedStageId = act.stage_id;
      }
    }
    const label = `${formatMs(startMs)}–${formatMs(endMs)}`;
    const mediaTitle = view.source_media.find((m) => m.media_id === mediaId)?.title || mediaId;
    activeCueBox.innerHTML = `<strong>Active interval:</strong> <span class="mono">${label}</span> in <em>${escapeHtml(mediaTitle)}</em>${
      ev
        ? `<br>${escapeHtml(ev.visual_observation)}${
            ev.source_excerpt ? `<br><span class="muted"><strong>Source excerpt (${escapeHtml(ev.excerpt_type)}):</strong> ${escapeHtml(ev.source_excerpt)}</span>` : ""
          }`
        : ""
    }<br><span class="muted">Approximate observation window — confirm exact moment in the player.</span>`;

    switchSourceMedia(mediaId, startMs);
    renderInspector();
  }

  function bindSeekButtons(container: HTMLElement): void {
    container.querySelectorAll<HTMLButtonElement>("button[data-seek-ev]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const evId = btn.dataset.seekEv || "";
        const ev = evidenceById.get(evId);
        if (!ev) return;
        seekToEvidence(ev.media_id, ev.start_ms, ev.end_ms, ev.evidence_id);
      });
    });
  }

  function renderProcedureTab(): string {
    const safetyHtml =
      view.safety_considerations.length > 0
        ? `<div class="notice notice-warning">
             <h3>Safety considerations</h3>
             <ul>${view.safety_considerations
               .map(
                 (s) =>
                   `<li><span class="tag tag-warning">${escapeHtml(s.severity.toUpperCase())}</span> <span class="tag tag-${escapeHtml(s.epistemic_status)}">${escapeHtml(epistemicLabel(s.epistemic_status))}</span> ${escapeHtml(resolveText(s.description, state.activeLang === "side-by-side" ? "en" : state.activeLang))}</li>`,
               )
               .join("")}</ul>
           </div>`
        : "";

    return `
      ${safetyHtml}
      ${stages
        .map(
          (stage) => `
          <div class="stage-block">
            <h2 class="stage-heading">Stage ${stage.stage_order}: ${escapeHtml(resolveText(stage.title, state.activeLang === "side-by-side" ? "en" : state.activeLang))}</h2>
            ${stage.actions
              .map((act) => {
                const isSelected = act.action_id === state.selectedActionId;
                const deps =
                  act.depends_on_action_ids.length > 0
                    ? `<span><strong>Depends on:</strong> ${act.depends_on_action_ids.map((id) => escapeHtml(actionById.get(id) ? resolveText(actionById.get(id)!.action_title, "en") : id)).join(", ")}</span>`
                    : `<span><strong>Entry step</strong></span>`;
                const recovery =
                  act.recovery_target_action_ids.length > 0
                    ? `<span><strong>Recovery path →</strong> ${act.recovery_target_action_ids.map((id) => escapeHtml(actionById.get(id) ? resolveText(actionById.get(id)!.action_title, "en") : id)).join(", ")}</span>`
                    : "";
                const evButtons = act.evidence_ids
                  .map((evId) => {
                    const ev = evidenceById.get(evId);
                    if (!ev) return "";
                    return `<button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`;
                  })
                  .join("");

                return `
                  <article class="action-card${isSelected ? " is-selected" : ""}" data-action-id="${escapeHtml(act.action_id)}">
                    <button type="button" class="action-select-btn" data-select-action="${escapeHtml(act.action_id)}" aria-pressed="${isSelected ? "true" : "false"}">
                      <span class="action-title-row">
                        <strong>${stage.stage_order}.${act.action_order} ${escapeHtml(resolveText(act.action_title, state.activeLang === "side-by-side" ? "en" : state.activeLang))}</strong>
                        <span class="tag tag-${escapeHtml(act.epistemic_status)}">${escapeHtml(epistemicLabel(act.epistemic_status))}</span>
                      </span>
                    </button>
                    ${renderLocalizedBlock(act.instruction, state.activeLang, isUndMode)}
                    <div class="action-meta-row">
                      ${deps}
                      ${recovery}
                      <span><strong>Claims:</strong> ${act.claims.length}</span>
                      ${act.uncertainty_ids.length > 0 ? `<span class="tag tag-warning">${act.uncertainty_ids.length} open question${act.uncertainty_ids.length === 1 ? "" : "s"}</span>` : ""}
                    </div>
                    ${evButtons ? `<div class="evidence-actions">${evButtons}</div>` : ""}
                  </article>
                `;
              })
              .join("")}
          </div>`,
        )
        .join("")}
    `;
  }

  function renderClaimsTab(): string {
    const allClaims = view.procedure_outline.flatMap((act) =>
      act.claims.map((claim) => ({ action: act, claim })),
    );
    const filtered =
      state.claimFilter === "all"
        ? allClaims
        : allClaims.filter((item) => item.claim.epistemic_status === state.claimFilter);

    return `
      <div class="notice">
        <p><strong>Evidence links are not proof:</strong> Clicking a timestamp confirms where an observation or statement occurred in the source video. Independent verification requires an external authoritative reference or human reviewer.</p>
      </div>
      <div class="filter-bar">
        <label for="claim-epistemic-filter"><strong>Filter by claim label:</strong></label>
        <select id="claim-epistemic-filter">
          <option value="all"${state.claimFilter === "all" ? " selected" : ""}>All claims (${allClaims.length})</option>
          <option value="observed_action"${state.claimFilter === "observed_action" ? " selected" : ""}>Observed Action</option>
          <option value="spoken_instruction"${state.claimFilter === "spoken_instruction" ? " selected" : ""}>Spoken Instruction</option>
          <option value="model_inference"${state.claimFilter === "model_inference" ? " selected" : ""}>Model Inference</option>
          <option value="independently_verified_fact"${state.claimFilter === "independently_verified_fact" ? " selected" : ""}>Independently Verified Fact</option>
        </select>
      </div>
      ${
        filtered.length === 0
          ? `<p class="muted">No claims match this filter in this package.</p>`
          : filtered
              .map(({ action, claim }) => {
                const isSelected = claim.claim_id === state.selectedClaimId;
                const evBtns = claim.evidence_ids
                  .map((evId) => {
                    const ev = evidenceById.get(evId);
                    if (!ev) return "";
                    return `<button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`;
                  })
                  .join("");
                return `
                  <article class="claim-card${isSelected ? " is-selected" : ""}">
                    <div class="tag-row">
                      <span class="tag tag-${escapeHtml(claim.epistemic_status)}">${escapeHtml(epistemicLabel(claim.epistemic_status))}</span>
                      <span class="tag tag-neutral">${claim.verification_source ? "Externally Verified" : "Unverified"}</span>
                    </div>
                    <p class="muted"><strong>Action:</strong> ${escapeHtml(resolveText(action.action_title, "en"))}</p>
                    ${renderLocalizedBlock(claim.statement, state.activeLang, isUndMode)}
                    ${claim.uncertainty_note ? `<p class="muted"><strong>Uncertainty note:</strong> ${escapeHtml(claim.uncertainty_note)}</p>` : ""}
                    <div class="evidence-actions">
                      ${evBtns || `<span class="muted">No timestamped evidence link attached.</span>`}
                      <button type="button" class="btn btn-sm" data-select-claim="${escapeHtml(claim.claim_id)}" data-claim-action="${escapeHtml(action.action_id)}">${isSelected ? "Selected" : "Highlight claim"}</button>
                    </div>
                  </article>
                `;
              })
              .join("")
      }
    `;
  }

  function renderEvidenceTab(): string {
    return `
      <p class="muted">Each entry maps to a specific source video and approximate time interval. Multi-video packages seek automatically to the correct recording.</p>
      ${view.evidence_explorer
        .map((ev) => {
          const mediaTitle = view.source_media.find((m) => m.media_id === ev.media_id)?.title || ev.media_id;
          const excerptBlock = ev.source_excerpt
            ? `<div class="bilingual-grid">
                 <div class="lang-pane">
                   <div class="lang-pane-label">Source excerpt (${escapeHtml(ev.excerpt_type.replaceAll("_", " "))})</div>
                   <div>${escapeHtml(ev.source_excerpt)}</div>
                 </div>
                 <div class="lang-pane">
                   <div class="lang-pane-label">English gloss</div>
                   <div>${escapeHtml(ev.english_gloss || "No gloss provided.")}</div>
                 </div>
               </div>`
            : `<p class="muted"><em>No spoken excerpt recorded (${escapeHtml(ev.excerpt_type)}).</em></p>`;

          return `
            <article class="evidence-card${ev.evidence_id === state.selectedEvidenceId ? " is-selected" : ""}">
              <div class="action-title-row">
                <button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>
                <span class="tag tag-${escapeHtml(ev.epistemic_status)}">${escapeHtml(epistemicLabel(ev.epistemic_status))}</span>
              </div>
              <p class="muted"><strong>Source:</strong> ${escapeHtml(mediaTitle)} · <strong>Modality:</strong> ${escapeHtml(ev.modality)}</p>
              <p>${escapeHtml(ev.visual_observation)}</p>
              ${excerptBlock}
            </article>
          `;
        })
        .join("")}
    `;
  }

  function renderGlossaryTab(): string {
    if (view.glossary.length === 0) {
      return `<p class="muted">No domain terminology entries were recorded for this package.</p>`;
    }
    return view.glossary
      .map((term) => {
        const evBtns = term.evidence_ids
          .map((evId) => {
            const ev = evidenceById.get(evId);
            if (!ev) return "";
            return `<button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`;
          })
          .join("");
        return `
          <article class="glossary-card">
            <div class="action-title-row">
              <h3>${escapeHtml(term.source_term)}</h3>
              <span class="tag tag-neutral">${escapeHtml(term.source_language)} · ${escapeHtml(reviewStatusLabel(term.review_status))}</span>
            </div>
            <p><strong>Literal translation:</strong> ${escapeHtml(term.literal_translation || "—")}</p>
            <p><strong>Technical equivalent:</strong> ${escapeHtml(term.technical_equivalent || "—")}</p>
            ${term.visual_context ? `<p class="muted"><strong>Visual context:</strong> ${escapeHtml(term.visual_context)}</p>` : ""}
            ${term.uncertainty_note ? `<p class="tag tag-warning">Ambiguity: ${escapeHtml(term.uncertainty_note)}</p>` : ""}
            ${evBtns ? `<div class="evidence-actions">${evBtns}</div>` : ""}
          </article>
        `;
      })
      .join("");
  }

  function renderUncertaintyTab(): string {
    const uncHtml =
      view.uncertainties.length === 0
        ? `<p class="muted">No open questions recorded.</p>`
        : view.uncertainties
            .map(
              (u) => `
              <article class="uncertainty-card">
                <div class="tag-row">
                  <span class="tag tag-warning">${escapeHtml(uncertaintyCategoryLabel(u.category))}</span>
                  <span class="tag tag-neutral">${escapeHtml(u.resolution_status.replaceAll("_", " "))}</span>
                </div>
                <h3>${escapeHtml(u.question)}</h3>
                <p>${escapeHtml(u.why_unresolved)}</p>
                <div class="evidence-actions">
                  ${u.evidence_ids
                    .map((id) => {
                      const ev = evidenceById.get(id);
                      return ev
                        ? `<button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`
                        : "";
                    })
                    .join("")}
                </div>
              </article>`,
            )
            .join("");

    const confHtml =
      view.conflicts.length === 0
        ? `<p class="muted">No conflicting observations across assembly windows.</p>`
        : view.conflicts
            .map(
              (c) => `
              <article class="uncertainty-card is-conflict">
                <div class="tag-row">
                  <span class="tag tag-warning">Conflicting Observation</span>
                  <span class="tag tag-neutral">${escapeHtml(c.resolution_status.replaceAll("_", " "))}</span>
                </div>
                <h3>${escapeHtml(c.topic)}</h3>
                <div class="bilingual-grid">
                  <div class="lang-pane">
                    <div class="lang-pane-label">Window A (${escapeHtml(c.window_a_id)})</div>
                    <div>${escapeHtml(c.observation_a)}</div>
                  </div>
                  <div class="lang-pane">
                    <div class="lang-pane-label">Window B (${escapeHtml(c.window_b_id)})</div>
                    <div>${escapeHtml(c.observation_b)}</div>
                  </div>
                </div>
              </article>`,
            )
            .join("");

    const quarHtml =
      view.quarantined_evidence.length === 0
        ? `<p class="muted">No quarantined or malformed evidence timestamps in this package.</p>`
        : view.quarantined_evidence
            .map(
              (q) => `
              <article class="uncertainty-card is-quarantine">
                <div class="tag-row">
                  <span class="tag tag-danger">Quarantined Evidence</span>
                </div>
                <p><strong>Raw range:</strong> <span class="mono">${escapeHtml(q.start_raw)}–${escapeHtml(q.end_raw)}</span></p>
                <p><strong>Reason:</strong> ${escapeHtml(q.reason)}</p>
              </article>`,
            )
            .join("");

    return `
      <div class="notice">
        <p><strong>Why this tab matters:</strong> Responsible knowledge preservation surfaces what the camera missed, what remains ambiguous, and where two analysis windows disagreed — instead of smoothing doubts away.</p>
      </div>
      <h2>Unanswered questions (${view.uncertainties.length})</h2>
      ${uncHtml}
      <h2>Conflicting observations (${view.conflicts.length})</h2>
      ${confHtml}
      <h2>Quarantined timestamps (${view.quarantined_evidence.length})</h2>
      ${quarHtml}
    `;
  }

  function renderInspector(): void {
    shellEl.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
      const isCurrent = btn.dataset.tab === state.activeTab;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
    });
    panelEl.setAttribute("aria-labelledby", `tab-${state.activeTab}`);

    switch (state.activeTab) {
      case "procedure":
        panelEl.innerHTML = renderProcedureTab();
        break;
      case "claims":
        panelEl.innerHTML = renderClaimsTab();
        break;
      case "evidence":
        panelEl.innerHTML = renderEvidenceTab();
        break;
      case "glossary":
        panelEl.innerHTML = renderGlossaryTab();
        break;
      case "uncertainty":
        panelEl.innerHTML = renderUncertaintyTab();
        break;
    }

    bindSeekButtons(panelEl);

    panelEl.querySelectorAll<HTMLButtonElement>("button[data-select-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.selectAction || "";
        const act = actionById.get(id);
        if (!act) return;
        state.selectedActionId = act.action_id;
        state.selectedStageId = act.stage_id;
        renderInspector();
      });
    });

    panelEl.querySelectorAll<HTMLButtonElement>("button[data-select-claim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedClaimId = btn.dataset.selectClaim || null;
        state.selectedActionId = btn.dataset.claimAction || state.selectedActionId;
        renderInspector();
      });
    });

    const claimFilterSel = panelEl.querySelector<HTMLSelectElement>("#claim-epistemic-filter");
    claimFilterSel?.addEventListener("change", () => {
      state.claimFilter = claimFilterSel.value;
      renderInspector();
    });
  }

  shellEl.querySelector<HTMLSelectElement>("#pkg-switcher")?.addEventListener("change", (ev) => {
    const next = (ev.target as HTMLSelectElement).value;
    window.location.href = `/explore/${encodeURIComponent(next)}/`;
  });

  shellEl.querySelector<HTMLSelectElement>("#lang-switcher")?.addEventListener("change", (ev) => {
    state.activeLang = (ev.target as HTMLSelectElement).value;
    // Intentionally preserves selectedStageId, selectedActionId, selectedClaimId, selectedEvidenceId, and activeTab.
    renderInspector();
  });

  shellEl.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = (btn.dataset.tab as StudioTab) || "procedure";
      renderInspector();
    });
  });

  if (view.source_media[0]) {
    switchSourceMedia(view.source_media[0].media_id, null);
  }
  renderInspector();
}
