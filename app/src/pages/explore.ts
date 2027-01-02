import { fetchLibraryIndex, fetchPackageView, resolveMediaSrc } from "../lib/api";
import { initChrome, renderFooter, renderHeader } from "../lib/brand";
import {
  epistemicLabel,
  escapeHtml,
  formatMs,
  reviewStatusLabel,
  uncertaintyCategoryLabel,
} from "../lib/format";
import { extractPackageSlug } from "../lib/routing";
import { extractTacitMoments } from "../lib/tacit";
import {
  resolveFullTranscriptText,
  transcriptLanguageOptions,
} from "../lib/fullTranscript";
import { getSourceDisplay, getTranslation, packageTitleText, resolveText } from "../lib/text";
import {
  isSameLanguage,
  languageDisplayName,
  momentsMissingTargetTranslation,
  resolveSourceLanguage,
  resolveTargetLanguage,
  resolveTargetObservedText,
  resolveTargetWhyVideoMatters,
  resolveTranscriptText,
  shouldShowTranscriptToggle,
} from "../lib/transcriptLanguage";
import { computeAlignedScrollTop, resolvePlaybackSync } from "../lib/videoSync";
import type {
  AppPackageView,
  EvidenceExplorerEntry,
  EvidenceTranslationEntry,
  LocalizedText,
  ProcedureOutlineItem,
} from "../types/contract";

type StudioTab = "procedure" | "transcript" | "tacit" | "claims" | "evidence" | "glossary" | "uncertainty";

interface ExplorerState {
  activeLang: string;
  activeMediaId: string;
  activeTab: StudioTab;
  autoFollow: boolean;
  selectedStageId: string | null;
  selectedActionId: string | null;
  selectedClaimId: string | null;
  selectedEvidenceId: string | null;
  playbackPrimaryActionId: string | null;
  playbackActiveActionIds: string[];
  playbackPrimaryEvidenceId: string | null;
  playbackActiveEvidenceIds: string[];
  claimFilter: string;
  mediaUnavailable: boolean;
  /** Selected Beyond-the-transcript toggle language; null defaults to target language. */
  tacitTranscriptLang: string | null;
  /** Selected Full Transcript language; null defaults to the active target language. */
  transcriptLang: string | null;
}

interface DraftInfo {
  job_id: string;
  package_id: string;
  title: string;
  model_id: string;
  actual_cost_usd?: number;
  tokens?: { input_tokens: number; output_tokens: number; thinking_tokens: number };
  file_ext: string;
}

interface DraftAuditSummary {
  quarantined_evidence?: unknown[];
  downgraded_verified_claims?: unknown[];
}

const DEFAULT_SLUG = "enxertia-p1-full-segmented-v2";

