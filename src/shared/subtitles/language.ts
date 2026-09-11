export function normalizeSubtitleLanguage(value: string | null | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase().replace(/_/g, '-');
  return normalized || undefined;
}

export function isGermanSubtitleLanguage(value: string | null | undefined): boolean {
  const normalized = normalizeSubtitleLanguage(value);
  if (!normalized) return false;
  return normalized === 'de'
    || normalized.startsWith('de-')
    || normalized === 'deu'
    || normalized === 'ger'
    || normalized === 'deutsch'
    || normalized === 'german';
}

export function requiresGermanSubtitleTranslation(value: string | null | undefined): boolean {
  // Older persisted requests did not carry a language and were German-only.
  return value !== undefined && !isGermanSubtitleLanguage(value);
}

export function isSupportedCrunchyrollSubtitleFormat(value: string | null | undefined): boolean {
  return value?.trim().toLowerCase() === 'ass';
}
