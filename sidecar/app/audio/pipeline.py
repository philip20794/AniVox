from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Callable

import numpy as np

from sidecar.app.audio.format import decode_float32_base64, to_16k_mono
from sidecar.app.audio.ring_buffer import AudioRingBuffer
from sidecar.app.audio.vad import VoiceActivityDetector
from sidecar.app.speaker.embedding import SpeakerEmbeddingExtractor
from sidecar.app.speaker.online_clusterer import OnlineSpeakerClusterer
from sidecar.app.voice_class.classifier import VoiceClassClassifier

MessageCallback = Callable[[dict[str, object]], None]


@dataclass
class ActiveSpeech:
    samples: list[np.ndarray]
    start_ms: int
    last_voice_ms: int


class AudioPipeline:
    def __init__(
        self,
        embedding_extractor: SpeakerEmbeddingExtractor,
        voice_classifier: VoiceClassClassifier,
        vad: VoiceActivityDetector,
        clusterer: OnlineSpeakerClusterer,
        emit: MessageCallback,
    ) -> None:
        self.ring = AudioRingBuffer()
        self.embedding_extractor = embedding_extractor
        self.voice_classifier = voice_classifier
        self.vad = vad
        self.clusterer = clusterer
        self.emit = emit
        self.active: ActiveSpeech | None = None
        self.silence_to_end_ms = 220
        self.minimum_segment_ms = 500
        self.last_metrics_emit_ms = 0.0

    def reset_speaker(self, speaker_id: str | None = None) -> None:
        self.clusterer.reset(speaker_id)

    def handle_chunk(self, payload: dict[str, object]) -> None:
        sample_rate = int(payload["sampleRate"])
        channels = int(payload["channels"])
        started_at_ms = int(payload["startedAtMs"])
        samples = decode_float32_base64(str(payload["samplesBase64"]))
        mono = to_16k_mono(samples, sample_rate, channels)
        self.ring.append(mono, started_at_ms)
        self._process_vad(mono, started_at_ms)
        self._emit_metrics(str(payload.get("sourceId", "")))

    def _process_vad(self, samples: np.ndarray, started_at_ms: int) -> None:
        frame_size = 512
        for offset in range(0, samples.size, frame_size):
            frame = samples[offset : offset + frame_size]
            if frame.size == 0:
                continue

            frame_start_ms = started_at_ms + int(offset * 1000 / 16_000)
            frame_end_ms = frame_start_ms + int(frame.size * 1000 / 16_000)
            is_voice = self.vad.is_speech(frame)

            if is_voice and self.active is None:
                self.active = ActiveSpeech(samples=[frame.copy()], start_ms=frame_start_ms, last_voice_ms=frame_end_ms)
                continue

            if is_voice and self.active is not None:
                self.active.samples.append(frame.copy())
                self.active.last_voice_ms = frame_end_ms
                continue

            if self.active is not None:
                self.active.samples.append(frame.copy())
                if frame_end_ms - self.active.last_voice_ms >= self.silence_to_end_ms:
                    self._finish_segment(frame_end_ms)
                    self.active = None

    def _finish_segment(self, end_ms: int) -> None:
        if self.active is None:
            return
        segment = np.concatenate(self.active.samples).astype(np.float32, copy=False)
        duration_ms = end_ms - self.active.start_ms
        if duration_ms < self.minimum_segment_ms:
            return

        embedding = self.embedding_extractor.extract(segment)
        cluster, similarity, _is_new = self.clusterer.assign(embedding, end_ms)
        voice_class = self.voice_classifier.classify(segment)
        cluster.voice_class_votes.append((str(voice_class["voiceClass"]), float(voice_class["confidence"])))
        aggregated_class, aggregated_confidence = aggregate_voice_class(cluster.voice_class_votes)

        self.emit(
            {
                "type": "speaker.detected",
                "payload": {
                    "speakerId": cluster.id,
                    "startedAtMs": self.active.start_ms,
                    "endedAtMs": end_ms,
                    "similarity": similarity,
                    "embedding": embedding.tolist(),
                },
            }
        )
        self.emit(
            {
                "type": "voice-class.result",
                "payload": {
                    "speakerId": cluster.id,
                    "result": voice_class,
                    "aggregatedClass": aggregated_class,
                    "aggregatedConfidence": aggregated_confidence,
                },
            }
        )

    def _emit_metrics(self, source_id: str) -> None:
        now = time.monotonic() * 1000
        if now - self.last_metrics_emit_ms < 100:
            return
        self.last_metrics_emit_ms = now
        self.emit(
            {
                "type": "audio.metrics",
                "payload": {
                    "sourceId": source_id,
                    "vadActive": self.active is not None,
                    "audioBufferMs": self.ring.duration_ms(),
                    "receivedAtMs": int(time.time() * 1000),
                },
            }
        )


def aggregate_voice_class(votes: list[tuple[str, float]]) -> tuple[str, float]:
    if not votes:
        return "unknown", 0.0
    scores = {"male": 0.0, "female": 0.0}
    for label, confidence in votes[-8:]:
        if label in scores:
            scores[label] += confidence
    total = scores["male"] + scores["female"]
    if total <= 0:
        return "unknown", 0.0
    label = "female" if scores["female"] >= scores["male"] else "male"
    confidence = scores[label] / total
    if confidence < 0.7:
        return "unknown", confidence
    return label, confidence
