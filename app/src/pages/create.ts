import { fetchAuthState, formatUsd, signInWithGoogleUrl, signOut, type AuthState } from "../lib/authClient";
import { GOOGLE_G_SVG, initChrome, renderFooter, renderHeader } from "../lib/brand";
import { escapeHtml, formatMs } from "../lib/format";
import {
  estimateOutputRange, formatVideoBytes, inspectVideo, MAX_DURATION_SECONDS, MAX_VIDEO_BYTES,
  prepareVideo, videoMime, type OptimizedVideo, type VideoInfo, type VideoMime, type VideoPreset,
} from "../lib/videoPreparation";
import { discardUpload, transferToGemini, TransferError, uploadVideo } from "../lib/videoUpload";

const LICENSE_PRESETS: Record<string, string> = {
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
  "CC-BY-SA-3.0": "https://creativecommons.org/licenses/by-sa/3.0/",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "All-Rights-Reserved": "https://knowrelay.elasticbanana.com/about/",
};

interface FileInspection extends VideoInfo {
  file: File;
  mimeType: VideoMime;
  optimization?: { preset: VideoPreset; source: VideoInfo; sourceMimeType: VideoMime; sourceBytes: number };
}

const RESUME_KEY = "knowrelay-pending-video-upload";

function readPending(key: string): { jobId: string; signature: string } | null {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

function savePending(key: string, value: ReturnType<typeof readPending>): void {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    // The current page can still resume if browser storage is unavailable.
  }
}

type StepStatus = "pending" | "active" | "done" | "error";

interface ProgressStep {
  id: string;
  label: string;
  status: StepStatus;
  detail: string;
}

