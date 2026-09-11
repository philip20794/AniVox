from __future__ import annotations

import io
import time
import unicodedata
import wave
from pathlib import Path
from threading import Lock

from sidecar.app.audio.format import wav_to_base64
from sidecar.app.models.model_manager import ModelManager
from piper.config import SynthesisConfig


class PiperTtsService:
    def __init__(self, model_manager: ModelManager) -> None:
        self.model_manager = model_manager
        self._voices: dict[str, object] = {}
        self._synthesis_lock = Lock()

    def synthesize(self, text: str, voice_id: str, speed: float) -> dict[str, object]:
        with self._synthesis_lock:
            return self._synthesize_locked(text, voice_id, speed)

    def _synthesize_locked(self, text: str, voice_id: str, speed: float) -> dict[str, object]:
        started = time.perf_counter()
        voice = self._load_voice(voice_id)
        length_scale = max(0.55, min(1.4, 1.0 / max(0.8, min(1.6, speed))))
        wav_io = io.BytesIO()
        chunks = list(voice.synthesize(sanitize_piper_text(text), SynthesisConfig(length_scale=length_scale)))
        if not chunks:
            raise RuntimeError("Piper hat keine Audiodaten erzeugt.")

        with wave.open(wav_io, "wb") as wav_file:
            first = chunks[0]
            wav_file.setframerate(first.sample_rate)
            wav_file.setsampwidth(first.sample_width)
            wav_file.setnchannels(first.sample_channels)
            for chunk in chunks:
                wav_file.writeframes(chunk.audio_int16_bytes)

        wav_bytes = wav_io.getvalue()
        duration_ms, sample_rate = wav_duration(wav_bytes)
        return {
            "voiceId": voice_id,
            "wavBase64": wav_to_base64(wav_bytes),
            "sampleRate": sample_rate,
            "durationMs": duration_ms,
            "generationMs": int((time.perf_counter() - started) * 1000),
        }

    def _load_voice(self, voice_id: str) -> object:
        if voice_id in self._voices:
            return self._voices[voice_id]

        paths = self.model_manager.piper_voice_paths(voice_id)
        if not paths:
            raise FileNotFoundError(f"Piper-Stimme fehlt: {voice_id}")

        model_path, config_path = paths
        try:
            from piper.voice import PiperVoice
        except Exception as exc:
            raise RuntimeError("piper-tts Python-Paket ist nicht verfügbar.") from exc

        voice = PiperVoice.load(str(model_path), config_path=str(config_path))
        self._voices[voice_id] = voice
        return voice


def wav_duration(wav_bytes: bytes) -> tuple[int, int]:
    with wave.open(io.BytesIO(wav_bytes), "rb") as wav_file:
        frames = wav_file.getnframes()
        sample_rate = wav_file.getframerate()
    return int(frames * 1000 / sample_rate), sample_rate


def sanitize_piper_text(text: str) -> str:
    """Keep composed German characters but remove unsupported combining marks."""
    normalized = unicodedata.normalize("NFC", text)
    return "".join(char for char in normalized if unicodedata.category(char) != "Mn")
