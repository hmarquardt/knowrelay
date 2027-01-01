import { initChrome, renderFooter, renderHeader } from "../lib/brand";

export function renderNotFound(root: HTMLElement): void {
  root.innerHTML = `
    ${renderHeader("/404")}
    <main id="main">
      <section class="section">
        <div class="container prose">
          <p class="eyebrow">404 · Page Not Found</p>
          <h1>We could not find that page</h1>
          <p class="lead">
            The route you requested does not exist in KnowRelay. Return to the home page or browse the
            knowledge library to explore available demonstrations.
          </p>
          <div class="hero-actions">
            <a class="btn btn-primary" href="/">Go to Home</a>
            <a class="btn" href="/library/">Browse Library</a>
          </div>
        </div>
      </section>
    </main>
    ${renderFooter()}
  `;
  initChrome(root, "/404");
}
