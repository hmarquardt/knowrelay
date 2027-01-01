import { fetchAuthState, formatUsd, signInWithGoogleUrl, signOut, type AuthState } from "../lib/authClient";
import { GOOGLE_G_SVG, initChrome, renderFooter, renderHeader } from "../lib/brand";
import { escapeHtml, formatMs } from "../lib/format";

const LICENSE_PRESETS: Record<string, string> = {
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
  "CC-BY-SA-3.0": "https://creativecommons.org/licenses/by-sa/3.0/",
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "All-Rights-Reserved": "https://knowrelay.elasticbanana.com/about/",
};

const MAX_BYTES = 52_428_800; // 50 MiB
const MAX_DURATION_S = 300; // 5 min

interface FileInspection {
  file: File;
  mimeType: "video/webm" | "video/mp4";
  durationSeconds: number;
  width: number;
  height: number;
  sha256: string;
}

async function computeSha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function inspectVideoMetadata(file: File): Promise<{ durationSeconds: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    const cleanup = () => {
      URL.revokeObjectURL(objUrl);
      v.removeAttribute("src");
    };
    v.onloadedmetadata = () => {
      const d = Number(v.duration);
      const w = Number(v.videoWidth || 0);
      const h = Number(v.videoHeight || 0);
      cleanup();
      if (!Number.isFinite(d) || d <= 0) {
        reject(new Error("Could not read a valid duration from this video file."));
        return;
      }
      resolve({ durationSeconds: d, width: w, height: h });
    };
    v.onerror = () => {
      cleanup();
      reject(new Error("Your browser could not inspect this video. Use a standard WebM or MP4 file."));
    };
    v.src = objUrl;
  });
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
                <label for="video-file-input">Demonstration video (WebM or MP4 · max 50 MB / 5 min)</label>
                <input type="file" id="video-file-input" accept="video/webm,video/mp4,.webm,.mp4" required />
                <p id="file-inspect-summary" class="muted">No file selected yet.</p>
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
    estimateBtn.disabled = !unlocked || !inspected || running;
    submitBtn.disabled = !unlocked || !inspected || running || paused || !lastEstimateSufficient;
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
          <div class="est-total"><dt>Conservative ceiling</dt><dd class="mono">$${e.total_estimated_cost_usd.toFixed(4)}</dd></div>
          <div><dt>Your remaining credit</dt><dd class="mono">$${userRem.toFixed(4)} / $${b.ceiling_usd.toFixed(2)}</dd></div>
          <div><dt>Demo pool remaining</dt><dd class="mono">$${poolRem.toFixed(4)} / $${poolLim.toFixed(2)}</dd></div>
        </dl>
        <p class="muted mt-sm">${escapeHtml(e.pricing_note)}</p>
        ${b.sufficient ? "" : `<p class="access-error">${escapeHtml(insuffMsg)}</p>`}
      `;
      updateButtons();
    } catch {
      lastEstimateSufficient = false;
      estimateBox.innerHTML = `<p class="access-error">Network error fetching estimate.</p>`;
      updateButtons();
    }
  }

  fileInput.addEventListener("change", async () => {
    showError(null);
    inspected = null;
    lastEstimateSufficient = false;
    resultSlot.innerHTML = "";
    const file = fileInput.files?.[0];
    if (!file) {
      fileSummary.textContent = "No file selected yet.";
      updateButtons();
      return;
    }
    const lower = file.name.toLowerCase();
    const mimeType: "video/webm" | "video/mp4" | null =
      file.type === "video/mp4" || lower.endsWith(".mp4")
        ? "video/mp4"
        : file.type === "video/webm" || lower.endsWith(".webm")
          ? "video/webm"
          : null;
    if (!mimeType) {
      fileSummary.textContent = "Unsupported format — please choose a .webm or .mp4 file.";
      updateButtons();
      return;
    }
    if (file.size > MAX_BYTES) {
      fileSummary.textContent = `File is ${(file.size / (1024 * 1024)).toFixed(1)} MB (limit: 50 MB).`;
      updateButtons();
      return;
    }
    fileSummary.textContent = "Inspecting duration, dimensions, and SHA-256 fingerprint…";
    try {
      const [meta, sha256] = await Promise.all([inspectVideoMetadata(file), computeSha256Hex(file)]);
      if (meta.durationSeconds > MAX_DURATION_S) {
        fileSummary.textContent = `Duration is ${formatMs(meta.durationSeconds * 1000)} (limit: 05:00). Trim the clip first.`;
        updateButtons();
        return;
      }
      inspected = { file, mimeType, ...meta, sha256 };
      fileSummary.innerHTML = `<strong>${escapeHtml(file.name)}</strong> · ${formatMs(meta.durationSeconds * 1000)} · ${meta.width}×${meta.height} · ${(file.size / (1024 * 1024)).toFixed(2)} MB · SHA-256 <span class="mono">${sha256.slice(0, 12)}…</span>`;
      if (!titleInput.value.trim()) {
        titleInput.value = file.name.replace(/\.(webm|mp4)$/i, "").replace(/[_-]+/g, " ");
      }
      updateButtons();
      if (unlocked) void runEstimate();
    } catch (err) {
      fileSummary.textContent = err instanceof Error ? err.message : "Could not inspect video.";
      updateButtons();
    }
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
    try {
      // Step 1: Create job + upload bytes to R2
      setStep("upload", "active", "Creating draft job and uploading video bytes…");
      const createRes = await fetch("/api/create/jobs", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
        body: JSON.stringify({
          title,
          description: descInput.value.trim() || title,
          creator,
          source_url: sourceUrlInput.value.trim(),
          license_id: licenseId,
          license_url: licenseUrlInput.value.trim(),
          provenance_notes: provenanceInput.value.trim(),
          third_party_rights_notes: rightsInput.value.trim(),
          domain_context: domainInput.value.trim(),
          source_language: sourceLangSelect.value,
          target_languages: getSelectedTargetLanguages(),
          model_id: modelSelect.value,
          media_resolution: resSelect.value,
          fps: 1.0,
          duration_seconds: inspected.durationSeconds,
          width: inspected.width,
          height: inspected.height,
          audio_present: audioCheck.checked,
          mime_type: inspected.mimeType,
          file_size_bytes: inspected.file.size,
          sha256: inspected.sha256,
        }),
      });
      const createdData = (await createRes.json().catch(() => ({}))) as {
        job?: { job_id: string };
        message?: string;
        error?: string;
      };
      if (!createRes.ok || !createdData.job?.job_id) {
        throw new Error(createdData.message || createdData.error || `Create failed (HTTP ${createRes.status})`);
      }
      activeJobId = createdData.job.job_id;

      const putRes = await fetch(`/api/create/jobs/${encodeURIComponent(activeJobId)}/media`, {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "X-KnowRelay-CSRF": "1",
          "Content-Type": inspected.mimeType,
        },
        body: inspected.file,
      });
      if (!putRes.ok) {
        throw new Error(`Video upload failed (HTTP ${putRes.status}).`);
      }
      setStep("upload", "done", `Uploaded ${(inspected.file.size / (1024 * 1024)).toFixed(2)} MB to temporary storage.`);

      // Step 2: Gemini Files API resumable upload
      setStep("gemini_up", "active", "Streaming video to Gemini Files API…");
      const guRes = await fetch(`/api/create/jobs/${encodeURIComponent(activeJobId)}/gemini-upload`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-KnowRelay-CSRF": "1" },
      });
      const guData = (await guRes.json().catch(() => ({}))) as { state?: string; error?: string };
      if (!guRes.ok) {
        throw new Error(guData.error || `Gemini upload failed (HTTP ${guRes.status}).`);
      }
      setStep("gemini_up", "done", `Transferred (initial state: ${guData.state || "PROCESSING"}).`);

      // Step 3: Poll actual Gemini processing state until ACTIVE
      setStep("gemini_proc", "active", "Waiting for Gemini to process video frames & audio…");
      let fileState = guData.state || "PROCESSING";
      const pollDeadline = Date.now() + 180_000;
      let pollCount = 0;
      while (fileState === "PROCESSING") {
        if (Date.now() > pollDeadline) throw new Error("Timed out waiting for Gemini video processing.");
        await new Promise((r) => window.setTimeout(r, 2500));
        pollCount += 1;
        const stRes = await fetch(`/api/create/jobs/${encodeURIComponent(activeJobId)}/gemini-status`, {
          method: "GET",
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
      const msg = err instanceof Error ? err.message : "Processing failed.";
      const active = steps.find((s) => s.status === "active");
      if (active) setStep(active.id, "error", msg);
      showError(msg);
    } finally {
      window.clearInterval(timer);
      running = false;
      updateButtons();
    }
  });

  renderSteps();
  authState = await fetchAuthState();
  unlocked = authState.authenticated;
  renderAccessPanel();
  updateButtons();
}
