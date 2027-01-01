import { fetchLibraryIndex } from "../lib/api";
import { fetchAuthState, formatUsd, signInWithGoogleUrl } from "../lib/authClient";
import { GOOGLE_G_SVG, initChrome, renderFooter, renderHeader } from "../lib/brand";
import { epistemicLabel, escapeHtml, reviewStatusLabel } from "../lib/format";
import { packageTitleText } from "../lib/text";
import type { LibraryIndexEntry } from "../types/contract";

type ExtendedEntry = LibraryIndexEntry & {
  visibility?: "private" | "public";
  is_owner?: boolean;
  is_user_package?: boolean;
};

function renderPackageCard(pkg: ExtendedEntry, showOwnerControls: boolean): string {
  const title = packageTitleText(pkg.title, "en");
  const desc = packageTitleText(pkg.description, "en");
  const visBadge =
    pkg.visibility === "private"
      ? `<span class="tag tag-warning">Private (Only You)</span>`
      : pkg.is_user_package
        ? `<span class="tag tag-independently_verified_fact">Published by You</span>`
        : `<span class="tag tag-observed_action">Public Demonstration</span>`;
  const langList = pkg.languages.map((l) => l.display_label).join(" · ");
  const claimSummary = Object.entries(pkg.claim_epistemic_counts || {})
    .map(
      ([k, v]) =>
        `<span class="tag tag-${escapeHtml(k)}">${escapeHtml(epistemicLabel(k as "observed_action"))}: ${v}</span>`,
    )
    .join("");
  const ownerBtns = showOwnerControls
    ? `
      <button type="button" class="btn btn-sm" data-toggle-vis="${escapeHtml(pkg.package_id)}" data-cur-vis="${escapeHtml(pkg.visibility || "private")}">
        ${pkg.visibility === "public" ? "Make Private" : "Publish to Public"}
      </button>
      <button type="button" class="btn btn-sm btn-danger-outline" data-delete-pkg="${escapeHtml(pkg.package_id)}">Delete</button>`
    : "";

  return `
    <article class="pkg-card">
      <div>
        <div class="tag-row">
          ${visBadge}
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
        <a class="btn" href="/explore/${encodeURIComponent(pkg.package_id)}/?tab=tacit">Beyond Transcript</a>
        <a class="btn" href="/learn/${encodeURIComponent(pkg.package_id)}/">Practice</a>
        ${ownerBtns}
      </div>
    </article>
  `;
}

