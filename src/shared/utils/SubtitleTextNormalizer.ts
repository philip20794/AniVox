export interface TextCorrector {
  correct(text: string): Promise<string>;
}

export class RuleBasedTextCorrector implements TextCorrector {
  async correct(text: string): Promise<string> {
    return text
      .replace(/\blch\b/g, 'Ich')
      .replace(/\bLch\b/g, 'Ich')
      .replace(/\bcl1\b/gi, 'd')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

const germanLetter = 'A-Za-zÄÖÜäöüß';

function preserveCapitalization(sourcePrefix: string, word: string): string {
  if (sourcePrefix[0] === sourcePrefix[0]?.toLocaleUpperCase('de-DE')) {
    return word.charAt(0).toLocaleUpperCase('de-DE') + word.slice(1);
  }

  return word;
}

export class SubtitleTextNormalizer {
  constructor(private readonly corrector: TextCorrector = new RuleBasedTextCorrector()) {}

  async normalize(rawText: string): Promise<string> {
    const cleaned = this.normalizeSync(rawText);
    return this.corrector.correct(cleaned);
  }

  normalizeSync(rawText: string): string {
    let text = rawText.normalize('NFKC');

    text = text
      .replace(/\r/g, '\n')
      .replace(/[“”„]/g, '"')
      .replace(/[’‘´`]/g, "'")
      .replace(/[—–]/g, '-')
      .replace(/[|]/g, 'l')
      .replace(/[·•]/g, '.')
      .replace(/\u00a0/g, ' ')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    text = this.removeSubtitleNoise(text);
    text = this.fixStuttering(text);
    text = this.reduceLongLetterRuns(text);
    text = this.normalizePunctuation(text);
    text = this.normalizeSpacing(text);
    text = this.fixCommonOcrWords(text);

    return text.trim();
  }

  private removeSubtitleNoise(text: string): string {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter((line) => !/^\[[^\]]{1,40}\]$/.test(line))
      .filter((line) => !/^\([^)]{1,40}\)$/.test(line))
      .join('\n');
  }

  private fixStuttering(text: string): string {
    const singleLetterStutter = new RegExp(
      `\\b((?:[${germanLetter}]-){1,})([${germanLetter}]{2,})\\b`,
      'giu'
    );

    return text.replace(singleLetterStutter, (match: string, prefixes: string, word: string) => {
      const prefixLetters = prefixes
        .split('-')
        .filter(Boolean)
        .map((prefix) => prefix.toLocaleLowerCase('de-DE'));
      const wordInitial = word.charAt(0).toLocaleLowerCase('de-DE');

      if (prefixLetters.length === 0 || prefixLetters.some((prefix) => prefix !== wordInitial)) {
        return match;
      }

      return preserveCapitalization(prefixes, word);
    });
  }

  private reduceLongLetterRuns(text: string): string {
    return text.replace(/([A-Za-zÄÖÜäöüß])\1{2,}/giu, '$1');
  }

  private normalizePunctuation(text: string): string {
    const ellipsisToken = '__ANIVOX_ELLIPSIS__';
    return text
      .replace(/\.{3,}/g, ellipsisToken)
      .replace(/[!?]{2,}/g, (match) => (match.includes('!') ? '!' : '?'))
      .replace(/,{2,}/g, ',')
      .replace(/\.{2,}/g, '.')
      .replace(new RegExp(ellipsisToken, 'g'), '...')
      .replace(/\s+\.\.\./g, '...')
      .replace(/([!?.,:;])([^\s!?.,:;])/g, '$1 $2');
  }

  private normalizeSpacing(text: string): string {
    return text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([!?.,:;])/g, '$1')
      .replace(/([([])\s+/g, '$1')
      .replace(/\s+([)\]])/g, '$1');
  }

  private fixCommonOcrWords(text: string): string {
    return text
      .replace(/\blch\b/g, 'Ich')
      .replace(/\bLch\b/g, 'Ich')
      .replace(/\bHaIlo\b/g, 'Hallo')
      .replace(/\bHalIo\b/g, 'Hallo')
      .replace(/\bnein\b/giu, (match) => (match[0] === 'n' ? 'nein' : 'Nein'));
  }
}
