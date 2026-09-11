from __future__ import annotations

from dataclasses import dataclass
import time
from typing import Callable

import numpy as np

from sidecar.app.audio.format import decode_float32_base64, to_16k_mono
from sidecar.app.audio.ring_buffer import AudioRingBuffer, AudioWindow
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


@dataclass(frozen=True)
class SelfTtsInterval:
    start_ms: int
    end_ms: int | None = None


class AudioPipeline:
    def __init__(
        self,
        embedding_extractor: SpeakerEmbeddingExtractor,
        voice_classifier: VoiceClassClassifier,
        vad: VoiceActivityDetector,
        clusterer: OnlineSpeakerClusterer,
        emit: MessageCallback,
        window_vad: VoiceActivityDetector | None = None,
    ) -> None:
        self.ring = AudioRingBuffer()
        self.embedding_extractor = embedding_extractor
        self.voice_classifier = voice_classifier
        self.vad = vad
        self.window_vad = window_vad or vad
        self.clusterer = clusterer
        self.emit = emit
        self.active: ActiveSpeech | None = None
        self.self_tts_intervals: list[SelfTtsInterval] = []
        self.open_self_tts: dict[str, int] = {}
        self.silence_to_end_ms = 220
        self.minimum_segment_ms = 500
        self.last_metrics_emit_ms = 0.0
        self.last_rms = 0.0
        self.last_peak = 0.0
        self.input_sample_rate = 0
        self.input_channels = 0
        self.input_samples_per_second = 0.0
        self.last_speech_segment_started_at_ms: int | None = None
        self.last_speech_segment_ended_at_ms: int | None = None
        self.last_speech_segment_excluded = False
        self.embedding_created = False
        self.embedding_dimension = 0
        self.post_resample_sample_rate = self.ring.sample_rate
        self.post_resample_rms = 0.0
        self.post_resample_peak = 0.0
        self.vad_chunks_processed = 0
        self.vad_last_decision: bool | None = None
        self.vad_last_probability: float | None = None
        self.vad_last_chunk_rms = 0.0
        self.vad_last_chunk_peak = 0.0
        self.vad_last_error: str | None = None
        self.vad_pending_samples = np.zeros(0, dtype=np.float32)
        self.vad_pending_started_at_ms: int | None = None

    def reset_speaker(self, speaker_id: str | None = None) -> None:
        self.clusterer.reset(speaker_id)

    def record_tts_playback_started(self, started_at_ms: int, request_id: str | None = None) -> None:
        key = request_id or "default"
        self.open_self_tts[key] = started_at_ms
        self._prune_self_tts_intervals(started_at_ms)

    def record_tts_playback_ended(
        self,
        ended_at_ms: int,
        request_id: str | None = None,
        started_at_ms: int | None = None,
    ) -> None:
        key = request_id or "default"
        start_ms = self.open_self_tts.pop(key, None)
        if start_ms is None and request_id is None and self.open_self_tts:
            latest_key = max(self.open_self_tts, key=lambda candidate: self.open_self_tts[candidate])
            start_ms = self.open_self_tts.pop(latest_key)
        if start_ms is None:
            start_ms = started_at_ms
        if start_ms is None:
            return

        interval_start = min(start_ms, ended_at_ms)
        interval_end = max(start_ms, ended_at_ms)
        self.self_tts_intervals.append(SelfTtsInterval(interval_start, interval_end))
        self._prune_self_tts_intervals(interval_end)

    def record_tts_playback_stopped(self, stopped_at_ms: int) -> None:
        for start_ms in self.open_self_tts.values():
            interval_start = min(start_ms, stopped_at_ms)
            interval_end = max(start_ms, stopped_at_ms)
            self.self_tts_intervals.append(SelfTtsInterval(interval_start, interval_end))
        self.open_self_tts.clear()
        self._prune_self_tts_intervals(stopped_at_ms)

    def identify_window(
        self,
        target_ms: int,
        window_before_ms: int = 700,
        window_after_ms: int = 500,
        minimum_samples_ms: int = 300,
    ) -> dict[str, dict[str, object]] | None:
        if not self.analysis_available:
            return None

        start_ms = target_ms - max(0, window_before_ms)
        end_ms = target_ms + max(0, window_after_ms)
        start_ms, end_ms = self._clean_analysis_window(start_ms, end_ms, target_ms)
        if end_ms <= start_ms:
            self._record_analysis_attempt(start_ms, end_ms, excluded=True)
            return None

        audio_window = self.ring.window(start_ms, end_ms)
        speech_window = self._select_speech_window(audio_window, target_ms)
        minimum_samples = int(max(1, minimum_samples_ms) * self.ring.sample_rate / 1000)
        if speech_window.samples.size < minimum_samples:
            self._record_analysis_attempt(speech_window.start_ms, self._window_end_ms(speech_window), excluded=False)
            return None

        embedding = self.embedding_extractor.extract(speech_window.samples, speech_window.sample_rate)
        ended_at_ms = self._window_end_ms(speech_window)
        cluster, similarity, _is_new = self.clusterer.assign(embedding, ended_at_ms)
        voice_class = self.voice_classifier.classify(speech_window.samples, speech_window.sample_rate)
        cluster.voice_class_votes.append((str(voice_class["voiceClass"]), float(voice_class["confidence"])))
        aggregated_class, aggregated_confidence = aggregate_voice_class(cluster.voice_class_votes)
        self._record_analysis_attempt(speech_window.start_ms, ended_at_ms, excluded=False, embedding=embedding)

        speaker_payload: dict[str, object] = {
            "speakerId": cluster.id,
            "startedAtMs": speech_window.start_ms,
            "endedAtMs": ended_at_ms,
            "similarity": similarity,
            "embedding": embedding.tolist(),
        }
        return {
            "speaker": speaker_payload,
            "voiceClass": {
                "speakerId": cluster.id,
                "result": voice_class,
                "aggregatedClass": aggregated_class,
                "aggregatedConfidence": aggregated_confidence,
            },
        }

    def handle_chunk(self, payload: dict[str, object]) -> None:
        sample_rate = int(payload["sampleRate"])
        channels = int(payload["channels"])
        if sample_rate <= 0 or channels <= 0:
            raise ValueError("Audioformat enthaelt ungueltige Sample-Rate oder Kanalzahl.")
        started_at_ms = int(payload["startedAtMs"])
        samples = decode_float32_base64(str(payload["samplesBase64"]))
        self.input_sample_rate = sample_rate
        self.input_channels = channels
        self.input_samples_per_second = float(sample_rate if samples.size else 0)
        mono = to_16k_mono(samples, sample_rate, channels)
        self.ring.append(mono, started_at_ms)
        self.last_rms = float(np.sqrt(np.mean(mono * mono))) if mono.size else 0.0
        self.last_peak = float(np.max(np.abs(mono))) if mono.size else 0.0
        self.post_resample_sample_rate = self.ring.sample_rate
        self.post_resample_rms = self.last_rms
        self.post_resample_peak = self.last_peak
        self._prune_self_tts_intervals(started_at_ms)
        if not self.vad_available:
            self._emit_metrics(str(payload.get("sourceId", "")))
            return

        self._process_vad(mono, started_at_ms)
        self._emit_metrics(str(payload.get("sourceId", "")))

    @property
    def analysis_available(self) -> bool:
        return self.vad.available and self.embedding_extractor.available and self.voice_classifier.available

    @property
    def vad_available(self) -> bool:
        return self.vad.available

    def _process_vad(self, samples: np.ndarray, started_at_ms: int) -> None:
        frame_size = int(getattr(self.vad, "window_size", 512))
        if samples.size == 0:
            return
        if self.vad_pending_samples.size:
            pending_started_at_ms = self.vad_pending_started_at_ms if self.vad_pending_started_at_ms is not None else started_at_ms
            combined = np.concatenate((self.vad_pending_samples, samples)).astype(np.float32, copy=False)
        else:
            pending_started_at_ms = started_at_ms
            combined = samples.astype(np.float32, copy=False)

        complete_size = (combined.size // frame_size) * frame_size
        self.vad_pending_samples = combined[complete_size:].copy()
        if self.vad_pending_samples.size:
            self.vad_pending_started_at_ms = pending_started_at_ms + int(complete_size * 1000 / 16_000)
        else:
            self.vad_pending_started_at_ms = None
        if complete_size == 0:
            return

        complete = combined[:complete_size]
        for offset in range(0, complete.size, frame_size):
            frame = complete[offset : offset + frame_size]

            frame_start_ms = pending_started_at_ms + int(offset * 1000 / 16_000)
            frame_end_ms = frame_start_ms + int(frame.size * 1000 / 16_000)
            self.vad_chunks_processed += 1
            self.vad_last_chunk_rms = float(np.sqrt(np.mean(frame * frame)))
            self.vad_last_chunk_peak = float(np.max(np.abs(frame)))
            try:
                is_voice = bool(self.vad.is_speech(frame))
                self.vad_last_decision = is_voice
                self.vad_last_probability = getattr(self.vad, "last_probability", None)
                self.vad_last_error = None
            except Exception as exc:
                self.vad_last_decision = None
                self.vad_last_probability = None
                self.vad_last_error = f"{exc.__class__.__name__}: {exc}"
                continue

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
        self._record_analysis_attempt(self.active.start_ms, end_ms, excluded=False)
        if duration_ms < self.minimum_segment_ms:
            return
        if self._overlaps_self_tts(self.active.start_ms, end_ms):
            self._record_analysis_attempt(self.active.start_ms, end_ms, excluded=True)
            return
        if not self.embedding_extractor.available or not self.voice_classifier.available:
            return

        embedding = self.embedding_extractor.extract(segment)
        self._record_analysis_attempt(self.active.start_ms, end_ms, excluded=False, embedding=embedding)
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
                    "inputSampleRate": self.input_sample_rate,
                    "inputChannels": self.input_channels,
                    "inputSamplesPerSecond": self.input_samples_per_second,
                    "vadActive": self.active is not None,
                    "audioBufferMs": self.ring.duration_ms(),
                    "rms": self.last_rms,
                    "peak": self.last_peak,
                    "lastSpeechSegmentStartedAtMs": self.last_speech_segment_started_at_ms,
                    "lastSpeechSegmentEndedAtMs": self.last_speech_segment_ended_at_ms,
                    "lastSpeechSegmentExcluded": self.last_speech_segment_excluded,
                    "embeddingCreated": self.embedding_created,
                    "embeddingDimension": self.embedding_dimension,
                    "postResampleSampleRate": self.post_resample_sample_rate,
                    "postResampleRms": self.post_resample_rms,
                    "postResamplePeak": self.post_resample_peak,
                    "vadChunksProcessed": self.vad_chunks_processed,
                    "vadPendingSamples": int(self.vad_pending_samples.size),
                    "vadLastDecision": self.vad_last_decision,
                    "vadLastProbability": self.vad_last_probability,
                    "vadThreshold": getattr(self.vad, "threshold", None),
                    "vadLastChunkRms": self.vad_last_chunk_rms,
                    "vadLastChunkPeak": self.vad_last_chunk_peak,
                    "vadLastError": self.vad_last_error,
                    "selfTtsExclusionActive": self._self_tts_active_at(int(time.time() * 1000)),
                    "receivedAtMs": int(time.time() * 1000),
                },
            }
        )

    def _clean_analysis_window(self, start_ms: int, end_ms: int, target_ms: int) -> tuple[int, int]:
        clean_ranges = [(start_ms, end_ms)]
        for interval in sorted(self._all_self_tts_intervals(), key=lambda item: item.start_ms):
            interval_end = interval.end_ms if interval.end_ms is not None else end_ms
            next_ranges: list[tuple[int, int]] = []
            for range_start, range_end in clean_ranges:
                if interval_end <= range_start or interval.start_ms >= range_end:
                    next_ranges.append((range_start, range_end))
                    continue
                if range_start < interval.start_ms:
                    next_ranges.append((range_start, min(range_end, interval.start_ms)))
                if interval_end < range_end:
                    next_ranges.append((max(range_start, interval_end), range_end))
            clean_ranges = next_ranges

        clean_ranges = [(range_start, range_end) for range_start, range_end in clean_ranges if range_end > range_start]
        if not clean_ranges:
            return start_ms, start_ms

        def range_score(item: tuple[int, int]) -> tuple[int, int, int]:
            range_start, range_end = item
            if range_start <= target_ms <= range_end:
                distance = 0
            else:
                distance = min(abs(target_ms - range_start), abs(target_ms - range_end))
            is_after_target = 1 if range_start > target_ms else 0
            return distance, is_after_target, -(range_end - range_start)

        return min(clean_ranges, key=range_score)

    def _select_speech_window(self, window: AudioWindow, target_ms: int) -> AudioWindow:
        if window.samples.size == 0:
            return window

        frame_size = int(getattr(self.window_vad, "window_size", 512))
        max_silence_frames = max(1, int(np.ceil(self.silence_to_end_ms * window.sample_rate / (1000 * frame_size))))
        regions: list[tuple[int, int]] = []
        active_start: int | None = None
        last_voice_end = 0
        silence_frames = 0

        for offset in range(0, window.samples.size, frame_size):
            frame = window.samples[offset : offset + frame_size]
            if self.window_vad.is_speech(frame):
                if active_start is None:
                    active_start = offset
                last_voice_end = min(window.samples.size, offset + frame.size)
                silence_frames = 0
            elif active_start is not None:
                silence_frames += 1
                if silence_frames >= max_silence_frames:
                    regions.append((active_start, last_voice_end))
                    active_start = None
                    silence_frames = 0

        if active_start is not None:
            regions.append((active_start, last_voice_end))
        if not regions:
            return AudioWindow(np.zeros(0, dtype=np.float32), window.start_ms, window.sample_rate)

        target_sample = int((target_ms - window.start_ms) * window.sample_rate / 1000)

        def region_score(item: tuple[int, int]) -> tuple[int, int]:
            region_start, region_end = item
            if region_start <= target_sample <= region_end:
                distance = 0
            else:
                distance = min(abs(target_sample - region_start), abs(target_sample - region_end))
            return distance, -(region_end - region_start)

        region_start, region_end = min(regions, key=region_score)
        speech_start_ms = window.start_ms + int(region_start * 1000 / window.sample_rate)
        return AudioWindow(window.samples[region_start:region_end].copy(), speech_start_ms, window.sample_rate)

    def _record_analysis_attempt(
        self,
        start_ms: int,
        end_ms: int,
        excluded: bool,
        embedding: np.ndarray | None = None,
    ) -> None:
        self.last_speech_segment_started_at_ms = start_ms
        self.last_speech_segment_ended_at_ms = end_ms
        self.last_speech_segment_excluded = excluded
        self.embedding_created = embedding is not None and embedding.size > 0
        self.embedding_dimension = int(embedding.size) if embedding is not None else 0

    @staticmethod
    def _window_end_ms(window: AudioWindow) -> int:
        return window.start_ms + int(window.samples.size * 1000 / window.sample_rate)

    def _overlaps_self_tts(self, start_ms: int, end_ms: int) -> bool:
        if end_ms <= start_ms:
            return False

        for interval in self._all_self_tts_intervals():
            interval_end = interval.end_ms if interval.end_ms is not None else end_ms
            if start_ms < interval_end and end_ms > interval.start_ms:
                return True

        return False

    def _self_tts_active_at(self, timestamp_ms: int) -> bool:
        for interval in self._all_self_tts_intervals():
            interval_end = interval.end_ms
            if interval.start_ms <= timestamp_ms and (interval_end is None or timestamp_ms <= interval_end):
                return True
        return False

    def _all_self_tts_intervals(self) -> list[SelfTtsInterval]:
        return [
            *self.self_tts_intervals,
            *(SelfTtsInterval(start_ms) for start_ms in self.open_self_tts.values()),
        ]

    def _prune_self_tts_intervals(self, reference_ms: int) -> None:
        keep_after_ms = min(self.ring.start_time_ms, reference_ms - 60_000)
        self.self_tts_intervals = [
            interval
            for interval in self.self_tts_intervals
            if interval.end_ms is None or interval.end_ms >= keep_after_ms
        ]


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
