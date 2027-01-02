/**
 * Contextual accessible Help dialog covering all KnowRelay workflows.
 * Opens via the header `? Help` button on any route and restores focus on close.
 */

interface HelpTopic {
  id: string;
  title: string;
  bodyHtml: string;
}

const TOPICS: HelpTopic[] = [
  {
    id: "what",
    title: "What KnowRelay does",
    bodyHtml: `
      <p>KnowRelay turns recorded demonstrations of practical skill — pottery, plant grafting, origami, and more — into structured, multilingual, evidence-linked knowledge packages.</p>
      <p>Instead of generating an unverified summary, KnowRelay links every step and claim back to the original video interval, preserves creator attribution and licensing, and keeps unknowns openly visible.</p>
    `,
  },
  {
    id: "explore",
    title: "How to explore a knowledge package",
    bodyHtml: `
      <ul>
        <li>Switch between <strong>Procedure</strong>, <strong>Full Transcript</strong>, <strong>Beyond the Transcript</strong>, <strong>Claims</strong>, <strong>Evidence</strong>, <strong>Glossary</strong>, and <strong>Uncertainty</strong> tabs.</li>
        <li>Open <strong>Full Transcript</strong> to follow the complete timestamped speech record with original/translated language selection. Unintelligible speech is marked honestly instead of guessed.</li>
        <li>Open <strong>Beyond the Transcript</strong> to see visual-only steps, hand placement, and deictic cues (“here”, “like this”) that audio transcripts alone miss.</li>
        <li>Use <strong>Language view</strong> to compare original-language text side by side with technical and literal translations (or read visual-only mode when no speech is present).</li>
        <li>Select any package from the top dropdown, browse the <a href="/library/">Library</a>, or click <strong>Practice this skill</strong> to step straight into practice mode.</li>
      </ul>
    `,
  },
  {
    id: "sync",
    title: "How synchronized playback works",
    bodyHtml: `
      <ul>
        <li>Press Play in the video player: matching procedural steps, claims, and evidence cards highlight automatically and scroll smoothly into view.</li>
        <li>Click any <strong>procedural step</strong> or <strong>Seek MM:SS–MM:SS</strong> button to jump the video directly to that moment (switching source videos automatically on multi-video packages).</li>
        <li>When several observation windows overlap, KnowRelay highlights all matching items and notes the overlap count.</li>
        <li>Turn off <strong>Auto-follow video</strong> anytime to browse freely while the video keeps playing or paused.</li>
      </ul>
    `,
  },
  {
    id: "create",
    title: "How to add a video",
    bodyHtml: `
      <ol>
        <li>Open <a href="/create/">Add a Video</a> and <strong>Sign in with Google</strong> (requests basic identity only: <code>openid</code>, <code>email</code>, and <code>profile</code>). New accounts start with <strong>$1.00</strong> in AI credits.</li>
        <li>Choose an MP4, MOV, or WebM recording up to five minutes. Original-quality upload is the default; optional local FFmpeg compression can be slow on mobile devices, so use the original if compression would increase file size. KnowRelay computes a SHA-256 hash of the version you upload.</li>
        <li>Enter title, creator, provenance, and license details, plus source and translation languages.</li>
        <li>Review the conservative cost estimate (including extraction, dedicated transcription, and translations) before submitting, monitor real processing steps, and inspect the draft in the Evidence Studio.</li>
        <li>Save privately to <strong>My Library</strong> (default — only you can see it), or publish to the Public Library once you confirm creator attribution and licensing.</li>
      </ol>
    `,
  },
  {
    id: "coaching",
    title: "How to use interactive coaching",
    bodyHtml: `
      <ul>
        <li><strong>Video-Guided Practice Mode</strong> works without signing in, without a camera, and without using any AI credits.</li>
        <li><strong>Optional Interactive Gemini Live Coaching</strong> unlocks when you <strong>Sign in with Google</strong> (1 active session per account, up to 5 minutes per session; start a new session anytime while credits and global capacity remain).</li>
        <li>Angle your camera ~45° downward over a contrasting flat surface, click <strong>Start Live Coaching</strong>, tap <strong>Check my work</strong> or speak naturally, and re-check after making an adjustment. You always confirm each completed step yourself.</li>
        <li>Click <strong>Stop session</strong> when finished to turn off your camera/mic and end the remote AI session cleanly.</li>
      </ul>
    `,
  },
  {
    id: "labels",
    title: "What evidence and uncertainty labels mean",
    bodyHtml: `
      <ul>
        <li><span class="tag tag-observed_action">Observed Action</span> — Visible movement, tool use, or physical change seen directly in footage.</li>
        <li><span class="tag tag-spoken_instruction">Spoken Instruction</span> — Verbal cue or terminology heard in the audio track.</li>
        <li><span class="tag tag-model_inference">Model Inference</span> — Interpretation suggested by AI beyond what was directly seen or said; never presented as confirmed expert testimony.</li>
        <li><span class="tag tag-independently_verified_fact">Independently Verified Fact</span> — Reserved strictly for claims confirmed against an external authoritative source or human expert.</li>
        <li><strong>Uncertainty &amp; Conflicts:</strong> Unanswered questions, occluded hands, unknown cultural meanings, and disagreements across overlapping analysis windows stay open in the Uncertainty tab instead of being guessed away.</li>
      </ul>
    `,
  },
];