function renderLocalizedBlock(
  loc: LocalizedText,
  activeLang: string,
  isUndMode: boolean,
  targetLangs: string[],
  langLabels: Record<string, string>,
): string {
  const src = getSourceDisplay(loc, "No spoken text recorded in this source.");
  const primaryTarget = targetLangs.find((c) => c !== loc.source_language) || targetLangs[0] || "en";
  const tr = getTranslation(loc, primaryTarget);

  if (isUndMode) {
    return `
      <div class="lang-pane">
        <div class="lang-pane-label">Visual observation (English summary — no spoken language)</div>
        <div>${escapeHtml(tr.technical)}</div>
      </div>
    `;
  }

  if (activeLang === "side-by-side") {
    const tgtLabel = langLabels[tr.language] || tr.language;
    const ambiguitiesHtml =
      tr.ambiguities.length > 0
        ? `<p class="muted"><strong>Translation notes:</strong> ${escapeHtml(tr.ambiguities.join(" · "))}</p>`
        : "";
    const extraPanes = targetLangs
      .filter((c) => c !== loc.source_language && c !== primaryTarget)
      .map((c) => {
        const extra = getTranslation(loc, c);
        if (!extra.hasTranslation) return "";
        return `
          <div class="lang-pane">
            <div class="lang-pane-label">${escapeHtml(langLabels[c] || c)} (${escapeHtml(c)})</div>
            <div>${escapeHtml(extra.technical)}</div>
          </div>`;
      })
      .join("");
    return `
      <div class="bilingual-grid">
        <div class="lang-pane">
          <div class="lang-pane-label">Original (${escapeHtml(loc.source_language)})</div>
          <div>${escapeHtml(src.text)}</div>
        </div>
        <div class="lang-pane">
          <div class="lang-pane-label">${escapeHtml(tgtLabel)} interpretation</div>
          <div><strong>Technical:</strong> ${escapeHtml(tr.technical)}</div>
          ${tr.literal && tr.literal !== tr.technical ? `<div class="muted"><strong>Literal:</strong> ${escapeHtml(tr.literal)}</div>` : ""}
          ${ambiguitiesHtml}
        </div>
        ${extraPanes}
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

  const chosen = getTranslation(loc, activeLang);
  const ambiguitiesHtml =
    chosen.ambiguities.length > 0
      ? `<p class="muted"><strong>Translation notes:</strong> ${escapeHtml(chosen.ambiguities.join(" · "))}</p>`
      : "";
  return `
    <div class="lang-pane">
      <div class="lang-pane-label">${escapeHtml(langLabels[chosen.language] || chosen.language)} (from ${escapeHtml(loc.source_language)})</div>
      <div>${escapeHtml(chosen.technical)}</div>
      ${chosen.literal && chosen.literal !== chosen.technical ? `<div class="muted"><strong>Literal:</strong> ${escapeHtml(chosen.literal)}</div>` : ""}
      ${ambiguitiesHtml}
    </div>
  `;
}

function isDesktopSplit(): boolean {
  return window.innerWidth >= 1040;
}

export async function renderExplore(root: HTMLElement): Promise<void> {
  const requestedSlug = extractPackageSlug("explore");
  const qs = new URLSearchParams(window.location.search);
  const draftJobId = qs.get("draft")?.trim() || null;
  const justSaved = qs.get("saved") === "1";

  root.innerHTML = `
    ${renderHeader("/explore/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Evidence Explorer Studio</p>
          <h1 id="studio-title">Loading knowledge package…</h1>
          <p id="studio-desc" class="lead">Inspect source footage, synchronized procedural steps, atomic claims, translations, and open questions.</p>
        </div>
      </section>
      <div class="container" id="studio-shell">
        <div class="notice" role="status" aria-live="polite"><p>Loading studio data…</p></div>
      </div>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/explore/");

  const titleEl = root.querySelector<HTMLElement>("#studio-title")!;
  const descEl = root.querySelector<HTMLElement>("#studio-desc")!;
  const shellEl = root.querySelector<HTMLElement>("#studio-shell")!;

  const library = await fetchLibraryIndex();
  let view: AppPackageView;
  let sourceKindLabel = "Extracted Demonstration";
  let draftInfo: DraftInfo | null = null;
  let draftAudit: DraftAuditSummary | null = null;

  if (draftJobId) {
    try {
      const res = await fetch(`/api/create/jobs/${encodeURIComponent(draftJobId)}/view`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
        titleEl.textContent = res.status === 401 ? "Access required to review draft" : "Draft not found";
        descEl.textContent = err.message || "Sign in with Google on the Add a Video page to review this private draft.";
        shellEl.innerHTML = `
          <div class="section-tight">
            <div class="notice notice-danger" role="alert"><p>${escapeHtml(descEl.textContent)}</p></div>
            <div class="act-actions">
              <a class="btn btn-primary" href="/create/">Go to Add a Video</a>
              <a class="btn" href="/library/">Browse Library</a>
            </div>
          </div>`;
        return;
      }
      const data = (await res.json()) as {
        job: DraftInfo;
        view: AppPackageView;
        audit: DraftAuditSummary | null;
      };
      view = data.view;
      draftInfo = data.job;
      draftAudit = data.audit;
      sourceKindLabel = "Draft — Pending Approval";
    } catch {
      titleEl.textContent = "Unable to load draft";
      descEl.textContent = "Could not retrieve this draft package.";
      shellEl.innerHTML = `<div class="section-tight"><a class="btn btn-primary" href="/create/">Return to Add a Video</a></div>`;
      return;
    }
  } else {
    const slugToLoad =
      requestedSlug ||
      (library.packages.some((p) => p.package_id === DEFAULT_SLUG)
        ? DEFAULT_SLUG
        : library.packages[0]?.package_id || "synthetic-example-v1-1");
    const fetched = await fetchPackageView(slugToLoad);
    if (fetched.status !== "ok") {
      titleEl.textContent =
        fetched.status === "invalid_id" ? "Invalid package identifier" : "Package not found";
      descEl.textContent =
        fetched.status === "invalid_id"
          ? "Package IDs must contain only lowercase letters, numbers, hyphens, or underscores."
          : `No knowledge package named "${slugToLoad}" is available right now.`;
      shellEl.innerHTML = `
        <div class="section-tight">
          <div class="notice notice-danger" role="alert">
            <p>${
              fetched.status === "invalid_id"
                ? escapeHtml(fetched.message)
                : `Could not load <span class="mono">${escapeHtml(slugToLoad)}</span>. Return to the library to open an available package.`
            }</p>
          </div>
          <div class="act-actions">
            <a class="btn btn-primary" href="/library/">Return to Library</a>
          </div>
        </div>
      `;
      return;
    }
    view = fetched.view;
    sourceKindLabel =
      fetched.mode === "local_api" ? "Extracted Demonstration" : "Sample Reference";
  }

  const isUndMode = view.languages.some((l) => l.code === "und" && l.is_source);
  const targetLangs = view.languages.filter((l) => !l.is_source).map((l) => l.code);
  if (targetLangs.length === 0 && view.languages[0]) targetLangs.push(view.languages[0].code);
  const langLabels: Record<string, string> = {};
  for (const l of view.languages) langLabels[l.code] = l.display_label;
  const isBilingual = !isUndMode && view.languages.length > 1;
  const firstAction = view.procedure_outline[0] || null;

  const requestedTab = qs.get("tab")?.trim() as StudioTab | undefined;
  const savedVis = qs.get("vis");
  const validTabs = new Set<StudioTab>(["procedure", "transcript", "tacit", "claims", "evidence", "glossary", "uncertainty"]);
  const initialTab: StudioTab = requestedTab && validTabs.has(requestedTab) ? requestedTab : "procedure";

  const state: ExplorerState = {
    activeLang: isBilingual ? "side-by-side" : isUndMode ? "en" : view.languages[0]?.code || "en",
    activeMediaId: view.source_media[0]?.media_id || "",
    activeTab: initialTab,
    autoFollow: true,
    selectedStageId: firstAction?.stage_id || null,
    selectedActionId: firstAction?.action_id || null,
    selectedClaimId: null,
    selectedEvidenceId: null,
    playbackPrimaryActionId: null,
    playbackActiveActionIds: [],
    playbackPrimaryEvidenceId: null,
    playbackActiveEvidenceIds: [],
    claimFilter: "all",
    mediaUnavailable: false,
    tacitTranscriptLang: null,
    transcriptLang: null,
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
        isBilingual
          ? `<option value="side-by-side"${state.activeLang === "side-by-side" ? " selected" : ""}>Side-by-side (${escapeHtml(view.languages.map((l) => l.code).join(" + "))})</option>`
          : "",
        ...view.languages.map(
          (l) =>
            `<option value="${escapeHtml(l.code)}"${state.activeLang === l.code ? " selected" : ""}>${escapeHtml(l.display_label)}${l.is_source ? " (source)" : ""}</option>`,
        ),
      ].join("");

  const tacitMoments = extractTacitMoments(view);
  const transcriptSegments = view.transcript?.segments || [];

  const savedBannerHtml = justSaved
    ? `<div class="notice notice-success" role="status">
         <p><strong>${savedVis === "public" ? "Published to the KnowRelay Public Library." : "Saved privately to My Library."}</strong>${
           savedVis === "public"
             ? " Anyone can now browse this package with its creator attribution and license."
             : " Only your signed-in Google account can view or stream this package. You can publish it anytime from the Library."
         } <a href="/learn/${encodeURIComponent(view.package_id)}/">Practice this skill →</a></p>
       </div>`
    : "";

  const draftBannerHtml = draftInfo
    ? `<div class="notice notice-warning draft-review-banner" id="draft-review-banner">
         <div class="draft-banner-top">
           <div>
             <strong>Draft ready for review</strong> — extracted with <span class="mono">${escapeHtml(draftInfo.model_id)}</span>${
               typeof draftInfo.actual_cost_usd === "number"
                 ? ` · conservative cost <strong>$${draftInfo.actual_cost_usd.toFixed(4)}</strong>`
                 : ""
             }${
               draftInfo.tokens
                 ? ` · ${(draftInfo.tokens.input_tokens + draftInfo.tokens.output_tokens + draftInfo.tokens.thinking_tokens).toLocaleString()} tokens`
                 : ""
             }${
               draftAudit?.quarantined_evidence?.length
                 ? ` · ${draftAudit.quarantined_evidence.length} quarantined timestamp(s)`
                 : ""
             }
           </div>
           <div class="act-actions">
             <button type="button" class="btn btn-primary btn-sm" id="save-private-btn">Save to My Library (Private)</button>
             <button type="button" class="btn btn-copper btn-sm" id="approve-publish-btn">Save &amp; Publish Publicly</button>
             <button type="button" class="btn btn-sm" id="discard-draft-btn">Discard Draft</button>
           </div>
         </div>
         <label class="check-label mt-sm">
           <input type="checkbox" id="draft-attr-confirm" />
           <span class="muted">Required for public publishing: I confirm creator attribution, license, and rights information are accurate.</span>
         </label>
         <p id="draft-action-msg" class="muted mt-sm" role="status" aria-live="polite">Play the video, inspect evidence links and uncertainties, then save privately (default) or publish publicly.</p>
       </div>`
    : "";

  shellEl.innerHTML = `
    ${savedBannerHtml}
    ${draftBannerHtml}
    <div class="studio-toolbar">
      <div class="studio-controls">
        ${
          draftInfo
            ? ""
            : `<div class="control-group">
                 <label for="pkg-switcher">Package</label>
                 <select id="pkg-switcher">${packageOptionsHtml}</select>
               </div>`
        }
        <div class="control-group">
          <label for="lang-switcher">Language view</label>
          <select id="lang-switcher"${isUndMode ? ' aria-describedby="und-mode-note"' : ""}>${langOptionsHtml}</select>
        </div>
        <label class="toggle-control" for="auto-follow-toggle" title="Highlight and scroll to the step matching current video playback">
          <input type="checkbox" id="auto-follow-toggle" checked />
          <span>Auto-follow video</span>
        </label>
      </div>
      <div class="tag-row">
        <span class="tag ${draftInfo ? "tag-warning" : "tag-observed_action"}">${escapeHtml(sourceKindLabel)}</span>
        <span class="tag tag-neutral">${escapeHtml(reviewStatusLabel(view.review_summary.overall_status))}</span>
        ${draftInfo ? "" : `<a class="btn btn-primary btn-sm" href="/learn/${encodeURIComponent(view.package_id)}/">Practice this skill</a>`}
      </div>
    </div>

    ${
      isUndMode
        ? `<div id="und-mode-note" class="notice notice-warning">
             <p><strong>Visual observation mode:</strong> No single spoken language was confirmed for procedural extraction (<span class="mono">und</span>). KnowRelay displays visual observations in English without fabricating quotations or cultural explanations; the dedicated Full Transcript preserves only audible fragments and marks unclear speech honestly.</p>
           </div>`
        : ""
    }

    <div class="studio-tabs-strip">
      <div class="tab-bar" role="tablist" aria-label="Inspector sections">
        <button type="button" class="tab-btn" role="tab" id="tab-procedure" data-tab="procedure" aria-controls="panel-inspector">Procedure (${view.procedure_outline.length})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-transcript" data-tab="transcript" aria-controls="panel-inspector">Full Transcript (${transcriptSegments.length})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-tacit" data-tab="tacit" aria-controls="panel-inspector">Beyond the Transcript (${tacitMoments.length})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-claims" data-tab="claims" aria-controls="panel-inspector">Claims (${view.procedure_outline.reduce((n, a) => n + a.claims.length, 0)})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-evidence" data-tab="evidence" aria-controls="panel-inspector">Evidence (${view.evidence_explorer.length})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-glossary" data-tab="glossary" aria-controls="panel-inspector">Glossary (${view.glossary.length})</button>
        <button type="button" class="tab-btn" role="tab" id="tab-uncertainty" data-tab="uncertainty" aria-controls="panel-inspector">Uncertainty (${view.uncertainties.length + view.conflicts.length + view.quarantined_evidence.length})</button>
      </div>
    </div>

    <div class="studio-layout">
      <section class="media-panel media-panel-sticky" aria-label="Source media player">
        <div class="video-stage" id="video-stage">
          <video id="source-video" controls preload="metadata" playsinline></video>
          <div id="video-fallback" class="video-unavailable" hidden>
            <p><strong>Source video unavailable</strong></p>
            <p id="video-fallback-msg" class="muted"></p>
            <a id="video-fallback-link" class="btn btn-light" href="#" target="_blank" rel="noopener noreferrer">Open original source</a>
          </div>
        </div>
        <div class="media-body">
          ${
            view.source_media.length > 1
              ? `<div class="source-switcher" role="group" aria-label="Select source video" id="source-switcher"></div>`
              : ""
          }
          <div class="active-cue-box" id="active-cue-box" aria-live="polite">
            Play the video or click any procedural step or timestamp to synchronize. Intervals are <strong>approximate observation windows</strong>, not frame-exact truth guarantees.
          </div>
          <div id="cue-timeline" class="cue-timeline" aria-label="Evidence interval markers"></div>
          <p class="credit-line" id="media-credit-line"></p>
        </div>
      </section>

      <section class="inspector-column" aria-label="Extracted knowledge inspector">
        <div id="panel-inspector" class="inspector-scroll" role="tabpanel" aria-labelledby="tab-procedure"></div>
      </section>
    </div>
  `;

  // Wire draft private/public save & discard controls
  if (draftInfo) {
    const savePrivBtn = shellEl.querySelector<HTMLButtonElement>("#save-private-btn");
    const approveBtn = shellEl.querySelector<HTMLButtonElement>("#approve-publish-btn");
    const discardBtn = shellEl.querySelector<HTMLButtonElement>("#discard-draft-btn");
    const attrCheck = shellEl.querySelector<HTMLInputElement>("#draft-attr-confirm");
    const draftMsg = shellEl.querySelector<HTMLElement>("#draft-action-msg")!;

    const setBusy = (busy: boolean) => {
      if (savePrivBtn) savePrivBtn.disabled = busy;
      if (approveBtn) approveBtn.disabled = busy;
      if (discardBtn) discardBtn.disabled = busy;
    };

    const saveDraft = async (visibility: "private" | "public") => {
      if (visibility === "public" && !attrCheck?.checked) {
        draftMsg.textContent = "Check the attribution & licensing confirmation box before publishing publicly.";
        return;
      }
      setBusy(true);
      draftMsg.textContent =
        visibility === "public"
          ? "Publishing package and media to the public Library…"
          : "Saving package privately to My Library…";
      try {
        const res = await fetch(`/api/create/jobs/${encodeURIComponent(draftInfo!.job_id)}/publish`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
          body: JSON.stringify({
            visibility,
            attribution_confirmed: Boolean(attrCheck?.checked),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          explore_url?: string;
          message?: string;
          error?: string;
        };
        if (!res.ok || !data.explore_url) {
          draftMsg.textContent = `Could not save: ${data.message || data.error || `HTTP ${res.status}`}`;
          setBusy(false);
          return;
        }
        window.location.href = data.explore_url;
      } catch {
        draftMsg.textContent = "Network error while saving draft.";
        setBusy(false);
      }
    };

    savePrivBtn?.addEventListener("click", () => void saveDraft("private"));
    approveBtn?.addEventListener("click", () => void saveDraft("public"));

    discardBtn?.addEventListener("click", async () => {
      if (!window.confirm("Discard this draft and delete its temporary uploaded video?")) return;
      setBusy(true);
      draftMsg.textContent = "Deleting draft…";
      await fetch(`/api/create/jobs/${encodeURIComponent(draftInfo!.job_id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "X-KnowRelay-CSRF": "1" },
      }).catch(() => {});
      window.location.href = "/create/";
    });
  }

  const videoStageEl = shellEl.querySelector<HTMLElement>("#video-stage")!;
  const videoEl = shellEl.querySelector<HTMLVideoElement>("#source-video")!;
  const fallbackEl = shellEl.querySelector<HTMLElement>("#video-fallback")!;
  const fallbackMsg = shellEl.querySelector<HTMLElement>("#video-fallback-msg")!;
  const fallbackLink = shellEl.querySelector<HTMLAnchorElement>("#video-fallback-link")!;
  const activeCueBox = shellEl.querySelector<HTMLElement>("#active-cue-box")!;
  const cueTimeline = shellEl.querySelector<HTMLElement>("#cue-timeline")!;
  const creditLine = shellEl.querySelector<HTMLElement>("#media-credit-line")!;
  const panelEl = shellEl.querySelector<HTMLElement>("#panel-inspector")!;
  const sourceSwitcherEl = shellEl.querySelector<HTMLElement>("#source-switcher");
  const autoFollowToggle = shellEl.querySelector<HTMLInputElement>("#auto-follow-toggle")!;

  let pendingSeekSeconds: number | null = null;
  let lastSyncedPrimaryKey = "";

  function activeMediaRecord() {
    return view.source_media.find((m) => m.media_id === state.activeMediaId) || view.source_media[0];
  }

  function mediaUrlFor(mediaId: string, downloadUrl: string): string {
    if (draftInfo) {
      return `/api/create/jobs/${encodeURIComponent(draftInfo.job_id)}/media`;
    }
    return resolveMediaSrc(mediaId, downloadUrl);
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
          applyPlaybackSync(false);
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
          (e) => e.media_id === c.media_id && e.start_ms === c.start_ms && e.end_ms === c.end_ms,
        );
        const evId = linkedEv?.evidence_id || "";
        const isActive =
          (evId && evId === state.selectedEvidenceId) ||
          (evId && state.playbackActiveEvidenceIds.includes(evId));
        return `<button type="button" class="cue-btn${isActive ? " is-active" : ""}" data-media="${escapeHtml(c.media_id)}" data-start="${c.start_ms}" data-end="${c.end_ms}" data-ev="${escapeHtml(evId)}" title="${escapeHtml(c.label)}">${escapeHtml(c.start_label)}–${escapeHtml(c.end_label)}</button>`;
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

  function updateActiveCueBox(currentTimeMs: number): void {
    const sync = resolvePlaybackSync(view, state.activeMediaId, currentTimeMs);
    const primaryEv =
      (sync.primaryEvidenceId ? evidenceById.get(sync.primaryEvidenceId) : null) ||
      (state.selectedEvidenceId ? evidenceById.get(state.selectedEvidenceId) : null);
    const primaryAct =
      (sync.primaryActionId ? actionById.get(sync.primaryActionId) : null) ||
      (state.selectedActionId ? actionById.get(state.selectedActionId) : null);
    const clock = formatMs(Math.max(0, Math.round(currentTimeMs)));

    if (!primaryEv && !primaryAct) {
      activeCueBox.innerHTML = `<strong>Playback:</strong> <span class="mono">${clock}</span> — Between recorded evidence intervals. Click any step or timestamp to seek.`;
      return;
    }

    const overlapNote =
      sync.activeEvidenceIds.length > 1
        ? ` <span class="tag tag-neutral">${sync.activeEvidenceIds.length} overlapping windows</span>`
        : "";
    const statusNote = sync.inGap && currentTimeMs > 0 ? " (nearest prior step)" : "";
    const actTitle = primaryAct ? resolveText(primaryAct.action_title, "en") : "";

    let bilingualSnippet = "";
    if (primaryAct && isBilingual && !isUndMode) {
      const displayLang = state.activeLang === "side-by-side" ? targetLangs[0] || "en" : state.activeLang;
      const src = getSourceDisplay(primaryAct.action_title, "");
      const tr = getTranslation(primaryAct.action_title, displayLang);
      if (src.text && tr.technical && src.text !== tr.technical) {
        bilingualSnippet = `<div class="cue-bilingual"><span><strong>${escapeHtml(primaryAct.action_title.source_language)}:</strong> ${escapeHtml(src.text)}</span> · <span><strong>${escapeHtml(tr.language)}:</strong> ${escapeHtml(tr.technical)}</span></div>`;
      }
    }

    activeCueBox.innerHTML = `
      <div><strong>At <span class="mono">${clock}</span>${statusNote}:</strong> ${
        primaryEv ? `<span class="mono">${escapeHtml(primaryEv.timestamp_label)}</span>` : ""
      }${actTitle ? ` — ${escapeHtml(actTitle)}` : ""}${overlapNote}</div>
      ${primaryEv ? `<div class="muted">${escapeHtml(primaryEv.visual_observation)}</div>` : ""}
      ${bilingualSnippet}
    `;
  }

  function alignCardToAnchor(
    cardEl: HTMLElement,
    options: { smooth: boolean; instant?: boolean },
  ): void {
    const anchorTop = isDesktopSplit()
      ? videoStageEl.getBoundingClientRect().top
      : panelEl.getBoundingClientRect().top;
    const targetTop = computeAlignedScrollTop({
      currentScrollTop: panelEl.scrollTop,
      cardTop: cardEl.getBoundingClientRect().top,
      anchorTop,
      maxScrollTop: panelEl.scrollHeight - panelEl.clientHeight,
    });
    if (options.instant) {
      // CSS `scroll-behavior: smooth` also affects `behavior: "auto"`; temporarily
      // override it so a transcript language toggle never animates/jumps the anchor.
      const previous = panelEl.style.scrollBehavior;
      panelEl.style.scrollBehavior = "auto";
      panelEl.scrollTop = targetTop;
      panelEl.style.scrollBehavior = previous;
      return;
    }
    panelEl.scrollTo({ top: targetTop, behavior: options.smooth ? "smooth" : "auto" });
  }

  function syncSelectionClasses(): void {
    panelEl.querySelectorAll<HTMLElement>(".action-card[data-action-id]").forEach((card) => {
      const aid = card.dataset.actionId || "";
      const isSel = aid === state.selectedActionId;
      card.classList.toggle("is-selected", isSel);
      card.querySelector(".action-select-btn")?.setAttribute("aria-pressed", isSel ? "true" : "false");
    });
    panelEl.querySelectorAll<HTMLElement>(".evidence-card[data-evidence-id]").forEach((card) => {
      const eid = card.dataset.evidenceId || "";
      card.classList.toggle("is-selected", eid === state.selectedEvidenceId);
    });
    cueTimeline.querySelectorAll<HTMLButtonElement>(".cue-btn").forEach((btn) => {
      const evId = btn.dataset.ev || "";
      const active =
        (evId && state.playbackActiveEvidenceIds.includes(evId)) ||
        (evId && evId === state.selectedEvidenceId);
      btn.classList.toggle("is-active", Boolean(active));
    });
  }

  /** Lightweight class/aria sync on timeupdate — never destroys DOM or focus. */
  function applyPlaybackSync(
    allowScroll: boolean,
    opts?: { forceAlign?: boolean; smooth?: boolean },
  ): void {
    const currentMs = Math.max(0, (videoEl.currentTime || 0) * 1000);
    const sync = resolvePlaybackSync(view, state.activeMediaId, currentMs);
    const forceAlign = opts?.forceAlign === true;
    const smooth = opts?.smooth !== false;

    state.playbackPrimaryActionId = sync.primaryActionId;
    state.playbackActiveActionIds = sync.activeActionIds;
    state.playbackPrimaryEvidenceId = sync.primaryEvidenceId;
    state.playbackActiveEvidenceIds = sync.activeEvidenceIds;

    const effectivePrimaryActionId =
      sync.primaryActionId || (forceAlign ? sync.nearestPriorActionId : null);
    const effectivePrimaryEvidenceId =
      sync.primaryEvidenceId || (forceAlign ? sync.nearestPriorEvidenceId : null);

    if (state.autoFollow && !sync.inGap && sync.primaryActionId) {
      state.selectedActionId = sync.primaryActionId;
      state.selectedStageId =
        actionById.get(sync.primaryActionId)?.stage_id || state.selectedStageId;
    } else if (state.autoFollow && forceAlign && effectivePrimaryActionId) {
      state.selectedActionId = effectivePrimaryActionId;
      state.selectedStageId =
        actionById.get(effectivePrimaryActionId)?.stage_id || state.selectedStageId;
    }
    if (state.autoFollow && !sync.inGap && sync.primaryEvidenceId) {
      state.selectedEvidenceId = sync.primaryEvidenceId;
    } else if (state.autoFollow && forceAlign && effectivePrimaryEvidenceId) {
      state.selectedEvidenceId = effectivePrimaryEvidenceId;
    }

    // Update cue timeline buttons in place
    cueTimeline.querySelectorAll<HTMLButtonElement>(".cue-btn").forEach((btn) => {
      const evId = btn.dataset.ev || "";
      const active =
        (evId && sync.activeEvidenceIds.includes(evId)) ||
        (evId && !sync.activeEvidenceIds.length && evId === state.selectedEvidenceId);
      btn.classList.toggle("is-active", Boolean(active));
      btn.classList.toggle("is-primary-cue", Boolean(evId && evId === sync.primaryEvidenceId));
    });

    // Update visible inspector cards in place; highlight ALL overlapping items,
    // mark ONLY the single primary item with .is-playback-primary & aria-current="step".
    let primaryCard: HTMLElement | null = null;
    let primaryKey = "";

    panelEl.querySelectorAll<HTMLElement>(".action-card[data-action-id]").forEach((card) => {
      const aid = card.dataset.actionId || "";
      const isLive = sync.activeActionIds.includes(aid);
      const isPrimary = aid === effectivePrimaryActionId && (isLive || forceAlign);
      const isSel = aid === state.selectedActionId;
      card.classList.toggle("is-playback-active", isLive);
      card.classList.toggle("is-playback-primary", isPrimary);
      card.classList.toggle("is-selected", isSel);
      if (isPrimary) {
        card.setAttribute("aria-current", "step");
        if (state.activeTab === "procedure") {
          primaryCard = card;
          primaryKey = `procedure:${aid}`;
        }
      } else {
        card.removeAttribute("aria-current");
      }
      card.querySelector(".action-select-btn")?.setAttribute("aria-pressed", isSel ? "true" : "false");
    });

    panelEl.querySelectorAll<HTMLElement>(".evidence-card[data-evidence-id]").forEach((card) => {
      const eid = card.dataset.evidenceId || "";
      const isLive = sync.activeEvidenceIds.includes(eid);
      const isPrimary = eid === effectivePrimaryEvidenceId && (isLive || forceAlign);
      card.classList.toggle("is-playback-active", isLive);
      card.classList.toggle("is-playback-primary", isPrimary);
      card.classList.toggle("is-selected", eid === state.selectedEvidenceId);
      if (isPrimary) {
        card.setAttribute("aria-current", "step");
        if (state.activeTab === "evidence" || state.activeTab === "tacit") {
          primaryCard = card;
          primaryKey = `${state.activeTab}:${eid}`;
        }
      } else {
        card.removeAttribute("aria-current");
      }
    });

    panelEl.querySelectorAll<HTMLElement>(".claim-card[data-claim-id]").forEach((card) => {
      const rawIds = (card.dataset.evidenceIds || "").split(",").filter(Boolean);
      const matches = rawIds.some((id) => sync.activeEvidenceIds.includes(id));
      const isPrimaryClaim =
        matches &&
        !primaryCard &&
        state.activeTab === "claims" &&
        rawIds.includes(effectivePrimaryEvidenceId || "");
      card.classList.toggle("is-playback-active", matches);
      card.classList.toggle("is-playback-primary", isPrimaryClaim);
      if (isPrimaryClaim) {
        card.setAttribute("aria-current", "step");
        primaryCard = card;
        primaryKey = `claims:${card.dataset.claimId || ""}`;
      } else {
        card.removeAttribute("aria-current");
      }
    });

    if (state.activeTab === "transcript") {
      panelEl.querySelectorAll<HTMLElement>(".transcript-segment[data-transcript-segment-id]").forEach((row) => {
        const segmentId = row.dataset.transcriptSegmentId || "";
        const segment = transcriptSegments.find((item) => item.segment_id === segmentId);
        if (!segment) return;
        const isLive =
          segment.media_id === state.activeMediaId &&
          currentMs >= segment.start_ms &&
          currentMs <= segment.end_ms;
        const isPrimarySegment = isLive && !primaryCard;
        row.classList.toggle("is-playback-active", isLive);
        row.classList.toggle("is-playback-primary", isPrimarySegment);
        if (isPrimarySegment) {
          row.setAttribute("aria-current", "step");
          primaryCard = row;
          primaryKey = `transcript:${segment.segment_id}`;
        } else {
          row.removeAttribute("aria-current");
        }
      });
    }

    updateActiveCueBox(currentMs);

    // Scroll strictly when Auto-follow is ON and either primary item changed or forceAlign requested.
    if (
      allowScroll &&
      state.autoFollow &&
      primaryCard &&
      primaryKey &&
      (forceAlign || primaryKey !== lastSyncedPrimaryKey)
    ) {
      lastSyncedPrimaryKey = primaryKey;
      alignCardToAnchor(primaryCard as HTMLElement, { smooth });
    }
  }

  function switchSourceMedia(mediaId: string, seekMs: number | null): void {
    const media = view.source_media.find((m) => m.media_id === mediaId);
    if (!media) return;
    state.activeMediaId = media.media_id;
    state.mediaUnavailable = false;
    videoEl.hidden = false;
    fallbackEl.hidden = true;
    const targetSrc = mediaUrlFor(media.media_id, media.download_url);
    pendingSeekSeconds = seekMs !== null ? seekMs / 1000 : null;
    if (videoEl.getAttribute("src") !== targetSrc) {
      videoEl.setAttribute("src", targetSrc);
      videoEl.load();
    } else if (pendingSeekSeconds !== null) {
      try {
        videoEl.currentTime = pendingSeekSeconds;
        pendingSeekSeconds = null;
      } catch {
        // Wait for loadedmetadata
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
    applyPlaybackSync(false);
  });

  videoEl.addEventListener("timeupdate", () => {
    applyPlaybackSync(true);
  });

  videoEl.addEventListener("seeked", () => {
    applyPlaybackSync(state.autoFollow);
  });

  videoEl.addEventListener("pause", () => {
    applyPlaybackSync(false);
  });

  videoEl.addEventListener("error", () => {
    const media = activeMediaRecord();
    state.mediaUnavailable = true;
    videoEl.hidden = true;
    fallbackEl.hidden = false;
    fallbackMsg.textContent =
      "The video stream could not be loaded right now. You can still inspect the full procedure, claims, glossary, and uncertainty log, or open the original source directly.";
    fallbackLink.href = media?.source_url || "https://commons.wikimedia.org";
  });

  function seekToEvidence(mediaId: string, startMs: number, _endMs: number, evId: string | null): void {
    state.selectedEvidenceId = evId;
    const ev = evId ? evidenceById.get(evId) : null;
    if (ev?.linked_action_ids?.[0]) {
      const act = actionById.get(ev.linked_action_ids[0]);
      if (act) {
        state.selectedActionId = act.action_id;
        state.selectedStageId = act.stage_id;
      }
    }
    syncSelectionClasses();
    if (state.autoFollow) {
      const targetCard =
        (state.activeTab === "procedure" && state.selectedActionId
          ? panelEl.querySelector<HTMLElement>(`.action-card[data-action-id="${CSS.escape(state.selectedActionId)}"]`)
          : null) ||
        (state.activeTab === "evidence" && evId
          ? panelEl.querySelector<HTMLElement>(`.evidence-card[data-evidence-id="${CSS.escape(evId)}"]`)
          : null);
      if (targetCard) {
        lastSyncedPrimaryKey =
          state.activeTab === "procedure"
            ? `procedure:${state.selectedActionId}`
            : `evidence:${evId}`;
        alignCardToAnchor(targetCard, { smooth: true });
      }
    }
    switchSourceMedia(mediaId, startMs);
    updateActiveCueBox(startMs);
  }

  function seekToAction(act: ProcedureOutlineItem): void {
    state.selectedActionId = act.action_id;
    state.selectedStageId = act.stage_id;
    const firstEv = act.evidence_ids.map((id) => evidenceById.get(id)).find(Boolean);
    if (firstEv) {
      seekToEvidence(firstEv.media_id, firstEv.start_ms, firstEv.end_ms, firstEv.evidence_id);
      return;
    }
    syncSelectionClasses();
    if (state.autoFollow) {
      const card = panelEl.querySelector<HTMLElement>(
        `.action-card[data-action-id="${CSS.escape(act.action_id)}"]`,
      );
      if (card) {
        lastSyncedPrimaryKey = `procedure:${act.action_id}`;
        alignCardToAnchor(card, { smooth: true });
      }
    }
    if (act.first_media_id && typeof act.first_timestamp_ms === "number") {
      switchSourceMedia(act.first_media_id, act.first_timestamp_ms);
    }
  }

  function bindSeekButtons(container: HTMLElement): void {
    container.querySelectorAll<HTMLButtonElement>("button[data-seek-ev]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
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
                   `<li><span class="tag tag-warning">${escapeHtml(s.severity.toUpperCase())}</span> <span class="tag tag-${escapeHtml(s.epistemic_status)}">${escapeHtml(epistemicLabel(s.epistemic_status))}</span> ${escapeHtml(resolveText(s.description, state.activeLang === "side-by-side" ? targetLangs[0] || "en" : state.activeLang))}</li>`,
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
            <h2 class="stage-heading">Stage ${stage.stage_order}: ${escapeHtml(resolveText(stage.title, state.activeLang === "side-by-side" ? targetLangs[0] || "en" : state.activeLang))}</h2>
            ${stage.actions
              .map((act) => {
                const isSelected = act.action_id === state.selectedActionId;
                const isLive = state.playbackActiveActionIds.includes(act.action_id);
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
                  <article class="action-card${isSelected ? " is-selected" : ""}${isLive ? " is-playback-active" : ""}${act.action_id === state.playbackPrimaryActionId ? " is-playback-primary" : ""}" data-action-id="${escapeHtml(act.action_id)}"${act.action_id === state.playbackPrimaryActionId ? ' aria-current="step"' : ""}>
                    <button type="button" class="action-select-btn" data-select-action="${escapeHtml(act.action_id)}" aria-pressed="${isSelected ? "true" : "false"}" title="Select step and jump video to this moment">
                      <span class="action-title-row">
                        <strong>${stage.stage_order}.${act.action_order} ${escapeHtml(resolveText(act.action_title, state.activeLang === "side-by-side" ? targetLangs[0] || "en" : state.activeLang))}</strong>
                        <span class="tag tag-${escapeHtml(act.epistemic_status)}">${escapeHtml(epistemicLabel(act.epistemic_status))}</span>
                      </span>
                    </button>
                    ${renderLocalizedBlock(act.instruction, state.activeLang, isUndMode, targetLangs, langLabels)}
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
                const isLive = claim.evidence_ids.some((id) =>
                  state.playbackActiveEvidenceIds.includes(id),
                );
                const evBtns = claim.evidence_ids
                  .map((evId) => {
                    const ev = evidenceById.get(evId);
                    if (!ev) return "";
                    return `<button type="button" class="seek-btn" data-seek-ev="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`;
                  })
                  .join("");
                return `
                  <article class="claim-card${isSelected ? " is-selected" : ""}${isLive ? " is-playback-active" : ""}" data-claim-id="${escapeHtml(claim.claim_id)}" data-evidence-ids="${escapeHtml(claim.evidence_ids.join(","))}">
                    <div class="tag-row">
                      <span class="tag tag-${escapeHtml(claim.epistemic_status)}">${escapeHtml(epistemicLabel(claim.epistemic_status))}</span>
                      <span class="tag tag-neutral">${claim.verification_source ? "Externally Verified" : "Unverified"}</span>
                    </div>
                    <p class="muted"><strong>Action:</strong> ${escapeHtml(resolveText(action.action_title, "en"))}</p>
                    ${renderLocalizedBlock(claim.statement, state.activeLang, isUndMode, targetLangs, langLabels)}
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
      <p class="muted">Each entry maps to a specific source video and approximate time interval. Multi-video packages switch recordings automatically.</p>
      ${view.evidence_explorer
        .map((ev) => {
          const mediaTitle = view.source_media.find((m) => m.media_id === ev.media_id)?.title || ev.media_id;
          const isLive = state.playbackActiveEvidenceIds.includes(ev.evidence_id);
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
            <article class="evidence-card${ev.evidence_id === state.selectedEvidenceId ? " is-selected" : ""}${isLive ? " is-playback-active" : ""}" data-evidence-id="${escapeHtml(ev.evidence_id)}">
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

  const tacitHydrationInFlight = new Set<string>();

  function updateTacitLanguageInPlace(): void {
    const sourceLang = resolveSourceLanguage(view);
    const targetLang = resolveTargetLanguage(view, state.activeLang);
    const activeLang = state.tacitTranscriptLang || targetLang;
    const momentById = new Map(tacitMoments.map((m) => [m.evidence_id, m]));
    const useSource = isSameLanguage(activeLang, sourceLang);

    panelEl.querySelectorAll<HTMLButtonElement>(".transcript-lang-btn").forEach((btn) => {
      const mode = btn.dataset.transcriptMode;
      const active = mode === "source" ? useSource : !useSource;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const activeLabel = languageDisplayName(activeLang, view);
    panelEl.querySelectorAll<HTMLElement>("[data-tacit-transcript-label]").forEach((el) => {
      el.textContent = `Transcript alone · ${activeLabel}`;
    });
    panelEl.querySelectorAll<HTMLElement>("[data-tacit-transcript]").forEach((el) => {
      const id = el.dataset.tacitTranscript || "";
      const moment = momentById.get(id);
      if (!moment) return;
      el.textContent = resolveTranscriptText(moment, activeLang, sourceLang);
    });
    panelEl.querySelectorAll<HTMLElement>("[data-tacit-observed]").forEach((el) => {
      const id = el.dataset.tacitObserved || "";
      const moment = momentById.get(id);
      if (!moment) return;
      el.textContent = resolveTargetObservedText(moment, targetLang);
    });
    panelEl.querySelectorAll<HTMLElement>("[data-tacit-why]").forEach((el) => {
      const id = el.dataset.tacitWhy || "";
      const moment = momentById.get(id);
      if (!moment) return;
      el.textContent = resolveTargetWhyVideoMatters(moment, targetLang);
    });

    const missingTranslations = momentsMissingTargetTranslation(tacitMoments, targetLang).length;
    panelEl.querySelectorAll<HTMLElement>("[data-tacit-translation-status]").forEach((el) => {
      el.textContent =
        missingTranslations > 0
          ? `Translation unavailable for ${missingTranslations} interval${missingTranslations === 1 ? "" : "s"}.`
          : "";
    });

    // Preserve classes/selection/video state untouched; only re-align the anchored card
    // in case translated text changed its height.
    const anchorCard =
      panelEl.querySelector<HTMLElement>(".tacit-card.is-playback-primary") ||
      panelEl.querySelector<HTMLElement>(".tacit-card.is-selected");
    if (anchorCard) alignCardToAnchor(anchorCard, { smooth: false, instant: true });
  }

  async function hydrateTacitTargetTranslations(targetLang: string): Promise<void> {
    if (draftInfo) return;
    const sourceLang = resolveSourceLanguage(view);
    if (!shouldShowTranscriptToggle(tacitMoments, sourceLang, targetLang)) return;
    const missing = momentsMissingTargetTranslation(tacitMoments, targetLang);
    if (missing.length === 0) return;
    // Observed/Why fall back naturally when the toggle is hidden; only fetch when
    // the target language differs from source and spoken transcripts are present.
    const cacheKey = `${view.package_id}:${targetLang}`;
    if (tacitHydrationInFlight.has(cacheKey)) return;
    tacitHydrationInFlight.add(cacheKey);
    try {
      const res = await fetch(
        `/api/packages/${encodeURIComponent(view.package_id)}/evidence-translations/${encodeURIComponent(targetLang)}`,
        { credentials: "same-origin", headers: { Accept: "application/json" } },
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        translations?: Record<string, EvidenceTranslationEntry>;
      };
      if (!data.translations) return;
      for (const ev of view.evidence_explorer) {
        const entry = data.translations[ev.evidence_id];
        if (entry) ev.translations = { ...(ev.translations || {}), [targetLang]: entry };
      }
      for (const moment of tacitMoments) {
        const entry = data.translations[moment.evidence_id];
        if (entry) {
          moment.translations = { ...moment.translations, [targetLang]: entry };
        }
      }
      if (state.activeTab === "tacit") updateTacitLanguageInPlace();
    } catch {
      // Keep existing content; no repeated inference happens client-side.
    } finally {
      tacitHydrationInFlight.delete(cacheKey);
    }
  }

  function renderFullTranscriptTab(): string {
    const transcript = view.transcript;
    if (!transcript) {
      return `
        <div class="notice">
          <p><strong>Full transcript unavailable for this package.</strong> This package predates the dedicated full-transcript artifact. Procedure steps, evidence excerpts, and Beyond the Transcript remain fully available.</p>
        </div>`;
    }
    const sourceLang = transcript.source_language || resolveSourceLanguage(view);
    const sourceLabel = languageDisplayName(sourceLang, view);
    const preferredTarget = resolveTargetLanguage(view, state.activeLang);
    const options = transcriptLanguageOptions(sourceLang, transcript.available_languages);
    if (
      !state.transcriptLang ||
      !options.some((option) => isSameLanguage(option.code, state.transcriptLang!))
    ) {
      state.transcriptLang =
        options.find((option) => isSameLanguage(option.code, preferredTarget))?.code ||
        sourceLang;
    }
    const activeLang = state.transcriptLang;
    const activeLabel = languageDisplayName(activeLang, view);
    const transcription = transcript.transcription;
    const unintelligibleCount = transcript.segments.filter(
      (segment) => segment.intelligibility === "unintelligible",
    ).length;
    const coverageNotes = transcript.coverage_notes
      ? `<p class="muted">${escapeHtml(transcript.coverage_notes)}</p>`
      : "";
    const languageToggle =
      options.length > 1
        ? `<div class="tacit-language-toolbar">
             <span class="tacit-language-label" id="full-transcript-language-label">Transcript language</span>
             <div class="transcript-language-toggle" id="full-transcript-language-toggle" role="group" aria-labelledby="full-transcript-language-label">
               ${options
                 .map(
                   (option) =>
                     `<button type="button" class="transcript-lang-btn${isSameLanguage(option.code, activeLang) ? " is-active" : ""}" data-full-transcript-lang="${escapeHtml(option.code)}" aria-pressed="${isSameLanguage(option.code, activeLang) ? "true" : "false"}">${option.isSource ? "Original" : "Translated"} · ${escapeHtml(languageDisplayName(option.code, view))}</button>`,
                 )
                 .join("")}
             </div>
             <span class="muted">${escapeHtml(activeLabel)}</span>
           </div>`
        : "";
    if (!transcript.speech_present || transcript.segments.length === 0) {
      return `
        <div class="notice">
          <p><strong>Dedicated transcription found no audible speech in this recording.</strong> No transcript segments were invented.</p>
        </div>
        <p class="muted">Transcription model: <span class="mono">${escapeHtml(transcription.model_id)}</span> · latency ${transcription.latency_ms.toLocaleString()} ms · source ${escapeHtml(sourceLabel)}.</p>
        ${coverageNotes}`;
    }
    return `
      <div class="notice">
        <p><strong>Complete full transcript:</strong> A dedicated Gemini transcription pass preserves all audible commentary, including greetings, asides, repetitions, and speech outside procedural actions. Unintelligible speech is marked honestly and never filled in with guessed words.</p>
      </div>
      ${languageToggle}
      <p class="muted">
        Source: ${escapeHtml(sourceLabel)} · ${transcript.segments.length} segment${transcript.segments.length === 1 ? "" : "s"}
        ${unintelligibleCount > 0 ? ` · ${unintelligibleCount} unintelligible` : ""}
        · <span class="mono">${escapeHtml(transcription.model_id)}</span>
        · ${transcription.latency_ms.toLocaleString()} ms
      </p>
      ${coverageNotes}
      <div class="full-transcript-list" aria-label="Timestamped full transcript">
        ${transcript.segments
          .map((segment) => {
            const text = resolveFullTranscriptText(segment, activeLang, sourceLang);
            const timestamp = `${formatMs(segment.start_ms)}–${formatMs(segment.end_ms)}`;
            const isUnintelligible = segment.intelligibility === "unintelligible";
            const tag =
              segment.intelligibility === "clear"
                ? ""
                : `<span class="tag tag-warning">${isUnintelligible ? "Unintelligible" : "Partially unintelligible"}</span>`;
            return `
              <article class="evidence-card transcript-segment" data-transcript-segment-id="${escapeHtml(segment.segment_id)}" data-media="${escapeHtml(segment.media_id)}">
                <div class="action-title-row">
                  <button type="button" class="seek-btn" data-seek-transcript="${escapeHtml(segment.segment_id)}">Seek ${escapeHtml(timestamp)}</button>
                  ${segment.speaker_label ? `<span class="tag tag-neutral">${escapeHtml(segment.speaker_label)}</span>` : ""}
                  ${tag}
                </div>
                <div class="transcript-segment-text${isUnintelligible ? " muted" : ""}">${escapeHtml(text)}</div>
                ${segment.note ? `<p class="muted mt-sm">${escapeHtml(segment.note)}</p>` : ""}
              </article>`;
          })
          .join("")}
      </div>`;
  }

  function renderTacitTab(): string {
    if (tacitMoments.length === 0) {
      return `<p class="muted">No non-verbal or visual-pointer intervals were identified in this package.</p>`;
    }
    const sourceLang = resolveSourceLanguage(view);
    const targetLang = resolveTargetLanguage(view, state.activeLang);
    const showToggle = shouldShowTranscriptToggle(tacitMoments, sourceLang, targetLang);
    if (
      !state.tacitTranscriptLang ||
      (!isSameLanguage(state.tacitTranscriptLang, sourceLang) &&
        !isSameLanguage(state.tacitTranscriptLang, targetLang))
    ) {
      state.tacitTranscriptLang = targetLang;
    }
    const activeTranscriptLang = state.tacitTranscriptLang;
    const useSource = isSameLanguage(activeTranscriptLang, sourceLang);
    const sourceLabel = languageDisplayName(sourceLang, view);
    const targetLabel = languageDisplayName(targetLang, view);
    const activeLabel = languageDisplayName(activeTranscriptLang, view);
    const missingTargetCount = momentsMissingTargetTranslation(tacitMoments, targetLang).length;
    const translationStatus =
      missingTargetCount > 0
        ? `Translation unavailable for ${missingTargetCount} interval${missingTargetCount === 1 ? "" : "s"}.`
        : "";

    const toggleHtml = showToggle
      ? `<div class="tacit-language-toolbar">
          <span class="tacit-language-label" id="tacit-language-label">Transcript language</span>
          <div class="transcript-language-toggle" id="tacit-language-toggle" role="group" aria-labelledby="tacit-language-label">
            <button type="button" class="transcript-lang-btn${useSource ? " is-active" : ""}" data-transcript-mode="source" data-lang-code="${escapeHtml(sourceLang)}" aria-pressed="${useSource ? "true" : "false"}">${escapeHtml(sourceLabel)}</button>
            <button type="button" class="transcript-lang-btn${!useSource ? " is-active" : ""}" data-transcript-mode="target" data-lang-code="${escapeHtml(targetLang)}" aria-pressed="${!useSource ? "true" : "false"}">${escapeHtml(targetLabel)}</button>
          </div>
          <span class="muted tacit-translation-status" data-tacit-translation-status role="status" aria-live="polite">${escapeHtml(translationStatus)}</span>
        </div>`
      : "";

    return `
      <div class="notice">
        <p><strong>Beyond the Transcript:</strong> Real moments where video reveals hand placement, tool angle, spatial alignment, visual inspection, or silent technique that spoken words alone leave incomplete. All items carry their epistemic label and link directly to the source footage.</p>
      </div>
      ${toggleHtml}
      ${tacitMoments
        .map((m) => {
          const isLive = state.playbackActiveEvidenceIds.includes(m.evidence_id);
          const observedText = resolveTargetObservedText(m, targetLang);
          const whyText = resolveTargetWhyVideoMatters(m, targetLang);
          const transcriptText = resolveTranscriptText(m, activeTranscriptLang, sourceLang);
          return `
            <article class="evidence-card tacit-card${m.evidence_id === state.selectedEvidenceId ? " is-selected" : ""}${isLive ? " is-playback-active" : ""}" data-evidence-id="${escapeHtml(m.evidence_id)}">
              <div class="action-title-row">
                <button type="button" class="seek-btn" data-seek-ev="${escapeHtml(m.evidence_id)}">Seek ${escapeHtml(m.timestamp_label)}</button>
                <span class="tag-row">
                  <span class="tag tag-warning">${escapeHtml(m.category_label)}</span>
                  <span class="tag tag-${escapeHtml(m.epistemic_status)}">${escapeHtml(epistemicLabel(m.epistemic_status))}</span>
                </span>
              </div>
              <div class="bilingual-grid">
                <div class="lang-pane">
                  <div class="lang-pane-label" data-tacit-transcript-label>Transcript alone · ${escapeHtml(activeLabel)}</div>
                  <div class="muted" data-tacit-transcript="${escapeHtml(m.evidence_id)}">${escapeHtml(transcriptText)}</div>
                </div>
                <div class="lang-pane">
                  <div class="lang-pane-label">Observed in video (multimodal)</div>
                  <div data-tacit-observed="${escapeHtml(m.evidence_id)}">${escapeHtml(observedText)}</div>
                </div>
              </div>
              <p class="muted mt-sm"><strong>Why video matters here:</strong> <span data-tacit-why="${escapeHtml(m.evidence_id)}">${escapeHtml(whyText)}</span></p>
            </article>`;
        })
        .join("")}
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
      case "transcript":
        panelEl.innerHTML = renderFullTranscriptTab();
        break;
      case "tacit":
        panelEl.innerHTML = renderTacitTab();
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

    if (state.activeTab === "transcript") {
      panelEl
        .querySelectorAll<HTMLButtonElement>("button[data-seek-transcript]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const segmentId = btn.dataset.seekTranscript || "";
            const segment = (view.transcript?.segments || []).find(
              (item) => item.segment_id === segmentId,
            );
            if (!segment) return;
            switchSourceMedia(segment.media_id, segment.start_ms);
            updateActiveCueBox(segment.start_ms);
            applyPlaybackSync(false);
          });
        });
      panelEl
        .querySelectorAll<HTMLButtonElement>("button[data-full-transcript-lang]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            state.transcriptLang = btn.dataset.fullTranscriptLang || null;
            renderInspector();
            applyPlaybackSync(false);
          });
        });
    }

    panelEl.querySelectorAll<HTMLButtonElement>("button[data-select-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.selectAction || "";
        const act = actionById.get(id);
        if (!act) return;
        seekToAction(act);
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

    if (state.activeTab === "tacit") {
      panelEl
        .querySelectorAll<HTMLButtonElement>(".transcript-lang-btn")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const sourceLang = resolveSourceLanguage(view);
            const targetLang = resolveTargetLanguage(view, state.activeLang);
            state.tacitTranscriptLang =
              btn.dataset.transcriptMode === "source" ? sourceLang : targetLang;
            updateTacitLanguageInPlace();
            if (btn.dataset.transcriptMode === "target") {
              void hydrateTacitTargetTranslations(targetLang);
            }
          });
        });
      const sourceLang = resolveSourceLanguage(view);
      const targetLang = resolveTargetLanguage(view, state.activeLang);
      if (
        shouldShowTranscriptToggle(tacitMoments, sourceLang, targetLang) &&
        momentsMissingTargetTranslation(tacitMoments, targetLang).length > 0
      ) {
        void hydrateTacitTargetTranslations(targetLang);
      }
    }
  }

  shellEl.querySelector<HTMLSelectElement>("#pkg-switcher")?.addEventListener("change", (ev) => {
    const next = (ev.target as HTMLSelectElement).value;
    window.location.href = `/explore/${encodeURIComponent(next)}/`;
  });

  shellEl.querySelector<HTMLSelectElement>("#lang-switcher")?.addEventListener("change", (ev) => {
    state.activeLang = (ev.target as HTMLSelectElement).value;
    state.tacitTranscriptLang = null;
    state.transcriptLang = null;
    renderInspector();
    updateActiveCueBox((videoEl.currentTime || 0) * 1000);
  });

  autoFollowToggle.addEventListener("change", () => {
    state.autoFollow = autoFollowToggle.checked;
    if (state.autoFollow) {
      lastSyncedPrimaryKey = "";
      applyPlaybackSync(true, { forceAlign: true, smooth: true });
    }
  });

  shellEl.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = (btn.dataset.tab as StudioTab) || "procedure";
      lastSyncedPrimaryKey = "";
      renderInspector();
      applyPlaybackSync(state.autoFollow, { forceAlign: true, smooth: true });
    });
  });

  if (view.source_media[0]) {
    switchSourceMedia(view.source_media[0].media_id, null);
  }
  renderInspector();
  updateActiveCueBox(0);
}
