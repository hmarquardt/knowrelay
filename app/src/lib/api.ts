import { getSyntheticPackage, SYNTHETIC_INDEX } from "../data/syntheticCatalog";
import type { AppPackageView, LibraryIndexEntry } from "../types/contract";

export interface LibraryResult {
  packages: LibraryIndexEntry[];
  myPackages: LibraryIndexEntry[];
  mode: "local_api" | "static_synthetic_fallback";
}

export async function fetchLibraryIndex(): Promise<LibraryResult> {
  try {
    const res = await fetch("/api/packages", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        packages?: LibraryIndexEntry[];
        my_packages?: LibraryIndexEntry[];
      };
      if (Array.isArray(data.packages)) {
        return {
          packages: data.packages,
          myPackages: Array.isArray(data.my_packages) ? data.my_packages : [],
          mode: "local_api",
        };
      }
    }
  } catch {
    // Fall through to synthetic catalog in offline static builds.
  }
  return { packages: SYNTHETIC_INDEX, myPackages: [], mode: "static_synthetic_fallback" };
}

export type PackageFetchResult =
  | { status: "ok"; view: AppPackageView; mode: "local_api" | "synthetic" }
  | { status: "invalid_id"; message: string }
  | { status: "not_found"; packageId: string }
  | { status: "error"; message: string };

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;

export async function fetchPackageView(packageId: string): Promise<PackageFetchResult> {
  if (!SLUG_RE.test(packageId)) {
    return { status: "invalid_id", message: `Invalid package identifier: "${packageId}".` };
  }
  try {
    const res = await fetch(`/api/packages/${encodeURIComponent(packageId)}`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (res.status === 400) {
      return { status: "invalid_id", message: `Rejected package identifier: "${packageId}".` };
    }
    if (res.status === 404) {
      const synth = getSyntheticPackage(packageId);
      if (synth) return { status: "ok", view: synth, mode: "synthetic" };
      return { status: "not_found", packageId };
    }
    if (res.ok) {
      const view = (await res.json()) as AppPackageView;
      if (!view || typeof view.package_id !== "string" || !Array.isArray(view.procedure_outline)) {
        return { status: "error", message: "Package payload did not match AppPackageView contract." };
      }
      return { status: "ok", view, mode: "local_api" };
    }
  } catch {
    // Static dist fallback only for committed synthetic fixture.
  }
  const synth = getSyntheticPackage(packageId);
  if (synth) return { status: "ok", view: synth, mode: "synthetic" };
  return { status: "not_found", packageId };
}

/**
 * Resolve playback source URLs:
 * - On localhost/127.0.0.1 Vite dev server, stream local byte-range files from /local-media/<id>.
 * - On deployed origins, stream same-origin HTTP 206 byte-range WebM files from R2 via /media/<id>.
 */
export function resolveMediaSrc(mediaId: string, _downloadUrl: string): string {
  const h = window.location.hostname;
  if (h === "localhost" || h === "127.0.0.1") {
    return `/local-media/${encodeURIComponent(mediaId)}`;
  }
  return `/media/${encodeURIComponent(mediaId)}`;
}
