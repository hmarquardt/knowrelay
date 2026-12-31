import { fetchPackageView, resolveMediaSrc } from "../lib/api";
import { renderFooter, renderHeader } from "../lib/brand";
import { epistemicLabel, escapeHtml, formatMs } from "../lib/format";
import { extractPackageSlug } from "../lib/routing";
import { packageTitleText, resolveText } from "../lib/text";
import type { AppPackageView, CoachingObserverAdapter } from "../types/contract";

const DEFAULT_PRACTICE_SLUG = "origami-p1-multivideo";

interface SavedProgress {
  currentIndex: number;
  materialsChecked: Record<string, boolean>;
  statuses: Record<string, "pending" | "completed" | "needs_retry">;
}

/**
 * Inert Phase 2 observer adapter matching the future Phase 3 Gemini Live interface.
 * Never claims camera observation or live validation is active.
 */
const DETERMINISTIC_ADAPTER: CoachingObserverAdapter = {
  mode: "deterministic_self_report",
  available: false,
};

function loadProgress(key: string): SavedProgress {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      return {
        currentIndex: typeof parsed.currentIndex === "number" ? parsed.currentIndex : 0,
        materialsChecked:
          parsed.materialsChecked && typeof parsed.materialsChecked === "object"
            ? parsed.materialsChecked
            : {},
        statuses: parsed.statuses && typeof parsed.statuses === "object" ? parsed.statuses : {},
      };
    }
  } catch {
    // Ignore corrupt or blocked localStorage
  }
  return { currentIndex: 0, materialsChecked: {}, statuses: {} };
}

