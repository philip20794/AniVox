import type { SpeakerCluster } from '../models/profile';
import type { VoiceClassResult } from '../models/voice';
import { cosineSimilarity } from './stringSimilarity';

export interface ClusterMatch {
  cluster?: SpeakerCluster;
  similarity: number;
}

export interface ClusterUpdateOptions {
  threshold: number;
  defaultVoiceId: string;
}

export class SpeakerClusterUpdater {
  constructor(private readonly options: ClusterUpdateOptions) {}

  findBestCluster(clusters: readonly SpeakerCluster[], embedding: readonly number[]): ClusterMatch {
    let best: ClusterMatch = { similarity: -1 };

    for (const cluster of clusters) {
      const similarity = cosineSimilarity(cluster.centroid, embedding);
      if (similarity > best.similarity) {
        best = { cluster, similarity };
      }
    }

    if (!best.cluster || best.similarity < this.options.threshold) {
      return { similarity: best.similarity };
    }

    return best;
  }

  updateOrCreate(
    clusters: readonly SpeakerCluster[],
    embedding: readonly number[],
    voiceClassResult?: VoiceClassResult,
    now = Date.now()
  ): { clusters: SpeakerCluster[]; cluster: SpeakerCluster; isNew: boolean; similarity: number } {
    const match = this.findBestCluster(clusters, embedding);

    if (!match.cluster) {
      const cluster: SpeakerCluster = {
        id: this.nextSpeakerId(clusters),
        centroid: Array.from(embedding),
        sampleCount: 1,
        voiceClass: voiceClassResult?.voiceClass ?? 'unknown',
        voiceClassConfidence: voiceClassResult?.confidence ?? 0,
        assignedTtsVoiceId: this.options.defaultVoiceId,
        manuallyLockedVoiceClass: false,
        manuallyLockedTtsVoice: false,
        lastSeenAt: now
      };

      return { clusters: [...clusters, cluster], cluster, isNew: true, similarity: match.similarity };
    }

    const updated = this.updateCentroid(match.cluster, embedding, now);
    const merged = clusters.map((cluster) => (cluster.id === updated.id ? updated : cluster));
    return { clusters: merged, cluster: updated, isNew: false, similarity: match.similarity };
  }

  updateById(
    clusters: readonly SpeakerCluster[],
    clusterId: string,
    embedding: readonly number[],
    now = Date.now()
  ): { clusters: SpeakerCluster[]; cluster: SpeakerCluster; isNew: boolean; similarity: number } {
    const cluster = clusters.find((candidate) => candidate.id === clusterId);
    if (!cluster) {
      return this.updateOrCreate(clusters, embedding, undefined, now);
    }

    const similarity = cosineSimilarity(cluster.centroid, embedding);
    const updated = this.updateCentroid(cluster, embedding, now);
    const merged = clusters.map((candidate) => (candidate.id === updated.id ? updated : candidate));
    return { clusters: merged, cluster: updated, isNew: false, similarity };
  }

  updateVoiceClass(cluster: SpeakerCluster, result: VoiceClassResult, threshold: number): SpeakerCluster {
    if (cluster.manuallyLockedVoiceClass) {
      return cluster;
    }

    if (result.confidence < threshold) {
      return {
        ...cluster,
        voiceClass: 'unknown',
        voiceClassConfidence: result.confidence
      };
    }

    return {
      ...cluster,
      voiceClass: result.voiceClass,
      voiceClassConfidence: result.confidence
    };
  }

  private updateCentroid(cluster: SpeakerCluster, embedding: readonly number[], now: number): SpeakerCluster {
    const nextCount = cluster.sampleCount + 1;
    const centroid = cluster.centroid.map((value, index) => {
      const sample = embedding[index] ?? 0;
      return value + (sample - value) / nextCount;
    });

    return {
      ...cluster,
      centroid,
      sampleCount: nextCount,
      lastSeenAt: now
    };
  }

  private nextSpeakerId(clusters: readonly SpeakerCluster[]): string {
    const used = new Set(clusters.map((cluster) => cluster.id));
    let index = 1;
    while (used.has(`speaker-${index}`)) {
      index += 1;
    }
    return `speaker-${index}`;
  }
}
