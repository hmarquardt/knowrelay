import type { LocalizedText } from "../types/contract";

export function isUndPlaceholder(lang: string, text: string | null | undefined): boolean {
  if (!text) return true;
  const trimmed = text.trim().toLowerCase();
  if (!trimmed) return true;
  return lang === "und" && (trimmed === "und" || trimmed === "unknown" || trimmed === "none");
}

export function getSourceDisplay(loc: LocalizedText, fallback = "No spoken source text recorded."): {
  text: string;
  isPlaceholder: boolean;
} {
  if (isUndPlaceholder(loc.source_language, loc.source_text)) {
    return { text: fallback, isPlaceholder: true };
  }
  return { text: loc.source_text, isPlaceholder: false };
}

export function getTranslation(
  loc: LocalizedText,
  langCode: string,
): {
  language: string;
  literal: string;
  technical: string;
  visualNotes: string | null;
  ambiguities: string[];
  hasTranslation: boolean;
} {
  const tr = loc.translations?.[langCode];
  if (tr) {
    return {
      language: langCode,
      literal: tr.literal_translation || "",
      technical: tr.technical_meaning || tr.literal_translation || "",
      visualNotes: tr.visual_context_notes ?? null,
      ambiguities: Array.isArray(tr.ambiguities) ? tr.ambiguities : [],
      hasTranslation: true,
    };
  }
  if (loc.source_language.toLowerCase() === langCode.toLowerCase()) {
    return {
      language: langCode,
      literal: loc.source_text,
      technical: loc.source_text,
      visualNotes: null,
      ambiguities: [],
      hasTranslation: false,
    };
  }
  const en = loc.translations?.en;
  if (en) {
    return {
      language: "en",
      literal: en.literal_translation || "",
      technical: en.technical_meaning || en.literal_translation || "",
      visualNotes: en.visual_context_notes ?? null,
      ambiguities: Array.isArray(en.ambiguities) ? en.ambiguities : [],
      hasTranslation: true,
    };
  }
  return {
    language: langCode,
    literal: "",
    technical: isUndPlaceholder(loc.source_language, loc.source_text)
      ? "Visual observation only."
      : loc.source_text,
    visualNotes: null,
    ambiguities: [],
    hasTranslation: false,
  };
}

export function getEnglishTranslation(loc: LocalizedText): {
  literal: string;
  technical: string;
  visualNotes: string | null;
  ambiguities: string[];
  hasTranslation: boolean;
} {
  return getTranslation(loc, "en");
}

/** Pick concise primary display text for a given active language while preserving source fallback. */
export function resolveText(loc: LocalizedText, activeLang: string): string {
  if (activeLang === loc.source_language) {
    const src = getSourceDisplay(loc);
    if (!src.isPlaceholder) return src.text;
    const en = loc.translations?.en;
    return en?.technical_meaning || en?.literal_translation || src.text;
  }
  const tr = loc.translations?.[activeLang];
  if (tr) {
    return tr.technical_meaning || tr.literal_translation || loc.source_text;
  }
  const en = loc.translations?.en;
  if (en) {
    return en.technical_meaning || en.literal_translation || loc.source_text;
  }
  return getSourceDisplay(loc).text;
}

export function packageTitleText(loc: LocalizedText, activeLang = "en"): string {
  const resolved = resolveText(loc, activeLang);
  if (isUndPlaceholder(loc.source_language, resolved)) {
    return "Untitled Visual Demonstration";
  }
  return resolved;
}
