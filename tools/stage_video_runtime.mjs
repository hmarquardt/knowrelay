import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";

const root = "video-tools/ffmpeg/0.12.10";
const core = "app/node_modules/@ffmpeg/core/dist/esm";
const assets = [
  ["ffmpeg-core.js", `${core}/ffmpeg-core.js`, "text/javascript"],
  ["ffmpeg-core.wasm", `${core}/ffmpeg-core.wasm`, "application/wasm"],
  ["source.tar.gz", ".wrangler/ffmpeg-sources-0.12.10/source.tar.gz", "application/gzip"],
];
for (const [, file] of assets) {
  if (!existsSync(file) || statSync(file).size === 0) throw new Error(`Missing ${file}`);
}
if (!process.argv.includes("--remote")) {
  throw new Error("Run with --remote to stage the licensed FFmpeg release in the KnowRelay R2 bucket.");
}
for (const [name, file, mime] of assets) {
  const result = spawnSync("npx", [
    "--yes", "wrangler@4.156.0", "r2", "object", "put", `knowrelay-media/${root}/${name}`,
    "--remote", "--file", file, "--content-type", mime, "--config", "worker/wrangler.json",
  ], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