function saveProgress(key: string, data: SavedProgress): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export async function renderLearn(root: HTMLElement): Promise<void> {
  const requestedSlug = extractPackageSlug("learn") || DEFAULT_PRACTICE_SLUG;

  root.innerHTML = `
    ${renderHeader("/learn/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Deterministic Practice Mode</p>
          <h1 id="learn-title">Loading practice session…</h1>
          <p id="learn-desc" class="lead">Step through extracted actions at your own pace with synced reference footage and self-confirmed progress.</p>
        </div>
      </section>
      <div class="container" id="learn-shell">
        <div class="notice" role="status" aria-live="polite"><p>Loading practice package…</p></div>
      </div>
    </main>
    ${renderFooter()}
  `;

  const titleEl = root.querySelector<HTMLElement>("#learn-title")!;
  const descEl = root.querySelector<HTMLElement>("#learn-desc")!;
  const shellEl = root.querySelector<HTMLElement>("#learn-shell")!;

  const fetched = await fetchPackageView(requestedSlug);
  if (fetched.status !== "ok") {
    titleEl.textContent = "Practice package unavailable";
    descEl.textContent = `Could not load "${requestedSlug}" in this environment.`;
    shellEl.innerHTML = `
      <div class="section-tight">
        <div class="notice notice-danger" role="alert">
          <p>Run the local Vite dev server to practice the real Origami extraction, or inspect the library for available packages.</p>
        </div>
        <a class="btn btn-primary" href="/library/">Open Library</a>
      </div>
    `;
    return;
  }

  const view: AppPackageView = fetched.view;
  const storageKey = `knowrelay_practice_v1_${view.package_id}`;
  const actions = view.procedure_outline;
  const progress = loadProgress(storageKey);
  if (progress.currentIndex < 0 || progress.currentIndex >= actions.length) {
    progress.currentIndex = 0;
  }

  const evidenceById = new Map(view.evidence_explorer.map((e) => [e.evidence_id, e]));
  const actionById = new Map(actions.map((a) => [a.action_id, a]));
  const checkpointByAction = new Map(
    view.initial_coaching_state.checkpoints.map((c) => [c.action_id, c]),
  );

  titleEl.textContent = `Practice: ${packageTitleText(view.title, "en")}`;
  document.title = `Practice: ${packageTitleText(view.title, "en")} — KnowRelay`;
  descEl.textContent =
    "Confirm each step yourself while watching the matching reference interval. Your progress saves locally in this browser.";

  const isOrigami = view.package_id === "origami-p1-multivideo";
  const materialItems = isOrigami
    ? [
        { id: "mat_paper", label: "One square sheet of origami or thin craft paper (solid color recommended)" },
        { id: "mat_surface", label: "Flat, well-lit folding surface" },
        { id: "mat_tool", label: "Optional: fingernail or bone folder for crisp creases" },
      ]
    : [
        { id: "mat_review", label: "Review the source video credits and safety notes before attempting any physical task" },
        { id: "mat_workspace", label: "Confirm appropriate tools and safe workspace" },
      ];

  shellEl.innerHTML = `
    <div class="notice notice-warning">
      <p><strong>No camera or Gemini Live coaching active (Phase 2):</strong> Observer adapter mode is <span class="mono">${DETERMINISTIC_ADAPTER.mode}</span>. This interface does <strong>not</strong> see your hands or validate your folds. Live audiovisual coaching is planned for Phase 3.</p>
    </div>
    ${
      isOrigami
        ? `<div class="notice">
             <p><strong>Known coverage note (Act III Part 1):</strong> Windows <span class="mono">00:00–00:30</span> and <span class="mono">02:05–11:55</span> of Part 1 have not yet been extracted with paid inference. This session covers only the verified Phase 1 segments (<span class="mono">Part 1: 00:30–02:05</span> and <span class="mono">Part 2: 00:00–00:55</span>) without reconstructing unobserved steps.</p>
           </div>`
        : ""
    }

    <div class="practice-layout">
      <section aria-label="Active practice step">
        <div class="step-card" id="step-card"></div>

        <div class="media-panel mt-lg">
          <div class="video-stage">
            <video id="practice-video" controls preload="metadata" playsinline></video>
            <div id="practice-video-fallback" class="video-unavailable" hidden>
              <p><strong>Reference clip unavailable locally</strong></p>
              <a id="practice-fallback-link" class="btn btn-light" href="#" target="_blank" rel="noopener noreferrer">Open source video</a>
            </div>
          </div>
          <div class="media-body">
            <p class="muted" id="practice-media-caption"></p>
          </div>
        </div>
      </section>

      <aside aria-label="Materials and session progress">
        <div class="pkg-card">
          <h2>Session progress</h2>
          <div id="progress-summary"></div>
          <progress class="progress-native" id="progress-bar" max="${actions.length}" value="0" aria-label="Session completion progress"></progress>

          <h3 class="mt-md">Materials checklist</h3>
          <ul class="checklist" id="materials-list"></ul>

          <h3 class="mt-md">Steps</h3>
          <ul class="step-list" id="step-nav-list"></ul>

          <div class="practice-actions">
            <button type="button" class="btn btn-sm" id="reset-progress-btn">Reset session progress</button>
            <a class="btn btn-sm" href="/explore/${encodeURIComponent(view.package_id)}/">Inspect in Studio</a>
          </div>
        </div>
      </aside>
    </div>
  `;

  const stepCardEl = shellEl.querySelector<HTMLElement>("#step-card")!;
  const videoEl = shellEl.querySelector<HTMLVideoElement>("#practice-video")!;
  const fallbackEl = shellEl.querySelector<HTMLElement>("#practice-video-fallback")!;
  const fallbackLink = shellEl.querySelector<HTMLAnchorElement>("#practice-fallback-link")!;
  const captionEl = shellEl.querySelector<HTMLElement>("#practice-media-caption")!;
  const progressSummary = shellEl.querySelector<HTMLElement>("#progress-summary")!;
  const progressBar = shellEl.querySelector<HTMLProgressElement>("#progress-bar")!;
  const materialsList = shellEl.querySelector<HTMLElement>("#materials-list")!;
  const stepNavList = shellEl.querySelector<HTMLElement>("#step-nav-list")!;

  let activeMediaId = "";
  let pendingSeekSec: number | null = null;

  videoEl.addEventListener("loadedmetadata", () => {
    if (pendingSeekSec !== null) {
      videoEl.currentTime = Math.min(
        Math.max(0, pendingSeekSec),
        Number.isFinite(videoEl.duration) ? videoEl.duration : pendingSeekSec,
      );
      pendingSeekSec = null;
    }
  });

  videoEl.addEventListener("error", () => {
    const media = view.source_media.find((m) => m.media_id === activeMediaId) || view.source_media[0];
    videoEl.hidden = true;
    fallbackEl.hidden = false;
    fallbackLink.href = media?.source_url || "https://commons.wikimedia.org";
  });

  function syncMedia(mediaId: string | null | undefined, startMs: number | null | undefined): void {
    const media =
      view.source_media.find((m) => m.media_id === mediaId) || view.source_media[0];
    if (!media) return;
    activeMediaId = media.media_id;
    videoEl.hidden = false;
    fallbackEl.hidden = true;
    const src = resolveMediaSrc(media.media_id, media.download_url);
    pendingSeekSec = typeof startMs === "number" ? startMs / 1000 : 0;
    if (videoEl.getAttribute("src") !== src) {
      videoEl.setAttribute("src", src);
      videoEl.load();
    } else if (pendingSeekSec !== null) {
      try {
        videoEl.currentTime = pendingSeekSec;
        pendingSeekSec = null;
      } catch {
        // Wait for loadedmetadata
      }
    }
    const tsLabel = typeof startMs === "number" ? formatMs(startMs) : "00:00";
    captionEl.innerHTML = `<strong>${escapeHtml(media.title)}</strong> · Positioned near <span class="mono">${tsLabel}</span> (approximate window) · Creator: ${escapeHtml(media.creator)} (${escapeHtml(media.license_id)})`;
  }

  function renderMaterials(): void {
    materialsList.innerHTML = materialItems
      .map(
        (m) => `
          <li>
            <label class="check-label">
              <input type="checkbox" data-mat="${escapeHtml(m.id)}"${progress.materialsChecked[m.id] ? " checked" : ""} />
              <span>${escapeHtml(m.label)}</span>
            </label>
          </li>`,
      )
      .join("");
    materialsList.querySelectorAll<HTMLInputElement>("input[data-mat]").forEach((cb) => {
      cb.addEventListener("change", () => {
        progress.materialsChecked[cb.dataset.mat || ""] = cb.checked;
        saveProgress(storageKey, progress);
      });
    });
  }

  function draw(): void {
    const act = actions[progress.currentIndex];
    if (!act) return;
    const doneCount = actions.filter((a) => progress.statuses[a.action_id] === "completed").length;
    const pct = actions.length > 0 ? Math.round((doneCount / actions.length) * 100) : 0;
    progressSummary.textContent = `${doneCount} of ${actions.length} steps self-confirmed (${pct}%)`;
    progressBar.max = Math.max(1, actions.length);
    progressBar.value = doneCount;

    const status = progress.statuses[act.action_id] || "pending";
    const checkpoint = checkpointByAction.get(act.action_id);
    const cues = checkpoint?.completion_cues || [];
    const recoveryTargets = act.recovery_target_action_ids
      .map((id) => actionById.get(id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const firstEv = act.evidence_ids
      .map((id) => evidenceById.get(id))
      .find((e) => Boolean(e));

    stepCardEl.innerHTML = `
      <div class="tag-row">
        <span class="tag tag-neutral">Step ${progress.currentIndex + 1} of ${actions.length}</span>
        <span class="tag tag-${escapeHtml(act.epistemic_status)}">${escapeHtml(epistemicLabel(act.epistemic_status))}</span>
        <span class="tag ${status === "completed" ? "tag-independently_verified_fact" : status === "needs_retry" ? "tag-warning" : "tag-neutral"}">${
          status === "completed" ? "Confirmed Complete" : status === "needs_retry" ? "Retry Marked" : "In Progress"
        }</span>
      </div>
      <h2>${escapeHtml(resolveText(act.action_title, "en"))}</h2>
      <p>${escapeHtml(resolveText(act.instruction, "en"))}</p>
      ${
        cues.length > 0
          ? `<div class="lang-pane">
               <div class="lang-pane-label">Expected state / self-check cues</div>
               <ul class="checklist">${cues.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
             </div>`
          : ""
      }
      ${
        status === "needs_retry"
          ? `<div class="notice notice-warning mt-sm">
               <p><strong>Recovery guidance:</strong> Rewatch the reference interval below and check the expected state before trying again.${
                 recoveryTargets.length > 0
                   ? ` Evidence supports returning to: <strong>${escapeHtml(recoveryTargets.map((r) => resolveText(r.action_title, "en")).join(", "))}</strong>.`
                   : " No specific prior step rollback was recorded in this extraction."
               }</p>
             </div>`
          : ""
      }
      <div class="practice-actions">
        <button type="button" class="btn" id="prev-step-btn"${progress.currentIndex === 0 ? " disabled" : ""}>Previous step</button>
        <button type="button" class="btn btn-primary" id="complete-step-btn">Mark step complete</button>
        <button type="button" class="btn" id="retry-step-btn">Needs retry</button>
        <button type="button" class="btn" id="next-step-btn"${progress.currentIndex >= actions.length - 1 ? " disabled" : ""}>Next step</button>
      </div>
      ${
        firstEv
          ? `<div class="evidence-actions">
               <button type="button" class="seek-btn" id="seek-step-clip">Replay clip (${escapeHtml(firstEv.timestamp_label)})</button>
             </div>`
          : ""
      }
    `;

    stepCardEl.querySelector("#prev-step-btn")?.addEventListener("click", () => {
      if (progress.currentIndex > 0) {
        progress.currentIndex -= 1;
        saveProgress(storageKey, progress);
        draw();
      }
    });
    stepCardEl.querySelector("#next-step-btn")?.addEventListener("click", () => {
      if (progress.currentIndex < actions.length - 1) {
        progress.currentIndex += 1;
        saveProgress(storageKey, progress);
        draw();
      }
    });
    stepCardEl.querySelector("#complete-step-btn")?.addEventListener("click", () => {
      progress.statuses[act.action_id] = "completed";
      if (progress.currentIndex < actions.length - 1) {
        progress.currentIndex += 1;
      }
      saveProgress(storageKey, progress);
      draw();
    });
    stepCardEl.querySelector("#retry-step-btn")?.addEventListener("click", () => {
      progress.statuses[act.action_id] = "needs_retry";
      saveProgress(storageKey, progress);
      draw();
    });
    stepCardEl.querySelector("#seek-step-clip")?.addEventListener("click", () => {
      if (firstEv) syncMedia(firstEv.media_id, firstEv.start_ms);
    });

    stepNavList.innerHTML = actions
      .map((a, idx) => {
        const st = progress.statuses[a.action_id] || "pending";
        const badge = st === "completed" ? "Done" : st === "needs_retry" ? "Retry" : `${idx + 1}`;
        return `
          <li>
            <button type="button" class="step-nav-btn${idx === progress.currentIndex ? " is-current" : ""}${st === "completed" ? " is-done" : ""}" data-jump-idx="${idx}">
              <span>${escapeHtml(resolveText(a.action_title, "en"))}</span>
              <span class="tag tag-neutral">${badge}</span>
            </button>
          </li>`;
      })
      .join("");
    stepNavList.querySelectorAll<HTMLButtonElement>("button[data-jump-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        progress.currentIndex = Number(btn.dataset.jumpIdx || "0");
        saveProgress(storageKey, progress);
        draw();
      });
    });

    if (firstEv) {
      syncMedia(firstEv.media_id, firstEv.start_ms);
    } else {
      syncMedia(act.first_media_id, act.first_timestamp_ms);
    }
  }

  shellEl.querySelector("#reset-progress-btn")?.addEventListener("click", () => {
    progress.currentIndex = 0;
    progress.materialsChecked = {};
    progress.statuses = {};
    saveProgress(storageKey, progress);
    renderMaterials();
    draw();
  });

  renderMaterials();
  draw();
}
