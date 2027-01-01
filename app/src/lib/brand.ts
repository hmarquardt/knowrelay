import { attachHelpDialog } from "./help";

export const RELAY_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="6" fill="#15403d"/><circle cx="9" cy="19" r="2.75" fill="#f6f2e9"/><circle cx="16" cy="10.5" r="2.75" fill="#e2a15b"/><circle cx="23" cy="19" r="2.75" fill="#f6f2e9"/><path d="M9 19L16 10.5L23 19" stroke="#f6f2e9" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`;

export function renderHeader(activePath: string): string {
  const links = [
    { href: "/", label: "Home" },
    { href: "/library/", label: "Library" },
    { href: "/explore/", label: "Studio" },
    { href: "/learn/", label: "Practice" },
    { href: "/create/", label: "Add a Video", cta: true },
    { href: "/methodology/", label: "Methodology" },
    { href: "/about/", label: "About" },
  ];
  const navHtml = links
    .map((l) => {
      const current = l.href === "/" ? activePath === "/" : activePath.startsWith(l.href);
      const cls = `nav-link${l.cta ? " nav-link-cta" : ""}${current ? " is-active" : ""}`;
      return `<a class="${cls}" href="${l.href}"${current ? ' aria-current="page"' : ""}>${l.label}</a>`;
    })
    .join("");
  return `
    <a class="skip-link" href="#main">Skip to content</a>
    <header class="site-header">
      <div class="container header-inner">
        <a class="brand" href="/">
          ${RELAY_MARK_SVG}
          <span class="brand-text">
            <strong>KnowRelay</strong>
            <span class="brand-sub">Elastic Banana</span>
          </span>
        </a>
        <nav class="site-nav" aria-label="Primary navigation">
          ${navHtml}
          <button type="button" class="help-trigger-btn" id="kr-help-trigger" aria-haspopup="dialog" aria-controls="kr-help-dialog">
            <span class="help-icon" aria-hidden="true">?</span>
            <span>Help</span>
          </button>
        </nav>
      </div>
    </header>
  `;
}

export function initChrome(root: HTMLElement, activePath: string): void {
  attachHelpDialog(root, activePath);
}

export function renderFooter(): string {
  return `
    <footer class="site-footer">
      <div class="container footer-inner">
        <div>
          <p class="footer-brand"><strong>KnowRelay</strong> — Human knowledge. Passed forward.</p>
          <p class="footer-note">An Elastic Banana knowledge-preservation studio. Public browsing and video-guided practice are open to everyone; adding videos and live coaching use an owner access code. AI-extracted packages remain labeled <em>preliminary, unreviewed</em> until verified by a human.</p>
        </div>
        <nav class="footer-links" aria-label="Footer navigation">
          <a href="/library/">Library</a>
          <a href="/create/">Add a Video</a>
          <a href="/methodology/">Methodology</a>
          <a href="/about/">Credits &amp; Licenses</a>
        </nav>
      </div>
    </footer>
  `;
}
