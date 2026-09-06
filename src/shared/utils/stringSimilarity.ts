export function normalizeForSimilarity(input: string): string {
  return input
    .normalize('NFKC')
    .toLocaleLowerCase('de-DE')
    .replace(/[|]/g, 'l')
    .replace(/\bhalio\b/gu, 'hallo')
    .replace(/\bhailo\b/gu, 'hallo')
    .replace(/[’‘´`]/g, "'")
    .replace(/\s+([!?.,:;])/g, '$1')
    .replace(/[^\p{Letter}\p{Number}!?.,:;'\s-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  const aChars = Array.from(a);
  const bChars = Array.from(b);

  if (aChars.length === 0) {
    return bChars.length;
  }

  if (bChars.length === 0) {
    return aChars.length;
  }

  let previous = Array.from({ length: bChars.length + 1 }, (_unused, index) => index);
  let current = new Array<number>(bChars.length + 1).fill(0);

  for (let i = 0; i < aChars.length; i += 1) {
    current[0] = i + 1;
    for (let j = 0; j < bChars.length; j += 1) {
      const substitution = (previous[j] ?? Number.POSITIVE_INFINITY) + (aChars[i] === bChars[j] ? 0 : 1);
      const insertion = (current[j] ?? Number.POSITIVE_INFINITY) + 1;
      const deletion = (previous[j + 1] ?? Number.POSITIVE_INFINITY) + 1;
      current[j + 1] = Math.min(substitution, insertion, deletion);
    }
    const tmp = previous;
    previous = current;
    current = tmp;
  }

  return previous[bChars.length] ?? 0;
}

export function stringSimilarity(left: string, right: string): number {
  const a = normalizeForSimilarity(left);
  const b = normalizeForSimilarity(right);

  if (a.length === 0 && b.length === 0) {
    return 1;
  }

  if (a.length === 0 || b.length === 0) {
    return 0;
  }

  const distance = levenshteinDistance(a, b);
  return Math.max(0, 1 - distance / Math.max(Array.from(a).length, Array.from(b).length));
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) {
    return 0;
  }

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;

  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }

  if (leftNorm <= 0 || rightNorm <= 0) {
    return 0;
  }

  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}
