import { fetchLibraryIndex, fetchPackageView, resolveMediaSrc } from "../lib/api";
import { initChrome, renderFooter, renderHeader } from "../lib/brand";
import {
  buildBoundedStepContext,
  observationCategoryLabel,
} from "../lib/coachingEngine";
import { epistemicLabel, escapeHtml, formatMs } from "../lib/format";
import { GeminiLiveAdapter, type LiveSessionStatus } from "../lib/geminiLiveAdapter";
import { checkOwnerSession, lockOwnerSession, unlockOwnerSession } from "../lib/ownerAuth";
import { extractPackageSlug } from "../lib/routing";
import { packageTitleText, resolveText } from "../lib/text";
import type { AppPackageView, ValidatedObservationResult } from "../types/contract";

const PREFERRED_PRACTICE_SLUGS = ["origami-p3-part1-full", "origami-p1-multivideo"];

interface SavedProgress {
  currentIndex: number;
  materialsChecked: Record<string, boolean>;
  statuses: Record<string, "pending" | "completed" | "needs_retry">;
  aiConsistent: Record<string, boolean>;
}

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
        aiConsistent:
          parsed.aiConsistent && typeof parsed.aiConsistent === "object"
            ? parsed.aiConsistent
            : {},
      };
    }
  } catch {
    // Ignore corrupt or blocked localStorage
  }
  return { currentIndex: 0, materialsChecked: {}, statuses: {}, aiConsistent: {} };
}

