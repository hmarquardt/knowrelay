import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const REPO_ROOT = path.resolve(__dirname, "..");
const VIEWS_DIR = path.join(REPO_ROOT, "reports", "local", "phase2", "studio-views");
const MANIFESTS_DIR = path.join(REPO_ROOT, "media", "manifests");

const LOCAL_MEDIA_FILES: Record<string, { file: string; mime: string }> = {
  pottery_02: {
    file: path.join(REPO_ROOT, "media", "raw", "pottery_02.webm"),
    mime: "video/webm",
  },
  enxertia_por_garfagem: {
    file: path.join(REPO_ROOT, "media", "raw", "enxertia_por_garfagem.webm"),
    mime: "video/webm",
  },
  hexagonal_origami_box_part_1: {
    file: path.join(
      REPO_ROOT,
      "media",
      "derivatives",
      "hexagonal_origami_box_part_1",
      "playable_000_135.webm",
    ),
    mime: "video/webm",
  },
  hexagonal_origami_box_part_2: {
    file: path.join(
      REPO_ROOT,
      "media",
      "derivatives",
      "hexagonal_origami_box_part_2",
      "playable_000_065.webm",
    ),
    mime: "video/webm",
  },
};

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;

function serveRangeFile(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
  filePath: string,
  mime: string,
): void {
  if (!fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "local_media_missing" }));
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-store");

  if (!range) {
    res.statusCode = 200;
    res.setHeader("Content-Length", String(total));
    fs.createReadStream(filePath).pipe(res);
    return;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${total}`);
    res.end();
    return;
  }
  const start = match[1] ? Number.parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${total}`);
    res.end();
    return;
  }
  res.statusCode = 206;
  res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
  res.setHeader("Content-Length", String(end - start + 1));
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

/**
 * Dev-only middleware serving real git-ignored Phase 1/2 packages and local media files
 * with HTTP 206 byte-range seeking. Never bundled into app/dist/.
 */
export function localDevStudioPlugin(): Plugin {
  return {
    name: "knowrelay-local-dev-studio",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || "/";
        const qIdx = rawUrl.indexOf("?");
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;

        if (pathname === "/api/health") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(
            JSON.stringify({
              ok: true,
              service: "knowrelay-local-dev",
              inference_enabled: false,
              data_mode: fs.existsSync(VIEWS_DIR) ? "local_phase1_views" : "synthetic_only",
            }),
          );
          return;
        }

        if (pathname.startsWith("/api/inference")) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(
            JSON.stringify({
              error: "inference_unavailable",
              message: "Paid inference is disabled in Phase 2.",
            }),
          );
          return;
        }

        if (pathname === "/api/packages" || pathname === "/api/packages/") {
          const idxPath = path.join(VIEWS_DIR, "index.json");
          if (fs.existsSync(idxPath)) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(fs.readFileSync(idxPath, "utf-8"));
            return;
          }
          next();
          return;
        }

        if (pathname.startsWith("/api/packages/")) {
          const slug = decodeURIComponent(pathname.slice("/api/packages/".length)).replace(
            /\/$/,
            "",
          );
          if (!SLUG_RE.test(slug)) {
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: "invalid_package_id" }));
            return;
          }
          const viewPath = path.join(VIEWS_DIR, `${slug}.view.json`);
          if (fs.existsSync(viewPath)) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(fs.readFileSync(viewPath, "utf-8"));
            return;
          }
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "package_not_found", package_id: slug }));
          return;
        }

        if (pathname === "/api/manifests" || pathname === "/api/manifests/") {
          const files = fs.existsSync(MANIFESTS_DIR)
            ? fs.readdirSync(MANIFESTS_DIR).filter((f) => f.endsWith(".json"))
            : [];
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(
            JSON.stringify({
              manifests: files.map((f) => ({
                id: f.replace(/\.json$/, ""),
                file: f,
              })),
            }),
          );
          return;
        }

        if (pathname.startsWith("/local-media/")) {
          const mediaId = pathname.slice("/local-media/".length).replace(/\/$/, "");
          const entry = LOCAL_MEDIA_FILES[mediaId];
          if (!entry) {
            res.statusCode = 404;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ error: "unknown_media_id" }));
            return;
          }
          serveRangeFile(req, res, entry.file, entry.mime);
          return;
        }

        // Dynamic clean routing in Vite dev server for /explore/<id>/ and /learn/<id>/
        if (
          pathname.startsWith("/explore/") &&
          pathname !== "/explore/" &&
          !pathname.endsWith(".html") &&
          !path.extname(pathname)
        ) {
          req.url = "/explore/index.html";
        } else if (
          pathname.startsWith("/learn/") &&
          pathname !== "/learn/" &&
          !pathname.endsWith(".html") &&
          !path.extname(pathname)
        ) {
          req.url = "/learn/index.html";
        }

        next();
      });
    },
  };
}
