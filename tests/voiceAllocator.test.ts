import { describe, expect, it } from 'vitest';
import type { SpeakerCluster } from '../src/shared/models/profile';
import type { TtsVoice } from '../src/shared/models/voice';
import { VoiceAllocator } from '../src/shared/utils/VoiceAllocator';

const voices: TtsVoice[] = [
  { id: 'thorsten', name: 'Thorsten', locale: 'de-DE', quality: 'medium', installed: true, voiceClass: 'male' },
  { id: 'karlsson', name: 'Karlsson', locale: 'de-DE', quality: 'low', installed: true, voiceClass: 'male' },
  { id: 'ramona', name: 'Ramona', locale: 'de-DE', quality: 'low', installed: true, voiceClass: 'female' }
];

function cluster(id: string, assignedTtsVoiceId: string, voiceClass: SpeakerCluster['voiceClass']): SpeakerCluster {
  return {
    id,
    centroid: [1, 0],
    sampleCount: 1,
    voiceClass,
    voiceClassConfidence: 0.9,
    assignedTtsVoiceId,
    manuallyLockedVoiceClass: false,
    manuallyLockedTtsVoice: false
  };
}

describe('VoiceAllocator', () => {
  it('spreads speakers across a matching voice pool', () => {
    const allocator = new VoiceAllocator({
      defaultVoiceId: 'thorsten',
      maleVoicePool: ['thorsten', 'karlsson'],
      femaleVoicePool: ['ramona']
    });

    const next = allocator.assign(cluster('speaker-2', 'thorsten', 'male'), [cluster('speaker-1', 'thorsten', 'male')], voices);
    expect(next.assignedTtsVoiceId).toBe('karlsson');
  });

  it('uses the default voice for unknown clusters', () => {
    const allocator = new VoiceAllocator({
      defaultVoiceId: 'thorsten',
      maleVoicePool: ['thorsten', 'karlsson'],
      femaleVoicePool: ['ramona']
    });

    const next = allocator.assign(cluster('speaker-3', 'thorsten', 'unknown'), [], voices);
    expect(next.assignedTtsVoiceId).toBe('thorsten');
  });
});

