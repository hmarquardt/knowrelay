import { fetchAuthState, formatUsd, signInWithGoogleUrl, signOut } from "./authClient";
import { escapeHtml } from "./format";
import { attachHelpDialog } from "./help";

export const RELAY_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false"><rect width="32" height="32" rx="6" fill="#15403d"/><circle cx="9" cy="19" r="2.75" fill="#f6f2e9"/><circle cx="16" cy="10.5" r="2.75" fill="#e2a15b"/><circle cx="23" cy="19" r="2.75" fill="#f6f2e9"/><path d="M9 19L16 10.5L23 19" stroke="#f6f2e9" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`;

export const GOOGLE_G_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.83z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.29 14.3a7.17 7.17 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4.01-3.1z"/><path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.43-3.43C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.1C6.23 6.86 8.88 4.75 12 4.75z"/></svg>`;

export function renderHeader(activePath: string): string {
  const createPage = activePath.startsWith("/create/");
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
      // Explicit tab stops keep the shared menu links reachable in Safari's default tab mode.
      return `<a class="${cls}" href="${l.href}" tabindex="0"${current ? ' aria-current="page"' : ""}>${l.label}</a>`;
    })
    .join("");
  return `
    <a class="skip-link" href="#main">Skip to content</a>
    <header class="site-header">
      <div class="container header-inner">
        <a class="brand" href="/" tabindex="0">
          ${RELAY_MARK_SVG}
          <span class="brand-text">
            <strong>KnowRelay</strong>
            <span class="brand-sub">Elastic Banana</span>
          </span>
        </a>
        <a class="nav-link nav-link-cta compact-add-video${createPage ? " is-active" : ""}" href="/create/" tabindex="0"${createPage ? ' aria-current="page"' : ""}>
          <span aria-hidden="true">+</span> Add Video
        </a>
        <button type="button" class="compact-menu-toggle" aria-label="Menu" aria-expanded="false" aria-controls="kr-primary-nav">
          <span class="compact-menu-icon" aria-hidden="true"></span>
        </button>
        <nav id="kr-primary-nav" class="site-nav" aria-label="Primary navigation">
          ${navHtml}
          <button type="button" class="help-trigger-btn" id="kr-help-trigger" aria-haspopup="dialog" aria-controls="kr-help-dialog">
            <span class="help-icon" aria-hidden="true">?</span>
            <span>Help</span>
          </button>
          <span id="kr-auth-slot" class="auth-slot"></span>
        </nav>
      </div>
    </header>
  `;
}

function initCompactNavigation(root: HTMLElement): (() => HTMLButtonElement | undefined) | undefined {
  const header = root.querySelector<HTMLElement>(".site-header");
  const toggle = header?.querySelector<HTMLButtonElement>(".compact-menu-toggle");
  const nav = header?.querySelector<HTMLElement>("#kr-primary-nav");
  if (!header || !toggle || !nav) return;

  const isOpen = () => toggle.getAttribute("aria-expanded") === "true";
  const close = () => toggle.setAttribute("aria-expanded", "false");
  const closeAndFocus = () => {
    if (!isOpen()) return;
    close();
    toggle.focus({ preventScroll: true });
    return toggle;
  };

  toggle.addEventListener("click", () => {
    if (isOpen()) {
      closeAndFocus();
      return;
    }
    toggle.setAttribute("aria-expanded", "true");
    nav.scrollTop = 0;
    toggle.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !isOpen()) return;
    event.preventDefault();
    closeAndFocus();
  });
  document.addEventListener("pointerdown", (event) => {
    const path = event.composedPath();
    if (!isOpen() || path.includes(nav) || path.includes(toggle)) return;
    if (nav.contains(document.activeElement)) closeAndFocus();
    else close();
  });
  document.addEventListener("focusin", (event) => {
    if (!event.composedPath().includes(nav) && event.target !== toggle && isOpen()) close();
  });
  header.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) closeAndFocus();
  });
  window.addEventListener("pagehide", close);
  window.addEventListener("resize", () => {
    if (isOpen() && !toggle.getClientRects().length) close();
  });
  return closeAndFocus;
}

export function initChrome(root: HTMLElement, activePath: string): void {
  const closeCompactNavigation = initCompactNavigation(root);
  attachHelpDialog(root, activePath, closeCompactNavigation);
  const slot = root.querySelector<HTMLElement>("#kr-auth-slot");
  if (!slot) return;

  void fetchAuthState({ passive: true }).then((auth) => {
    if (auth.authenticated && auth.user?.is_owner) {
      const nav = root.querySelector(".site-nav");
      const helpBtn = root.querySelector("#kr-help-trigger");
      if (nav && helpBtn && !nav.querySelector('a[href="/admin/"]')) {
        const adminLink = document.createElement("a");
        const isCurrent = activePath.startsWith("/admin/");
        adminLink.href = "/admin/";
        adminLink.tabIndex = 0;
        adminLink.className = `nav-link${isCurrent ? " is-active" : ""}`;
        adminLink.textContent = "Admin";
        if (isCurrent) adminLink.setAttribute("aria-current", "page");
        nav.insertBefore(adminLink, helpBtn);
      }
    }
    if (auth.authenticated && auth.user) {
      const creditsStr = auth.credits ? formatUsd(auth.credits.remaining_usd) : "Unavailable";
      const avatar = auth.user.picture_url
        ? `<img class="auth-avatar" src="${escapeHtml(auth.user.picture_url)}" alt="" width="24" height="24" referrerpolicy="no-referrer" />`
        : "";
      slot.innerHTML = `
        <span class="auth-chip" title="${escapeHtml(auth.user.email)}">
          <span class="auth-profile">
            ${avatar}
            <span class="auth-name">${escapeHtml(auth.user.name.split(" ")[0] || auth.user.name)}</span>
            <span class="compact-auth-identity">
              <strong>${escapeHtml(auth.user.name || auth.user.email)}</strong>
              ${auth.user.name ? `<span>${escapeHtml(auth.user.email)}</span>` : ""}
            </span>
          </span>
          <span class="auth-balance">
            <span class="compact-auth-balance-label">Inference balance</span>
            <span class="auth-credits">${escapeHtml(creditsStr)}</span>
          </span>
          <button type="button" class="auth-signout-btn" id="kr-signout-btn">Sign out</button>
        </span>`;
      slot.querySelector("#kr-signout-btn")?.addEventListener("click", async () => {
        closeCompactNavigation?.();
        await signOut();
        window.location.reload();
      });
    } else if (auth.google_configured) {
      slot.innerHTML = `<a class="auth-google-btn" href="${escapeHtml(signInWithGoogleUrl())}" tabindex="0">${GOOGLE_G_SVG}<span>Sign in</span></a>`;
    } else {
      slot.innerHTML = `<span class="auth-pending-chip" title="Google Sign-In setup in progress">Guest mode</span>`;
    }
  });
}

export function renderFooter(): string {
  return `
    <footer class="site-footer">
      <div class="container footer-inner">
        <div>
          <p class="footer-brand"><strong>KnowRelay</strong> — Preserve the knowledge. Remove the barriers. Teach the next generation.</p>
          <p class="footer-note">An Elastic Banana knowledge-preservation studio. Public browsing, translations, and video-guided practice are open to everyone. Sign in with Google for interactive coaching, private libraries, and video uploads. AI-extracted packages remain labeled <em>preliminary, unreviewed</em> until verified by a human.</p>
        </div>
        <nav class="footer-links" aria-label="Footer navigation">
          <a href="/library/">Library</a>
          <a href="/create/">Add a Video</a>
          <a href="/methodology/">Methodology</a>
          <a href="/about/">Credits &amp; Licenses</a>
          <a href="/privacy/">Privacy</a>
          <a href="/terms/">Terms</a>
        </nav>
      </div>
    </footer>
  `;
}
