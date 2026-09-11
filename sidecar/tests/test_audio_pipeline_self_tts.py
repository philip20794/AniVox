from __future__ import annotations

import base64

import numpy as np

from sidecar.app.audio.pipeline import ActiveSpeech, AudioPipeline
from sidecar.app.speaker.online_clusterer import OnlineSpeakerClusterer


class FakeVad:
    available = True

    def is_speech(self, _frame: np.ndarray) -> bool:
        return True


class SilentVad:
    available = True

    def is_speech(self, _frame: np.ndarray) -> bool:
        return False


class PatternVad:
    available = True

    def __init__(self, speech_frames: set[int]) -> None:
        self.speech_frames = speech_frames
        self.frame_index = 0

    def is_speech(self, _frame: np.ndarray) -> bool:
        result = self.frame_index in self.speech_frames
        self.frame_index += 1
        return result


class FakeEmbeddingExtractor:
    available = True

    def __init__(self) -> None:
        self.calls = 0

    def extract(self, samples: np.ndarray, _sample_rate: int = 16_000) -> np.ndarray:
        self.calls += 1
        return np.array([float(np.mean(samples)), 1.0], dtype=np.float32)


class UnavailableEmbeddingExtractor:
    available = False

    def extract(self, _samples: np.ndarray, _sample_rate: int = 16_000) -> np.ndarray:
        raise AssertionError("Embedding darf bei fehlendem Modell nicht aufgerufen werden.")


class FakeVoiceClassifier:
    available = True

    def __init__(self) -> None:
        self.calls = 0

    def classify(self, _samples: np.ndarray, _sample_rate: int = 16_000) -> dict[str, object]:
        self.calls += 1
        return {"voiceClass": "female", "confidence": 0.9}


def make_pipeline() -> tuple[AudioPipeline, FakeEmbeddingExtractor, FakeVoiceClassifier, list[dict[str, object]]]:
    emitted: list[dict[str, object]] = []
    embedding = FakeEmbeddingExtractor()
    voice_classifier = FakeVoiceClassifier()
    pipeline = AudioPipeline(
        embedding,
        voice_classifier,
        FakeVad(),
        OnlineSpeakerClusterer(),
        emitted.append,
    )
    return pipeline, embedding, voice_classifier, emitted


def test_self_tts_overlap_blocks_finished_speech_segment_analysis() -> None:
    pipeline, embedding, voice_classifier, emitted = make_pipeline()
    pipeline.active = ActiveSpeech(
        samples=[np.ones(9_600, dtype=np.float32)],
        start_ms=1000,
        last_voice_ms=1500,
    )
    pipeline.record_tts_playback_started(1200, "tts-1")
    pipeline.record_tts_playback_ended(1400, "tts-1")

    pipeline._finish_segment(1600)

    assert emitted == []
    assert embedding.calls == 0
    assert voice_classifier.calls == 0
    assert pipeline.clusterer.clusters == []


def test_identify_window_uses_clean_audio_before_self_tts_start() -> None:
    pipeline, _embedding, voice_classifier, _emitted = make_pipeline()
    pipeline.ring.append(np.ones(16_000, dtype=np.float32), 1000)
    pipeline.record_tts_playback_started(1600, "tts-1")
    pipeline.record_tts_playback_ended(1800, "tts-1")

    result = pipeline.identify_window(
        target_ms=1500,
        window_before_ms=400,
        window_after_ms=400,
        minimum_samples_ms=100,
    )

    assert result is not None
    assert result["speaker"]["startedAtMs"] == 1100
    assert result["speaker"]["endedAtMs"] == 1600
    assert voice_classifier.calls == 1


def test_identify_window_requires_vad_confirmed_speech() -> None:
    pipeline, embedding, voice_classifier, _emitted = make_pipeline()
    pipeline.window_vad = SilentVad()
    pipeline.ring.append(np.ones(16_000, dtype=np.float32), 1000)

    result = pipeline.identify_window(target_ms=1500, window_before_ms=400, window_after_ms=400, minimum_samples_ms=100)

    assert result is None
    assert embedding.calls == 0
    assert voice_classifier.calls == 0
    assert pipeline.clusterer.clusters == []


def test_identify_window_prefers_vad_region_nearest_cue_start() -> None:
    pipeline, embedding, _voice_classifier, _emitted = make_pipeline()
    pipeline.window_vad = PatternVad(set(range(0, 4)) | set(range(13, 26)))
    pipeline.ring.append(np.ones(16_000, dtype=np.float32), 1000)

    result = pipeline.identify_window(target_ms=1500, window_before_ms=500, window_after_ms=500, minimum_samples_ms=100)

    assert result is not None
    assert result["speaker"]["startedAtMs"] == 1416
    assert result["speaker"]["endedAtMs"] == 1832
    assert embedding.calls == 1


def test_audio_metrics_expose_input_format_and_embedding_state() -> None:
    pipeline, _embedding, _voice_classifier, emitted = make_pipeline()
    stereo = np.ones(4_800 * 2, dtype=np.float32) * 0.25
    pipeline.handle_chunk(
        {
            "sourceId": "system-loopback",
            "sampleRate": 48_000,
            "channels": 2,
            "startedAtMs": 1000,
            "samplesBase64": base64.b64encode(stereo.tobytes()).decode("ascii"),
        }
    )

    metrics = next(item["payload"] for item in emitted if item["type"] == "audio.metrics")
    assert metrics["inputSampleRate"] == 48_000
    assert metrics["inputChannels"] == 2
    assert metrics["inputSamplesPerSecond"] == 48_000
    assert metrics["audioBufferMs"] == 100
    assert metrics["rms"] > 0
    assert metrics["peak"] > 0
    assert metrics["postResampleSampleRate"] == 16_000
    assert metrics["postResampleRms"] > 0
    assert metrics["postResamplePeak"] > 0
    assert metrics["vadChunksProcessed"] > 0
    assert metrics["vadLastDecision"] is True
    assert metrics["vadLastError"] is None
    assert metrics["embeddingCreated"] is False
    assert metrics["embeddingDimension"] == 0


def test_vad_runs_when_downstream_speaker_model_is_unavailable() -> None:
    emitted: list[dict[str, object]] = []
    pipeline = AudioPipeline(
        UnavailableEmbeddingExtractor(),
        FakeVoiceClassifier(),
        FakeVad(),
        OnlineSpeakerClusterer(),
        emitted.append,
    )
    mono = np.ones(9_600, dtype=np.float32) * 0.02
    pipeline.handle_chunk(
        {
            "sourceId": "system-loopback",
            "sampleRate": 16_000,
            "channels": 1,
            "startedAtMs": 1000,
            "samplesBase64": base64.b64encode(mono.tobytes()).decode("ascii"),
        }
    )

    metrics = next(item["payload"] for item in emitted if item["type"] == "audio.metrics")
    assert metrics["vadChunksProcessed"] > 0
    assert metrics["vadActive"] is True
