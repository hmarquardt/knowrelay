import { initChrome, renderFooter, renderHeader } from "../lib/brand";

export function renderAbout(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/about/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">About KnowRelay</p>
          <h1>Project vision, credits, and open decisions</h1>
          <p class="lead">
            KnowRelay is an Elastic Banana application created by Hank Marquardt for the Google DeepMind
            New Year Virtual Hackathon 2027.
          </p>
        </div>
      </section>

      <section class="section">
        <div class="container prose">
          <h2>Source media attribution</h2>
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

          <h2>Privacy &amp; software licensing status</h2>
          <ul>
            <li><strong>Analytics:</strong> Cookieless CFLab Analytics (<span class="mono">as_2AOokX2wx8pDf7Y1r06oEI</span>) honors Do Not Track and Global Privacy Control, captures only standard UTM parameters, and stays inert on <span class="mono">localhost</span>, <span class="mono">127.0.0.1</span>, preview hosts, and <span class="mono">404</span> pages.</li>
            <li><strong>Credentials &amp; paid inference:</strong> Long-lived Gemini keys never enter the browser. Adding videos and optional Live coaching use an owner-only KnowRelay access code (stored as an HttpOnly browser-session cookie) with fail-closed server-side spending ceilings.</li>
            <li><strong>Software license:</strong> Final software license selection is deferred pending competition eligibility confirmation.</li>
          </ul>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/about/");
}
