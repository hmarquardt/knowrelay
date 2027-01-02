import { initChrome, renderFooter, renderHeader } from "../lib/brand";
import { epistemicLabel } from "../lib/format";

export function renderHome(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/")}
    <main id="main">
      <section class="hero">
        <div class="container hero-grid">
          <div>
            <p class="eyebrow eyebrow-light">Elastic Banana · Multimodal Apprenticeship Platform</p>
            <h1>What if expertise could outlive the expert?</h1>
            <p class="lead">
              KnowRelay transforms demonstrations of human skills into interactive knowledge that can be
              preserved, translated, and taught to anyone, anywhere — including the hand placement,
              timing, and visual cues that experts communicate without words.
            </p>
            <p class="hero-tagline">Preserve the knowledge. Remove the barriers. Teach the next generation.</p>
            <div class="hero-actions">
              <a class="btn btn-light" href="/explore/enxertia-p1-full-segmented-v2/?tab=tacit">See Beyond the Transcript</a>
              <a class="btn btn-outline-light" href="/library/">Browse Library</a>
            </div>
          </div>
          <aside class="hero-principle" aria-label="Core studio commitments">
            <h2>Built for honesty, not guesswork</h2>
            <ul>
              <li>Every procedure links back to its original footage and creator attribution.</li>
              <li>Observations, spoken instructions, and model inferences are visibly separated.</li>
              <li>Unanswered questions and conflicting windows remain open until a human verifies them.</li>
              <li>AI coaching is advisory only — you always confirm each completed step.</li>
            </ul>
          </aside>
        </div>
      </section>

      <section class="section" aria-labelledby="diff-heading">
        <div class="container">
          <p class="eyebrow">Why KnowRelay Is Different</p>
          <h2 id="diff-heading">Not better video transcription — transferable human expertise</h2>
          <div class="diff-grid">
            <article class="diff-card">
              <span class="diff-num">01</span>
              <h3>See what words leave out</h3>
              <p class="muted">
                Capture techniques, gestures, hand placement, tool angles, and visual inspection cues that
                ordinary transcripts miss when an expert says “cut here” or works in silence.
              </p>
            </article>
            <article class="diff-card">
              <span class="diff-num">02</span>
              <h3>Learn without language barriers</h3>
              <p class="muted">
                Translate domain knowledge, technical equivalents, and practical instructions side by side
                — not merely literal word-for-word captions.
              </p>
            </article>
            <article class="diff-card">
              <span class="diff-num">03</span>
              <h3>Go from watching to doing</h3>
              <p class="muted">
                Practice step by step with synced reference clips, or opt into interactive Gemini Live
                coaching that observes your workspace, spots mismatches, and guides recovery.
              </p>
            </article>
          </div>

          <div class="compare-grid" aria-label="Conventional video learning versus KnowRelay apprenticeship">
            <div class="compare-card">
              <p class="eyebrow">Conventional Video Learning</p>
              <ul>
                <li>Linear playback with no structured procedural steps or dependencies.</li>
                <li>Transcripts lose silent actions, tool angles, and “like this” gestures.</li>
                <li>Language barriers turn technical terms into confusing literal captions.</li>
                <li>Passive watching with no feedback when a learner makes a mistake.</li>
              </ul>
            </div>
            <div class="compare-card is-knowrelay">
              <p class="eyebrow">KnowRelay Apprenticeship</p>
              <ul>
                <li>Structured stages, dependencies, recovery paths, and open uncertainties.</li>
                <li>Timestamped <em>Beyond the Transcript</em> visual observations linked to footage.</li>
                <li>Side-by-side original language, literal rendering, and technical meaning.</li>
                <li>Video-guided practice for everyone, plus Google sign-in Gemini Live coaching.</li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section class="section section-band" aria-labelledby="acts-heading">
        <div class="container">
          <p class="eyebrow">Three-Act Demonstration</p>
          <h2 id="acts-heading">One pipeline across generations, languages, and experience levels</h2>
          <p class="lead">
            Explore real extracted demonstrations below — no account or AI background required.
          </p>

          <div class="acts-grid">
            <article class="act-card">
              <div>
                <p class="eyebrow">Act I · Across Generations</p>
                <h3>Traditional Pottery in Ghana</h3>
                <p>
                  Five of seven recorded segments contain no spoken explanation. KnowRelay preserves
                  observable scraping, clay handling, and rib-tool techniques while refusing to invent
                  quotations or cultural meanings the video alone cannot confirm.
                </p>
                <p class="act-meta">
                  Source: <strong>daSupremo</strong> · CC BY-SA 4.0 · Visual observation mode (<span class="mono">und</span>)
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-primary" href="/explore/pottery-p1-seq/">Explore Pottery</a>
                <a class="btn" href="/explore/pottery-p1-seq/?tab=tacit">Beyond the Transcript</a>
              </div>
            </article>

            <article class="act-card act-copper">
              <div>
                <p class="eyebrow">Act II · Across Languages</p>
                <h3>Fruit Tree Grafting in Brazil</h3>
                <p>
                  Professor Antônio José Pacheco Leão demonstrates grafting in Portuguese with 24
                  deictic moments (“aqui”, “ó”) requiring video. Compare original Portuguese side by side
                  with literal and technical English interpretations and glossary terms.
                </p>
                <p class="act-meta">
                  Source: <strong>Nevinho</strong> · CC BY-SA 3.0 · Side-by-side <span class="mono">pt-BR</span> ↔ <span class="mono">en</span>
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-copper" href="/explore/enxertia-p1-full-segmented-v2/">Explore Grafting</a>
                <a class="btn" href="/explore/enxertia-p1-full-segmented-v2/?tab=tacit">Beyond the Transcript</a>
              </div>
            </article>

            <article class="act-card act-slate">
              <div>
                <p class="eyebrow">Act III · Across Experience Levels</p>
                <h3>Hexagonal Origami Box</h3>
                <p>
                  A 44-step Part 1 coaching sequence grounded in Slashme’s demonstration. Practice freely
                  with synced video clips, or sign in with Google to try interactive Gemini Live camera
                  coaching (real novice outcome testing remains in progress).
                </p>
                <p class="act-meta">
                  Source: <strong>Slashme</strong> · CC BY-SA 3.0 · Multi-video (<span class="mono">Part 1 + Part 2</span>)
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-primary" href="/learn/origami-p3-part1-full/">Try Practice Mode</a>
                <a class="btn" href="/explore/origami-p3-part1-full/">Inspect Evidence</a>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section class="section" aria-labelledby="epistemic-heading">
        <div class="container">
          <p class="eyebrow">How to Read KnowRelay</p>
          <h2 id="epistemic-heading">Four plain-language labels keep every claim honest</h2>
          <p class="lead">
            A timestamp link tells you where an idea came from — it does not prove a claim is true.
            Every atomic claim in the studio carries one of four labels alongside its evidence links.
          </p>
          <div class="pillar-grid">
            <div class="pillar-card">
              <p><span class="tag tag-observed_action">${epistemicLabel("observed_action")}</span></p>
              <h3>Seen directly in footage</h3>
              <p class="muted">Physical actions, tool handling, or visible changes in material during the recorded interval.</p>
            </div>
            <div class="pillar-card">
              <p><span class="tag tag-spoken_instruction">${epistemicLabel("spoken_instruction")}</span></p>
              <h3>Heard from the demonstrator</h3>
              <p class="muted">Verbal cues, rules, or terminology drawn from the audio track, linked to source-language excerpts.</p>
            </div>
            <div class="pillar-card">
              <p><span class="tag tag-model_inference">${epistemicLabel("model_inference")}</span></p>
              <h3>Suggested interpretation</h3>
              <p class="muted">Reasoning inferred by the extraction model — never presented as confirmed expert testimony.</p>
            </div>
            <div class="pillar-card">
              <p><span class="tag tag-independently_verified_fact">${epistemicLabel("independently_verified_fact")}</span></p>
              <h3>Checked outside the video</h3>
              <p class="muted">Reserved for claims confirmed against an external authoritative reference or human domain reviewer.</p>
            </div>
          </div>
          <div class="act-actions section-tight">
            <a class="btn" href="/methodology/">Read the Methodology</a>
            <a class="btn" href="/about/">Credits, Licenses &amp; Limitations</a>
          </div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/");
}
