from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass
class SpeakerCluster:
    id: str
    centroid: np.ndarray
    sample_count: int = 1
    last_seen_ms: int = 0
    voice_class_votes: list[tuple[str, float]] = field(default_factory=list)


class OnlineSpeakerClusterer:
    def __init__(self, threshold: float = 0.74) -> None:
        self.threshold = threshold
        self.clusters: list[SpeakerCluster] = []

    def reset(self, speaker_id: str | None = None) -> None:
        if speaker_id is None:
            self.clusters = []
            return
        self.clusters = [cluster for cluster in self.clusters if cluster.id != speaker_id]

    def assign(self, embedding: np.ndarray, timestamp_ms: int) -> tuple[SpeakerCluster, float, bool]:
        if embedding.size == 0:
            raise ValueError("Embedding ist leer.")

        best: SpeakerCluster | None = None
        best_similarity = -1.0
        for cluster in self.clusters:
            similarity = cosine(cluster.centroid, embedding)
            if similarity > best_similarity:
                best = cluster
                best_similarity = similarity

        if best is None or best_similarity < self.threshold:
            cluster = SpeakerCluster(id=f"speaker-{len(self.clusters) + 1}", centroid=embedding.copy(), last_seen_ms=timestamp_ms)
            self.clusters.append(cluster)
            return cluster, max(0.0, best_similarity), True

        count = best.sample_count + 1
        best.centroid = best.centroid + (embedding - best.centroid) / count
        best.sample_count = count
        best.last_seen_ms = timestamp_ms
        return best, best_similarity, False


def cosine(left: np.ndarray, right: np.ndarray) -> float:
    if left.size != right.size or left.size == 0:
        return 0.0
    denominator = float(np.linalg.norm(left) * np.linalg.norm(right))
    if denominator <= 0:
        return 0.0
    return float(np.dot(left, right) / denominator)

