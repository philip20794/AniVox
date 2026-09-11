from __future__ import annotations

import base64
import asyncio
import io
import json
import wave
from pathlib import Path

import numpy as np

from sidecar.app.tts.supertonic_service import SupertonicTtsService, sanitize_supertonic_text
from sidecar.app.main import SidecarServer


class FakePiper:
    def synthesize(self, _text: str, voice_id: str, _speed: float) -> dict[str, object]:
        output = io.BytesIO()
        with wave.open(output, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(16_000)
            wav_file.writeframes(np.zeros(1_600, dtype=np.int16).tobytes())
        return {"voiceId": voice_id, "wavBase64": base64.b64encode(output.getvalue()).decode(), "sampleRate": 16_000}


class FakeTts:
    constructions = 0

    def __init__(self, **_kwargs: object) -> None:
        FakeTts.constructions += 1
        self.sample_rate = 44_100
        self.style_loads = 0
        self.last_text: str | None = None

    def get_voice_style(self, voice_name: str) -> str:
        self.style_loads += 1
        return voice_name

    def synthesize(self, **kwargs: object) -> tuple[np.ndarray, np.ndarray]:
        self.last_text = str(kwargs["text"])
        return np.zeros((1, 4_410), dtype=np.float32), np.asarray([0.1])


def test_runtime_and_voice_style_are_reused(tmp_path: Path) -> None:
    FakeTts.constructions = 0
    service = SupertonicTtsService(tmp_path, FakePiper(), FakeTts)
    payload = {"text": "Hallo", "voiceId": "piper", "supertonicVoiceId": "F3", "speed": 1.0}

    first = service.synthesize(payload)
    second = service.synthesize(payload)

    assert first["engine"] == "supertonic"
    assert second["engine"] == "supertonic"
    assert first["voiceId"] == "F3"
    assert FakeTts.constructions == 1
    assert service._tts.style_loads == 1


def test_invalid_voice_is_safely_normalized(tmp_path: Path) -> None:
    service = SupertonicTtsService(tmp_path, FakePiper(), FakeTts)
    result = service.synthesize({"text": "Hallo", "voiceId": "piper", "supertonicVoiceId": "bad", "speed": 1.0})
    assert result["voiceId"] == "M1"


def test_german_ass_typography_is_normalized_before_supertonic_synthesis() -> None:
    assert sanitize_supertonic_text("\u201eDas Schicksal\u201c \u2013 Ankunft\u2026") == '"Das Schicksal" - Ankunft...'


def test_german_quotes_stay_on_supertonic_instead_of_falling_back_to_piper(tmp_path: Path) -> None:
    service = SupertonicTtsService(tmp_path, FakePiper(), FakeTts)
    result = service.synthesize({
        "text": "\u201eDas Schicksal im Wandel. Ankunft der Whitebeard-Piratenbande\u201c.",
        "voiceId": "piper",
        "supertonicVoiceId": "F2",
        "speed": 1.0,
    })

    assert result["engine"] == "supertonic"
    assert service._tts.last_text == '"Das Schicksal im Wandel. Ankunft der Whitebeard-Piratenbande".'


def test_piper_is_the_last_fallback(tmp_path: Path) -> None:
    def broken_factory(**_kwargs: object) -> object:
        raise RuntimeError("model unavailable")

    service = SupertonicTtsService(tmp_path, FakePiper(), broken_factory)
    result = service.synthesize({"text": "Hallo", "voiceId": "piper", "supertonicVoiceId": "F1", "speed": 1.0})
    assert result["engine"] == "piper"
    assert result["voiceId"] == "piper"
    assert result["fallbackReason"] == "model unavailable"


def test_realtime_supertonic_uses_piper_when_a_preload_keeps_the_runtime_busy(tmp_path: Path) -> None:
    service = SupertonicTtsService(tmp_path, FakePiper(), FakeTts)
    service._acquire_runtime_slot({"waitForRuntime": True, "priority": "preload"})
    try:
        result = service.synthesize({
            "text": "Hallo", "voiceId": "piper", "supertonicVoiceId": "F1", "speed": 1.0,
            "priority": "realtime", "runtimeWaitMs": 1,
        })
    finally:
        service._release_runtime_slot()

    assert result["engine"] == "piper"
    assert "nicht rechtzeitig" in str(result["fallbackReason"])


def test_realtime_supertonic_does_not_wait_for_qwen_lock() -> None:
    class FakeSocket:
        def __init__(self) -> None:
            self.messages: list[str] = []

        async def send(self, message: str) -> None:
            self.messages.append(message)

    class ImmediateSupertonic:
        @staticmethod
        def synthesize(_payload: dict[str, object]) -> dict[str, object]:
            return {
                "voiceId": "F1", "wavBase64": "", "sampleRate": 44_100,
                "durationMs": 0, "generationMs": 1, "engine": "supertonic"
            }

    async def scenario() -> None:
        server = object.__new__(SidecarServer)
        server.qwen_lock = asyncio.Lock()
        server.supertonic_tts = ImmediateSupertonic()
        socket = FakeSocket()
        await server.qwen_lock.acquire()
        try:
            await asyncio.wait_for(server.handle_message(socket, {
                "id": "realtime-1",
                "type": "tts.synthesize",
                "payload": {"engine": "supertonic", "text": "Hallo", "voiceId": "piper"},
            }), timeout=0.2)
        finally:
            server.qwen_lock.release()

        response = json.loads(socket.messages[0])
        assert response["type"] == "tts.audio"
        assert response["payload"]["engine"] == "supertonic"

    asyncio.run(scenario())
