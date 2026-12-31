/** Extract a package slug from `/explore/<slug>/`, `/learn/<slug>/`, or `?package=<slug>`. */
export function extractPackageSlug(section: "explore" | "learn"): string | null {
  const path = window.location.pathname;
  const prefix = `/${section}/`;
  if (path.startsWith(prefix)) {
    const rest = path.slice(prefix.length).replace(/\/+$/, "");
    if (rest && rest !== "index.html") {
      try {
        return decodeURIComponent(rest.split("/")[0] || "");
      } catch {
        return rest.split("/")[0] || "";
      }
    }
  }
  const qs = new URLSearchParams(window.location.search);
  const fromQuery = qs.get("package")?.trim();
  return fromQuery || null;
}

export function setCanonicalMeta(href: string): void {
  const el = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (el) el.href = href;
}
