import { initChrome, renderFooter, renderHeader } from "../lib/brand";
import { epistemicLabel } from "../lib/format";

export function renderMethodology(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/methodology/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Methodology &amp; Verification</p>
          <h1>How KnowRelay extracts, attributes, and audits knowledge</h1>
          <p class="lead">
            AI systems often sound more certain than the underlying evidence allows. KnowRelay surrounds
            multimodal inference with deterministic validation, strict timestamp parsing, and honest uncertainty tracking.
          </p>
        </div>
      </section>

      <section class="section">
        <div class="container prose">
          <h2>1. Canonical pipeline</h2>
          <ol>
            <li><strong>Media ingestion &amp; provenance:</strong> Download directly from verified sources, compute SHA-256 hashes, inspect audio/video tracks with FFprobe, and record creator credits and license versions.</li>
            <li><strong>Safe segmentation:</strong> Slice long recordings into overlapping 45–60 second windows with deterministic IDs and source-relative millisecond offsets.</li>
            <li><strong>Dedicated full transcription:</strong> Run a separate Gemini pass that records all audible commentary with strict timestamps. Unintelligible speech is marked explicitly and never filled in with guessed words; translations preserve those honest markers.</li>
            <li><strong>Domain-independent extraction:</strong> Run a single generalized prompt across pottery, horticulture, and origami without hardcoding domain logic.</li>
            <li><strong>Strict timestamp parsing:</strong> Parse elapsed-time strings (<span class="mono">MM:SS</span>) deterministically into integer milliseconds. Invalid or out-of-window timestamps are quarantined instead of clamped.</li>
            <li><strong>Deterministic assembly:</strong> Reconcile overlapping windows, preserve conflicting observations side by side, and normalize bare language subtags (e.g., <span class="mono">pt</span> → <span class="mono">pt-BR</span>) without collapsing distinct regional variants.</li>
            <li><strong>Claim-level epistemic separation:</strong> Break actions into atomic claims so an inferred explanation never inherits observed or spoken status.</li>
            <li><strong>Budget-metered persistence:</strong> Reserve estimated extraction, transcription, and translation costs against account and shared demo-pool ceilings before paid calls, settle actual token usage afterward, and persist reusable package JSON plus transcript artifacts in R2.</li>
          </ol>

          <h2>2. Epistemic classification model</h2>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>Meaning</th>
                  <th>What it does not guarantee</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><span class="tag tag-observed_action">${epistemicLabel("observed_action")}</span></td>
                  <td>Directly visible physical movement, tool, or material state.</td>
                  <td>Hidden tactile force, internal motivation, or occluded steps.</td>
                </tr>
                <tr>
                  <td><span class="tag tag-spoken_instruction">${epistemicLabel("spoken_instruction")}</span></td>
                  <td>Verbal instruction or terminology grounded in the audio track.</td>
                  <td>Whether the advice is universally optimal or correctly translated without bilingual review.</td>
                </tr>
                <tr>
                  <td><span class="tag tag-model_inference">${epistemicLabel("model_inference")}</span></td>
                  <td>Plausible rationale inferred by the model beyond explicit words or sight.</td>
                  <td>Never treated as confirmed testimony from the original demonstrator.</td>
                </tr>
                <tr>
                  <td><span class="tag tag-independently_verified_fact">${epistemicLabel("independently_verified_fact")}</span></td>
                  <td>Confirmed against an external authoritative source or human expert.</td>
                  <td>Not automatically assigned by the model.</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2>3. Current limitations</h2>
          <ul>
            <li><strong>All published extractions are preliminary and unreviewed:</strong> Independent bilingual and domain-expert verification has not yet been completed, including review of automated full transcripts and translations.</li>
            <li><strong>Approximate observation intervals:</strong> Timestamp links guide learners near the relevant moment; rapid hand motions, frame sampling, or transcription segment boundaries can shift by several seconds.</li>
            <li><strong>No invented cultural knowledge:</strong> For non-verbal or undetermined-language recordings such as Act I Pottery, procedural extraction records visual observations only and leaves meaning open. Dedicated transcription may preserve isolated audible fragments while marking unclear speech unintelligible; it never invents dialogue or assigns an unconfirmed language.</li>
            <li><strong>Local video preprocessing is optional:</strong> Original-quality upload is the default. Browser FFmpeg WebAssembly compression can be slow on mobile devices and is not a substitute for server-side transcoding at scale.</li>
            <li><strong>Advisory live coaching:</strong> Optional Gemini Live camera coaching requires Google sign-in and available personal/shared inference credits, and is strictly advisory — learners always confirm step completion themselves.</li>
            <li><strong>Estimated costs:</strong> Budget figures use conservative local rate estimates and API token usage; final billed USD must still be confirmed in Google AI Studio / Google Cloud billing.</li>
          </ul>

          <p>
            <a class="btn btn-primary" href="/library/">Explore the Library</a>
          </p>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/methodology/");
}
