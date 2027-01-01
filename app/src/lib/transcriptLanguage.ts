import type { AppPackageView, EvidenceTranslationEntry } from "../types/contract";
import type { TacitMoment } from "./tacit";

export const LANGUAGE_NAME_FALLBACKS: Record<string, string> = {
  en: "English",
  "pt-BR": "Português (Brasil)",
  pt: "Português",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  ja: "日本語",
  it: "Italiano",
  und: "Undetermined / Non-verbal",
};

const NO_SPEECH_PLACEHOLDERS: Record<string, string> = {
  en: "(No spoken instruction in this interval)",
  "pt-BR": "(Nenhuma instrução falada neste intervalo)",
  pt: "(Nenhuma instrução falada neste intervalo)",
  es: "(Sin instrucción hablada en este intervalo)",
  fr: "(Aucune instruction parlée dans cet intervalle)",
  de: "(In diesem Abschnitt keine gesprochene Anweisung)",
  ja: "(この区間に話し言葉の指示はありません)",
  it: "(Nessuna istruzione parlata in questo intervallo)",
};

const TRANSLATION_UNAVAILABLE_PLACEHOLDERS: Record<string, string> = {
  en: "Translation unavailable for this interval.",
  "pt-BR": "Tradução indisponível para este intervalo.",
  pt: "Tradução indisponível para este intervalo.",
  es: "Traducción no disponible para este intervalo.",
  fr: "Traduction indisponible pour cet intervalle.",
  de: "Übersetzung für diesen Abschnitt nicht verfügbar.",
  ja: "この区間の翻訳は利用できません。",
  it: "Traduzione non disponibile per questo intervallo.",
};

export function languageDisplayName(code: string, view?: AppPackageView): string {
  const fromView = view?.languages.find(
    (l) => l.code.toLowerCase() === code.toLowerCase(),
  )?.display_label;
  if (fromView && fromView.trim()) return fromView;
  if (LANGUAGE_NAME_FALLBACKS[code]) return LANGUAGE_NAME_FALLBACKS[code];
  const base = code.split("-")[0];
  if (LANGUAGE_NAME_FALLBACKS[base]) return LANGUAGE_NAME_FALLBACKS[base];
  try {
    const names = new Intl.DisplayNames([code, "en"], { type: "language" });
    const label = names.of(code);
    if (label && label !== code) return label;
  } catch {
    // Fall through to raw code for engines without Intl.DisplayNames.
  }
  return code;
}

export function resolveSourceLanguage(view: AppPackageView): string {
  const sourceFromLang = view.languages.find((l) => l.is_source)?.code;
  return sourceFromLang || view.title?.source_language || "und";
}

/**
 * Resolve the currently selected target language for the package given the
 * studio language view. "side-by-side" (or selecting the source language) uses
 * the package's primary target language.
 */
export function resolveTargetLanguage(view: AppPackageView, activeLang: string): string {
  const sourceLang = resolveSourceLanguage(view);
  const targetLangs = view.languages
    .filter((l) => !l.is_source && l.code.toLowerCase() !== sourceLang.toLowerCase())
    .map((l) => l.code);
  if (
    activeLang &&
    activeLang !== "side-by-side" &&
    activeLang.toLowerCase() !== sourceLang.toLowerCase() &&
    view.languages.some((l) => l.code === activeLang)
  ) {
    return activeLang;
  }
  if (targetLangs.length > 0) return targetLangs[0];
  const anyNonSource = view.languages.find(
    (l) => l.code.toLowerCase() !== sourceLang.toLowerCase(),
  );
  return anyNonSource?.code || sourceLang;
}

export function hasSpokenTranscript(moments: TacitMoment[]): boolean {
  return moments.some(
    (m) => Boolean((m.source_excerpt || "").trim()) && m.has_spoken_transcript,
  );
}

export function isSameLanguage(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function shouldShowTranscriptToggle(
  moments: TacitMoment[],
  sourceLang: string,
  targetLang: string,
): boolean {
  if (!sourceLang || !targetLang || sourceLang.toLowerCase() === "und") return false;
  if (isSameLanguage(sourceLang, targetLang)) return false;
  return hasSpokenTranscript(moments);
}

export function noSpeechPlaceholder(lang: string): string {
  return NO_SPEECH_PLACEHOLDERS[lang] || NO_SPEECH_PLACEHOLDERS.en;
}

export function translationUnavailablePlaceholder(lang: string): string {
  return (
    TRANSLATION_UNAVAILABLE_PLACEHOLDERS[lang] ||
    TRANSLATION_UNAVAILABLE_PLACEHOLDERS[lang.split("-")[0]] ||
    TRANSLATION_UNAVAILABLE_PLACEHOLDERS.en
  );
}

export function getEvidenceTranslation(
  moment: TacitMoment,
  lang: string,
): EvidenceTranslationEntry | null {
  const direct = moment.translations?.[lang];
  if (direct) return direct;
  const key = Object.keys(moment.translations || {}).find(
    (code) => code.toLowerCase() === lang.toLowerCase(),
  );
  return key ? moment.translations[key] : null;
}

/**
 * Resolve transcript text for one card in the selected transcript language.
 * Source mode returns `source_excerpt` verbatim; target mode uses the dedicated
 * faithful literal translation (never a technical/domain interpretation).
 */
export function resolveTranscriptText(
  moment: TacitMoment,
  transcriptLang: string,
  sourceLang: string,
): string {
  if (isSameLanguage(transcriptLang, sourceLang)) {
    const source = moment.source_excerpt;
    if (source && source.trim()) return source;
    return noSpeechPlaceholder(transcriptLang);
  }
  const translation = getEvidenceTranslation(moment, transcriptLang);
  if (moment.has_spoken_transcript) {
    const literal = translation?.literal_translation?.trim();
    if (literal) return literal;
    // Never silently substitute english_gloss/technical interpretation for the
    // faithful literal translation when it is genuinely missing. Public GET is
    // read-only, so show an honest unavailable state rather than inferring.
    if (!moment.source_excerpt) return noSpeechPlaceholder(transcriptLang);
    return translationUnavailablePlaceholder(transcriptLang);
  }
  return noSpeechPlaceholder(transcriptLang);
}

/** Observed in Video stays in the selected target language regardless of transcript toggle. */
export function resolveTargetObservedText(moment: TacitMoment, targetLang: string): string {
  const entry = getEvidenceTranslation(moment, targetLang);
  const translated = entry?.visual_observation?.trim();
  return translated || moment.visual_observation;
}

/** Why Video Matters stays in the selected target language regardless of transcript toggle. */
export function resolveTargetWhyVideoMatters(moment: TacitMoment, targetLang: string): string {
  const entry = getEvidenceTranslation(moment, targetLang);
  const translated = entry?.why_video_matters?.trim();
  return translated || moment.why_beyond_transcript;
}

export function momentNeedsTargetTranslation(moment: TacitMoment, targetLang: string): boolean {
  const entry = getEvidenceTranslation(moment, targetLang);
  if (!entry) return true;
  if (moment.has_spoken_transcript && !entry.literal_translation?.trim()) return true;
  if (!entry.visual_observation?.trim()) return true;
  if (moment.why_beyond_transcript && !entry.why_video_matters?.trim()) return true;
  return false;
}

export function momentsMissingTargetTranslation(
  moments: TacitMoment[],
  targetLang: string,
): TacitMoment[] {
  return moments.filter((m) => momentNeedsTargetTranslation(m, targetLang));
}
