from __future__ import annotations

import base64
import importlib.util
import io
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Callable

import numpy as np
import soundfile as sf

from sidecar.app.tts.piper_service import PiperTtsService

SUPERTONIC_VOICES = frozenset({"F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"})


class SupertonicTtsService:
    """Long-lived, serialized Supertonic 3 runtime with Piper as last fallback."""

    def __init__(
        self,
        data_root: Path,
        piper: PiperTtsService,
        tts_factory: Callable[..., Any] | None = None,
    ) -> None:
        self.model_dir = data_root / "models" / "supertonic-3"
        self.piper = piper
        self._tts_factory = tts_factory
        self._tts: Any | None = None
        self._styles: dict[str, Any] = {}
        self._runtime_condition = threading.Condition()
        self._runtime_busy = False
        self._realtime_waiters = 0
        self._load_attempted = False
        self._load_error: str | None = None

    @property
    def available(self) -> bool:
        return self._tts_factory is not None or importlib.util.find_spec("supertonic") is not None

    @property
    def loaded(self) -> bool:
        return self._tts is not None

    def warmup(self) -> None:
        if not self.available:
            return
        try:
            self._acquire_runtime_slot({"waitForRuntime": True, "priority": "preload"})
            try:
                self._runtime()
            finally:
                self._release_runtime_slot()
        except Exception as exc:
            self._load_error = str(exc)

    def synthesize(self, payload: dict[str, Any]) -> dict[str, Any]:
        started = time.perf_counter()
        voice_id = self._validated_voice(str(payload.get("supertonicVoiceId", "M1")))
        try:
            self._acquire_runtime_slot(payload)
            try:
                runtime = self._runtime()
                style = self._styles.get(voice_id)
                if style is None:
                    style = runtime.get_voice_style(voice_name=voice_id)
                    self._styles[voice_id] = style
                text = sanitize_supertonic_text(str(payload["text"]))
                text = remove_unsupported_supertonic_characters(runtime, text)
                waveform, _duration = runtime.synthesize(
                    text=text,
                    voice_style=style,
                    total_steps=5,
                    speed=max(0.7, min(2.0, float(payload.get("speed", 1.0)))),
                    lang="de",
                    verbose=False,
                )
                sample_rate = int(runtime.sample_rate)
            finally:
                self._release_runtime_slot()
            audio = np.asarray(waveform, dtype=np.float32).reshape(-1)
            output = io.BytesIO()
            sf.write(output, audio, sample_rate, format="WAV", subtype="PCM_16")
            wav_bytes = output.getvalue()
            return {
                "voiceId": voice_id,
                "wavBase64": base64.b64encode(wav_bytes).decode("ascii"),
                "sampleRate": sample_rate,
                "durationMs": int(len(audio) * 1000 / max(1, sample_rate)),
                "generationMs": int((time.perf_counter() - started) * 1000),
                "engine": "supertonic",
            }
        except Exception as exc:
            result = self.piper.synthesize(
                str(payload["text"]),
                str(payload["voiceId"]),
                float(payload.get("speed", 1.0)),
            )
            result["engine"] = "piper"
            result["fallbackReason"] = str(exc)
            return result

    def _acquire_runtime_slot(self, payload: dict[str, Any]) -> None:
        priority = str(payload.get("priority", ""))
        realtime = priority == "realtime"
        wait_for_runtime = bool(payload.get("waitForRuntime", False)) or realtime
        wait_seconds = max(0.0, float(payload.get("runtimeWaitMs", 350)) / 1000.0) if realtime else None
        deadline = time.monotonic() + wait_seconds if wait_seconds is not None else None
        with self._runtime_condition:
            if realtime:
                self._realtime_waiters += 1
            try:
                while self._runtime_busy or (not realtime and self._realtime_waiters > 0):
                    if not wait_for_runtime:
                        raise RuntimeError("Supertonic 3 wird gerade geladen oder verwendet.")
                    if deadline is None:
                        self._runtime_condition.wait()
                        continue
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise RuntimeError("Supertonic 3 war nicht rechtzeitig verfügbar.")
                    self._runtime_condition.wait(remaining)
                self._runtime_busy = True
            finally:
                if realtime:
                    self._realtime_waiters -= 1

    def _release_runtime_slot(self) -> None:
        with self._runtime_condition:
            self._runtime_busy = False
            self._runtime_condition.notify_all()

    def _runtime(self) -> Any:
        if self._tts is None:
            if self._load_attempted and self._load_error:
                raise RuntimeError(self._load_error)
            self._load_attempted = True
            try:
                factory = self._resolve_factory()
                self.model_dir.mkdir(parents=True, exist_ok=True)
                self._tts = factory(model="supertonic-3", model_dir=self.model_dir, auto_download=True)
            except Exception as exc:
                self._load_error = str(exc)
                raise
        return self._tts

    def _resolve_factory(self) -> Callable[..., Any]:
        if self._tts_factory is not None:
            return self._tts_factory
        try:
            from supertonic import TTS
        except ImportError as exc:
            raise RuntimeError("Supertonic 3 ist nicht installiert.") from exc
        return TTS

    @staticmethod
    def _validated_voice(voice_id: str) -> str:
        return voice_id if voice_id in SUPERTONIC_VOICES else "M1"


def sanitize_supertonic_text(text: str) -> str:
    """Turn common ASS typography into characters accepted by Supertonic 3."""
    normalized = unicodedata.normalize("NFC", text)
    normalized = normalized.translate(str.maketrans({
        "\u00a0": " ",
        "\u2007": " ",
        "\u202f": " ",
        "\u2018": "'",
        "\u2019": "'",
        "\u201a": "'",
        "\u201b": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u201e": '"',
        "\u201f": '"',
        "\u00ab": '"',
        "\u00bb": '"',
        "\u2010": "-",
        "\u2011": "-",
        "\u2012": "-",
        "\u2013": "-",
        "\u2014": "-",
        "\u2015": "-",
        "\u2026": "...",
    }))
    return " ".join(normalized.split())


def remove_unsupported_supertonic_characters(runtime: Any, text: str) -> str:
    """Remove only characters rejected by the loaded model's own Unicode index."""
    processor = getattr(getattr(runtime, "model", None), "text_processor", None)
    validate_text = getattr(processor, "validate_text", None)
    if not callable(validate_text):
        return text

    valid, unsupported = validate_text(text)
    if valid:
        return text
    unsupported_set = set(unsupported)
    sanitized = "".join(char for char in text if char not in unsupported_set)
    return " ".join(sanitized.split())
