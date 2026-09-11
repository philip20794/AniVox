import { describe, expect, it } from 'vitest';
import type { CharacterAnalysis } from '../src/shared/models/episodePreparation';
import {
  QWEN_UNKNOWN_SPEAKER_VOICE_ID,
  qwenTargetLineCount,
  selectQwenVoice
} from '../src/shared/tts/qwenVoices';

const knownCharacter: CharacterAnalysis = {
  characterId: 'char_oden',
  canonicalName: 'Oden',
  aliases: [],
  voiceProfile: {
    gender: 'male',
    apparentAge: 'adult',
    pitch: 'low',
    voiceDescription: 'Deep adult male voice.'
  }
};

describe('Qwen voice selection', () => {
  it('keeps an analysed speaker on the matching character voice', () => {
    const selected = selectQwenVoice('char_oden', new Map([[knownCharacter.characterId, knownCharacter]]));

    expect(selected).toEqual({
      voiceId: 'char_oden',
      character: knownCharacter,
      usesDefaultVoice: false
    });
  });

  it('uses a stable neutral Qwen voice without inventing a speaker id', () => {
    const selected = selectQwenVoice(null, new Map());

    expect(selected.voiceId).toBe(QWEN_UNKNOWN_SPEAKER_VOICE_ID);
    expect(selected.character.characterId).toBe(QWEN_UNKNOWN_SPEAKER_VOICE_ID);
    expect(selected.usesDefaultVoice).toBe(true);
  });

  it('counts speakerless lines as Qwen preload targets', () => {
    expect(qwenTargetLineCount([
      { lines: [{}, {}] },
      { lines: [{}] }
    ])).toBe(3);
  });
});