function saveProgress(key: string, data: SavedProgress): void {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export async function renderLearn(root: HTMLElement): Promise<void> {
  const explicitSlug = extractPackageSlug("learn");
  const library = await fetchLibraryIndex();
  const requestedSlug =
    explicitSlug ||
    PREFERRED_PRACTICE_SLUGS.find((id) => library.packages.some((p) => p.package_id === id)) ||
    library.packages[0]?.package_id ||
    "origami-p3-part1-full";

  root.innerHTML = `
    ${renderHeader("/learn/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <div class="tag-row">
            <span class="tag tag-independently_verified_fact">Open to everyone · No sign-in required</span>
          </div>
          <h1 id="learn-title">Loading practice session…</h1>
          <p id="learn-desc" class="lead">Follow along with synced video clips step by step. Interactive Gemini Live camera coaching is available below as an optional add-on.</p>
        </div>
      </section>
      <div class="container" id="learn-shell">
        <div class="notice" role="status" aria-live="polite"><p>Loading practice package…</p></div>
      </div>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/learn/");

  const titleEl = root.querySelector<HTMLElement>("#learn-title")!;
  const descEl = root.querySelector<HTMLElement>("#learn-desc")!;
  const shellEl = root.querySelector<HTMLElement>("#learn-shell")!;

  const fetched = await fetchPackageView(requestedSlug);
  if (fetched.status !== "ok") {
    titleEl.textContent = "Practice package unavailable";
    descEl.textContent = `Could not load "${requestedSlug}" right now.`;
    shellEl.innerHTML = `
      <div class="section-tight">
        <div class="notice notice-danger" role="alert">
          <p>Return to the library to select an available practice package.</p>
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
    "Video-guided practice works immediately with no sign-in or camera. You always confirm each completed step; optional AI coaching is strictly advisory.";

  const isFullPart1 = view.package_id === "origami-p3-part1-full";
  const isPartialOrigami = view.package_id === "origami-p1-multivideo";
  const materialItems =
    isFullPart1 || isPartialOrigami
      ? [
          {
            id: "mat_paper",
            label: "One clean square or rectangular sheet of solid-color matte paper (avoid glossy magazine prints for clearer fold visibility)",
          },
          { id: "mat_surface", label: "Flat, evenly lit tabletop with contrasting background" },
          { id: "mat_tool", label: "Optional: fingernail or bone folder for crisp creases" },
        ]
      : [
          {
            id: "mat_review",
            label: "Review source video credits and safety notes before attempting any physical task",
          },
          { id: "mat_workspace", label: "Confirm appropriate tools and safe workspace" },
        ];

  const liveTranscript: Array<{ speaker: "coach" | "learner" | "system"; text: string }> = [];
  let pendingCoachDraft = "";
  let latestObservation: ValidatedObservationResult | null = null;
  let liveStatus: LiveSessionStatus = "idle";
  let liveStatusMessage = "Live coaching is off. Video-guided practice works fully without a camera or access code.";
  let videoPaused = false;
  let audioMuted = false;
  let sessionUnlocked = false;
  let authConfigured = true;

  shellEl.innerHTML = `
    ${
      isPartialOrigami
        ? `<div class="notice notice-warning">
             <p><strong>Partial coverage:</strong> This earlier extraction covers a subset of Part 1. Open <a href="/learn/origami-p3-part1-full/">the full Hexagonal Ring coaching unit</a> for contiguous coverage.</p>
           </div>`
        : ""
    }
    ${
      isFullPart1
        ? `<div class="notice">
             <p><strong>Hexagonal Ring Practice Unit (preliminary, not expert-verified):</strong> Covers Part 1 (<span class="mono">00:00–11:55</span>). Any uncertainty or overlapping window is documented openly in the <a href="/explore/origami-p3-part1-full/">Evidence Studio</a>.</p>
           </div>`
        : ""
    }

    <section class="practice-section-header" aria-label="Video-guided practice">
      <h2>Video-Guided Practice Mode</h2>
      <p class="muted">No account, access code, or camera needed. Work at your own pace with synced reference clips.</p>
    </section>

    <div class="practice-layout">
      <section aria-label="Active practice step and source reference">
        <div class="step-card" id="step-card"></div>

        <div class="media-panel mt-lg">
          <div class="video-stage">
            <video id="practice-video" controls preload="metadata" playsinline></video>
            <div id="practice-video-fallback" class="video-unavailable" hidden>
              <p><strong>Reference clip unavailable</strong></p>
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
          <p class="muted mt-sm"><strong>Authority rule:</strong> <span class="tag tag-independently_verified_fact">Learner Confirmed</span> marks a step complete. <span class="tag tag-observed_action">AI-Observed</span> is advisory only.</p>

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

    <section class="coaching-divider" id="live-coaching" aria-labelledby="live-coaching-heading">
      <div class="coaching-section-intro">
        <div>
          <p class="eyebrow">Optional Add-On · Interactive AI Feedback</p>
          <h2 id="live-coaching-heading">Interactive Gemini Live Coaching</h2>
          <p class="lead">
            Add real-time camera and voice feedback alongside the step guide above. Requires a
            <strong>KnowRelay access code</strong> — this is a site access code for the owner,
            <strong>not</strong> a Google or Gemini API key. Your browser never receives or stores API keys.
          </p>
        </div>
        <div class="tag-row">
          <span class="tag status-dot-off" id="live-status-badge">Live Coach: Off</span>
          <span class="tag tag-neutral">No raw recording stored</span>
        </div>
      </div>

      <div class="setup-steps" aria-label="Quick setup instructions">
        <div class="setup-step">
          <span class="setup-step-num">1</span>
          <div>
            <strong>Position your camera</strong>
            <p class="muted">Angle ~45° down at a flat, contrasting tabletop with solid matte paper and good lighting. Keep both hands and all paper edges in view.</p>
          </div>
        </div>
        <div class="setup-step">
          <span class="setup-step-num">2</span>
          <div>
            <strong>Unlock &amp; start coaching</strong>
            <p class="muted">Enter your KnowRelay access code once per browser session, leave camera/mic checked, click <em>Start Live Coaching</em>, and tap <em>Check my fold</em> or speak naturally.</p>
          </div>
        </div>
        <div class="setup-step">
          <span class="setup-step-num">3</span>
          <div>
            <strong>Confirm &amp; end cleanly</strong>
            <p class="muted">Click <em>Mark step complete</em> yourself when satisfied. Click <em>Stop session</em> when done to release your camera/mic and close the remote AI session.</p>
          </div>
        </div>
      </div>

      <div class="live-grid">
        <article class="live-card" id="live-camera-card">
          <h3>Learner workspace &amp; camera</h3>
          <p id="live-status-msg" class="muted" role="status" aria-live="polite"></p>

          <div id="access-status-bar" class="access-box">
            <p class="muted">Checking KnowRelay session access…</p>
          </div>

          <div class="live-field">
            <label for="live-model-select">Live model</label>
            <select id="live-model-select">
              <option value="gemini-live-1" selected>gemini-live-1 (Recommended — turn-based + tools + text)</option>
              <option value="gemini-live-duplex-1">gemini-live-duplex-1 (Audio/video only — no text turns)</option>
            </select>
          </div>
          <div class="live-field">
            <label for="camera-select">Camera device (optional)</label>
            <select id="camera-select"><option value="">Default camera</option></select>
          </div>
          <div class="live-checks">
            <label class="check-label"><input type="checkbox" id="opt-in-camera" checked /><span>Enable camera (1 FPS preview)</span></label>
            <label class="check-label"><input type="checkbox" id="opt-in-mic" checked /><span>Enable microphone</span></label>
          </div>

          <div class="camera-stage">
            <video id="learner-camera-preview" autoplay muted playsinline hidden></video>
            <div id="camera-placeholder" class="camera-placeholder">
              <strong>Camera inactive</strong><br />
              Click <em>Start Live Coaching</em> only when your paper and tabletop are ready.
            </div>
          </div>

          <div class="live-controls-row">
            <button type="button" class="btn btn-primary" id="start-live-btn" disabled>Start Live Coaching</button>
            <button type="button" class="btn" id="check-fold-btn" disabled>Check my fold</button>
            <button type="button" class="btn" id="pause-cam-btn" disabled>Pause camera</button>
            <button type="button" class="btn" id="mute-mic-btn" disabled>Mute mic</button>
            <button type="button" class="btn btn-copper" id="stop-live-btn" disabled>Stop session</button>
          </div>
          <audio id="coach-audio-out" autoplay class="hidden-audio"></audio>
        </article>

        <article class="live-card">
          <div class="tag-row">
            <span class="tag tag-neutral">Structured Coach Feedback</span>
          </div>
          <h3>AI Coach transcript &amp; observations</h3>
          <p class="muted">The coach only sees bounded context for the current step. It cannot invent steps or mark steps complete for you.</p>

          <div id="live-observation-slot">
            <p class="muted">No structured observation yet. Start a Live session and click <em>Check my fold</em> or ask a question.</p>
          </div>

          <div id="live-transcript" class="transcript-log" aria-live="polite" aria-label="Coaching transcript">
            <p class="muted">Transcript will appear here during an active Live session.</p>
          </div>

          <form id="coach-question-form" class="coach-question-form">
            <label for="coach-question-input" class="sr-only">Ask the coach a question</label>
            <input type="text" id="coach-question-input" placeholder="Ask about this step (e.g., why fold both ways?)…" />
            <button type="submit" class="btn" id="ask-coach-btn" disabled>Ask coach</button>
            <button type="button" class="btn" id="show-demo-btn">Show source demo</button>
          </form>
        </article>
      </div>
    </section>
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

  const liveCardEl = shellEl.querySelector<HTMLElement>("#live-camera-card")!;
  const liveBadge = shellEl.querySelector<HTMLElement>("#live-status-badge")!;
  const liveStatusMsg = shellEl.querySelector<HTMLElement>("#live-status-msg")!;
  const accessBox = shellEl.querySelector<HTMLElement>("#access-status-bar")!;
  const liveModelSelect = shellEl.querySelector<HTMLSelectElement>("#live-model-select")!;
  const cameraSelect = shellEl.querySelector<HTMLSelectElement>("#camera-select")!;
  const optInCam = shellEl.querySelector<HTMLInputElement>("#opt-in-camera")!;
  const optInMic = shellEl.querySelector<HTMLInputElement>("#opt-in-mic")!;
  const camPreview = shellEl.querySelector<HTMLVideoElement>("#learner-camera-preview")!;
  const camPlaceholder = shellEl.querySelector<HTMLElement>("#camera-placeholder")!;
  const audioOut = shellEl.querySelector<HTMLAudioElement>("#coach-audio-out")!;
  const startLiveBtn = shellEl.querySelector<HTMLButtonElement>("#start-live-btn")!;
  const checkFoldBtn = shellEl.querySelector<HTMLButtonElement>("#check-fold-btn")!;
  const pauseCamBtn = shellEl.querySelector<HTMLButtonElement>("#pause-cam-btn")!;
  const muteMicBtn = shellEl.querySelector<HTMLButtonElement>("#mute-mic-btn")!;
  const stopLiveBtn = shellEl.querySelector<HTMLButtonElement>("#stop-live-btn")!;
  const obsSlot = shellEl.querySelector<HTMLElement>("#live-observation-slot")!;
  const transcriptEl = shellEl.querySelector<HTMLElement>("#live-transcript")!;
  const questionForm = shellEl.querySelector<HTMLFormElement>("#coach-question-form")!;
  const questionInput = shellEl.querySelector<HTMLInputElement>("#coach-question-input")!;
  const askCoachBtn = shellEl.querySelector<HTMLButtonElement>("#ask-coach-btn")!;
  const showDemoBtn = shellEl.querySelector<HTMLButtonElement>("#show-demo-btn")!;

  let activeMediaId = "";
  let pendingSeekSec: number | null = null;

  function renderAccessBox(errorText?: string): void {
    if (!authConfigured) {
      accessBox.innerHTML = `<p class="muted"><strong>Live coaching unavailable here:</strong> No KnowRelay access code is configured on this server. Video-guided practice remains fully usable.</p>`;
      return;
    }
    if (sessionUnlocked) {
      accessBox.innerHTML = `
        <div class="access-unlocked-row">
          <div>
            <span class="tag status-dot-live">Access unlocked</span>
            <span class="muted"> Active for this browser session (works on <strong>Add a Video</strong> too).</span>
          </div>
          <button type="button" class="btn btn-sm" id="lock-access-btn">Lock access</button>
        </div>`;
      accessBox.querySelector("#lock-access-btn")?.addEventListener("click", async () => {
        if (adapter.isActive) await adapter.stopSession();
        await lockOwnerSession();
        sessionUnlocked = false;
        renderAccessBox();
        updateLiveUI();
      });
      return;
    }
    accessBox.innerHTML = `
      <form id="unlock-access-form" class="unlock-inline-form">
        <div class="live-field">
          <label for="access-code-input">KnowRelay access code <span class="muted">(not a Gemini API key)</span></label>
          <div class="unlock-row">
            <input type="password" id="access-code-input" autocomplete="off" placeholder="Enter your KnowRelay access code" />
            <button type="submit" class="btn btn-primary btn-sm" id="unlock-access-btn">Unlock</button>
          </div>
        </div>
        <p class="muted access-note">Stored securely as an HttpOnly session cookie — carries across KnowRelay pages until you close your browser or click <em>Lock access</em>.</p>
        ${errorText ? `<p class="access-error" role="alert">${escapeHtml(errorText)}</p>` : ""}
      </form>`;
    accessBox.querySelector<HTMLFormElement>("#unlock-access-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = accessBox.querySelector<HTMLInputElement>("#access-code-input")!;
      const btn = accessBox.querySelector<HTMLButtonElement>("#unlock-access-btn")!;
      const code = input.value.trim();
      if (!code) {
        renderAccessBox("Enter your KnowRelay access code first.");
        return;
      }
      btn.disabled = true;
      const res = await unlockOwnerSession(code);
      input.value = "";
      if (!res.ok) {
        renderAccessBox(res.message);
        return;
      }
      sessionUnlocked = true;
      liveStatus = "idle";
      liveStatusMessage = "KnowRelay access unlocked. Click Start Live Coaching when ready.";
      renderAccessBox();
      updateLiveUI();
    });
  }

  function renderTranscript(): void {
    const items = [...liveTranscript];
    if (pendingCoachDraft.trim()) {
      items.push({ speaker: "coach", text: pendingCoachDraft });
    }
    if (items.length === 0) {
      transcriptEl.innerHTML = `<p class="muted">Transcript will appear here during an active Live session.</p>`;
      return;
    }
    transcriptEl.innerHTML = items
      .map(
        (it) =>
          `<div class="transcript-entry"><strong>${
            it.speaker === "coach" ? "Coach" : it.speaker === "learner" ? "You" : "System"
          }:</strong> ${escapeHtml(it.text)}</div>`,
      )
      .join("");
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  }

  function renderObservation(): void {
    if (!latestObservation) {
      obsSlot.innerHTML = `<p class="muted">No structured observation yet. Start a Live session and click <em>Check my fold</em> or ask a question.</p>`;
      return;
    }
    const r = latestObservation;
    const o = r.observation;
    const cls =
      o.category === "consistent_with_expected_state"
        ? "obs-consistent"
        : o.category === "possible_mismatch" || o.category === "recovery_suggested"
          ? "obs-mismatch"
          : "obs-uncertain";
    const evButtons = r.valid_evidence_ids
      .map((id) => {
        const ev = evidenceById.get(id);
        return ev
          ? `<button type="button" class="seek-btn" data-obs-seek="${escapeHtml(ev.evidence_id)}">Seek ${escapeHtml(ev.timestamp_label)}</button>`
          : "";
      })
      .join("");
    const rejections =
      r.rejection_reasons.length > 0
        ? `<p class="muted"><strong>Guardrails:</strong> ${escapeHtml(r.rejection_reasons.join(" · "))}</p>`
        : "";
    obsSlot.innerHTML = `
      <div class="obs-card ${cls}">
        <div class="tag-row">
          <span class="tag tag-observed_action">${escapeHtml(observationCategoryLabel(o.category))}</span>
          <span class="tag tag-neutral">Advisory — learner confirms</span>
        </div>
        <p><strong>Observed:</strong> ${escapeHtml(o.observation_summary)}</p>
        <p><strong>Feedback:</strong> ${escapeHtml(o.recommended_feedback)}</p>
        ${o.requested_camera_view ? `<p class="muted"><strong>Camera request:</strong> ${escapeHtml(o.requested_camera_view)}</p>` : ""}
        ${o.uncertainty_note ? `<p class="muted"><strong>Uncertainty:</strong> ${escapeHtml(o.uncertainty_note)}</p>` : ""}
        ${rejections}
        ${evButtons ? `<div class="evidence-actions">${evButtons}</div>` : ""}
      </div>
    `;
    obsSlot.querySelectorAll<HTMLButtonElement>("button[data-obs-seek]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ev = evidenceById.get(btn.dataset.obsSeek || "");
        if (ev) syncMedia(ev.media_id, ev.start_ms);
      });
    });
  }

  function updateLiveUI(): void {
    const isActive = liveStatus === "active";
    const isBusy =
      liveStatus === "requesting_media" ||
      liveStatus === "creating_session" ||
      liveStatus === "connecting" ||
      liveStatus === "stopping";
    liveStatusMsg.textContent = liveStatusMessage;
    liveCardEl.classList.toggle("is-active-session", isActive);
    liveBadge.textContent = isActive
      ? "Live Coach: Active"
      : liveStatus === "error"
        ? "Live Coach: Fallback"
        : isBusy
          ? "Live Coach: Connecting"
          : "Live Coach: Off";
    liveBadge.className = `tag ${
      isActive ? "status-dot-live" : liveStatus === "error" ? "status-dot-error" : "status-dot-off"
    }`;
    camPreview.hidden = !isActive || !optInCam.checked;
    camPlaceholder.hidden = isActive && optInCam.checked;

    startLiveBtn.disabled = !sessionUnlocked || isActive || isBusy;
    checkFoldBtn.disabled = !isActive;
    pauseCamBtn.disabled = !isActive || !optInCam.checked;
    muteMicBtn.disabled = !isActive || !optInMic.checked;
    stopLiveBtn.disabled = !isActive && !isBusy;
    askCoachBtn.disabled = !isActive;
    pauseCamBtn.textContent = videoPaused ? "Resume camera" : "Pause camera";
    muteMicBtn.textContent = audioMuted ? "Unmute mic" : "Mute mic";
  }

  const adapter = new GeminiLiveAdapter({
    onStatus(status, message) {
      liveStatus = status;
      liveStatusMessage = message || liveStatusMessage;
      if (status === "ended" || status === "error") {
        videoPaused = false;
        audioMuted = false;
      }
      updateLiveUI();
    },
    onTranscript(entry) {
      if (entry.speaker === "coach" && !entry.final) {
        pendingCoachDraft = entry.text;
      } else {
        pendingCoachDraft = "";
        liveTranscript.push({ speaker: entry.speaker, text: entry.text });
      }
      renderTranscript();
    },
    onObservation(result) {
      latestObservation = result;
      if (result.advisory_ai_consistent) {
        progress.aiConsistent[result.observation.current_action_id] = true;
        saveProgress(storageKey, progress);
        draw();
      }
      renderObservation();
    },
    onRequestEvidenceClip(evidenceId) {
      const ev = evidenceById.get(evidenceId);
      if (ev) syncMedia(ev.media_id, ev.start_ms);
    },
    getCurrentActionId: () => actions[progress.currentIndex]?.action_id || "",
    getCompletedActionIds: () =>
      actions.filter((a) => progress.statuses[a.action_id] === "completed").map((a) => a.action_id),
  });

  window.addEventListener("beforeunload", () => {
    if (adapter.isActive) void adapter.stopSession();
  });

  async function refreshCameras(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === "videoinput");
      if (cams.length === 0) return;
      const cur = cameraSelect.value;
      cameraSelect.innerHTML =
        `<option value="">Default camera</option>` +
        cams
          .map(
            (c, i) =>
              `<option value="${escapeHtml(c.deviceId)}">${escapeHtml(c.label || `Camera ${i + 1}`)}</option>`,
          )
          .join("");
      if (cur) cameraSelect.value = cur;
    } catch {
      // Ignore enumerate failure prior to permission
    }
  }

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
    const media = view.source_media.find((m) => m.media_id === mediaId) || view.source_media[0];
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
    progressSummary.textContent = `${doneCount} of ${actions.length} steps learner-confirmed (${pct}%)`;
    progressBar.max = Math.max(1, actions.length);
    progressBar.value = doneCount;

    const status = progress.statuses[act.action_id] || "pending";
    const aiOk = Boolean(progress.aiConsistent[act.action_id]);
    const checkpoint = checkpointByAction.get(act.action_id);
    const cues = checkpoint?.completion_cues || [];
    const recoveryTargets = act.recovery_target_action_ids
      .map((id) => actionById.get(id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const firstEv = act.evidence_ids.map((id) => evidenceById.get(id)).find((e) => Boolean(e));

    const ctx = buildBoundedStepContext(
      view,
      act.action_id,
      actions.filter((a) => progress.statuses[a.action_id] === "completed").map((a) => a.action_id),
    );

    stepCardEl.innerHTML = `
      <div class="tag-row">
        <span class="tag tag-neutral">Step ${progress.currentIndex + 1} of ${actions.length}</span>
        <span class="tag tag-${escapeHtml(act.epistemic_status)}">${escapeHtml(epistemicLabel(act.epistemic_status))}</span>
        <span class="tag ${
          status === "completed"
            ? "tag-independently_verified_fact"
            : status === "needs_retry"
              ? "tag-warning"
              : "tag-neutral"
        }">${
          status === "completed"
            ? "Learner Confirmed"
            : status === "needs_retry"
              ? "Retry Marked"
              : "In Progress"
        }</span>
        ${aiOk ? `<span class="tag tag-observed_action">AI-Observed Consistent (Advisory)</span>` : ""}
      </div>
      <h2>${escapeHtml(resolveText(act.action_title, "en"))}</h2>
      <p>${escapeHtml(resolveText(act.instruction, "en"))}</p>
      ${
        ctx.missing_prerequisites.length > 0
          ? `<div class="notice notice-warning mt-sm">
               <p><strong>Prerequisite not yet confirmed:</strong> ${escapeHtml(
                 ctx.missing_prerequisites
                   .map((id) => (actionById.get(id) ? resolveText(actionById.get(id)!.action_title, "en") : id))
                   .join(", "),
               )}</p>
             </div>`
          : ""
      }
      ${
        cues.length > 0
          ? `<div class="lang-pane">
               <div class="lang-pane-label">Expected intermediate paper state / self-check cues</div>
               <ul class="checklist">${cues.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
             </div>`
          : ""
      }
      ${
        status === "needs_retry"
          ? `<div class="notice notice-warning mt-sm">
               <p><strong>Recovery guidance:</strong> Rewatch the reference interval below and check the expected state before trying again.${
                 recoveryTargets.length > 0
                   ? ` Evidence supports returning to: <strong>${escapeHtml(
                       recoveryTargets.map((r) => resolveText(r.action_title, "en")).join(", "),
                     )}</strong>.`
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
      if (progress.currentIndex < actions.length - 1) progress.currentIndex += 1;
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

  startLiveBtn.addEventListener("click", async () => {
    if (!sessionUnlocked) {
      liveStatus = "error";
      liveStatusMessage = "Unlock KnowRelay with your access code above to start Live coaching.";
      updateLiveUI();
      return;
    }
    const model =
      liveModelSelect.value === "gemini-live-duplex-1"
        ? "gemini-live-duplex-1"
        : "gemini-live-1";
    await adapter.start({
      packageView: view,
      model,
      enableCamera: optInCam.checked,
      enableMicrophone: optInMic.checked,
      cameraDeviceId: cameraSelect.value || undefined,
      videoPreviewEl: camPreview,
      audioOutputEl: audioOut,
      maxDurationSeconds: 180,
    });
    void refreshCameras();
  });

  checkFoldBtn.addEventListener("click", async () => {
    const act = actions[progress.currentIndex];
    if (!act) return;
    await adapter.sendLearnerTurn(
      `Check my current workspace for action ${act.action_id} (${resolveText(act.action_title, "en")}). Call report_observation honestly and tell me what to adjust or confirm.`,
      optInCam.checked && !videoPaused,
    );
  });

  pauseCamBtn.addEventListener("click", () => {
    videoPaused = adapter.toggleVideoPaused();
    updateLiveUI();
  });

  muteMicBtn.addEventListener("click", () => {
    audioMuted = adapter.toggleAudioMuted();
    updateLiveUI();
  });

  stopLiveBtn.addEventListener("click", async () => {
    await adapter.stopSession();
  });

  questionForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const q = questionInput.value.trim();
    if (!q || !adapter.isActive) return;
    questionInput.value = "";
    await adapter.sendLearnerTurn(q, optInCam.checked && !videoPaused);
  });

  showDemoBtn.addEventListener("click", () => {
    const act = actions[progress.currentIndex];
    const firstEv = act?.evidence_ids.map((id) => evidenceById.get(id)).find((e) => Boolean(e));
    if (firstEv) {
      syncMedia(firstEv.media_id, firstEv.start_ms);
      videoEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });

  shellEl.querySelector("#reset-progress-btn")?.addEventListener("click", () => {
    progress.currentIndex = 0;
    progress.materialsChecked = {};
    progress.statuses = {};
    progress.aiConsistent = {};
    saveProgress(storageKey, progress);
    renderMaterials();
    draw();
  });

  renderMaterials();
  renderObservation();
  renderTranscript();
  updateLiveUI();
  draw();

  const auth = await checkOwnerSession();
  authConfigured = auth.configured;
  sessionUnlocked = auth.authenticated;
  if (sessionUnlocked) {
    liveStatusMessage = "KnowRelay access unlocked for this browser session. Click Start Live Coaching when ready.";
  }
  renderAccessBox();
  updateLiveUI();
}
