import type { TranscriptSegment, TranscriptTranslationEntry } from "../types/contract";

function isSameLanguage(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const UNINTELLIGIBLE_PLACEHOLDERS: Record<string, string> = {
  en: "[Unintelligible speech — no words were inferred]",
  "pt-BR": "[Fala ininteligível — nenhuma palavra foi inferida]",
  pt: "[Fala ininteligível — nenhuma palavra foi inferida]",
  es: "[Habla ininteligible — no se inferieron palabras]",
  fr: "[Parole inintelligible — aucun mot n'a été supposé]",
  de: "[Unverständliche Sprache — keine Wörter wurden erfunden]",
  ja: "[聞き取れない発話 — 言葉は推測していません]",
  it: "[Parlato inintelligibile — nessuna parola è stata dedotta]",
};

const TRANSCRIPT_UNAVAILABLE_PLACEHOLDERS: Record<string, string> = {
  en: "Translation unavailable for this transcript segment.",
  "pt-BR": "Tradução indisponível para este segmento da transcrição.",
  pt: "Tradução indisponível para este segmento da transcrição.",
  es: "Traducción no disponible para este segmento de la transcripción.",
  fr: "Traduction indisponible pour ce segment de transcription.",
  de: "Übersetzung für dieses Transkriptsegment nicht verfügbar.",
  ja: "この文字起こし区間の翻訳は利用できません。",
  it: "Traduzione non disponibile per questo segmento della trascrizione.",
};

function localizedPlaceholder(map: Record<string, string>, lang: string): string {
  return map[lang] || map[lang.split("-")[0]] || map.en;
}

export function unintelligiblePlaceholder(lang: string): string {
  return localizedPlaceholder(UNINTELLIGIBLE_PLACEHOLDERS, lang);
}

export function transcriptTranslationUnavailablePlaceholder(lang: string): string {
  return localizedPlaceholder(TRANSCRIPT_UNAVAILABLE_PLACEHOLDERS, lang);
}

export function isUnintelligibleSegment(segment: TranscriptSegment): boolean {
  return segment.intelligibility === "unintelligible" || !(segment.source_text || "").trim();
}

export function getTranscriptTranslation(
  segment: TranscriptSegment,
  lang: string,
): TranscriptTranslationEntry | null {
  const direct = segment.translations?.[lang];
  if (direct) return direct;
  const key = Object.keys(segment.translations || {}).find((code) =>
    isSameLanguage(code, lang),
  );
  return key ? segment.translations[key] : null;
}

export function resolveFullTranscriptText(
  segment: TranscriptSegment,
  transcriptLang: string,
  sourceLang: string,
): string {
  if (isUnintelligibleSegment(segment)) {
    return unintelligiblePlaceholder(transcriptLang);
  }
  if (isSameLanguage(transcriptLang, sourceLang)) {
    return (segment.source_text || "").trim();
  }
  const translated = getTranscriptTranslation(segment, transcriptLang)?.text?.trim();
  if (translated) return translated;
  return transcriptTranslationUnavailablePlaceholder(transcriptLang);
}

export function transcriptLanguageOptions(
  sourceLang: string,
  availableLanguages: string[],
): Array<{ code: string; isSource: boolean }> {
  const unique: string[] = [];
  for (const code of availableLanguages) {
    if (!code || unique.some((existing) => isSameLanguage(existing, code))) continue;
    unique.push(code);
  }
  if (!unique.some((code) => isSameLanguage(code, sourceLang))) unique.unshift(sourceLang);
  return unique.map((code) => ({ code, isSource: isSameLanguage(code, sourceLang) }));
}
