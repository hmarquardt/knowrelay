import { initChrome, renderFooter, renderHeader } from "../lib/brand";

export function renderAbout(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/about/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">About KnowRelay</p>
          <h1>How demonstrations become transferable apprenticeships</h1>
          <p class="lead">
            KnowRelay is an Elastic Banana application created and directed by Hank Marquardt for the
            Google DeepMind New Year Virtual Hackathon 2027. It turns recorded human expertise into
            source-grounded, reusable knowledge packages that can be explored, translated, practiced,
            and coached with direct Gemini multimodal AI.
          </p>
          <div class="tag-row mt-sm">
            <span class="tag tag-observed_action">Source-grounded extraction</span>
            <span class="tag tag-spoken_instruction">Literal + technical translation</span>
            <span class="tag tag-model_inference">Advisory Live coaching</span>
            <span class="tag tag-neutral">Public library, no login required</span>
          </div>
        </div>
      </section>

      <section class="section section-band" aria-labelledby="architecture-heading">
        <div class="container">
          <p class="eyebrow">Architecture</p>
          <h2 id="architecture-heading">From a recorded demonstration to a learner</h2>
          <p class="lead">
            Video understanding is expensive, so KnowRelay performs knowledge acquisition once per
            source, validates and stores the result as a reusable package, and then serves unlimited
            exploration, practice, and optional coaching from that persisted package.
          </p>

          <figure class="architecture-figure" aria-labelledby="architecture-caption">
            <ol class="arch-flow" aria-label="KnowRelay workflow from source demonstration to learner">
              <li class="arch-node arch-node-source">
                <span class="arch-step">01 · Source</span>
                <h3>Demonstration &amp; provenance</h3>
                <p>
                  Community-licensed footage or a signed-in user upload, with creator, license, and
                  SHA-256 provenance. Media is stored in Cloudflare R2 and streamed with HTTP
                  <span class="mono">206</span> byte-range seeking.
                </p>
                <div class="arch-chips">
                  <span>Wikimedia Commons</span>
                  <span>R2 media</span>
                </div>
              </li>
              <li class="arch-node arch-node-ai">
                <span class="arch-step">02 · One-time acquisition</span>
                <h3>Gemini multimodal extraction</h3>
                <p>
                  The Worker uploads the video through the Gemini Files API and requests strict JSON
                  from <span class="mono">gemini-3.8-flash</span> (or the lower-cost
                  <span class="mono">gemini-3.5-flash-lite</span>) using structured outputs.
                </p>
                <div class="arch-chips">
                  <span>Gemini Developer API</span>
                  <span>Files API</span>
                </div>
              </li>
              <li class="arch-node arch-node-build">
                <span class="arch-step">03 · Reusable package</span>
                <h3>Validate &amp; persist once</h3>
                <p>
                  Strict <span class="mono">MM:SS</span> timestamps, epistemic labels, uncertainties,
                  a dedicated full-transcript artifact, and technical interpretations compile into a
                  versioned package persisted in R2.
                </p>
                <div class="arch-chips">
                  <span>Deterministic compiler</span>
                  <span>Package JSON</span>
                  <span>Full transcript artifact</span>
                </div>
              </li>
              <li class="arch-node arch-node-public">
                <span class="arch-step">04 · Explore</span>
                <h3>Evidence Explorer Studio</h3>
                <p>
                  Anyone can synchronize footage with steps, claims, glossary terms, uncertainties,
                  the complete <em>Full Transcript</em> with original/translated selection, and
                  <em>Beyond the Transcript</em> visual observations — with cached literal
                  translations and no repeated inference.
                </p>
                <div class="arch-chips">
                  <span>No login required</span>
                  <span>Bilingual literal toggle</span>
                </div>
              </li>
              <li class="arch-node arch-node-coach">
                <span class="arch-step">05 · Practice &amp; coach</span>
                <h3>Learner apprenticeship</h3>
                <p>
                  Video-guided practice runs publicly in the browser. With Google sign-in and
                  available credits, the learner may start a bounded Live session using an ephemeral
                  Gemini credential and advisory observation tools.
                </p>
                <div class="arch-chips">
                  <span>Video-guided practice</span>
                  <span>Gemini Live coaching</span>
                </div>
              </li>
            </ol>

            <div class="arch-loops" aria-label="One-time acquisition versus repeated use">
              <div class="arch-loop">
                <span class="arch-loop-label">Once per source</span>
                <strong>Acquire → validate → persist a reusable knowledge package</strong>
              </div>
              <div class="arch-loop">
                <span class="arch-loop-label">Every learner visit</span>
                <strong>Stream media → explore &amp; translate → practice → optional Live coaching</strong>
              </div>
            </div>

            <figcaption id="architecture-caption" class="arch-caption">
              <span class="arch-legend-dot is-public" aria-hidden="true"></span> Public access
              <span class="arch-legend-dot is-account" aria-hidden="true"></span> Google account + credits
              <span class="arch-legend-dot is-ai" aria-hidden="true"></span> Gemini AI runtime
            </figcaption>
          </figure>
        </div>
      </section>

      <section class="section" aria-labelledby="gemini-heading">
        <div class="container prose">
          <p class="eyebrow">Production AI</p>
          <h2 id="gemini-heading">Direct Gemini Developer API integration</h2>
          <div class="notice" id="browser-video">
            <strong>Video preparation on your device</strong>
            <p>Add a Video uploads the original recording by default. It can optionally run
              single-threaded FFmpeg WebAssembly in a dedicated browser worker to read a local
              recording in slices and produce a previewable MP4 with its audio and timeline. The
              browser sends only the version you accept, with a SHA-256 digest, to KnowRelay's
              resumable upload endpoint.</p>
            <p>Gemini processes the uploaded rendition to build video-linked instructions and evidence.
              Practice can then use the same video and evidence with Gemini Live coaching.
              Local optimization uses no Gemini credits, though it can be slow on mobile devices.</p>
            <p><strong>Architectural limitation:</strong> Optional local compression relies on the
              uploading device's resources. A scaled production implementation would instead upload
              directly to object storage and run transcoding asynchronously server-side, rather than
              depending on mobile device CPU and battery resources.</p>
            <p>The independently distributed FFmpeg build includes x264 and is licensed under
              GPL-2.0-or-later. <a href="/video-tools/ffmpeg/0.12.10/source.tar.gz">Download corresponding FFmpeg source and license notices</a>.</p>
          </div>
          <p>
            KnowRelay calls the <strong>Gemini Developer API directly</strong> from its Cloudflare
            Worker and Python tooling at
            <span class="mono">generativelanguage.<wbr>googleapis.com/<wbr>v1beta</span>. It does not route
            production inference through a third-party model broker, and long-lived API keys stay
            server-side.
          </p>

          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Model identifier</th>
                  <th>Role in KnowRelay</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><span class="mono">gemini-3.8-flash</span></td>
                  <td>
                    <strong>Default multimodal model.</strong> Primary video and audio understanding,
                    procedural knowledge extraction, technical interpretation, and faithful
                    translation (including one-time persisted evidence/transcript translations).
                  </td>
                </tr>
                <tr>
                  <td><span class="mono">gemini-3.5-flash-lite</span></td>
                  <td>
                    <strong>Lower-cost extraction alternative.</strong> Selectable in
                    <em>Add a Video</em> for cost-sensitive knowledge acquisition with the same
                    strict structured schema and validation pipeline.
                  </td>
                </tr>
                <tr>
                  <td><span class="mono">gemini-live-1</span></td>
                  <td>
                    <strong>Primary interactive apprenticeship model.</strong> Supports turn-based
                    text, voice, 1 FPS camera frames, and structured
                    <span class="mono">report_observation</span> tool calls for advisory workspace
                    feedback.
                  </td>
                </tr>
                <tr>
                  <td><span class="mono">gemini-live-duplex-1</span></td>
                  <td>
                    <strong>Alternative audio/video coaching mode.</strong> Lower-level
                    audio/video-only Live interaction without text turns; selectable in the Live
                    coaching panel with a higher conservative cost estimate.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="capability-grid" aria-label="Gemini integration capabilities">
            <article class="capability-card">
              <h3>Gemini Files API</h3>
              <p class="muted">
                Uploaded videos are transferred to Gemini’s Files API for processing, polled until
                active, and deleted immediately after extraction/transcription completes or fails.
              </p>
            </article>
            <article class="capability-card">
              <h3>Structured outputs</h3>
              <p class="muted">
                Extraction requests use JSON response schemas generated from the canonical Pydantic
                contract, with stable snake_case IDs and strict <span class="mono">MM:SS</span>
                elapsed timestamps.
              </p>
            </article>
            <article class="capability-card">
              <h3>Source-grounded extraction</h3>
              <p class="muted">
                Every claim links to timestamped evidence and carries an epistemic label. Malformed
                timestamps are quarantined, ambiguous moments remain open, and spoken evidence is
                translated literally rather than replaced by technical interpretation.
              </p>
            </article>
            <article class="capability-card">
              <h3>Short-lived Live credentials</h3>
              <p class="muted">
                The Worker creates a Gemini Live interaction and returns only a short-lived,
                interaction-scoped auth token to the signed-in browser. The long-lived Gemini key
                never reaches the client.
              </p>
            </article>
            <article class="capability-card">
              <h3>Reusable knowledge packages</h3>
              <p class="muted">
                Acquisition is decoupled from repeated use: exploration, literal-translation
                switching, video-guided practice, and coaching all reuse the persisted package
                instead of re-extracting the source.
              </p>
            </article>
          </div>

          <div class="split-note-grid">
            <article class="split-note">
              <p class="eyebrow">One-time knowledge acquisition</p>
              <h3>Expensive understanding, performed once</h3>
              <p class="muted">
                Each core demonstration is analyzed once during curation; user uploads are extracted
                once after an explicit cost estimate and credit reservation. The result is a
                validated knowledge package plus optional translations persisted in R2.
              </p>
            </article>
            <article class="split-note">
              <p class="eyebrow">Repeated exploration &amp; coaching</p>
              <h3>Low-cost reuse for every visitor</h3>
              <p class="muted">
                Browsing, synchronized evidence inspection, literal transcript toggling, and
                video-guided practice perform no video re-extraction. Optional Live coaching is
                bounded per session and receives only a compact, grounded context from the stored
                package — never open-ended re-analysis of the original recording.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section class="section section-band" aria-labelledby="development-heading">
        <div class="container prose">
          <p class="eyebrow">AI-assisted software development</p>
          <h2 id="development-heading">Built with AI development assistants — distinct from production AI</h2>
          <p>
            <strong>Hank Marquardt</strong> is the creator and director of KnowRelay. Architecture,
            implementation, testing, and deployment were developed with AI-assisted software
            engineering tooling, while product direction, verification standards, and release
            decisions remained with the project owner.
          </p>

          <div class="credit-grid">
            <article class="credit-card">
              <p class="eyebrow">Creator &amp; director</p>
              <h3>Hank Marquardt</h3>
              <p class="muted">
                Founder of Elastic Banana and creator/director of KnowRelay: product vision,
                epistemic standards, source curation, architecture direction, and production
                accountability.
              </p>
            </article>
            <article class="credit-card">
              <p class="eyebrow">Development environment</p>
              <h3>Google Antigravity</h3>
              <p class="muted">
                Google Antigravity contributed as an AI-assisted development environment, including
                its <strong>Neon</strong> and <strong>Helium</strong> development agents, across
                application architecture, implementation, automated testing, and deployment
                workflows.
              </p>
            </article>
            <article class="credit-card">
              <p class="eyebrow">Supplementary tooling</p>
              <h3>OpenCode &amp; DeepSeek</h3>
              <p class="muted">
                OpenCode and DeepSeek models provided supplementary development-assistant support
                for implementation, review, testing, and verification tasks.
              </p>
            </article>
          </div>

          <div class="notice about-distinction" role="note">
            <p>
              <strong>Development assistants are not the production AI.</strong> Google Antigravity
              (including the Neon and Helium agents), OpenCode, and DeepSeek were used only to help
              develop and test the software. DeepSeek is <strong>not</strong> part of KnowRelay’s
              runtime and does not perform application inference, extraction, translation,
              exploration, or Live coaching. Those production capabilities are powered by the
              Gemini models listed above through the Gemini Developer API.
            </p>
          </div>
        </div>
      </section>

      <section class="section" aria-labelledby="stack-heading">
        <div class="container">
          <p class="eyebrow">Technology stack</p>
          <h2 id="stack-heading">Infrastructure behind the apprenticeship studio</h2>
          <div class="tech-grid">
            <article class="tech-card">
              <h3>Cloudflare</h3>
              <ul>
                <li><strong>Workers</strong> serve the static app, JSON API, security headers, and Gemini broker.</li>
                <li><strong>R2</strong> (<span class="mono">knowrelay-media</span>) stores attributed media and reusable knowledge packages with HTTP 206 streaming and private user isolation.</li>
                <li><strong>D1</strong> (<span class="mono">knowrelay-db</span>) stores Google account records, micro-USD credit reservations, shared spending pool, usage ledger, package metadata, progress, and OAuth state.</li>
                <li><strong>Cron trigger</strong> reconciles expired Live sessions and releases reservations.</li>
              </ul>
            </article>
            <article class="tech-card">
              <h3>Python</h3>
              <ul>
                <li><strong>Pydantic v2</strong> schemas validate procedural knowledge packages, strict timestamps, translations, and budgets.</li>
                <li>Deterministic extraction compiler, multi-window assembly, evaluation, and fail-closed <span class="mono">BudgetGuard</span>.</li>
                <li>Official <span class="mono">google-genai</span> SDK for offline multimodal extraction and <span class="mono">pytest</span>/Ruff verification.</li>
              </ul>
            </article>
            <article class="tech-card">
              <h3>TypeScript &amp; Vite</h3>
              <ul>
                <li>Strict TypeScript Worker API with zero framework runtime on the frontend.</li>
                <li>Vite multi-page build, semantic HTML, and responsive CSS using KnowRelay’s forest-teal, parchment, and copper identity.</li>
                <li>Node test suites for playback synchronization, tacit-knowledge detection, transcript-language behavior, and Worker security.</li>
              </ul>
            </article>
            <article class="tech-card">
              <h3>Google</h3>
              <ul>
                <li><strong>Gemini Developer API</strong> for extraction, translation, and Live interactions.</li>
                <li><strong>Google OpenID Connect</strong> sign-in using Authorization Code + PKCE <span class="mono">S256</span>, state/nonce checks, and RS256 ID-token verification with only <span class="mono">openid email profile</span> scopes.</li>
              </ul>
            </article>
            <article class="tech-card">
              <h3>GitHub</h3>
              <ul>
                <li>Public source repository: <a href="https://github.com/hmarquardt/knowrelay" target="_blank" rel="noopener noreferrer">github.com/hmarquardt/knowrelay</a>.</li>
                <li>GitHub Actions runs schema checks, Python and Node tests, linting, secret scanning, production build, and gated Cloudflare deployment.</li>
              </ul>
            </article>
            <article class="tech-card">
              <h3>Analytics &amp; media tooling</h3>
              <ul>
                <li>Cookieless <strong>CFLab Analytics</strong> (<span class="mono">as_2AOokX2wx8pDf7Y1r06oEI</span>) with Do Not Track, Global Privacy Control, and UTM support.</li>
                <li>FFmpeg/FFprobe provenance inspection, SHA-256 hashing, and source-aligned WebM transcodes for browser compatibility.</li>
              </ul>
            </article>
          </div>
        </div>
      </section>

      <section class="section section-band" aria-labelledby="access-heading">
        <div class="container prose">
          <p class="eyebrow">Accounts, credits &amp; limits</p>
          <h2 id="access-heading">Open exploration, Google sign-in for paid AI features</h2>
          <p>
            Public browsing, video streaming, Evidence Explorer Studio, literal-transcript toggling,
            and video-guided practice require <strong>no account</strong>. Signing in with Google
            unlocks personal uploads, private libraries, synced progress, and optional Gemini Live
            coaching.
          </p>

          <div class="account-grid">
            <article class="account-card">
              <h3>Google sign-in</h3>
              <p class="muted">
                Google OpenID Connect establishes a stable account keyed by the Google
                <span class="mono">sub</span> identifier and keeps you signed in with a signed,
                <span class="mono">HttpOnly; SameSite=Lax; Secure</span> session cookie. KnowRelay
                never requests Gmail, Drive, or other Google service access.
              </p>
            </article>
            <article class="account-card">
              <h3>Personal inference credits</h3>
              <p class="muted">
                New accounts receive a <strong>$1.00</strong> starter AI credit, stored as integer
                micro-USD in Cloudflare D1. Each paid upload extraction or Live session reserves
                its conservative estimated cost before the call and settles actual usage afterward.
              </p>
            </article>
            <article class="account-card">
              <h3>Shared spending limits</h3>
              <p class="muted">
                Every paid request must fit both the account’s remaining credit and a shared
                <strong>$20.00</strong> demonstration pool. Atomic reservations enforce default
                limits of <strong>10 concurrent Live sessions</strong> globally and
                <strong>1 per account</strong>, with 5-minute coaching sessions and a fail-closed
                administrator pause switch.
              </p>
            </article>
          </div>

          <h2>Privacy &amp; responsible AI</h2>
          <ul>
            <li><strong>Credentials:</strong> Long-lived Gemini API keys never enter the browser. The browser receives only short-lived, interaction-scoped Live credentials, and learner camera/microphone streams are not stored by KnowRelay.</li>
            <li><strong>Analytics:</strong> Cookieless CFLab Analytics honors Do Not Track and Global Privacy Control, captures only standard UTM parameters, and stays inert on <span class="mono">localhost</span>, <span class="mono">127.0.0.1</span>, preview hosts, and <span class="mono">404</span> pages.</li>
            <li><strong>Epistemic honesty:</strong> AI-extracted packages remain labeled <em>preliminary, unreviewed</em> until checked by bilingual or domain experts. Observed actions, spoken instructions, model inferences, and independently verified facts remain visibly distinct.</li>
          </ul>
        </div>
      </section>

      <section class="section" aria-labelledby="attribution-heading">
        <div class="container prose">
          <h2 id="attribution-heading">Source media attribution</h2>
          <p>
            Raw third-party videos are <strong>not</strong> committed to the public KnowRelay repository.
            For reliable byte-range streaming without hotlinking legacy Ogg Theora containers, KnowRelay
            serves attributed WebM copies from a dedicated Cloudflare R2 bucket (<span class="mono">knowrelay-media</span>)
            under their respective Creative Commons ShareAlike licenses:
          </p>
          <ul>
            <li><strong>Act I &amp; Act II WebM files:</strong> Original Wikimedia Commons WebM recordings redistributed with full creator attribution and license links.</li>
            <li><strong>Act III Origami WebM files:</strong> Source-aligned (<span class="mono">offset=0</span>) VP9/Opus transcodes of Slashme’s Ogg Theora recordings for browser compatibility, redistributed under <strong>CC BY-SA 3.0</strong>.</li>
          </ul>
          <div class="data-table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Act</th>
                  <th>Source Title</th>
                  <th>Creator</th>
                  <th>License</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Act I — Pottery</td>
                  <td><a href="https://commons.wikimedia.org/wiki/File:Pottery_02.webm" target="_blank" rel="noopener noreferrer">File:Pottery_02.webm</a></td>
                  <td>daSupremo</td>
                  <td><a href="https://creativecommons.org/licenses/by-sa/4.0" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></td>
                </tr>
                <tr>
                  <td>Act II — Grafting</td>
                  <td><a href="https://commons.wikimedia.org/wiki/File:Enxertia_por_garfagem.webm" target="_blank" rel="noopener noreferrer">File:Enxertia_por_garfagem.webm</a></td>
                  <td>Nevinho (feat. Prof. Antônio José Pacheco Leão)</td>
                  <td><a href="https://creativecommons.org/licenses/by-sa/3.0" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a></td>
                </tr>
                <tr>
                  <td>Act III — Origami</td>
                  <td>
                    <a href="https://commons.wikimedia.org/wiki/File:Hexagonal_origami_box_part_1.ogv" target="_blank" rel="noopener noreferrer">Part 1</a> &amp;
                    <a href="https://commons.wikimedia.org/wiki/File:Hexagonal_origami_box_part_2.ogv" target="_blank" rel="noopener noreferrer">Part 2</a>
                  </td>
                  <td>Slashme</td>
                  <td><a href="https://creativecommons.org/licenses/by-sa/3.0" target="_blank" rel="noopener noreferrer">CC BY-SA 3.0</a></td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2>Ethics &amp; consent boundaries</h2>
          <p>
            A Creative Commons copyright license does <strong>not</strong> imply consent for impersonation,
            voice cloning, or simulated endorsements. KnowRelay never fabricates quotations, clones voices,
            or presents model inferences as statements from the recorded experts.
          </p>

          <h2>Software licensing status</h2>
          <p>
            The KnowRelay source repository is public so the implementation and verification approach
            can be inspected. A final software license for KnowRelay’s original code has not yet been
            declared; the third-party source videos listed above remain governed by their respective
            Creative Commons licenses.
          </p>

          <div class="about-cta">
            <a class="btn btn-primary" href="https://github.com/hmarquardt/knowrelay" target="_blank" rel="noopener noreferrer">View public GitHub repository</a>
            <a class="btn" href="/methodology/">Read the verification methodology</a>
          </div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/about/");
}
