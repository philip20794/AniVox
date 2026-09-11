import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  isGermanSubtitleLanguage,
  isSupportedCrunchyrollSubtitleFormat,
  requiresGermanSubtitleTranslation
} from '../src/shared/subtitles/language';

interface SubtitleCandidate {
  language: string;
  format: string;
  url: string;
}

interface SubtitleSelectionApi {
  selectAssSubtitles(value: unknown): {
    german?: SubtitleCandidate | undefined;
    fallback?: SubtitleCandidate | undefined;
    all: SubtitleCandidate[];
  };
}

describe('subtitle language routing', () => {
  it('keeps German tracks on the existing path and accepts foreign ASS as a translation fallback', () => {
    expect(isGermanSubtitleLanguage('de-DE')).toBe(true);
    expect(requiresGermanSubtitleTranslation('de-DE')).toBe(false);
    expect(requiresGermanSubtitleTranslation(undefined)).toBe(false);
    expect(requiresGermanSubtitleTranslation('en-US')).toBe(true);
    expect(isSupportedCrunchyrollSubtitleFormat('ASS')).toBe(true);
    expect(isSupportedCrunchyrollSubtitleFormat('vtt')).toBe(false);
  });

  it('selects German ASS first and otherwise returns another available ASS track', async () => {
    const source = await readFile(path.join(process.cwd(), 'browser-extension', 'subtitle-selection.js'), 'utf8');
    const sandbox: Record<string, unknown> = { URL };
    vm.runInNewContext(source, sandbox);
    const selection = sandbox.__ANIVOX_SUBTITLE_SELECTION__ as SubtitleSelectionApi;

    const withGerman = selection.selectAssSubtitles({
      'en-US': { format: 'ass', url: 'https://cdn.example/en.ass' },
      'de-DE': { format: 'ass', url: 'https://cdn.example/de.ass' }
    });
    expect(withGerman.german?.language).toBe('de-DE');
    expect(withGerman.all.map((track) => track.language)).toEqual(['en-US', 'de-DE']);

    const withoutGerman = selection.selectAssSubtitles({
      'fr-FR': { format: 'vtt', url: 'https://cdn.example/fr.vtt' },
      'es-ES': { format: 'ass', url: 'https://cdn.example/es.ass' }
    });
    expect(withoutGerman.german).toBeUndefined();
    expect(withoutGerman.fallback).toMatchObject({ language: 'es-ES', format: 'ass' });
  });
});
