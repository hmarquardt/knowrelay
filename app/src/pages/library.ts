import { fetchLibraryIndex } from "../lib/api";
import { initChrome, renderFooter, renderHeader } from "../lib/brand";
import { escapeHtml, epistemicLabel, reviewStatusLabel } from "../lib/format";
import { packageTitleText } from "../lib/text";
import type { LibraryIndexEntry } from "../types/contract";

export async function renderLibrary(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    ${renderHeader("/library/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Knowledge Library</p>
          <h1>Available knowledge packages</h1>
          <p class="lead">
            Browse extracted demonstrations across pottery, horticulture, origami, and approved uploads.
            AI-extracted packages remain visibly marked <em>preliminary, unreviewed</em> until verified by a human.
          </p>
          <div class="act-actions mt-sm">
            <a class="btn btn-primary" href="/create/">Add a Video</a>
          </div>
        </div>
      </section>

      <section class="section-tight">
        <div class="container">
          <div id="library-status" class="notice" role="status" aria-live="polite">
            <p>Loading available knowledge packages…</p>
          </div>
          <div id="library-grid" class="library-grid"></div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/library/");

  const statusEl = root.querySelector<HTMLElement>("#library-status")!;
  const gridEl = root.querySelector<HTMLElement>("#library-grid")!;
  let allPackages: LibraryIndexEntry[] = [];
  let loadMode: "local_api" | "static_synthetic_fallback" = "static_synthetic_fallback";

  function draw(): void {
    const filtered = allPackages;

    if (loadMode === "local_api") {
      statusEl.className = "notice";
      statusEl.innerHTML = `<p>Showing <strong>${filtered.length}</strong> knowledge package${filtered.length === 1 ? "" : "s"}. All AI extractions remain <strong>preliminary and unreviewed</strong> — open any package to inspect evidence links, uncertainties, and conflicts.</p>`;
    } else {
      statusEl.className = "notice notice-warning";
      statusEl.innerHTML = `<p><strong>Offline fallback:</strong> Unable to reach the library API right now; showing a sample reference package.</p>`;
    }

    if (filtered.length === 0) {
      gridEl.innerHTML = `
        <div class="pkg-card">
          <h3>No packages match this filter</h3>
          <p class="muted">Switch back to “All packages” to view every available demonstration.</p>
        </div>
      `;
      return;
    }

    gridEl.innerHTML = filtered
      .map((pkg) => {
        const title = packageTitleText(pkg.title, "en");
        const desc = packageTitleText(pkg.description, "en");
        const isReal =
          pkg.source_kind === "published_extraction" ||
          pkg.source_kind === "local_phase1_evaluation";
        const originLabel =
          pkg.source_kind === "synthetic_fixture"
            ? "Sample Reference"
            : "Extracted Demonstration";
        const langList = pkg.languages.map((l) => l.display_label).join(" · ");
        const claimSummary = Object.entries(pkg.claim_epistemic_counts || {})
          .map(
            ([k, v]) =>
              `<span class="tag tag-${escapeHtml(k)}">${escapeHtml(epistemicLabel(k as "observed_action"))}: ${v}</span>`,
          )
          .join("");
        const learnLink =
          pkg.package_id === "origami-p3-part1-full" || pkg.package_id === "origami-p1-multivideo"
            ? `<a class="btn" href="/learn/${encodeURIComponent(pkg.package_id)}/">Practice Mode</a>`
            : "";

        return `
          <article class="pkg-card">
            <div>
              <div class="tag-row">
                <span class="tag ${isReal ? "tag-observed_action" : "tag-neutral"}">${originLabel}</span>
                <span class="tag tag-neutral">${escapeHtml(reviewStatusLabel(pkg.review_status))}</span>
              </div>
              <h2>${escapeHtml(title)}</h2>
              <p>${escapeHtml(desc)}</p>
              <p class="muted"><strong>Languages:</strong> ${escapeHtml(langList)}</p>
              <div class="tag-row">${claimSummary}</div>
              <div class="pkg-stats">
                <span><strong>${pkg.source_media_count}</strong> source video${pkg.source_media_count === 1 ? "" : "s"}</span>
                <span><strong>${pkg.action_count}</strong> actions</span>
                <span><strong>${pkg.evidence_count}</strong> evidence links</span>
                <span><strong>${pkg.uncertainty_count}</strong> open questions</span>
                <span><strong>${pkg.conflict_count}</strong> conflicts</span>
              </div>
            </div>
            <div class="act-actions">
              <a class="btn btn-primary" href="/explore/${encodeURIComponent(pkg.package_id)}/">Open in Studio</a>
              ${learnLink}
            </div>
          </article>
        `;
      })
      .join("");
  }

  try {
    const result = await fetchLibraryIndex();
    allPackages = result.packages;
    loadMode = result.mode;
    draw();
  } catch (err) {
    statusEl.className = "notice notice-danger";
    statusEl.innerHTML = `<p>Unable to load knowledge library: ${escapeHtml(String(err))}</p>`;
  }
}
