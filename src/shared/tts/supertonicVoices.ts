import type { ApparentAge, CharacterAnalysis, CharacterGender, VoicePitch } from '../models/episodePreparation';
import type { VoiceClass } from '../models/voice';

export const SUPERTONIC_VOICE_IDS = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const;
export type SupertonicVoiceId = typeof SUPERTONIC_VOICE_IDS[number];

interface VoiceTraits {
  id: SupertonicVoiceId;
  gender: Exclude<CharacterGender, 'androgynous' | 'unknown'>;
  age: Exclude<ApparentAge, 'unknown'>;
  pitch: Exclude<VoicePitch, 'unknown'>;
  weight: 'light' | 'medium' | 'heavy';
  energy: 'low' | 'medium' | 'high';
}

// Supertonic exposes fixed style vectors rather than semantic character voices.
// These local traits make selection repeatable while allowing the complete
// character profile to influence the closest preset.
const VOICE_TRAITS: readonly VoiceTraits[] = [
  { id: 'F1', gender: 'female', age: 'young_adult', pitch: 'high', weight: 'light', energy: 'high' },
  { id: 'F2', gender: 'female', age: 'adult', pitch: 'medium', weight: 'medium', energy: 'medium' },
  { id: 'F3', gender: 'female', age: 'teen', pitch: 'high', weight: 'light', energy: 'medium' },
  { id: 'F4', gender: 'female', age: 'older', pitch: 'low', weight: 'heavy', energy: 'low' },
  { id: 'F5', gender: 'female', age: 'child', pitch: 'very_high', weight: 'light', energy: 'high' },
  { id: 'M1', gender: 'male', age: 'young_adult', pitch: 'medium', weight: 'light', energy: 'high' },
  { id: 'M2', gender: 'male', age: 'adult', pitch: 'low', weight: 'medium', energy: 'medium' },
  { id: 'M3', gender: 'male', age: 'teen', pitch: 'high', weight: 'light', energy: 'high' },
  { id: 'M4', gender: 'male', age: 'older', pitch: 'very_low', weight: 'heavy', energy: 'low' },
  { id: 'M5', gender: 'male', age: 'child', pitch: 'very_high', weight: 'light', energy: 'medium' }
];

const AGE_ORDER: readonly ApparentAge[] = ['child', 'teen', 'young_adult', 'adult', 'older'];
const PITCH_ORDER: readonly VoicePitch[] = ['very_low', 'low', 'medium', 'high', 'very_high'];

export function selectSupertonicVoice(
  character: CharacterAnalysis | undefined,
  stableSpeakerId?: string,
  acousticVoiceClass: VoiceClass = 'unknown'
): SupertonicVoiceId {
  const profile = character?.voiceProfile;
  const stableKey = character?.characterId ?? stableSpeakerId ?? 'unknown';
  const preferredGender = profile?.gender === 'male' || profile?.gender === 'female'
    ? profile.gender
    : acousticVoiceClass === 'male' || acousticVoiceClass === 'female'
      ? acousticVoiceClass
      : undefined;
  const candidates = preferredGender ? VOICE_TRAITS.filter((voice) => voice.gender === preferredGender) : VOICE_TRAITS;
  let bestScore = Number.POSITIVE_INFINITY;
  let best: VoiceTraits[] = [];

  for (const voice of candidates) {
    let score = 0;
    if (profile) {
      score += ordinalDistance(profile.apparentAge, voice.age, AGE_ORDER) * 4;
      score += ordinalDistance(profile.pitch, voice.pitch, PITCH_ORDER) * 2;
      const description = profile.voiceDescription.toLowerCase();
      const weight = describedWeight(description);
      const energy = describedEnergy(description);
      if (weight && weight !== voice.weight) score += 1;
      if (energy && energy !== voice.energy) score += 1;
      if (/soft|sanft|ruhig|warm|breathy|hauch/.test(description) && voice.energy === 'high') score += 1;
      if (/rough|rau|dunkel|deep|tief|power|kräftig|resonan/.test(description) && voice.weight === 'light') score += 1;
    }
    if (score < bestScore) {
      bestScore = score;
      best = [voice];
    } else if (score === bestScore) {
      best.push(voice);
    }
  }

  const index = stableHash(stableKey) % Math.max(1, best.length);
  return best[index]?.id ?? 'M1';
}

function describedWeight(description: string): VoiceTraits['weight'] | undefined {
  if (/vocal weight:\s*heavy|\bheavy\b|\bschwer\b|voll(?:e|er)? stimm|kräftig|powerful/.test(description)) return 'heavy';
  if (/vocal weight:\s*light|\blight\b|\bleicht\b|zart|delicate|thin/.test(description)) return 'light';
  if (/vocal weight:\s*medium|\bmedium weight\b|mittlere(?:s|r)? gewicht/.test(description)) return 'medium';
  return undefined;
}

function describedEnergy(description: string): VoiceTraits['energy'] | undefined {
  if (/baseline energy:\s*high|\bhigh energy\b|energie(?:reich|geladen)|lebhaft|dynamic/.test(description)) return 'high';
  if (/baseline energy:\s*low|\blow energy\b|energiearm|zurückhaltend|subdued|calm/.test(description)) return 'low';
  if (/baseline energy:\s*medium|\bmedium energy\b|mittlere energie/.test(description)) return 'medium';
  return undefined;
}

function ordinalDistance<T extends string>(value: T, target: T, order: readonly T[]): number {
  const left = order.indexOf(value);
  const right = order.indexOf(target);
  return left < 0 || right < 0 ? 0 : Math.abs(left - right);
}

function stableHash(value: string): number {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
