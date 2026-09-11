from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import sys
import threading
import time
from types import SimpleNamespace
import wave
from pathlib import Path

import numpy as np
import pytest

from sidecar.app.tts.qwen_service import QwenTtsService


class FakePiper:
    def synthesize(self, _text: str, voice_id: str, _speed: float) -> dict[str, object]:
        output = io.BytesIO()
        with wave.open(output, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(16_000)
            wav_file.writeframes(np.zeros(1_600, dtype=np.int16).tobytes())
        return {"voiceId": voice_id, "wavBase64": base64.b64encode(output.getvalue()).decode(), "sampleRate": 16_000}


class CountingSupertonic:
    def __init__(self) -> None:
        self.calls = 0
        self._lock = threading.Lock()

    def synthesize(self, payload: dict[str, object]) -> dict[str, object]:
        with self._lock:
            self.calls += 1
        time.sleep(0.05)
        result = FakePiper().synthesize(str(payload["text"]), str(payload["supertonicVoiceId"]), 1.0)
        result["engine"] = "supertonic"
        return result


class FakeModel:
    def __init__(self, model_id: str) -> None:
        self.model_id = model_id
        self.clone_prompts = 0
        self.clone_batch_sizes: list[int] = []
        self.voice_design_instruct: str | None = None

    def generate_voice_design(self, **kwargs: object) -> tuple[list[np.ndarray], int]:
        self.voice_design_instruct = str(kwargs["instruct"])
        return [np.zeros(2_400, dtype=np.float32)], 24_000

    def create_voice_clone_prompt(self, **_kwargs: object) -> object:
        self.clone_prompts += 1
        return [{"prompt": "stable"}]

    def generate_voice_clone(self, **kwargs: object) -> tuple[list[np.ndarray], int]:
        text = kwargs.get("text")
        batch_size = len(text) if isinstance(text, list) else 1
        prompts = kwargs.get("voice_clone_prompt")
        assert isinstance(prompts, list)
        assert all(isinstance(prompt, dict) for prompt in prompts)
        self.clone_batch_sizes.append(batch_size)
        return [np.zeros(4_800, dtype=np.float32) for _ in range(batch_size)], 24_000


class FakeLoader:
    loads: list[str] = []
    models: dict[str, FakeModel] = {}

    @classmethod
    def from_pretrained(cls, model_id: str, **_kwargs: object) -> FakeModel:
        cls.loads.append(model_id)
        model = FakeModel(model_id)
        cls.models[model_id] = model
        return model


def qwen_settings() -> dict[str, object]:
    return {
        "enabled": True,
        "voiceDesignModel": "design-model",
        "voiceCloneModel": "clone-model",
        "modelRevision": None,
        "device": "auto",
        "dtype": "auto",
        "cpuOffload": False,
    }


def character() -> dict[str, object]:
    return {
        "characterId": "char_aki",
        "voiceProfile": {"voiceDescription": "Young adult female voice, clear stable timbre."},
    }


def render_payload(text: str = "Hallo", emotion: str = "neutral") -> dict[str, object]:
    return {
        "seriesId": "sample-series",
        "text": text,
        "language": "German",
        "speakerId": "char_aki",
        "character": character(),
        "performance": {"emotion": emotion, "intensity": 0.2, "pace": "normal", "volume": "normal"},
        "qwen": qwen_settings(),
        "fallbackVoiceId": "de_DE-thorsten-medium",
        "supertonicVoiceId": "F3",
        "speed": 1.0,
        "referenceSpeed": 1.0,
        "availableDurationMs": 2_000,
    }


def test_voice_reference_and_clone_prompt_are_reused(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    prepared = service.prepare_voice({"seriesId": "sample-series", "character": character(), "qwen": qwen_settings()})
    assert prepared["prepared"] is True
    service.release_voice_design()

    first = service.prerender(render_payload("Hallo"))
    second = service.prerender(render_payload("Wie geht es dir?"))

    assert first["engine"] == "qwen"
    assert second["engine"] == "qwen"
    assert FakeLoader.loads.count("clone-model") == 1
    assert FakeLoader.models["clone-model"].clone_prompts == 1
    assert (tmp_path / "series" / "sample-series" / "characters" / "char_aki" / "reference.wav").exists()


def test_qwen_batch_consumes_automatic_size_and_uses_one_model_call(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    service._automatic_batch_size = lambda _settings, _payloads: (2, "cuda")  # type: ignore[method-assign]

    result = service.prerender_batch([
        render_payload("Erste Zeile"),
        render_payload("Zweite Zeile"),
        render_payload("Noch nicht verbraucht"),
    ])

    assert result["batchSize"] == 2
    assert result["device"] == "cuda"
    assert len(result["items"]) == 2
    assert all(item["engine"] == "qwen" for item in result["items"])
    assert FakeLoader.models["clone-model"].clone_batch_sizes == [2]
    assert FakeLoader.loads.count("design-model") == 1
    assert FakeLoader.loads.count("clone-model") == 1


def test_qwen_batch_prepares_all_references_before_loading_clone_model(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    service._automatic_batch_size = lambda _settings, _payloads: (2, "cuda")  # type: ignore[method-assign]
    other_character = {
        "characterId": "char_ben",
        "voiceProfile": {"voiceDescription": "Adult male voice, warm and calm."},
    }

    result = service.prerender_batch([
        render_payload("Hallo"),
        {**render_payload("Guten Tag"), "speakerId": "char_ben", "character": other_character},
    ])

    assert len(result["items"]) == 2
    assert FakeLoader.loads == ["design-model", "clone-model"]
    assert service._design_model is None


def test_qwen_batch_remembers_cuda_oom_downshift(tmp_path: Path) -> None:
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    payloads = [render_payload("Erste Zeile"), render_payload("Zweite Zeile")]

    def render_with_limited_memory(items: list[dict[str, object]]) -> list[tuple[np.ndarray, int]]:
        if len(items) > 1:
            raise RuntimeError("CUDA out of memory")
        return [(np.zeros(4_800, dtype=np.float32), 24_000)]

    service._render_qwen_batch = render_with_limited_memory  # type: ignore[method-assign]
    rendered, effective_batch_size = service._render_qwen_batch_resilient(payloads)
    runtime_id = service._model_runtime_id("clone-model", qwen_settings())

    assert len(rendered) == 2
    assert effective_batch_size == 1
    assert service._automatic_batch_limits[runtime_id] == 1


def test_unknown_speaker_uses_separate_qwen_voice_identity(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    default_voice = {
        "characterId": "qwen-neutral-unknown-speaker",
        "voiceProfile": {"voiceDescription": "Clear neutral adult voice."},
    }

    result = service.prerender({
        **render_payload("Unbekannte Stimme"),
        "speakerId": None,
        "qwenVoiceId": "qwen-neutral-unknown-speaker",
        "character": default_voice,
    })

    assert result["engine"] == "qwen"
    assert result["voiceId"] == "qwen-neutral-unknown-speaker"
    assert result["speakerId"] is None
    assert (
        tmp_path / "series" / "sample-series" / "characters"
        / "qwen-neutral-unknown-speaker" / "reference.wav"
    ).exists()


def test_voice_design_instruct_uses_global_reference_speed(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)

    service.prepare_voice({
        "seriesId": "sample-series", "character": character(), "qwen": qwen_settings(), "referenceSpeed": 1.15
    })

    assert FakeLoader.models["design-model"].voice_design_instruct == (
        "Young adult female voice, clear stable timbre. Speak slightly faster than normal."
    )


def test_qwen_clone_audio_is_not_time_stretched(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)

    audio, sample_rate = service._render_qwen({**render_payload(), "speed": 1.15, "availableDurationMs": 100})

    assert sample_rate == 24_000
    assert audio.size == 4_800


def test_cache_key_invalidates_text_voice_and_performance() -> None:
    base = render_payload()
    assert QwenTtsService.cache_key(base) == QwenTtsService.cache_key(dict(base))
    assert QwenTtsService.cache_key({**base, "qwenVoiceId": "char_aki"}) == QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key({**base, "text": "Anders"}) != QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key({**base, "speakerId": "char_other"}) != QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key({**base, "seriesId": "other-series"}) != QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key(render_payload(emotion="sad")) != QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key({**base, "availableDurationMs": 900}) != QwenTtsService.cache_key(base)
    assert QwenTtsService.cache_key({**base, "referenceSpeed": 1.15}) != QwenTtsService.cache_key(base)


def test_clone_prompt_is_rebuilt_after_voice_description_changes(tmp_path: Path) -> None:
    FakeLoader.loads = []
    FakeLoader.models = {}
    service = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    service.prerender(render_payload("Erste Zeile"))
    changed_character = {
        **character(),
        "voiceProfile": {"voiceDescription": "Older male voice with a low, rough timbre."},
    }

    changed = service.prerender({
        **render_payload("Zweite Zeile"),
        "character": changed_character,
    })

    assert changed["engine"] == "qwen"
    assert FakeLoader.models["clone-model"].clone_prompts == 2


def test_duplicate_supertonic_cache_jobs_are_coalesced(tmp_path: Path) -> None:
    supertonic = CountingSupertonic()
    service = QwenTtsService(tmp_path, FakePiper(), model_loader=lambda: None, supertonic=supertonic)

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda _index: service.prerender_supertonic(render_payload()), range(2)))

    assert supertonic.calls == 1
    assert sorted(bool(result["fromCache"]) for result in results) == [False, True]


def test_supertonic_cache_identity_is_independent_from_qwen_settings() -> None:
    base = render_payload()
    changed_qwen = {**base, "qwen": {**qwen_settings(), "device": "cpu", "dtype": "float32"}}

    assert QwenTtsService.supertonic_cache_key(changed_qwen) == QwenTtsService.supertonic_cache_key(base)
    assert QwenTtsService.supertonic_cache_key({**base, "supertonicVoiceId": "M2"}) != QwenTtsService.supertonic_cache_key(base)


def test_qwen_failure_falls_back_to_piper_without_crash(tmp_path: Path) -> None:
    service = QwenTtsService(tmp_path, FakePiper(), model_loader=lambda: None)
    result = service.prerender(render_payload())
    assert result["engine"] == "piper"
    assert "fallbackReason" in result
    assert (tmp_path / "tts-cache" / f"{result['cacheKey']}.wav").exists()
    cached = service.prerender(render_payload())
    assert cached["fromCache"] is True
    assert cached["engine"] == "piper"


def test_cached_piper_fallback_is_upgraded_when_qwen_becomes_available(tmp_path: Path) -> None:
    unavailable = QwenTtsService(tmp_path, FakePiper(), model_loader=lambda: None)
    fallback = unavailable.prerender(render_payload())
    assert fallback["engine"] == "piper"

    FakeLoader.loads = []
    FakeLoader.models = {}
    available = QwenTtsService(tmp_path, FakePiper(), FakeLoader)
    upgraded = available.prerender(render_payload())
    assert upgraded["engine"] == "qwen"
    assert upgraded["fromCache"] is False


class OomModel(FakeModel):
    def generate_voice_design(self, **_kwargs: object) -> tuple[list[np.ndarray], int]:
        raise RuntimeError("CUDA out of memory")


class OomLoader:
    @staticmethod
    def from_pretrained(model_id: str, **_kwargs: object) -> OomModel:
        return OomModel(model_id)


def test_vram_error_is_explained(tmp_path: Path) -> None:
    service = QwenTtsService(tmp_path, FakePiper(), OomLoader)
    with pytest.raises(RuntimeError, match="GPU-Speicher"):
        service.prepare_voice({"seriesId": "sample-series", "character": character(), "qwen": qwen_settings()})


def test_explicit_cuda_does_not_silently_fall_back_to_cpu(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_torch = SimpleNamespace(
        cuda=SimpleNamespace(is_available=lambda: False),
        float16=object(),
        float32=object(),
        bfloat16=object(),
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    settings = {**qwen_settings(), "device": "cuda"}

    with pytest.raises(RuntimeError, match="torch.cuda.is_available"):
        QwenTtsService._model_kwargs(settings)


def test_runtime_id_changes_with_device_dtype_and_offload() -> None:
    base = qwen_settings()
    base_id = QwenTtsService._model_runtime_id("clone-model", base)

    assert QwenTtsService._model_runtime_id("clone-model", {**base, "device": "cpu"}) != base_id
    assert QwenTtsService._model_runtime_id("clone-model", {**base, "dtype": "float32"}) != base_id
    assert QwenTtsService._model_runtime_id("clone-model", {**base, "cpuOffload": True}) != base_id
