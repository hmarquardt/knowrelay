import { renderFooter, renderHeader } from "../lib/brand";
import { epistemicLabel } from "../lib/format";

export function renderHome(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/")}
    <main id="main">
      <section class="hero">
        <div class="container hero-grid">
          <div>
            <p class="eyebrow eyebrow-light">Elastic Banana · Knowledge Preservation Studio</p>
            <h1>Human knowledge. Passed forward.</h1>
            <p class="lead">
              Practical expertise is fragile. When a master craftsperson retires, speaks another language,
              or works too quickly for written notes, what they know can disappear. KnowRelay turns recorded
              demonstrations into structured, evidence-linked, multilingual apprenticeships — without hiding uncertainty.
            </p>
            <div class="hero-actions">
              <a class="btn btn-light" href="/explore/enxertia-p1-full-segmented-v2/">Open Evidence Studio</a>
              <a class="btn btn-outline-light" href="/library/">Browse Library</a>
            </div>
          </div>
          <aside class="hero-principle" aria-label="Core studio commitments">
            <h2>Built for honesty, not guesswork</h2>
            <ul>
              <li>Every procedure links back to its original footage and creator attribution.</li>
              <li>Observations, spoken instructions, and model inferences are visibly separated.</li>
              <li>Unanswered questions and conflicting windows remain open until a human verifies them.</li>
              <li>Live camera coaching is a future Phase 3 capability — never simulated here.</li>
            </ul>
          </aside>
        </div>
      </section>

      <section class="section" aria-labelledby="acts-heading">
        <div class="container">
          <p class="eyebrow">Three-Act Demonstration</p>
          <h2 id="acts-heading">Preserving expertise across three divides</h2>
          <p class="lead">
            Explore real Phase 1 local extractions using the exact same generalized pipeline across pottery,
            horticulture, and origami. Start with any act below — no background in AI or procedural graphs required.
          </p>

          <div class="acts-grid">
            <article class="act-card">
              <div>
                <p class="eyebrow">Act I · Across Generations</p>
                <h3>Traditional Pottery in Ghana</h3>
                <p>
                  An archival recording of hand-built pottery with no clear spoken narration. KnowRelay preserves
                  observable physical steps and safety cues while refusing to invent quotations, language, or
                  cultural meanings that the video alone cannot confirm.
                </p>
                <p class="act-meta">
                  Source: <strong>daSupremo</strong> · CC BY-SA 4.0 · Visual observation mode (<span class="mono">und</span>)
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-primary" href="/explore/pottery-p1-seq/">Explore Pottery</a>
              </div>
            </article>

            <article class="act-card act-copper">
              <div>
                <p class="eyebrow">Act II · Across Languages</p>
                <h3>Fruit Tree Grafting in Brazil</h3>
                <p>
                  Professor Antônio José Pacheco Leão demonstrates cleft grafting in Portuguese. Compare original
                  Portuguese excerpts side by side with literal and technical English interpretations, glossary
                  terms, and conflicting observations across overlapping windows.
                </p>
                <p class="act-meta">
                  Source: <strong>Nevinho</strong> · CC BY-SA 3.0 · Side-by-side <span class="mono">pt-BR</span> ↔ <span class="mono">en</span>
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-copper" href="/explore/enxertia-p1-full-segmented-v2/">Explore Grafting</a>
              </div>
            </article>

            <article class="act-card act-slate">
              <div>
                <p class="eyebrow">Act III · Across Experience Levels</p>
                <h3>Hexagonal Origami Box</h3>
                <p>
                  A two-part English demonstration assembled into one shared procedure. Step through the current
                  deterministic practice mode with self-confirmed checkpoints and synced clips. Live Gemini
                  audiovisual coaching is planned for Phase 3.
                </p>
                <p class="act-meta">
                  Source: <strong>Slashme</strong> · CC BY-SA 3.0 · Multi-video (<span class="mono">Part 1 + Part 2</span>)
                </p>
              </div>
              <div class="act-actions">
                <a class="btn btn-primary" href="/learn/origami-p1-multivideo/">Try Practice Mode</a>
                <a class="btn" href="/explore/origami-p1-multivideo/">Inspect Evidence</a>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section class="section section-band" aria-labelledby="epistemic-heading">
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
}
