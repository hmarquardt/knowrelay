import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const host = "knowrelay.elasticbanana.com";
const origin = `https://${host}`;
const wranglerVersion = "4.156.0";
const databaseName = "knowrelay-db";
const [mode, ...args] = process.argv.slice(2);
const localRecovery = args[0] === "--break-glass";
const requestedSha = args[localRecovery ? 1 : 0];
const dryRun = mode === "--dry-run";
const requiredSecrets = [
  "GEMINI_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "KNOWRELAY_OWNER_EMAIL",
  "KNOWRELAY_OWNER_TOKEN",
];
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function run(command, argv, { capture = false, env = process.env } = {}) {
  const result = spawnSync(command, argv, {
    cwd: root, env, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${argv[0]} failed (exit ${result.status ?? "unavailable"}).`);
  }
  return result.stdout?.trim();
}

function getDatabaseId() {
  if (dryRun) return "00000000-0000-0000-0000-000000000000";
  let databaseId = process.env.KNOWRELAY_D1_DATABASE_ID;
  if (!databaseId && localRecovery) {
    const file = path.join(homedir(), ".config/secrets/knowrelay.env");
    if (existsSync(file)) {
      assert.equal(statSync(file).mode & 0o077, 0, "KnowRelay's local secrets file must be private.");
      databaseId = readFileSync(file, "utf8")
        .match(/^\s*(?:export\s+)?KNOWRELAY_D1_DATABASE_ID\s*=\s*['"]?([0-9a-f-]+)['"]?\s*$/im)?.[1];
    }
  }
  assert.ok(databaseId && uuidPattern.test(databaseId), "KNOWRELAY_D1_DATABASE_ID is missing or invalid.");
  return databaseId;
}

function wrangler(argv, config, capture = true) {
  return run("npx", ["--yes", `wrangler@${wranglerVersion}`, ...argv, "--config", config], {
    capture,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false" },
  });
}

async function response(route, status = 200, options = {}) {
  const res = await fetch(new URL(route, origin), {
    redirect: "manual", signal: AbortSignal.timeout(15_000), ...options,
  });
  assert.equal(res.status, status, route);
  return res;
}

async function checkRuntime(sha) {
  const live = await (await response("/api/health")).json();
  assert.equal(live.commit_sha, sha, "Worker commit");
  assert.equal((await (await response("/version.json")).json()).commit_sha, sha, "Version commit");
  for (const flag of [
    "ok", "db_bound", "media_bucket_bound", "google_auth_configured",
    "inference_enabled", "live_broker_configured", "ingest_configured",
  ]) assert.equal(live[flag], true, flag);
  assert.equal(live.preview_mode, false);
  assert.ok(Number.isFinite(live.pool?.remaining_usd), "Production D1 did not return budget pool data.");

  for (const route of ["/", "/library/", "/about/", "/admin/", "/robots.txt", "/sitemap.xml"]) {
    await response(route);
  }
  const notFound = await response("/knowrelay-release-check-missing/", 404);
  assert.match(notFound.headers.get("X-Robots-Tag") || "", /noindex/i);
  assert.doesNotMatch(await notFound.text(), /analytics\.aismallbizguru\.com/i);

  const mediaLimits = await (await response("/api/create/limits")).json();
  assert.ok(mediaLimits.max_upload_bytes > 0 && mediaLimits.max_upload_bytes <= 1024 ** 3);
  assert.equal(mediaLimits.max_duration_seconds, 300);
  for (const [asset, mime] of [
    ["ffmpeg-core.js", "text/javascript"], ["ffmpeg-core.wasm", "application/wasm"],
    ["source.tar.gz", "application/gzip"],
  ]) {
    const runtime = await response(`/video-tools/ffmpeg/0.12.10/${asset}`, 200, {
      method: "HEAD", headers: { "Accept-Encoding": "identity" },
    });
    assert.ok(runtime.headers.get("content-type")?.startsWith(mime), asset);
    assert.ok(Number(runtime.headers.get("content-length")) > 0, asset);
    assert.equal(runtime.headers.get("x-content-type-options"), "nosniff", asset);
  }

  const home = await response("/");
  for (const header of ["content-security-policy", "strict-transport-security", "x-content-type-options",
    "x-frame-options", "referrer-policy", "permissions-policy"]) assert.ok(home.headers.has(header), header);
  const html = await home.text();
  assert.match(html, /rel="icon"[^>]+data:image\/svg\+xml/);
  for (const name of ["og:type", "og:site_name", "og:title", "og:description", "og:url",
    "og:image:width", "og:image:height", "og:image:alt", "twitter:card",
    "twitter:title", "twitter:description", "twitter:image", "twitter:image:alt"]) {
    assert.ok(html.includes(`"${name}"`), name);
  }
  assert.ok(html.includes(`rel="canonical" href="${origin}/"`));
  const ogImage = html.match(/property="og:image"\s+content="([^"]+)"/)?.[1];
  assert.ok(ogImage && new URL(ogImage).origin === origin);
  const image = await response(ogImage);
  assert.match(image.headers.get("content-type") || "", /^image\/png/);
  const png = Buffer.from(await image.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);

  const library = await (await response("/api/packages")).json();
  const slug = "enxertia-p1-full-segmented-v2";
  assert.ok(library.packages.some((pkg) => pkg.package_id === slug), "Published grafting package");
  const tx = await (await response(`/api/packages/${slug}/evidence-translations/en`)).json();
  assert.equal(tx.complete, true);
  assert.equal(Object.keys(tx.translations).length, 31, "Persisted grafting translations");
  await response(`/api/packages/${slug}/evidence-translations/en`, 401, {
    method: "POST", headers: { Origin: origin, "X-KnowRelay-CSRF": "1" },
  });
  await response("/api/admin/summary", 401);
  const media = await response("/media/enxertia_por_garfagem", 206, {
    headers: { Range: "bytes=0-1023" },
  });
  assert.match(media.headers.get("content-type") || "", /^video\/webm/);
  assert.equal((await media.arrayBuffer()).byteLength, 1024);
  return live;
}

async function verifyProduction(sha) {
  for (let attempt = 1; attempt <= 12; attempt++) {
    try {
      const live = await checkRuntime(sha);
      console.log(JSON.stringify(live, null, 2));
      console.log("Production runtime, public translation cache, media, and route checks passed.");
      return;
    } catch (error) {
      if (attempt === 12) throw error;
      const reason = error.message.split("\n")[0];
      console.log(`Waiting for live runtime checks (attempt ${attempt}/12): ${reason}`);
      await setTimeout(5000);
    }
  }
}

async function main() {
  assert.ok(["--dry-run", "--verify", "--deploy"].includes(mode) &&
    args.length <= (localRecovery ? 2 : 1) && (!localRecovery || mode === "--deploy"),
    "Usage: node tools/deploy_production.mjs --dry-run|--verify|--deploy [--break-glass] [commit-sha]");
  const head = run("git", ["rev-parse", "HEAD"], { capture: true });
  const sha = requestedSha ?? head;
  assert.match(sha, /^[0-9a-f]{40}$/);
  if (mode === "--verify") return verifyProduction(sha);

  const databaseId = getDatabaseId();
  if (!dryRun) {
    assert.equal(sha, head, "Check out the intended commit before deploying.");
    assert.equal(run("git", ["status", "--porcelain"], { capture: true }), "", "Deployment requires a clean tree.");
    assert.equal(run("git", ["ls-remote", "origin", "refs/heads/main"], { capture: true }).split(/\s/)[0],
      sha, "Deployment requires the current origin/main commit.");
    assert.ok(localRecovery || (process.env.GITHUB_ACTIONS === "true" &&
      process.env.GITHUB_REF === "refs/heads/main" && sha === process.env.GITHUB_SHA &&
      process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ACCOUNT_ID),
      "Use the gated GitHub workflow or the owner-authorized break-glass command.");
  }

  const worker = path.join(root, "worker");
  mkdirSync(path.join(worker, ".wrangler"), { recursive: true });
  const temp = mkdtempSync(path.join(worker, ".wrangler/release-"));
  try {
    const config = path.join(temp, "wrangler.json");
    const cfg = JSON.parse(readFileSync(path.join(worker, "wrangler.json"), "utf8"));
    delete cfg.$schema;
    cfg.main = "../../src/index.ts";
    cfg.assets.directory = "../../../app/dist";
    cfg.vars.APP_COMMIT_SHA = sha;
    cfg.routes = [{ pattern: host, custom_domain: true }];
    cfg.d1_databases = [{
      binding: "DB", database_name: databaseName, database_id: databaseId,
      migrations_dir: "../../migrations",
    }];
    writeFileSync(config, JSON.stringify(cfg), { mode: 0o600 });

    if (!dryRun) {
      const db = JSON.parse(wrangler(["d1", "info", databaseName, "--json"], config));
      assert.ok(db.uuid === databaseId, "The configured D1 ID does not match knowrelay-db.");
      const secrets = new Set(JSON.parse(wrangler(["secret", "list"], config)).map(({ name }) => name));
      assert.ok(requiredSecrets.every((name) => secrets.has(name)),
        `Worker secret preflight failed. Missing names: ${requiredSecrets.filter((name) => !secrets.has(name)).join(", ")}`);
      console.log("Cloudflare D1 identity and existing Worker secret names verified.");
      run("npm", ["--prefix", "app", "ci", "--ignore-scripts"]);
    }
    run("npm", ["--prefix", "app", "run", "build"]);
    writeFileSync(path.join(root, "app/dist/version.json"), `${JSON.stringify({
      service: "knowrelay", commit: sha, revision: sha, commit_sha: sha, preview_mode: false,
    }, null, 2)}\n`);

    const deployArgs = ["deploy", "--no-x-provision", "--no-x-auto-create"];
    if (dryRun) {
      wrangler([...deployArgs, "--dry-run", "--outdir", path.join(temp, "bundle")], config, false);
    } else {
      wrangler([...deployArgs, "--message", `KnowRelay production ${sha}`], config);
      console.log(`Worker upload completed for ${sha}.`);
      await verifyProduction(sha);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
