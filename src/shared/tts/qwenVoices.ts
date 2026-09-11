import type { CharacterAnalysis } from '../models/episodePreparation';

export const QWEN_UNKNOWN_SPEAKER_VOICE_ID = 'qwen-neutral-unknown-speaker';

export interface QwenVoiceSelection {
  voiceId: string;
  character: CharacterAnalysis;
  usesDefaultVoice: boolean;
}

function createUnknownSpeakerVoice(): CharacterAnalysis {
  return {
    characterId: QWEN_UNKNOWN_SPEAKER_VOICE_ID,
    canonicalName: 'Neutrale Standardstimme',
    aliases: [],
    voiceProfile: {
      gender: 'androgynous',
      apparentAge: 'adult',
      pitch: 'medium',
      voiceDescription: 'Clear, neutral adult voice with a balanced medium pitch, natural resonance, calm energy, minimal breathiness, and precise German articulation.'
    }
  };
}

/** Selects a real analysed character voice or a dedicated non-speaker Qwen voice. */
export function selectQwenVoice(
  speakerId: string | null,
  characters: ReadonlyMap<string, CharacterAnalysis>
): QwenVoiceSelection {
  const character = speakerId ? characters.get(speakerId) : undefined;
  if (character) {
    return { voiceId: character.characterId, character, usesDefaultVoice: false };
  }
  return {
    voiceId: QWEN_UNKNOWN_SPEAKER_VOICE_ID,
    character: createUnknownSpeakerVoice(),
    usesDefaultVoice: true
  };
}

export function qwenTargetLineCount(units: readonly { lines: readonly unknown[] }[]): number {
  return units.reduce((total, unit) => total + unit.lines.length, 0);
}
