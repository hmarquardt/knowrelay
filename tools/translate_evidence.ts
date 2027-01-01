/**
 * One-time evidence/transcript translation generator (fail-closed).
 *
 * Reuses the worker's canonical literal-translation prompt/schema and Gemini
 * request pipeline to fill missing `evidence[].translations` in local package
 * and view JSON files. Existing literal translations are always reused;
 * already-translated packages incur zero inference calls.
 *
 * Usage:
 *   node tools/translate_evidence.ts --dry-run --authorize-spend-usd 0.10 --max-requests 2
 *   node tools/translate_evidence.ts --authorize-spend-usd 0.10 --max-requests 2
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildEvidenceTranslationPrompt,
  collectEvidenceTranslationInput,
  missingEvidenceTranslationIds,
  parseEvidenceTranslationPayload,
  mergeEvidenceTranslationsIntoPackage,
  mergeEvidenceTranslationsIntoView,
  type EvidenceForTranslation,
  type EvidenceTranslationEntry,
} from "../worker/src/evidenceTranslation.ts";
import { EXTRACTION_SPEC } from "../worker/src/generated/extractionSpec.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER_PATH = path.join(ROOT, "reports", "local", "evidence-translation-ledger.json");
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

interface Args {
  dryRun: boolean;
  authorizeSpendUsd: number;
  maxRequests: number;
  model: string;
  views: string[];
}

function parseArgs(argv: string[]): Args {
  let dryRun = false;
  let authorizeSpendUsd = 0;
  let maxRequests = 0;
  let model = "gemini-3.8-flash";
  const views: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--authorize-spend-usd") authorizeSpendUsd = Number(argv[++i] || 0);
    else if (arg === "--max-requests") maxRequests = Number(argv[++i] || 0);
    else if (arg === "--model") model = String(argv[++i] || model);
    else if (arg === "--view") views.push(String(argv[++i] || ""));
  }
  return { dryRun, authorizeSpendUsd, maxRequests, model, views };
}

function loadLocalEnv(): void {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).replace(/^export\s+/, "").trim();
    const val = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key && val && !process.env[key]?.trim()) process.env[key] = val;
  }
}

function walk(dir: string, predicate: (file: string) => boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function defaultViewPaths(): string[] {
  const dirs = [
    path.join(ROOT, "reports", "local", "phase2", "studio-views"),
    path.join(ROOT, "reports", "local", "phase4", "published-packages"),
  ];
  return dirs.flatMap((d) => walk(d, (f) => f.endsWith(".view.json")).sort());
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf-8");
}

interface Ledger {
  cumulative_spend_usd: number;
  request_count: number;
  entries: Array<Record<string, unknown>>;
}

function readLedger(): Ledger {
  if (!fs.existsSync(LEDGER_PATH)) {
    return { cumulative_spend_usd: 0, request_count: 0, entries: [] };
  }
  return readJson<Ledger>(LEDGER_PATH);
}

function writeLedger(ledger: Ledger): void {
  fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
  writeJson(LEDGER_PATH, ledger);
}

function rateFor(model: string): { input: number; output: number } {
  const rates = EXTRACTION_SPEC.model_rates_usd_per_1m as Record<
    string,
    { input_usd_per_1m?: number; output_usd_per_1m?: number }
  >;
  const rate = rates[model];
  if (!rate) throw new Error(`Unsupported model '${model}'.`);
  return { input: Number(rate.input_usd_per_1m || 0), output: Number(rate.output_usd_per_1m || 0) };
}

function estimateCost(model: string, prompt: string, itemCount: number): number {
  const rate = rateFor(model);
  const inputTokens = Math.ceil(prompt.length / 4) + 250;
  const outputTokens = itemCount * 180 + 300;
  const usd = (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

async function main(): Promise<void> {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  const viewPaths = args.views.length > 0 ? args.views : defaultViewPaths();
  if (viewPaths.length === 0) {
    throw new Error("No view JSON files found to inspect.");
  }
  const packagePaths = walk(path.join(ROOT, "reports", "local"), (f) =>
    f.endsWith(".package.json"),
  );
  const packageByid = new Map<string, Array<{ file: string; data: Record<string, unknown> }>>();
  for (const file of packagePaths) {
    try {
      const data = readJson<Record<string, unknown>>(file);
      const id = String(data.package_id || "");
      if (!id) continue;
      const list = packageByid.get(id) || [];
      list.push({ file, data });
      packageByid.set(id, list);
    } catch {
      // Skip malformed local reports.
    }
  }

  interface Plan {
    packageId: string;
    language: string;
    sourceLanguage: string;
    viewFiles: Array<{ file: string; data: Record<string, unknown> }>;
    packageFiles: Array<{ file: string; data: Record<string, unknown> }>;
    missingEvidence: EvidenceForTranslation[];
    prompt: string;
    estimateUsd: number;
  }

  const plans: Plan[] = [];
  const viewsByPackage = new Map<string, Array<{ file: string; data: Record<string, unknown> }>>();
  for (const file of viewPaths) {
    try {
      const data = readJson<Record<string, unknown>>(file);
      const id = String(data.package_id || "");
      if (!id) continue;
      const list = viewsByPackage.get(id) || [];
      list.push({ file, data });
      viewsByPackage.set(id, list);
    } catch {
      // Skip malformed local view.
    }
  }

  for (const [packageId, viewFiles] of viewsByPackage) {
    const primary = viewFiles[0].data;
    const languages = (primary.languages || []) as Array<{ code?: string; is_source?: boolean }>;
    const title = (primary.title || {}) as { source_language?: string };
    const sourceLanguage =
      languages.find((l) => l.is_source)?.code || title.source_language || "und";
    const evidence = (primary.evidence_explorer || []) as Array<Record<string, unknown>>;
    const hasSpoken = evidence.some(
      (ev) =>
        Boolean(String(ev.source_excerpt || "").trim()) &&
        String(ev.excerpt_type || "") !== "none",
    );
    if (!hasSpoken || !sourceLanguage || sourceLanguage === "und") continue;
    const targetLanguages = languages
      .map((l) => String(l.code || ""))
      .filter((code) => code && code !== sourceLanguage);
    for (const language of targetLanguages) {
      // Reuse translations already present in any matching view/package first.
      for (const vf of viewFiles) {
        const evs = (vf.data.evidence_explorer || []) as Array<
          EvidenceForTranslation & { translations?: Record<string, EvidenceTranslationEntry> }
        >;
        const existing = evs
          .map((ev) => ev.translations?.[language])
          .filter((entry): entry is EvidenceTranslationEntry => Boolean(entry));
        if (existing.length === 0) continue;
        // Fill any other view copies from this already-translated view.
        for (const other of viewFiles) {
          const otherEvs = (other.data.evidence_explorer || []) as Array<Record<string, unknown>>;
          for (const ev of otherEvs) {
            const entry = (ev.translations as Record<string, EvidenceTranslationEntry> | undefined)?.[
              language
            ];
            if (!entry) {
              const match = evs.find((src) => src.evidence_id === ev.evidence_id);
              const found = match?.translations?.[language];
              if (found) {
                ev.translations = {
                  ...((ev.translations as Record<string, unknown>) || {}),
                  [language]: found,
                };
              }
            }
          }
        }
      }

      // Recompute union of existing translations across views for reuse.
      const mergedExisting: Record<string, EvidenceTranslationEntry> = {};
      for (const vf of viewFiles) {
        const evs = (vf.data.evidence_explorer || []) as Array<
          EvidenceForTranslation & { translations?: Record<string, EvidenceTranslationEntry> }
        >;
        for (const ev of evs) {
          const entry = ev.translations?.[language];
          if (entry) mergedExisting[ev.evidence_id] = entry;
        }
      }
      const missingIds = new Set(
        missingEvidenceTranslationIds(
          evidence.map((ev) => {
            const existing = mergedExisting[String(ev.evidence_id)];
            return {
              ...ev,
              translations: existing
                ? { [language]: existing }
                : ((ev.translations as Record<string, EvidenceTranslationEntry>) || {}),
            };
          }) as unknown as EvidenceForTranslation[],
          language,
        ),
      );
      if (missingIds.size === 0) continue;
      const missingEvidence = evidence.filter((ev) =>
        missingIds.has(String(ev.evidence_id)),
      ) as unknown as EvidenceForTranslation[];
      const items = collectEvidenceTranslationInput(missingEvidence);
      const prompt = buildEvidenceTranslationPrompt(items, language);
      const estimateUsd = estimateCost(args.model, prompt, items.length);
      const matchingPackages = packageByid.get(packageId) || [];
      plans.push({
        packageId,
        language,
        sourceLanguage,
        viewFiles,
        packageFiles: matchingPackages,
        missingEvidence,
        prompt,
        estimateUsd,
      });
    }
  }

  const ledger = readLedger();
  const totalEstimate = plans.reduce((sum, p) => sum + p.estimateUsd, 0);
  const planned = {
    mode: args.dryRun ? "dry_run" : "live",
    model: args.model,
    packages: plans.map((p) => ({
      package_id: p.packageId,
      source_language: p.sourceLanguage,
      target_language: p.language,
      missing_evidence_count: p.missingEvidence.length,
      estimated_cost_usd: p.estimateUsd,
      view_files: p.viewFiles.map((vf) => path.relative(ROOT, vf.file)),
    })),
    request_count: plans.length,
    total_estimated_cost_usd: Math.round(totalEstimate * 1_000_000) / 1_000_000,
    cumulative_spend_usd: ledger.cumulative_spend_usd,
    authorized_ceiling_usd: args.authorizeSpendUsd,
    max_requests: args.maxRequests,
    credential_gemini_available: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };
  console.log(JSON.stringify(planned, null, 2));
  if (args.dryRun) return;

  if (!(args.authorizeSpendUsd > 0)) {
    throw new Error("Paid inference is fail-closed: require --authorize-spend-usd > 0.");
  }
  if (!(args.maxRequests > 0)) {
    throw new Error("Paid inference is fail-closed: require --max-requests > 0.");
  }
  if (plans.length > args.maxRequests) {
    throw new Error(`Request count ${plans.length} exceeds --max-requests ${args.maxRequests}.`);
  }
  if (ledger.cumulative_spend_usd + totalEstimate > args.authorizeSpendUsd) {
    throw new Error(
      `Projected spend $${(ledger.cumulative_spend_usd + totalEstimate).toFixed(6)} exceeds authorized ceiling $${args.authorizeSpendUsd.toFixed(6)}.`,
    );
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("BLOCKED: GEMINI_API_KEY unavailable.");

  for (const plan of plans) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    let res: Response;
    try {
      res = await fetch(`${GEMINI_API_BASE}/models/${encodeURIComponent(args.model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: plan.prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                items: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      id: { type: "STRING" },
                      literal_translation: { type: "STRING" },
                      visual_observation: { type: "STRING" },
                      why_video_matters: { type: "STRING" },
                      ambiguities: { type: "ARRAY", items: { type: "STRING" } },
                    },
                    required: [
                      "id",
                      "literal_translation",
                      "visual_observation",
                      "why_video_matters",
                    ],
                  },
                },
              },
              required: ["items"],
            },
            maxOutputTokens: 16384,
          },
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new Error(`Gemini translation failed HTTP ${res.status} for ${plan.packageId}/${plan.language}`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const candidates = (data.candidates || []) as Array<{
      content?: { parts?: Array<{ text?: string }> };
      finishReason?: string;
    }>;
    const text = (candidates[0]?.content?.parts || [])
      .map((p) => (typeof p.text === "string" ? p.text : ""))
      .join("")
      .trim();
    if (!text) throw new Error(`Empty translation output for ${plan.packageId}/${plan.language}`);
    const parsed = JSON.parse(text) as { items?: Array<Record<string, unknown>> };
    const nowIso = new Date().toISOString();
    const entries = parseEvidenceTranslationPayload(parsed, plan.language, args.model, nowIso);
    if (Object.keys(entries).length === 0) {
      throw new Error(`No translation entries returned for ${plan.packageId}/${plan.language}`);
    }
    for (const vf of plan.viewFiles) {
      mergeEvidenceTranslationsIntoView(vf.data, entries, plan.language);
      writeJson(vf.file, vf.data);
    }
    for (const pf of plan.packageFiles) {
      mergeEvidenceTranslationsIntoPackage(pf.data, entries, plan.language);
      writeJson(pf.file, pf.data);
    }
    const usageRaw = (data.usageMetadata || {}) as Record<string, unknown>;
    const inputTokens = Number(usageRaw.promptTokenCount || 0) || 0;
    const outputTokens = Number(usageRaw.candidatesTokenCount || 0) || 0;
    const thinkingTokens = Number(usageRaw.thoughtsTokenCount || 0) || 0;
    const rates = rateFor(args.model);
    const costUsd =
      Math.round(
        ((inputTokens / 1_000_000) * rates.input +
          ((outputTokens + thinkingTokens) / 1_000_000) * rates.output) *
          1_000_000,
      ) / 1_000_000;
    ledger.entries.push({
      timestamp_utc: nowIso,
      package_id: plan.packageId,
      target_language: plan.language,
      model_id: args.model,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      thinking_tokens: thinkingTokens,
      cost_usd: costUsd,
      estimated_cost_usd: plan.estimateUsd,
      missing_evidence_count: plan.missingEvidence.length,
    });
    ledger.request_count += 1;
    ledger.cumulative_spend_usd =
      Math.round((ledger.cumulative_spend_usd + costUsd) * 1_000_000) / 1_000_000;
    writeLedger(ledger);
    console.log(
      JSON.stringify({
        translated: `${plan.packageId}/${plan.language}`,
        entries: Object.keys(entries).length,
        cost_usd: costUsd,
        cumulative_spend_usd: ledger.cumulative_spend_usd,
      }),
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
