(() => {
  function isObject(value) {
    return typeof value === 'object' && value !== null;
  }

  function inferSubtitleFormat(url) {
    try {
      return new URL(url).pathname.toLowerCase().endsWith('.ass') ? 'ass' : '';
    } catch {
      return '';
    }
  }

  function normalizeSubtitleCandidate(languageKey, value) {
    if (!isObject(value) || typeof value.url !== 'string' || value.url.length === 0) {
      return undefined;
    }
    const format = typeof value.format === 'string' ? value.format.toLowerCase() : inferSubtitleFormat(value.url);
    const language = typeof value.language === 'string' && value.language ? value.language : languageKey;
    if (format !== 'ass') return undefined;
    return { language, format, url: value.url };
  }

  function isGerman(language) {
    const normalized = String(language).trim().toLowerCase().replace(/_/g, '-');
    return normalized === 'de' || normalized.startsWith('de-') || normalized === 'deu' || normalized === 'ger';
  }

  function selectAssSubtitles(subtitles) {
    if (!isObject(subtitles)) return { german: undefined, fallback: undefined, all: [] };
    const candidates = Object.entries(subtitles)
      .map(([languageKey, value]) => normalizeSubtitleCandidate(languageKey, value))
      .filter(Boolean);
    return {
      german: candidates.find((candidate) => candidate.language.toLowerCase() === 'de-de')
        || candidates.find((candidate) => isGerman(candidate.language)),
      fallback: candidates[0],
      all: candidates
    };
  }

  globalThis.__ANIVOX_SUBTITLE_SELECTION__ = Object.freeze({ selectAssSubtitles });
})();
