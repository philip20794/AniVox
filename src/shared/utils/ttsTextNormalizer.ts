const SMALL_NUMBERS = [
  'null', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun',
  'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn',
  'achtzehn', 'neunzehn'
] as const;

const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'] as const;

function cardinalUnderThousand(value: number): string {
  if (value < 20) return SMALL_NUMBERS[value] ?? String(value);
  if (value < 100) {
    const ones = value % 10;
    return ones === 0 ? TENS[Math.floor(value / 10)]! : `${ones === 1 ? 'ein' : SMALL_NUMBERS[ones]}und${TENS[Math.floor(value / 10)]}`;
  }
  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  const prefix = hundreds === 1 ? 'einhundert' : `${SMALL_NUMBERS[hundreds]}hundert`;
  return remainder === 0 ? prefix : prefix + cardinalUnderThousand(remainder);
}

function cardinal(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) return String(value);
  if (value < 1000) return cardinalUnderThousand(value);
  const thousands = Math.floor(value / 1000);
  const remainder = value % 1000;
  const prefix = thousands === 1 ? 'eintausend' : `${cardinalUnderThousand(thousands)}tausend`;
  return remainder === 0 ? prefix : prefix + cardinalUnderThousand(remainder);
}

function ordinal(value: number): string {
  const irregular: Record<number, string> = {
    1: 'erster', 3: 'dritter', 7: 'siebter', 8: 'achter', 11: 'elfter', 12: 'zwölfter'
  };
  if (irregular[value]) return irregular[value];
  const base = cardinal(value);
  return value < 20 || value % 10 === 0 ? `${base}ter` : `${base}ster`;
}

function decimal(value: string): string {
  const [whole, fraction] = value.split(',');
  return `${cardinal(Number(whole))} Komma ${[...fraction!].map((digit) => SMALL_NUMBERS[Number(digit)] ?? digit).join(' ')}`;
}

/** Converts common written numeric forms for speech without changing subtitle data. */
export function normalizeTtsText(text: string): string {
  let normalized = text;
  normalized = normalized.replace(/\b(\d+,\d+)\b/g, (_match, value: string) => decimal(value));
  normalized = normalized.replace(/\b(\d+)\.\s*(?=[A-Za-zÄÖÜäöüß])/g, (_match, value: string) => `${ordinal(Number(value))} `);
  normalized = normalized.replace(/\b(\d+(?:,\d+)?)\s*%/g, (_match, value: string) => `${value.includes(',') ? decimal(value) : cardinal(Number(value))} Prozent`);
  normalized = normalized.replace(/\b(\d+(?:,\d+)?)\s*€/g, (_match, value: string) => `${value.includes(',') ? decimal(value) : cardinal(Number(value))} Euro`);
  normalized = normalized.replace(/\b(\d+)\b/g, (_match, value: string) => cardinal(Number(value)));
  // German uses the inflected article before a noun, while decimal speech
  // and standalone counting retain “eins”.
  normalized = normalized.replace(/\beins(?=\s+(?!Komma\b)[A-Za-zÄÖÜäöüß])/g, 'ein');
  return normalized.replace(/\s+/g, ' ').trim();
}
