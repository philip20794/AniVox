import { describe, expect, it } from 'vitest';
import { SpeakerClusterUpdater } from '../src/shared/utils/SpeakerClusterUpdater';

describe('SpeakerClusterUpdater', () => {
  it('creates a first cluster and updates similar embeddings', () => {
    const updater = new SpeakerClusterUpdater({
      threshold: 0.7,
      defaultVoiceId: 'default'
    });

    const first = updater.updateOrCreate([], [1, 0, 0], undefined, 1000);
    expect(first.isNew).toBe(true);
    expect(first.cluster.id).toBe('speaker-1');

    const second = updater.updateOrCreate(first.clusters, [0.95, 0.05, 0], undefined, 1200);
    expect(second.isNew).toBe(false);
    expect(second.cluster.sampleCount).toBe(2);
  });

  it('creates a new cluster below the similarity threshold', () => {
    const updater = new SpeakerClusterUpdater({
      threshold: 0.8,
      defaultVoiceId: 'default'
    });

    const first = updater.updateOrCreate([], [1, 0, 0]);
    const second = updater.updateOrCreate(first.clusters, [0, 1, 0]);
    expect(second.isNew).toBe(true);
    expect(second.cluster.id).toBe('speaker-2');
  });

  it('uses the first free speaker id instead of duplicating ids', () => {
    const updater = new SpeakerClusterUpdater({
      threshold: 0.8,
      defaultVoiceId: 'default'
    });

    const result = updater.updateOrCreate(
      [
        {
          id: 'speaker-1',
          centroid: [1, 0],
          sampleCount: 1,
          voiceClass: 'unknown',
          voiceClassConfidence: 0,
          assignedTtsVoiceId: 'default',
          manuallyLockedVoiceClass: false,
          manuallyLockedTtsVoice: false
        },
        {
          id: 'speaker-3',
          centroid: [0, 1],
          sampleCount: 1,
          voiceClass: 'unknown',
          voiceClassConfidence: 0,
          assignedTtsVoiceId: 'default',
          manuallyLockedVoiceClass: false,
          manuallyLockedTtsVoice: false
        }
      ],
      [0, 0, 1]
    );

    expect(result.cluster.id).toBe('speaker-2');
  });

  it('updates a mapped cluster by id even when another cluster is more similar', () => {
    const updater = new SpeakerClusterUpdater({
      threshold: 0.99,
      defaultVoiceId: 'default'
    });

    const result = updater.updateById(
      [
        {
          id: 'speaker-1',
          centroid: [1, 0],
          sampleCount: 1,
          voiceClass: 'unknown',
          voiceClassConfidence: 0,
          assignedTtsVoiceId: 'default',
          manuallyLockedVoiceClass: false,
          manuallyLockedTtsVoice: false
        },
        {
          id: 'speaker-2',
          centroid: [0, 1],
          sampleCount: 1,
          voiceClass: 'unknown',
          voiceClassConfidence: 0,
          assignedTtsVoiceId: 'default',
          manuallyLockedVoiceClass: false,
          manuallyLockedTtsVoice: false
        }
      ],
      'speaker-1',
      [0, 1],
      2000
    );

    expect(result.cluster.id).toBe('speaker-1');
    expect(result.cluster.sampleCount).toBe(2);
    expect(result.clusters.find((cluster) => cluster.id === 'speaker-2')?.sampleCount).toBe(1);
  });
});