export async function renderCreate(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    ${renderHeader("/create/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Create Knowledge Package</p>
          <h1>Add a Video</h1>
          <p class="lead">
            Upload a demonstration recording to extract a structured, evidence-linked, multilingual knowledge package
            using KnowRelay’s standard extraction pipeline. New drafts save privately to your personal library by
            default — you decide if and when to publish them publicly.
          </p>
        </div>
      </section>

      <section class="section-tight">
        <div class="container" id="create-shell">
          <div id="create-access-panel" class="notice">
            <p role="status" aria-live="polite">Checking KnowRelay session access…</p>
          </div>

          <div class="create-layout">
            <form id="create-form" class="pkg-card create-form" novalidate>
              <h2>1. Video &amp; Attribution</h2>

              <div class="live-field">
                <label for="video-file-input">Demonstration video (MP4, MOV or WebM · up to 5 min)</label>
                <input type="file" id="video-file-input" accept="video/webm,video/mp4,video/quicktime,.webm,.mp4,.mov" required />
                <p id="file-inspect-summary" class="muted" role="status">No file selected yet.</p>
                <fieldset id="video-preparation" hidden>
                  <legend>Video quality</legend>
                  <label><input type="radio" name="video-quality" value="original" checked />
                    Original quality <strong>· Recommended</strong> · upload unchanged</label>
                  <label><input type="radio" name="video-quality" value="optimize" />
                    Optimize with FFmpeg WASM · up to 1080p</label>
                  <label><input type="radio" name="video-quality" value="smaller" />
                    Smaller file with FFmpeg WASM · up to 720p</label>
                  <p class="muted">
                    Optional local compression runs FFmpeg WebAssembly on this device and can be slow on
                    mobile devices. If compression increases the file size, we recommend uploading the original.
                  </p>
                  <p id="optimization-estimate" class="muted"></p>
                  <div class="act-actions">
                    <button type="button" class="btn btn-sm" id="prepare-video">Optimize locally</button>
                    <button type="button" class="btn btn-sm" id="cancel-optimization" hidden>Cancel optimization</button>
                    <button type="button" class="btn btn-sm" id="accept-optimization" hidden>Use optimized video</button>
                  </div>
                  <progress id="optimization-progress" aria-label="Video optimization" max="100" hidden></progress>
                  <p id="optimization-status" class="muted" role="status">Original quality is selected. Local optimization is optional, runs on this device, and uses no AI credits.</p>
                  <video id="optimization-preview" aria-label="Video preview" controls playsinline preload="metadata" hidden></video>
                  <a class="btn btn-sm" id="download-optimized" hidden>Download optimized copy</a>
                  <p class="muted"><a href="/about/#browser-video">FFmpeg license and source</a></p>
                </fieldset>
              </div>

              <div class="act-actions" id="upload-actions" hidden>
                <button type="button" class="btn btn-sm" id="pause-video-upload" hidden>Pause transfer</button>
                <button type="button" class="btn btn-sm" id="discard-video-upload" hidden>Cancel and discard transfer</button>
              </div>

              <div class="create-grid-2">
                <div class="live-field">
                  <label for="pkg-title-input">Title *</label>
                  <input type="text" id="pkg-title-input" maxlength="120" required placeholder="e.g., Basic Slipknot for Crochet" />
                </div>
                <div class="live-field">
                  <label for="pkg-creator-input">Creator / Demonstrator *</label>
                  <input type="text" id="pkg-creator-input" maxlength="120" required placeholder="e.g., Name or channel" />
                </div>
              </div>

              <div class="live-field">
                <label for="pkg-desc-input">Short description</label>
                <textarea id="pkg-desc-input" rows="2" maxlength="500" placeholder="Briefly describe what the video demonstrates."></textarea>
              </div>

              <div class="create-grid-2">
                <div class="live-field">
                  <label for="pkg-license-select">License *</label>
                  <select id="pkg-license-select">
                    <option value="CC-BY-SA-4.0" selected>CC BY-SA 4.0</option>
                    <option value="CC-BY-SA-3.0">CC BY-SA 3.0</option>
                    <option value="CC-BY-4.0">CC BY 4.0</option>
                    <option value="CC0-1.0">CC0 1.0 (Public Domain)</option>
                    <option value="All-Rights-Reserved">Owner Original / All Rights Reserved</option>
                    <option value="Custom">Custom license…</option>
                  </select>
                </div>
                <div class="live-field">
                  <label for="pkg-license-url">License URL</label>
                  <input type="text" id="pkg-license-url" value="https://creativecommons.org/licenses/by-sa/4.0/" />
                </div>
              </div>

              <div class="live-field" id="custom-license-wrap" hidden>
                <label for="pkg-custom-license">Custom license identifier</label>
                <input type="text" id="pkg-custom-license" placeholder="e.g., CC-BY-NC-4.0" />
              </div>

              <div class="live-field">
                <label for="pkg-source-url">Original source URL (optional)</label>
                <input type="text" id="pkg-source-url" placeholder="https://commons.wikimedia.org/wiki/File:..." />
              </div>

              <div class="create-grid-2">
                <div class="live-field">
                  <label for="pkg-provenance-input">Provenance notes</label>
                  <textarea id="pkg-provenance-input" rows="2" placeholder="Where this recording came from and any edits made."></textarea>
                </div>
                <div class="live-field">
                  <label for="pkg-rights-input">Third-party rights / context notes</label>
                  <textarea id="pkg-rights-input" rows="2" placeholder="Permission, cultural context, or rights limits."></textarea>
                </div>
              </div>

              <h2 class="mt-md">2. Languages &amp; Processing</h2>

              <div class="create-grid-2">
                <div class="live-field">
                  <label for="pkg-source-lang">Source language</label>
                  <select id="pkg-source-lang">
                    <option value="auto" selected>Auto-detect (recommended)</option>
                    <option value="en">English (en)</option>
                    <option value="pt-BR">Portuguese — Brazil (pt-BR)</option>
                    <option value="es">Spanish (es)</option>
                    <option value="fr">French (fr)</option>
                    <option value="de">German (de)</option>
                    <option value="ja">Japanese (ja)</option>
                    <option value="und">Visual-only / Silent (und)</option>
                  </select>
                </div>
                <div class="live-field">
                  <label class="check-label mt-sm">
                    <input type="checkbox" id="pkg-audio-present" checked />
                    <span>Video includes spoken audio</span>
                  </label>
                </div>
              </div>

              <fieldset class="lang-fieldset">
                <legend>Desired explanation / translation languages</legend>
                <div class="lang-checkboxes">
                  <label class="check-label"><input type="checkbox" name="target-lang" value="en" checked /><span>English (en)</span></label>
                  <label class="check-label"><input type="checkbox" name="target-lang" value="es" /><span>Spanish (es)</span></label>
                  <label class="check-label"><input type="checkbox" name="target-lang" value="pt-BR" /><span>Portuguese (pt-BR)</span></label>
                  <label class="check-label"><input type="checkbox" name="target-lang" value="fr" /><span>French (fr)</span></label>
                  <label class="check-label"><input type="checkbox" name="target-lang" value="de" /><span>German (de)</span></label>
                  <label class="check-label"><input type="checkbox" name="target-lang" value="ja" /><span>Japanese (ja)</span></label>
                </div>
              </fieldset>

              <div class="create-grid-2 mt-sm">
                <div class="live-field">
                  <label for="pkg-model-select">Gemini model</label>
                  <select id="pkg-model-select">
                    <option value="gemini-3.8-flash" selected>gemini-3.8-flash (Recommended)</option>
                    <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Lower cost)</option>
                  </select>
                </div>
                <div class="live-field">
                  <label for="pkg-resolution-select">Visual detail</label>
                  <select id="pkg-resolution-select">
                    <option value="high" selected>High (best for hands &amp; tools)</option>
                    <option value="low">Low (faster, fewer tokens)</option>
                  </select>
                </div>
              </div>

              <div class="live-field">
                <label for="pkg-domain-context">Optional domain hint (never treated as fact)</label>
                <input type="text" id="pkg-domain-context" maxlength="500" placeholder="e.g., woodworking, horticulture, cooking" />
              </div>

              <div class="practice-actions">
                <button type="button" class="btn" id="estimate-btn" disabled>Estimate Cost</button>
                <button type="submit" class="btn btn-primary" id="submit-extract-btn" disabled>Extract Knowledge Package</button>
              </div>
              <p id="create-form-error" class="access-error mt-sm" role="alert" hidden></p>
            </form>

            <aside class="create-sidebar" aria-label="Cost estimate and processing status">
              <div class="pkg-card">
                <h2>Cost Estimate &amp; Credits</h2>
                <div id="estimate-box">
                  <p class="muted">Sign in with Google, select a video, and click <strong>Estimate Cost</strong> before running extraction.</p>
                </div>
              </div>

              <div class="pkg-card mt-md">
                <h2>Processing Progress</h2>
                <p id="progress-elapsed" class="muted">Idle — no job submitted yet.</p>
                <ol class="progress-steps" id="progress-steps-list"></ol>
                <div id="extract-result-slot" class="mt-sm"></div>
              </div>
            </aside>
          </div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/create/");

  const accessPanel = root.querySelector<HTMLElement>("#create-access-panel")!;
  const form = root.querySelector<HTMLFormElement>("#create-form")!;
  const fileInput = root.querySelector<HTMLInputElement>("#video-file-input")!;
  const fileSummary = root.querySelector<HTMLElement>("#file-inspect-summary")!;
  const titleInput = root.querySelector<HTMLInputElement>("#pkg-title-input")!;
  const creatorInput = root.querySelector<HTMLInputElement>("#pkg-creator-input")!;
  const descInput = root.querySelector<HTMLTextAreaElement>("#pkg-desc-input")!;
  const licenseSelect = root.querySelector<HTMLSelectElement>("#pkg-license-select")!;
  const licenseUrlInput = root.querySelector<HTMLInputElement>("#pkg-license-url")!;
  const customLicenseWrap = root.querySelector<HTMLElement>("#custom-license-wrap")!;
  const customLicenseInput = root.querySelector<HTMLInputElement>("#pkg-custom-license")!;
  const sourceUrlInput = root.querySelector<HTMLInputElement>("#pkg-source-url")!;
  const provenanceInput = root.querySelector<HTMLTextAreaElement>("#pkg-provenance-input")!;
  const rightsInput = root.querySelector<HTMLTextAreaElement>("#pkg-rights-input")!;
  const sourceLangSelect = root.querySelector<HTMLSelectElement>("#pkg-source-lang")!;
  const audioCheck = root.querySelector<HTMLInputElement>("#pkg-audio-present")!;
  const modelSelect = root.querySelector<HTMLSelectElement>("#pkg-model-select")!;
  const resSelect = root.querySelector<HTMLSelectElement>("#pkg-resolution-select")!;
  const domainInput = root.querySelector<HTMLInputElement>("#pkg-domain-context")!;
  const estimateBtn = root.querySelector<HTMLButtonElement>("#estimate-btn")!;
  const submitBtn = root.querySelector<HTMLButtonElement>("#submit-extract-btn")!;
  const formErrorEl = root.querySelector<HTMLElement>("#create-form-error")!;
  const estimateBox = root.querySelector<HTMLElement>("#estimate-box")!;
  const elapsedEl = root.querySelector<HTMLElement>("#progress-elapsed")!;
  const stepsListEl = root.querySelector<HTMLElement>("#progress-steps-list")!;
  const resultSlot = root.querySelector<HTMLElement>("#extract-result-slot")!;

  const prep = root.querySelector<HTMLFieldSetElement>("#video-preparation")!;
  const prepButton = root.querySelector<HTMLButtonElement>("#prepare-video")!;
  const cancelPrep = root.querySelector<HTMLButtonElement>("#cancel-optimization")!;
  const acceptPrep = root.querySelector<HTMLButtonElement>("#accept-optimization")!;
  const prepStatus = root.querySelector<HTMLElement>("#optimization-status")!;
  const prepEstimate = root.querySelector<HTMLElement>("#optimization-estimate")!;
  const prepProgress = root.querySelector<HTMLProgressElement>("#optimization-progress")!;
  const preview = root.querySelector<HTMLVideoElement>("#optimization-preview")!;
  const download = root.querySelector<HTMLAnchorElement>("#download-optimized")!;
  const uploadActions = root.querySelector<HTMLElement>("#upload-actions")!;
  const pauseUpload = root.querySelector<HTMLButtonElement>("#pause-video-upload")!;
  const discard = root.querySelector<HTMLButtonElement>("#discard-video-upload")!;
  let maxBytes = MAX_VIDEO_BYTES;
  let original: FileInspection | null = null;
  let selected: { file: File; mimeType: VideoMime } | null = null;
  let optimized: { result: OptimizedVideo; preset: VideoPreset } | null = null;
  let previewUrl: string | null = null;
  let inspectionController: AbortController | null = null;
  let optimizationController: AbortController | null = null;
  let transferController: AbortController | null = null;
  let pendingKey = RESUME_KEY;
  let pending: ReturnType<typeof readPending> = null;
  let estimateSequence = 0;

  let authState: AuthState = {
    authenticated: false,
    google_configured: false,
    user: null,
    credits: null,
    pool: null,
  };
  let unlocked = false;
  let inspected: FileInspection | null = null;
  let lastEstimateSufficient = false;
  let running = false;

  let steps: ProgressStep[] = [
    { id: "upload", label: "Upload video to KnowRelay storage", status: "pending", detail: "Waiting to start" },
    { id: "gemini_up", label: "Transfer video to Gemini Files API", status: "pending", detail: "Waiting" },
    { id: "gemini_proc", label: "Gemini video processing", status: "pending", detail: "Waiting" },
    { id: "extract", label: "Extract & validate structured knowledge", status: "pending", detail: "Waiting" },
    { id: "review", label: "Ready for Evidence Studio review", status: "pending", detail: "Waiting" },
  ];

  function renderSteps(): void {
    stepsListEl.innerHTML = steps
      .map(
        (s) => `
          <li class="progress-step is-${s.status}">
            <span class="progress-step-dot" aria-hidden="true"></span>
            <div>
              <strong>${escapeHtml(s.label)}</strong>
              <div class="muted">${escapeHtml(s.detail)}</div>
            </div>
          </li>`,
      )
      .join("");
  }

  function setStep(id: string, status: StepStatus, detail: string): void {
    steps = steps.map((s) => (s.id === id ? { ...s, status, detail } : s));
    renderSteps();
  }

  function showError(msg: string | null): void {
    if (!msg) {
      formErrorEl.hidden = true;
      formErrorEl.textContent = "";
      return;
    }
    formErrorEl.hidden = false;
    formErrorEl.textContent = msg;
  }

  function getSelectedTargetLanguages(): string[] {
    const checked = [...form.querySelectorAll<HTMLInputElement>('input[name="target-lang"]:checked')].map(
      (i) => i.value,
    );
    return checked.length > 0 ? checked : ["en"];
  }

  function updateButtons(): void {
    const paused = Boolean(authState.pool?.inference_paused);
    estimateBtn.disabled = !unlocked || !inspected || running || Boolean(optimizationController);
    submitBtn.disabled = estimateBtn.disabled || paused || !lastEstimateSufficient;
    fileInput.disabled = running;
    prep.disabled = running;
    pauseUpload.hidden = !transferController;
    discard.hidden = !pending || running;
    uploadActions.hidden = pauseUpload.hidden && discard.hidden;
  }

  function renderAccessPanel(): void {
    const noticeParam = new URLSearchParams(window.location.search).get("auth_notice");
    if (authState.pool?.inference_paused) {
      accessPanel.className = "notice notice-warning";
      accessPanel.innerHTML = `
        <p>
          <strong>Paid AI inference is temporarily paused by the administrator.</strong>
          Public browsing, translations, and video-guided practice remain available. Video extraction
          will resume once the administrator re-enables paid inference.
        </p>`;
      return;
    }
    if (authState.authenticated && authState.user) {
      const userRem = formatUsd(authState.credits?.remaining_usd);
      const userLim = formatUsd(authState.credits?.limit_usd ?? 1);
      const poolRem = formatUsd(authState.pool?.remaining_usd);
      const poolLim = formatUsd(authState.pool?.pool_limit_usd ?? 20);
      accessPanel.className = "notice notice-success";
      accessPanel.innerHTML = `
        <div class="access-unlocked-row">
          <p>
            <strong>Signed in as ${escapeHtml(authState.user.name)}</strong> (${escapeHtml(authState.user.email)}) ·
            Your AI credits: <strong>${escapeHtml(userRem)}</strong> of ${escapeHtml(userLim)} ·
            Demo pool: <strong>${escapeHtml(poolRem)}</strong> of ${escapeHtml(poolLim)} remaining.
          </p>
          <button type="button" class="btn btn-sm" id="create-signout-btn">Sign out</button>
        </div>`;
      accessPanel.querySelector("#create-signout-btn")?.addEventListener("click", async () => {
        await signOut();
        window.location.reload();
      });
      return;
    }

    if (authState.google_configured) {
      accessPanel.className = "notice";
      accessPanel.innerHTML = `
        <div class="access-unlocked-row">
          <p>
            <strong>Sign in with Google to upload videos.</strong>
            New accounts start with <strong>$1.00</strong> in AI credits. Your uploaded videos and drafts stay
            <strong>private to your account</strong> unless you explicitly publish them.
          </p>
          <a class="auth-google-btn auth-google-btn-light" href="${escapeHtml(signInWithGoogleUrl("/create/"))}">${GOOGLE_G_SVG}<span>Sign in with Google</span></a>
        </div>`;
      return;
    }

    accessPanel.className = "notice notice-warning";
    accessPanel.innerHTML = `
      <p>
        <strong>Google Sign-In configuration is pending.</strong>
        Public browsing, translations, and video-guided practice remain open to everyone.
        ${noticeParam === "google_pending" ? "Video uploads will unlock automatically once Google Sign-In is enabled on this server." : "Once Google OAuth is enabled, anyone can sign in with Google to receive starter credits and create private knowledge packages."}
      </p>`;
  }

  licenseSelect.addEventListener("change", () => {
    const val = licenseSelect.value;
    customLicenseWrap.hidden = val !== "Custom";
    if (LICENSE_PRESETS[val]) {
      licenseUrlInput.value = LICENSE_PRESETS[val];
    }
  });

  async function runEstimate(): Promise<void> {
    if (!unlocked || !inspected) return;
    const estimateId = ++estimateSequence;
    lastEstimateSufficient = false;
    updateButtons();
    showError(null);
    estimateBox.innerHTML = `<p class="muted">Calculating conservative cost estimate…</p>`;
    try {
      const res = await fetch("/api/create/estimate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
        body: JSON.stringify({
          duration_seconds: inspected.durationSeconds,
          model_id: modelSelect.value,
          media_resolution: resSelect.value,
          fps: 1.0,
          audio_present: audioCheck.checked,
          source_language: sourceLangSelect.value,
          target_languages: getSelectedTargetLanguages(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        estimate?: {
          frame_tokens: number;
          audio_tokens: number;
          total_input_tokens: number;
          expected_output_tokens: number;
          extra_languages_count: number;
          extra_translation_cost_usd: number;
          structural_translation_cost_usd?: number;
          evidence_translation_languages_count?: number;
          evidence_translation_expected_items?: number;
          evidence_translation_cost_usd?: number;
          transcription_cost_usd?: number;
          transcript_translation_languages_count?: number;
          transcript_translation_cost_usd?: number;
          total_estimated_cost_usd: number;
          pricing_note: string;
        };
        budget?: {
          ceiling_usd: number;
          remaining_usd: number;
          user_remaining_usd?: number;
          pool_remaining_usd?: number;
          pool_limit_usd?: number;
          sufficient: boolean;
          reason?: string | null;
        };
        message?: string;
        error?: string;
      };
      if (estimateId !== estimateSequence) return;
      if (!res.ok || !data.estimate || !data.budget) {
        lastEstimateSufficient = false;
        estimateBox.innerHTML = `<p class="access-error">${escapeHtml(data.message || data.error || `HTTP ${res.status}`)}</p>`;
        updateButtons();
        return;
      }
      const e = data.estimate;
      const b = data.budget;
      const userRem = b.user_remaining_usd ?? b.remaining_usd;
      const poolRem = b.pool_remaining_usd ?? b.remaining_usd;
      const poolLim = b.pool_limit_usd ?? 20;
      lastEstimateSufficient = b.sufficient;
      const insuffMsg =
        b.reason === "inference_paused"
          ? "Paid AI inference is temporarily paused by the administrator."
          : b.reason === "global_pool_exhausted"
            ? "The public demonstration pool does not have enough remaining budget for this clip."
            : "Your account does not have enough remaining AI credit for this clip.";
      estimateBox.innerHTML = `
        <dl class="est-list">
          <div><dt>Video frame tokens</dt><dd class="mono">${e.frame_tokens.toLocaleString()}</dd></div>
          <div><dt>Audio tokens</dt><dd class="mono">${e.audio_tokens.toLocaleString()}</dd></div>
          <div><dt>Total input (incl. prompt)</dt><dd class="mono">${e.total_input_tokens.toLocaleString()}</dd></div>
          <div><dt>Max output allowance</dt><dd class="mono">${e.expected_output_tokens.toLocaleString()}</dd></div>
          ${e.extra_languages_count > 0 ? `<div><dt>Structural translations (${e.extra_languages_count})</dt><dd class="mono">~$${(e.structural_translation_cost_usd ?? 0).toFixed(4)}</dd></div>` : ""}
          ${(e.evidence_translation_languages_count ?? 0) > 0 ? `<div><dt>Literal evidence translations (${e.evidence_translation_languages_count} lang${e.evidence_translation_languages_count === 1 ? "" : "s"} × ~${e.evidence_translation_expected_items ?? 0} items)</dt><dd class="mono">~$${(e.evidence_translation_cost_usd ?? 0).toFixed(4)}</dd></div>` : ""}
          ${(e.transcription_cost_usd ?? 0) > 0 ? `<div><dt>Dedicated full transcript pass</dt><dd class="mono">~$${e.transcription_cost_usd!.toFixed(4)}</dd></div>` : ""}
          ${(e.transcript_translation_languages_count ?? 0) > 0 ? `<div><dt>Transcript translations (${e.transcript_translation_languages_count} lang${e.transcript_translation_languages_count === 1 ? "" : "s"})</dt><dd class="mono">~$${(e.transcript_translation_cost_usd ?? 0).toFixed(4)}</dd></div>` : ""}
          <div class="est-total"><dt>Conservative ceiling</dt><dd class="mono">$${e.total_estimated_cost_usd.toFixed(4)}</dd></div>
          <div><dt>Your remaining credit</dt><dd class="mono">$${userRem.toFixed(4)} / $${b.ceiling_usd.toFixed(2)}</dd></div>
          <div><dt>Demo pool remaining</dt><dd class="mono">$${poolRem.toFixed(4)} / $${poolLim.toFixed(2)}</dd></div>
        </dl>
        <p class="muted mt-sm">${escapeHtml(e.pricing_note)}</p>
        ${b.sufficient ? "" : `<p class="access-error">${escapeHtml(insuffMsg)}</p>`}
      `;
      updateButtons();
    } catch {
      if (estimateId !== estimateSequence) return;
      lastEstimateSufficient = false;
      estimateBox.innerHTML = `<p class="access-error">Network error fetching estimate.</p>`;
      updateButtons();
    }
  }

  function selectedPreset(): VideoPreset | "original" {
    const value = prep.querySelector<HTMLInputElement>('input[name="video-quality"]:checked')?.value;
    return value === "optimize" || value === "smaller" ? value : "original";
  }

  function updatePreparation(): void {
    const preset = selectedPreset();
    if (!selected) return;
    prepButton.textContent = preset === "original" ?
      (original ? "Use original video" : "Inspect original with FFmpeg") : "Optimize locally";
    prepButton.disabled = Boolean(optimizationController);
    cancelPrep.hidden = !optimizationController;
    acceptPrep.hidden = !optimized || Boolean(optimizationController);
    if (preset === "original") {
      prepEstimate.textContent = `Original size: ${formatVideoBytes(selected.file.size)}.`;
    } else if (original) {
      const [low, high] = estimateOutputRange(original, preset);
      prepEstimate.textContent = `Estimated output: ${formatVideoBytes(low)}–${formatVideoBytes(high)}. Size varies with motion and detail.`;
    } else {
      prepEstimate.textContent = "A size estimate needs readable source dimensions and duration.";
    }
  }

  function showPreview(file: File, readyToDownload = false): void {
    preview.pause();
    preview.removeAttribute("src");
    preview.load();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
    preview.hidden = false;
    download.hidden = !readyToDownload;
    if (readyToDownload) {
      download.href = previewUrl;
      download.download = file.name;
    } else {
      download.removeAttribute("href");
    }
  }

  function chooseVideo(video: FileInspection): void {
    estimateSequence += 1;
    lastEstimateSufficient = false;
    inspected = video;
    fileSummary.textContent = `${video.file.name} · ${formatMs(video.durationSeconds * 1000)} · ${video.width}×${video.height} · ${formatVideoBytes(video.file.size)}`;
    if (video.audioPresent !== undefined) audioCheck.checked = video.audioPresent;
    updateButtons();
    if (unlocked) void runEstimate();
  }

  fileInput.addEventListener("change", async () => {
    inspectionController?.abort();
    optimizationController?.abort();
    optimizationController = null;
    showError(null);
    selected = original = inspected = null;
    optimized = null;
    estimateSequence += 1;
    lastEstimateSufficient = false;
    resultSlot.innerHTML = "";
    prep.hidden = true;
    preview.hidden = true;
    preview.removeAttribute("src");
    preview.load();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
    download.hidden = acceptPrep.hidden = prepProgress.hidden = true;
    updateButtons();

    const file = fileInput.files?.[0];
    if (!file) {
      fileSummary.textContent = "No file selected yet.";
      return;
    }
    const mimeType = videoMime(file);
    if (!mimeType) {
      fileSummary.textContent = "Choose a WebM, MP4 or MOV file.";
      return;
    }
    if (file.size <= 0 || file.size > maxBytes) {
      fileSummary.textContent = `Choose a recording between 1 byte and ${formatVideoBytes(maxBytes)}.`;
      return;
    }
    const controller = new AbortController();
    inspectionController = controller;
    fileSummary.textContent = `Inspecting ${formatVideoBytes(file.size)} recording…`;
    if (!titleInput.value.trim()) {
      titleInput.value = file.name.replace(/\.(webm|mp4|mov)$/i, "").replace(/[_-]+/g, " ");
    }
    try {
      const info = await inspectVideo(file, controller.signal);
      if (controller.signal.aborted) return;
      if (info.durationSeconds > MAX_DURATION_SECONDS) {
        fileSummary.textContent = "The recording is longer than five minutes. Trim it before uploading.";
        return;
      }
      selected = { file, mimeType };
      original = { ...info, ...selected };
      chooseVideo(original);
      prepStatus.textContent = Math.max(info.width, info.height) >= 3840
        ? "Original quality is selected. Local optimization of this 4K recording may be slow on mobile devices; upload the original to avoid waiting."
        : "Original quality is selected for upload. Optional local compression runs on this device and can be slow on mobile devices.";
      showPreview(file);
    } catch (error) {
      if (controller.signal.aborted) return;
      selected = { file, mimeType };
      fileSummary.textContent = error instanceof Error ? error.message : "Could not inspect the video.";
      prepStatus.textContent = "Local optimization will inspect the recording before encoding.";
    }
    prep.hidden = false;
    updatePreparation();
  });

  prep.addEventListener("change", updatePreparation);
  cancelPrep.addEventListener("click", () => optimizationController?.abort());
  prepButton.addEventListener("click", async () => {
    const preset = selectedPreset();
    const input = selected;
    if (!input || optimizationController) return;
    if (preset === "original" && original) {
      optimized = null;
      chooseVideo(original);
      showPreview(original.file);
      prepStatus.textContent = "The original recording will be uploaded unchanged.";
      updatePreparation();
      return;
    }
    const controller = new AbortController();
    optimizationController = controller;
    optimized = null;
    prepProgress.hidden = false;
    prepProgress.removeAttribute("value");
    prepStatus.textContent = "Loading the local encoder…";
    updatePreparation();
    updateButtons();
    try {
      const result = await prepareVideo({ file: input.file, task: preset === "original" ? "inspect" : preset }, controller.signal, (event) => {
        if (event.phase === "encoding") {
          const percent = Math.floor((event.fraction || 0) * 100);
          prepProgress.value = percent;
          if (percent % 10 === 0) prepStatus.textContent = `Encoding on this device… ${percent}%`;
        }
      });
      if (controller.signal.aborted || selected !== input || typeof result === "string") return;
      if (!("file" in result)) {
        original = { ...result, ...input };
        chooseVideo(original);
        showPreview(original.file);
        prepStatus.textContent = "FFmpeg read the metadata. The original will be uploaded unchanged.";
        return;
      }
      if (preset === "original") return;
      original = { ...result.source, ...input };
      optimized = { result, preset };
      showPreview(result.file, true);
      const sizeNote = result.file.size >= input.file.size
        ? " Compression increased the file size; we recommend uploading the original instead." : "";
      prepStatus.textContent = `Optimized preview: ${formatVideoBytes(result.file.size)} from ${formatVideoBytes(input.file.size)} · ${result.info.width}×${result.info.height} · ${(result.elapsedMs / 1000).toFixed(1)}s.${result.toneMapped ? " HDR was converted to SDR." : ""}${sizeNote} Review the preview before accepting it.`;
    } catch (error) {
      if (selected !== input) return;
      prepStatus.textContent = controller.signal.aborted ? "Optimization cancelled." :
        (error instanceof Error ? error.message : "Optimization failed on this device.");
      if (original) prepStatus.textContent += " You can upload the original recording.";
    } finally {
      if (optimizationController === controller) {
        optimizationController = null;
        prepProgress.hidden = true;
        updatePreparation();
        updateButtons();
      }
    }
  });
  acceptPrep.addEventListener("click", () => {
    if (!optimized || !selected || !original) return;
    const { result, preset } = optimized;
    chooseVideo({
      ...result.info, file: result.file, mimeType: "video/mp4",
      optimization: { preset, source: original, sourceBytes: selected.file.size, sourceMimeType: selected.mimeType },
    });
    prepStatus.textContent = `The ${formatVideoBytes(result.file.size)} optimized copy will be uploaded.`;
  });
  pauseUpload.addEventListener("click", () => transferController?.abort());
  discard.addEventListener("click", async () => {
    if (!pending || running) return;
    discard.disabled = true;
    try {
      await discardUpload(pending.jobId, AbortSignal.timeout(30_000));
      pending = null;
      savePending(pendingKey, null);
      setStep("upload", "pending", "Pending transfer discarded.");
    } catch (error) {
      if (error instanceof TransferError && error.status === 404) {
        pending = null;
        savePending(pendingKey, null);
      } else showError(error instanceof Error ? error.message : "Could not discard the transfer.");
    } finally {
      discard.disabled = false;
      updateButtons();
    }
  });
  window.addEventListener("pagehide", () => {
    inspectionController?.abort();
    optimizationController?.abort();
    transferController?.abort();
  });

  [modelSelect, resSelect, audioCheck, sourceLangSelect].forEach((el) => {
    el.addEventListener("change", () => {
      if (unlocked && inspected) void runEstimate();
    });
  });
  form.querySelectorAll<HTMLInputElement>('input[name="target-lang"]').forEach((cb) => {
    cb.addEventListener("change", () => {
      if (unlocked && inspected) void runEstimate();
    });
  });
  estimateBtn.addEventListener("click", () => void runEstimate());

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError(null);
    resultSlot.innerHTML = "";
    if (!unlocked || !inspected) {
      showError("Sign in with Google and choose a valid video first.");
      return;
    }
    const title = titleInput.value.trim();
    const creator = creatorInput.value.trim();
    if (!title || !creator) {
      showError("Title and creator name are required.");
      return;
    }
    const licenseId =
      licenseSelect.value === "Custom"
        ? customLicenseInput.value.trim() || "Custom"
        : licenseSelect.value;

    running = true;
    updateButtons();
    const startTs = Date.now();
    const timer = window.setInterval(() => {
      elapsedEl.textContent = `Elapsed: ${Math.floor((Date.now() - startTs) / 1000)}s`;
    }, 1000);

    let activeJobId: string | null = null;
    const transfer = new AbortController();
    transferController = transfer;
    const chosen = inspected;
    updateButtons();
    try {
      setStep("upload", "active", "Hashing the selected upload on this device…");
      const sha256 = await prepareVideo({ file: chosen.file, task: "hash" }, transfer.signal, () => {});
      if (typeof sha256 !== "string") throw new Error("Could not hash the selected recording.");
      const info = chosen.optimization;
      const body = JSON.stringify({
        title, description: descInput.value.trim() || title, creator,
        source_url: sourceUrlInput.value.trim(), license_id: licenseId,
        license_url: licenseUrlInput.value.trim(), provenance_notes: provenanceInput.value.trim(),
        third_party_rights_notes: rightsInput.value.trim(), domain_context: domainInput.value.trim(),
        source_language: sourceLangSelect.value, target_languages: getSelectedTargetLanguages(),
        model_id: modelSelect.value, media_resolution: resSelect.value, fps: 1.0,
        duration_seconds: chosen.durationSeconds, width: chosen.width, height: chosen.height,
        audio_present: audioCheck.checked, mime_type: chosen.mimeType,
        file_size_bytes: chosen.file.size, sha256,
        ...(info ? { video_optimization: { preset: info.preset, sourceBytes: info.sourceBytes,
          sourceWidth: info.source.width, sourceHeight: info.source.height, sourceMimeType: info.sourceMimeType } } : {}),
      });
      const signature = Array.from(new Uint8Array(await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(body),
      )), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (pending && pending.signature !== signature) {
        throw new Error("To resume, select the same video and settings. Cancel and discard the pending transfer to start a different one.");
      }

      async function createDraft(): Promise<string> {
        const res = await fetch("/api/create/jobs", {
          method: "POST", credentials: "same-origin", signal: transfer.signal,
          headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
          body,
        });
        const data = await res.json().catch(() => ({})) as {
          job?: { job_id: string }; message?: string; error?: string;
        };
        if (!res.ok || !data.job?.job_id) {
          throw new Error(data.message || data.error || `Could not create draft (HTTP ${res.status}).`);
        }
        pending = { jobId: data.job.job_id, signature };
        savePending(pendingKey, pending);
        return data.job.job_id;
      }

      const reportUpload = ({ bytes, total }: { bytes: number; total: number }) =>
        setStep("upload", "active", `${formatVideoBytes(bytes)} of ${formatVideoBytes(total)} transferred. Verifying when complete…`);
      activeJobId = pending?.jobId ?? await createDraft();
      try {
        await uploadVideo(activeJobId, chosen.file, transfer.signal, reportUpload);
      } catch (error) {
        if (!(error instanceof TransferError) || error.status !== 404 || error.code !== "job_not_found") throw error;
        activeJobId = await createDraft();
        await uploadVideo(activeJobId, chosen.file, transfer.signal, reportUpload);
      }
      setStep("upload", "done", `Uploaded and verified ${formatVideoBytes(chosen.file.size)}.`);

      setStep("gemini_up", "active", "Transferring the verified video in chunks…");
      let fileState = await transferToGemini(activeJobId, chosen.file.size, transfer.signal, ({ bytes, total }) =>
        setStep("gemini_up", "active", `${formatVideoBytes(bytes)} of ${formatVideoBytes(total)} transferred to Gemini.`));
      transferController = null;
      updateButtons();
      setStep("gemini_up", "done", `Transferred (initial state: ${fileState}).`);

      // Step 3: Poll actual Gemini processing state until ACTIVE
      setStep("gemini_proc", "active", "Waiting for Gemini to process video frames & audio…");
      const pollDeadline = Date.now() + 180_000;
      let pollCount = 0;
      while (fileState === "PROCESSING") {
        if (Date.now() > pollDeadline) throw new Error("Timed out waiting for Gemini video processing.");
        await new Promise((r) => window.setTimeout(r, 2500));
        pollCount += 1;
        const stRes = await fetch(`/api/create/jobs/${encodeURIComponent(activeJobId)}/gemini-status`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-KnowRelay-CSRF": "1" },
        });
        const stData = (await stRes.json().catch(() => ({}))) as { state?: string; error?: string };
        if (!stRes.ok) throw new Error(stData.error || `Status check failed (HTTP ${stRes.status}).`);
        fileState = stData.state || "PROCESSING";
        setStep("gemini_proc", fileState === "ACTIVE" ? "done" : "active", `Status: ${fileState} (check ${pollCount})`);
      }
      if (fileState !== "ACTIVE") {
        throw new Error(`Gemini processing ended in state: ${fileState}`);
      }
      setStep("gemini_proc", "done", "Video ready for extraction.");

      // Step 4: Run extraction & deterministic compilation
      setStep("extract", "active", `Extracting with ${modelSelect.value} and validating timestamps/schema…`);
      const extRes = await fetch(`/api/create/jobs/${encodeURIComponent(activeJobId)}/extract`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-KnowRelay-CSRF": "1" },
      });
      const extData = (await extRes.json().catch(() => ({}))) as {
        review_url?: string;
        usage?: { input_tokens: number; output_tokens: number; thinking_tokens: number; conservative_cost_usd: number; latency_ms: number };
        counts?: { actions: number; evidence: number; uncertainties: number; languages: number };
        audit?: { quarantined_count: number; downgraded_verified_count: number };
        message?: string;
        error?: string;
      };
      if (!extRes.ok || !extData.review_url) {
        throw new Error(extData.message || extData.error || `Extraction failed (HTTP ${extRes.status}).`);
      }
      const totalTok =
        (extData.usage?.input_tokens || 0) +
        (extData.usage?.output_tokens || 0) +
        (extData.usage?.thinking_tokens || 0);
      setStep(
        "extract",
        "done",
        `${extData.counts?.actions || 0} steps, ${extData.counts?.evidence || 0} evidence links · ${totalTok.toLocaleString()} tokens · $${(extData.usage?.conservative_cost_usd || 0).toFixed(4)}.`,
      );
      setStep("review", "done", "Draft generated. Save privately to My Library or publish with attribution.");
      pending = null;
      savePending(pendingKey, null);

      resultSlot.innerHTML = `
        <div class="notice notice-success">
          <p><strong>Draft ready!</strong> Extracted ${extData.counts?.actions || 0} steps, ${extData.counts?.evidence || 0} evidence links, ${extData.counts?.uncertainties || 0} open questions across ${extData.counts?.languages || 1} language(s).</p>
          <p class="muted">Private by default: only your Google account can view this draft until you choose to publish it.</p>
          ${extData.audit?.quarantined_count ? `<p class="muted">${extData.audit.quarantined_count} invalid timestamp(s) were quarantined honestly rather than clamped.</p>` : ""}
          <div class="act-actions">
            <a class="btn btn-primary" href="${escapeHtml(extData.review_url)}">Review in Evidence Studio</a>
          </div>
        </div>`;
      authState = await fetchAuthState();
      renderAccessPanel();
      void runEstimate();
    } catch (err) {
      const msg = transfer.signal.aborted ? "Transfer paused. Submit again with the same video and settings to resume." :
        err instanceof Error ? err.message : "Processing failed.";
      const active = steps.find((s) => s.status === "active");
      if (active) setStep(active.id, "error", msg);
      showError(msg);
    } finally {
      window.clearInterval(timer);
      transferController = null;
      running = false;
      updateButtons();
    }
  });

  renderSteps();
  void fetch("/api/create/limits").then((res) => res.ok ? res.json() : null).then((limits) => {
    if (Number.isSafeInteger(limits?.max_upload_bytes) && limits.max_upload_bytes > 0) maxBytes = limits.max_upload_bytes;
  }).catch(() => {});
  authState = await fetchAuthState();
  unlocked = authState.authenticated;
  if (authState.user) {
    const account = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(authState.user.sub));
    pendingKey += Array.from(new Uint8Array(account), (byte) => byte.toString(16).padStart(2, "0")).join("");
    pending = readPending(pendingKey);
  }
  renderAccessPanel();
  updateButtons();
  if (unlocked && inspected) void runEstimate();
}
