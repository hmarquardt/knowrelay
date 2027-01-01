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
        <li>Switch between <strong>Procedure</strong>, <strong>Claims</strong>, <strong>Evidence</strong>, <strong>Glossary</strong>, and <strong>Uncertainty</strong> tabs.</li>
        <li>Use <strong>Language view</strong> to compare original-language text side by side with technical and literal translations (or read visual-only mode when no speech is present).</li>
        <li>Select any package from the top dropdown or browse the <a href="/library/">Library</a>.</li>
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
        <li>Open <a href="/create/">Add a Video</a> and unlock with your <strong>KnowRelay access code</strong> (this is a site access code — <em>not</em> a Google/Gemini API key).</li>
        <li>Choose a WebM or MP4 video (up to 50 MB / 5 minutes). Your browser reads duration and computes a SHA-256 hash automatically.</li>
        <li>Enter title, creator, provenance, and license details, plus source/translation languages.</li>
        <li>Review the conservative cost estimate before submitting, monitor real processing steps, inspect the draft in the Evidence Studio, and click <strong>Approve &amp; Save to Library</strong>.</li>
      </ol>
    `,
  },
  {
    id: "coaching",
    title: "How to use interactive coaching",
    bodyHtml: `
      <ul>
        <li><strong>Video-Guided Practice Mode</strong> works without signing in, without a camera, and without an access code.</li>
        <li><strong>Optional Interactive Gemini Live Coaching</strong> unlocks with your <strong>KnowRelay access code</strong> once per browser session (stored as an HttpOnly cookie — never an API key in your browser).</li>
        <li>Angle your camera ~45° downward over a contrasting flat surface with solid matte paper, click <strong>Start Live Coaching</strong>, tap <strong>Check my fold</strong> or speak naturally, and click <strong>Mark step complete</strong> yourself when ready.</li>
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
      text: "Video-guided practice is open to everyone without signing in. Scroll down if you want to unlock optional Gemini Live camera coaching with your KnowRelay access code.",
      openIds: ["coaching", "labels"],
    };
  }
  if (activePath.startsWith("/create/")) {
    return {
      heading: "On this page — Add a Video",
      text: "Unlock with your KnowRelay access code (not an API key), pick a WebM or MP4 clip, check the cost estimate before submitting, and review the generated draft before saving it to the Library.",
      openIds: ["create", "labels"],
    };
  }
  if (activePath.startsWith("/library/")) {
    return {
      heading: "On this page — Knowledge Library",
      text: "Browse published demonstrations across pottery, grafting, origami, and any newly approved uploads. Click Open in Studio to inspect evidence or Add a Video to process a new clip.",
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

export function attachHelpDialog(root: HTMLElement, activePath: string): void {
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

  const close = () => {
    if (dialog.open) dialog.close();
    trigger.focus();
  };

  trigger.addEventListener("click", () => {
    dialog.showModal();
  });
  dialog.querySelector("#kr-help-close")?.addEventListener("click", close);
  dialog.querySelector("#kr-help-done")?.addEventListener("click", close);
  dialog.addEventListener("click", (ev) => {
    if (ev.target === dialog) close();
  });
  dialog.addEventListener("cancel", (ev) => {
    ev.preventDefault();
    close();
  });
}
