import { describe, expect, it } from 'vitest';
import type { CharacterAnalysis } from '../src/shared/models/episodePreparation';
import { selectSupertonicVoice } from '../src/shared/tts/supertonicVoices';

function character(
  characterId: string,
  gender: CharacterAnalysis['voiceProfile']['gender'],
  apparentAge: CharacterAnalysis['voiceProfile']['apparentAge'],
  pitch: CharacterAnalysis['voiceProfile']['pitch']
): CharacterAnalysis {
  return {
    characterId,
    canonicalName: characterId,
    aliases: [],
    voiceProfile: {
      gender,
      apparentAge,
      pitch,
      voiceDescription: 'Medium vocal weight and medium baseline energy.'
    }
  };
}

describe('Supertonic character voice selection', () => {
  it('is stable for the same character', () => {
    const value = character('frieren', 'female', 'young_adult', 'high');
    expect(selectSupertonicVoice(value)).toBe(selectSupertonicVoice(value));
  });

  it('uses gender and age traits for the fixed voice pool', () => {
    expect(selectSupertonicVoice(character('girl', 'female', 'child', 'very_high'))).toBe('F5');
    expect(selectSupertonicVoice(character('elder', 'male', 'older', 'very_low'))).toBe('M4');
  });

  it('stays deterministic for an unknown analyzed speaker', () => {
    expect(selectSupertonicVoice(undefined, 'speaker_12')).toBe(selectSupertonicVoice(undefined, 'speaker_12'));
  });

  it('uses the acoustic class in OCR mode without a character profile', () => {
    expect(selectSupertonicVoice(undefined, 'speaker_12', 'female')).toMatch(/^F/);
    expect(selectSupertonicVoice(undefined, 'speaker_12', 'male')).toMatch(/^M/);
  });
});