export async function renderLibrary(root: HTMLElement): Promise<void> {
  root.innerHTML = `
    ${renderHeader("/library/")}
    <main id="main">
      <section class="page-header">
        <div class="container">
          <p class="eyebrow">Knowledge Library</p>
          <h1>Public &amp; personal knowledge packages</h1>
          <p class="lead">
            Explore public demonstrations with no account required, or sign in with Google to manage your
            own private uploads and publish approved packages with attribution.
          </p>
          <div class="act-actions mt-sm" id="library-cta-row">
            <a class="btn btn-primary" href="/create/">Add a Video</a>
          </div>
        </div>
      </section>

      <section class="section-tight">
        <div class="container">
          <div id="my-library-section" hidden>
            <div class="section-head-row">
              <div>
                <p class="eyebrow">Personal Workspace</p>
                <h2>My Library</h2>
              </div>
              <p class="muted" id="my-credits-pill"></p>
            </div>
            <div id="my-library-msg" class="muted mb-sm" role="status" aria-live="polite"></div>
            <div id="my-library-grid" class="library-grid mb-lg"></div>
          </div>

          <div class="section-head-row">
            <div>
              <p class="eyebrow">Open Access</p>
              <h2>Public Library</h2>
            </div>
          </div>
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
  const mySection = root.querySelector<HTMLElement>("#my-library-section")!;
  const myGrid = root.querySelector<HTMLElement>("#my-library-grid")!;
  const myMsg = root.querySelector<HTMLElement>("#my-library-msg")!;
  const myCredits = root.querySelector<HTMLElement>("#my-credits-pill")!;
  const ctaRow = root.querySelector<HTMLElement>("#library-cta-row")!;

  async function refresh() {
    const [result, auth] = await Promise.all([fetchLibraryIndex(), fetchAuthState()]);

    if (auth.authenticated && auth.user) {
      mySection.hidden = false;
      myCredits.innerHTML = `AI credits remaining: <strong>${formatUsd(auth.credits?.remaining_usd)}</strong> of ${formatUsd(auth.credits?.limit_usd)}`;
      const mine = result.myPackages as ExtendedEntry[];
      if (mine.length === 0) {
        myGrid.innerHTML = `
          <div class="pkg-card">
            <h3>Your personal library is empty</h3>
            <p class="muted">Upload a demonstration video to generate a private knowledge package only you can access.</p>
            <div class="act-actions"><a class="btn btn-primary" href="/create/">Add Your First Video</a></div>
          </div>`;
      } else {
        myGrid.innerHTML = mine.map((p) => renderPackageCard(p, true)).join("");
        myGrid.querySelectorAll<HTMLButtonElement>("button[data-toggle-vis]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const slug = btn.dataset.toggleVis || "";
            const nextVis = btn.dataset.curVis === "public" ? "private" : "public";
            if (
              nextVis === "public" &&
              !window.confirm(
                "Publish this package to the Public Library? Confirm creator attribution and licensing are accurate.",
              )
            ) {
              return;
            }
            btn.disabled = true;
            const res = await fetch(`/api/packages/${encodeURIComponent(slug)}/visibility`, {
              method: "PATCH",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json", "X-KnowRelay-CSRF": "1" },
              body: JSON.stringify({ visibility: nextVis, attribution_confirmed: nextVis === "public" }),
            });
            if (!res.ok) {
              myMsg.textContent = `Could not update visibility (HTTP ${res.status}).`;
              btn.disabled = false;
              return;
            }
            myMsg.textContent =
              nextVis === "public" ? "Published to the Public Library." : "Moved back to private.";
            await refresh();
          });
        });
        myGrid.querySelectorAll<HTMLButtonElement>("button[data-delete-pkg]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const slug = btn.dataset.deletePkg || "";
            if (!window.confirm("Permanently delete this package and its uploaded video?")) return;
            btn.disabled = true;
            const res = await fetch(`/api/packages/${encodeURIComponent(slug)}`, {
              method: "DELETE",
              credentials: "same-origin",
              headers: { "X-KnowRelay-CSRF": "1" },
            });
            if (!res.ok) {
              myMsg.textContent = `Could not delete package (HTTP ${res.status}).`;
              btn.disabled = false;
              return;
            }
            myMsg.textContent = "Package deleted.";
            await refresh();
          });
        });
      }
    } else if (auth.google_configured) {
      ctaRow.innerHTML = `
        <a class="btn btn-primary" href="/create/">Add a Video</a>
        <a class="auth-google-btn auth-google-btn-light" href="${escapeHtml(signInWithGoogleUrl("/library/"))}">${GOOGLE_G_SVG}<span>Sign in for My Library</span></a>`;
    }

    if (result.mode === "local_api") {
      statusEl.className = "notice";
      statusEl.innerHTML = `<p>Showing <strong>${result.packages.length}</strong> public knowledge package${result.packages.length === 1 ? "" : "s"}. All AI extractions remain <strong>preliminary and unreviewed</strong> — open any package to inspect evidence links, tacit visual cues, and open uncertainties.</p>`;
    } else {
      statusEl.className = "notice notice-warning";
      statusEl.innerHTML = `<p><strong>Offline fallback:</strong> Unable to reach the library API right now; showing a sample reference package.</p>`;
    }
    gridEl.innerHTML = (result.packages as ExtendedEntry[])
      .map((p) => renderPackageCard(p, false))
      .join("");
  }

  try {
    await refresh();
  } catch (err) {
    statusEl.className = "notice notice-danger";
    statusEl.innerHTML = `<p>Unable to load knowledge library: ${escapeHtml(String(err))}</p>`;
  }
}
