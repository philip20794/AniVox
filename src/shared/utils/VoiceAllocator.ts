import type { SpeakerCluster } from '../models/profile';
import type { TtsVoice, VoiceClass } from '../models/voice';

export interface VoiceAllocatorSettings {
  defaultVoiceId: string;
  maleVoicePool: string[];
  femaleVoicePool: string[];
}

export class VoiceAllocator {
  constructor(private readonly settings: VoiceAllocatorSettings) {}

  assign(cluster: SpeakerCluster, existingClusters: readonly SpeakerCluster[], voices: readonly TtsVoice[]): SpeakerCluster {
    if (cluster.manuallyLockedTtsVoice && cluster.assignedTtsVoiceId) {
      return cluster;
    }

    const targetVoiceId = this.pickVoice(cluster.voiceClass, existingClusters, voices);
    return {
      ...cluster,
      assignedTtsVoiceId: targetVoiceId
    };
  }

  private pickVoice(voiceClass: VoiceClass, existingClusters: readonly SpeakerCluster[], voices: readonly TtsVoice[]): string {
    const pool = this.poolFor(voiceClass).filter((voiceId) => voices.some((voice) => voice.id === voiceId && voice.installed));

    if (pool.length === 0) {
      return this.settings.defaultVoiceId;
    }

    const usage = new Map<string, number>();
    for (const voiceId of pool) {
      usage.set(voiceId, 0);
    }

    for (const cluster of existingClusters) {
      if (usage.has(cluster.assignedTtsVoiceId)) {
        usage.set(cluster.assignedTtsVoiceId, (usage.get(cluster.assignedTtsVoiceId) ?? 0) + 1);
      }
    }

    return [...usage.entries()].sort((left, right) => left[1] - right[1])[0]?.[0] ?? this.settings.defaultVoiceId;
  }

  private poolFor(voiceClass: VoiceClass): string[] {
    if (voiceClass === 'male') {
      return this.settings.maleVoicePool;
    }

    if (voiceClass === 'female') {
      return this.settings.femaleVoicePool;
    }

    return [this.settings.defaultVoiceId];
  }
}