function pageSummaryFor(activePath: string): { heading: string; text: string; openIds: string[] } {
  if (activePath.startsWith("/explore/")) {
    return {
      heading: "On this page — Evidence Explorer Studio",
      text: "Play the video to follow along automatically, or click any step/timestamp to seek. Toggle Auto-follow off to browse manually, and check the Uncertainty tab for open questions.",
      openIds: ["sync", "explore", "labels"],
    };
  }
  if (activePath.startsWith("/learn/")) {
    return {
      heading: "On this page — Practice & Live Coaching",
      text: "Video-guided practice is open to everyone without signing in. Sign in with Google to sync progress and unlock optional Gemini Live camera coaching.",
      openIds: ["coaching", "labels"],
    };
  }
  if (activePath.startsWith("/create/")) {
    return {
      heading: "On this page — Add a Video",
      text: "Sign in with Google to get starter AI credits, upload an MP4, MOV, or WebM clip (original quality is the default), check the cost estimate before submitting, and save your draft privately or publish it with attribution.",
      openIds: ["create", "labels"],
    };
  }
  if (activePath.startsWith("/library/")) {
    return {
      heading: "On this page — Knowledge Library",
      text: "Browse published demonstrations or sign in with Google to manage My Library (private uploads, explicit publishing, and remaining AI credits).",
      openIds: ["what", "explore", "create"],
    };
  }
  if (activePath.startsWith("/methodology/")) {
    return {
      heading: "On this page — Methodology",
      text: "Review how KnowRelay parses timestamps strictly, separates AI inferences from observations, and surfaces conflicts and unresolved questions honestly.",
      openIds: ["labels", "what"],
    };
  }
  if (activePath.startsWith("/about/")) {
    return {
      heading: "On this page — Credits, Licenses & Ethics",
      text: "Find full creator attribution, Creative Commons licenses, privacy details, and KnowRelay's ethics boundaries around voice cloning and unverified claims.",
      openIds: ["what", "labels"],
    };
  }
  return {
    heading: "On this page — KnowRelay Home",
    text: "Start with any of the three featured demonstrations below, browse the Library, or open Add a Video to turn a new recording into a structured knowledge package.",
    openIds: ["what", "sync", "create"],
  };
}

export function attachHelpDialog(
  root: HTMLElement,
  activePath: string,
  closeNavigation?: () => HTMLButtonElement | undefined,
): void {
  const trigger = root.querySelector<HTMLButtonElement>("#kr-help-trigger");
  if (!trigger) return;

  const existing = document.getElementById("kr-help-dialog");
  existing?.remove();

  const summary = pageSummaryFor(activePath);
  const dialog = document.createElement("dialog");
  dialog.id = "kr-help-dialog";
  dialog.className = "help-dialog";
  dialog.setAttribute("aria-labelledby", "kr-help-title");

  dialog.innerHTML = `
    <div class="help-dialog-inner">
      <div class="help-dialog-head">
        <div>
          <p class="eyebrow">KnowRelay Quick Guide</p>
          <h2 id="kr-help-title">Help</h2>
        </div>
        <button type="button" class="btn btn-sm" id="kr-help-close" aria-label="Close help">Close</button>
      </div>
      <div class="notice help-page-note">
        <p><strong>${summary.heading}</strong><br />${summary.text}</p>
      </div>
      <div class="help-topics">
        ${TOPICS.map(
          (t) => `
          <details class="help-topic"${summary.openIds.includes(t.id) ? " open" : ""}>
            <summary>${t.title}</summary>
            <div class="help-topic-body">${t.bodyHtml}</div>
          </details>`,
        ).join("")}
      </div>
      <div class="help-dialog-foot">
        <a href="/methodology/">Full Methodology</a>
        <a href="/about/">Credits &amp; Licenses</a>
        <button type="button" class="btn btn-primary btn-sm" id="kr-help-done">Got it</button>
      </div>
    </div>
  `;

  document.body.appendChild(dialog);

  let returnFocus = trigger;
  const close = () => dialog.close();

  trigger.addEventListener("click", () => {
    returnFocus = closeNavigation?.() || trigger;
    dialog.showModal();
  });
  dialog.addEventListener("close", () => {
    (returnFocus.getClientRects().length ? returnFocus : trigger).focus({ preventScroll: true });
  });
  dialog.querySelector("#kr-help-close")?.addEventListener("click", close);
  dialog.querySelector("#kr-help-done")?.addEventListener("click", close);
  dialog.addEventListener("click", (ev) => {
    if (ev.target === dialog) close();
  });
}
