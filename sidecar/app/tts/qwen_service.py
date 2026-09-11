from __future__ import annotations

import base64
from contextlib import ExitStack
import gc
import hashlib
import importlib.util
import json
import logging
import threading
import time
import wave
from pathlib import Path
from typing import Any, Callable

import numpy as np
import soundfile as sf

from sidecar.app.tts.piper_service import PiperTtsService
from sidecar.app.tts.supertonic_service import SupertonicTtsService

NEUTRAL_REFERENCE_TEXT = (
    "Guten Morgen. Heute ist ein ruhiger Tag, und wir sprechen klar, freundlich und ganz natürlich miteinander."
)
MAX_AUTOMATIC_BATCH_SIZE = 4


class QwenTtsService:
    """Lazy Qwen3-TTS VoiceDesign -> reusable Base voice-clone renderer."""

    def __init__(
        self,
        data_root: Path,
        piper: PiperTtsService,
        model_loader: Callable[..., Any] | None = None,
        supertonic: SupertonicTtsService | None = None,
    ) -> None:
        self.data_root = data_root
        self.cache_root = data_root / "tts-cache"
        self.reference_root = data_root / "series"
        self.piper = piper
        self.supertonic = supertonic
        self._model_loader = model_loader
        self._design_model: Any | None = None
        self._design_model_id: str | None = None
        self._clone_models: dict[str, Any] = {}
        self._clone_prompts: dict[str, Any] = {}
        self._automatic_batch_limits: dict[str, int] = {}
        # Different Qwen and Supertonic jobs may run in parallel, but two late
        # owners of the same cache key must never both synthesize it. A bounded
        # striped lock table keeps that guarantee without growing per episode.
        self._cache_locks = tuple(threading.Lock() for _ in range(64))

    @property
    def available(self) -> bool:
        if self._model_loader is not None:
            return hasattr(self._model_loader, "from_pretrained")
        return importlib.util.find_spec("qwen_tts") is not None

    def prepare_voice(self, payload: dict[str, Any]) -> dict[str, Any]:
        started = time.perf_counter()
        character = payload["character"]
        qwen = payload["qwen"]
        reference_path = self._reference_path(str(payload["seriesId"]), str(character["characterId"]))
        metadata_path = reference_path.with_suffix(".json")
        metadata = self._read_json(metadata_path)
        voice_description = str(character["voiceProfile"]["voiceDescription"])
        reference_speed = self._reference_speed(payload.get("referenceSpeed", 1.0))
        voice_design_instruction = self._voice_design_instruction(voice_description, reference_speed)
        model_id = str(qwen["voiceDesignModel"])
        if (
            reference_path.exists()
            and metadata.get("model") == model_id
            and metadata.get("modelRevision") == qwen.get("modelRevision")
            and metadata.get("voiceDescription") == voice_description
            and metadata.get("referenceSpeed") == reference_speed
            and metadata.get("voiceDesignInstruction") == voice_design_instruction
        ):
            return {"characterId": character["characterId"], "prepared": True, "fromCache": True, "generationMs": 0}
        if not bool(qwen.get("enabled", True)):
            raise RuntimeError("Qwen3-TTS ist in den Einstellungen deaktiviert.")

        model = self._load_design_model(model_id, qwen)
        try:
            wavs, sample_rate = model.generate_voice_design(
                text=NEUTRAL_REFERENCE_TEXT,
                language="German",
                instruct=voice_design_instruction,
            )
            audio = self._first_audio(wavs)
            reference_path.parent.mkdir(parents=True, exist_ok=True)
            self._write_wav_atomic(reference_path, audio, int(sample_rate))
            self._write_json(
                metadata_path,
                {
                    "characterId": character["characterId"],
                    "model": model_id,
                    "modelRevision": qwen.get("modelRevision"),
                    "referenceText": NEUTRAL_REFERENCE_TEXT,
                    "voiceDescription": voice_description,
                    "referenceSpeed": reference_speed,
                    "voiceDesignInstruction": voice_design_instruction,
                },
            )
            return {
                "characterId": character["characterId"],
                "prepared": True,
                "fromCache": False,
                "generationMs": int((time.perf_counter() - started) * 1000),
            }
        except RuntimeError as exc:
            if "out of memory" in str(exc).lower():
                raise RuntimeError(
                    "Qwen VoiceDesign passt nicht in den verfügbaren GPU-Speicher. Wähle CPU oder ein kleineres Modell."
                ) from exc
            raise

    def release_voice_design(self) -> dict[str, bool]:
        if self._design_model is None:
            return {"released": True}
        self._design_model = None
        self._design_model_id = None
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass
        return {"released": True}

    def prerender_batch(self, payloads: list[dict[str, Any]]) -> dict[str, Any]:
        """Render a conservative automatically-sized Qwen batch.

        The caller may offer up to ``MAX_AUTOMATIC_BATCH_SIZE`` jobs. The
        service consumes only the number that is safe for the configured
        runtime and reports that choice so the UI can expose it.
        """
        offered = payloads[:MAX_AUTOMATIC_BATCH_SIZE]
        if not offered:
            return {"items": [], "batchSize": 1, "automatic": True, "device": "cpu"}

        settings = dict(offered[0].get("qwen") or {})
        batch_size, device = self._automatic_batch_size(settings, offered)
        selected = offered[:batch_size]
        lock_indices = sorted({int(self.cache_key(payload)[:8], 16) % len(self._cache_locks) for payload in selected})
        with ExitStack() as stack:
            for index in lock_indices:
                stack.enter_context(self._cache_locks[index])
            items, effective_batch_size = self._prerender_batch_locked(selected)
        return {
            "items": items,
            "batchSize": effective_batch_size,
            "automatic": True,
            "device": device,
        }

    def _prerender_batch_locked(self, payloads: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
        results: list[dict[str, Any] | None] = [None] * len(payloads)
        missing: list[tuple[int, dict[str, Any]]] = []
        for index, payload in enumerate(payloads):
            cached = self._cached_result(payload, self.cache_key(payload))
            if cached is not None:
                results[index] = cached
            else:
                missing.append((index, payload))

        qwen_jobs: list[tuple[int, dict[str, Any]]] = []
        for index, payload in missing:
            if bool(payload.get("qwen", {}).get("enabled", True)) and payload.get("character"):
                qwen_jobs.append((index, payload))
            else:
                results[index] = self._render_and_store_fallback(payload, None)

        effective_batch_size = max(1, len(payloads))
        if qwen_jobs:
            started = time.perf_counter()
            rendered, rendered_batch_size = self._render_qwen_batch_resilient([payload for _, payload in qwen_jobs])
            if rendered_batch_size < len(qwen_jobs):
                effective_batch_size = rendered_batch_size
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            successful_count = max(1, sum(not isinstance(value, Exception) for value in rendered))
            generation_ms = max(0, elapsed_ms // successful_count)
            for (index, payload), value in zip(qwen_jobs, rendered):
                if isinstance(value, Exception):
                    results[index] = self._render_and_store_fallback(payload, value)
                    continue
                audio, sample_rate = value
                results[index] = self._store_qwen_result(payload, audio, sample_rate, generation_ms)

        if any(result is None for result in results):
            raise RuntimeError("Qwen-Batch lieferte nicht für alle Sprachzeilen ein Ergebnis.")
        return [result for result in results if result is not None], effective_batch_size

    def _render_qwen_batch_resilient(
        self, payloads: list[dict[str, Any]]
    ) -> tuple[list[tuple[np.ndarray, int] | Exception], int]:
        try:
            return self._render_qwen_batch(payloads), max(1, len(payloads))
        except Exception as exc:
            if "out of memory" in str(exc).lower() and payloads:
                settings = payloads[0]["qwen"]
                runtime_id = self._model_runtime_id(str(settings["voiceCloneModel"]), settings)
                reduced_limit = max(1, len(payloads) // 2)
                current_limit = self._automatic_batch_limits.get(runtime_id, MAX_AUTOMATIC_BATCH_SIZE)
                self._automatic_batch_limits[runtime_id] = min(current_limit, reduced_limit)
            if len(payloads) == 1:
                return [exc], 1
            self._clear_cuda_cache()
            midpoint = max(1, len(payloads) // 2)
            left, left_size = self._render_qwen_batch_resilient(payloads[:midpoint])
            right, right_size = self._render_qwen_batch_resilient(payloads[midpoint:])
            return left + right, max(left_size, right_size)

    def prerender(self, payload: dict[str, Any]) -> dict[str, Any]:
        cache_key = self.cache_key(payload)
        with self._cache_lock_for(cache_key):
            return self._prerender_locked(payload)

    def _prerender_locked(self, payload: dict[str, Any]) -> dict[str, Any]:
        started = time.perf_counter()
        cache_key = self.cache_key(payload)
        cached = self._cached_result(payload, cache_key)
        if cached is not None:
            return cached

        if bool(payload.get("qwen", {}).get("enabled", True)) and payload.get("character"):
            try:
                audio, sample_rate = self._render_qwen(payload)
                return self._store_qwen_result(
                    payload, audio, sample_rate, int((time.perf_counter() - started) * 1000)
                )
            except Exception as exc:
                return self._render_and_store_fallback(payload, exc, started)
        else:
            return self._render_and_store_fallback(payload, None, started)

    def _cached_result(self, payload: dict[str, Any], cache_key: str) -> dict[str, Any] | None:
        target = self.cache_root / f"{cache_key}.wav"
        if not target.exists():
            return None
        metadata = self._read_json(target.with_suffix(".json"))
        cached_engine = str(metadata.get("engine", "piper"))
        qwen_requested = bool(payload.get("qwen", {}).get("enabled", True)) and bool(payload.get("character"))
        # A cached fallback must not permanently mask the real character voice
        # after Qwen is installed or repaired.
        if qwen_requested and cached_engine != "qwen" and self.available:
            return None
        duration_ms, sample_rate = wav_file_duration(target)
        result = self._render_result(payload, cache_key, cached_engine, duration_ms, sample_rate, 0, True)
        result["voiceId"] = str(metadata.get("voiceId", result["voiceId"]))
        if metadata.get("fallbackReason"):
            result["fallbackReason"] = str(metadata["fallbackReason"])
        return result

    def _store_qwen_result(
        self, payload: dict[str, Any], audio: np.ndarray, sample_rate: int, generation_ms: int
    ) -> dict[str, Any]:
        cache_key = self.cache_key(payload)
        target = self.cache_root / f"{cache_key}.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        self._write_wav_atomic(target, audio, sample_rate)
        duration_ms = int(audio.size * 1000 / max(1, sample_rate))
        result = self._render_result(
            payload, cache_key, "qwen", duration_ms, sample_rate, generation_ms, False
        )
        result["voiceId"] = self._qwen_voice_id(payload)
        self._write_json(target.with_suffix(".json"), {
            "engine": "qwen",
            "voiceId": result["voiceId"],
            "seriesId": payload.get("seriesId"),
            "fallbackReason": None,
        })
        return result

    def _render_and_store_fallback(
        self, payload: dict[str, Any], qwen_error: Exception | None, started: float | None = None
    ) -> dict[str, Any]:
        started = started if started is not None else time.perf_counter()
        cache_key = self.cache_key(payload)
        target = self.cache_root / f"{cache_key}.wav"
        fallback = self._render_fallback(payload)
        wav_bytes = base64.b64decode(str(fallback["wavBase64"]))
        target.parent.mkdir(parents=True, exist_ok=True)
        self._write_bytes_atomic(target, wav_bytes)
        duration_ms, sample_rate = wav_file_duration(target)
        result = self._render_result(
            payload,
            cache_key,
            str(fallback["engine"]),
            duration_ms,
            sample_rate,
            int((time.perf_counter() - started) * 1000),
            False,
        )
        result["voiceId"] = str(fallback["voiceId"])
        if qwen_error is not None:
            result["fallbackReason"] = str(qwen_error)
        self._write_json(target.with_suffix(".json"), {
            "engine": result["engine"],
            "voiceId": result["voiceId"],
            "seriesId": payload.get("seriesId"),
            "fallbackReason": result.get("fallbackReason"),
        })
        return result

    def prerender_supertonic(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Persist a separate fast fallback cache without touching HQ audio."""
        cache_key = self.supertonic_cache_key(payload)
        with self._cache_lock_for(cache_key):
            return self._prerender_supertonic_locked(payload, cache_key)

    def _prerender_supertonic_locked(self, payload: dict[str, Any], cache_key: str) -> dict[str, Any]:
        started = time.perf_counter()
        target = self.cache_root / f"{cache_key}.wav"
        metadata_path = target.with_suffix(".json")
        if target.exists():
            duration_ms, sample_rate = wav_file_duration(target)
            result = self._render_result(payload, cache_key, "supertonic", duration_ms, sample_rate, 0, True)
            result["voiceId"] = str(self._read_json(metadata_path).get("voiceId", payload.get("supertonicVoiceId", "M1")))
            return result
        if self.supertonic is None:
            raise RuntimeError("Supertonic 3 ist nicht verfügbar.")
        result = self.supertonic.synthesize({
            "text": payload["text"], "voiceId": payload["fallbackVoiceId"],
            "supertonicVoiceId": payload.get("supertonicVoiceId", "M1"), "speed": payload.get("speed", 1.0),
            "waitForRuntime": True, "priority": "preload",
        })
        if result.get("engine") != "supertonic":
            raise RuntimeError(str(result.get("fallbackReason", "Supertonic 3 konnte kein Audio erzeugen.")))
        target.parent.mkdir(parents=True, exist_ok=True)
        self._write_bytes_atomic(target, base64.b64decode(str(result["wavBase64"])))
        duration_ms, sample_rate = wav_file_duration(target)
        prepared = self._render_result(payload, cache_key, "supertonic", duration_ms, sample_rate, int((time.perf_counter() - started) * 1000), False)
        prepared["voiceId"] = str(result["voiceId"])
        self._write_json(metadata_path, {
            "engine": "supertonic",
            "voiceId": prepared["voiceId"],
            "seriesId": payload.get("seriesId"),
        })
        return prepared

    def _render_qwen(self, payload: dict[str, Any]) -> tuple[np.ndarray, int]:
        return self._render_qwen_batch([payload])[0]

    def _render_qwen_batch(self, payloads: list[dict[str, Any]]) -> list[tuple[np.ndarray, int]]:
        if not payloads:
            return []
        first_payload = payloads[0]
        qwen = first_payload["qwen"]
        model_id = str(qwen["voiceCloneModel"])
        for payload in payloads:
            if self._model_runtime_id(str(payload["qwen"]["voiceCloneModel"]), payload["qwen"]) != self._model_runtime_id(model_id, qwen):
                raise RuntimeError("Ein Qwen-Batch darf nur eine Modellkonfiguration enthalten.")
            self.prepare_voice({
                "seriesId": str(payload["seriesId"]),
                "character": payload["character"],
                "qwen": payload["qwen"],
                "referenceSpeed": payload.get("referenceSpeed", 1.0),
            })
        # Missing references have now been generated. Keep only the Base model
        # resident while cloning so automatic batching has predictable VRAM.
        self.release_voice_design()
        model = self._load_clone_model(model_id, qwen)
        prompts = [self._clone_prompt(model, payload) for payload in payloads]
        texts = [str(payload["text"]) for payload in payloads]
        wavs, sample_rate = model.generate_voice_clone(
            text=texts,
            language=["German"] * len(payloads),
            voice_clone_prompt=prompts,
        )
        if not isinstance(wavs, (list, tuple)) or len(wavs) != len(payloads):
            raise RuntimeError("Qwen3-TTS hat eine unvollständige Audio-Batchantwort erzeugt.")
        return [
            (
                self._apply_gain(np.asarray(wav, dtype=np.float32).reshape(-1), str(payload.get("performance", {}).get("volume", "normal"))),
                int(sample_rate),
            )
            for payload, wav in zip(payloads, wavs)
        ]

    def _clone_prompt(self, model: Any, payload: dict[str, Any]) -> Any:
        qwen = payload["qwen"]
        model_id = str(qwen["voiceCloneModel"])
        speaker_id = self._qwen_voice_id(payload)
        series_id = str(payload["seriesId"])
        reference_path = self._reference_path(series_id, speaker_id)

        prompt_fingerprint = hashlib.sha256(json.dumps({
            "runtime": self._model_runtime_id(model_id, qwen),
            "voiceProfile": (payload.get("character") or {}).get("voiceProfile"),
            "referenceSpeed": self._reference_speed(payload.get("referenceSpeed", 1.0)),
            "voiceDesignModel": qwen.get("voiceDesignModel"),
        }, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
        prompt_key = f"{series_id}|{speaker_id}|{prompt_fingerprint}"
        prompt = self._clone_prompts.get(prompt_key)
        if prompt is None:
            reference_audio, reference_rate = sf.read(reference_path, dtype="float32")
            created_prompt = model.create_voice_clone_prompt(
                ref_audio=(reference_audio, reference_rate),
                ref_text=NEUTRAL_REFERENCE_TEXT,
            )
            # Qwen returns one prompt item per reference. Each AniVox speaker
            # reference is scalar, so keep the item itself; the batch call
            # below then receives one prompt item per subtitle line.
            if isinstance(created_prompt, list):
                if len(created_prompt) != 1:
                    raise RuntimeError("Qwen3-TTS hat eine unerwartete Anzahl Referenz-Prompts erzeugt.")
                prompt = created_prompt[0]
            else:
                prompt = created_prompt
            self._clone_prompts[prompt_key] = prompt
        return prompt

    def _render_piper(self, payload: dict[str, Any]) -> tuple[bytes, int]:
        result = self.piper.synthesize(str(payload["text"]), str(payload["fallbackVoiceId"]), float(payload.get("speed", 1.0)))
        return base64.b64decode(str(result["wavBase64"])), int(result["sampleRate"])

    def _render_fallback(self, payload: dict[str, Any]) -> dict[str, Any]:
        if self.supertonic is not None:
            return self.supertonic.synthesize({
                "text": payload["text"],
                "voiceId": payload["fallbackVoiceId"],
                "supertonicVoiceId": payload.get("supertonicVoiceId", "M1"),
                "speed": payload.get("speed", 1.0),
                "waitForRuntime": True,
                "priority": "preload",
            })
        result = self.piper.synthesize(
            str(payload["text"]), str(payload["fallbackVoiceId"]), float(payload.get("speed", 1.0))
        )
        result["engine"] = "piper"
        return result

    def _load_design_model(self, model_id: str, settings: dict[str, Any]) -> Any:
        runtime_id = self._model_runtime_id(model_id, settings)
        if self._design_model is None or self._design_model_id != runtime_id:
            self._design_model = self._resolve_model_loader().from_pretrained(model_id, **self._model_kwargs(settings))
            self._design_model_id = runtime_id
        return self._design_model

    def _load_clone_model(self, model_id: str, settings: dict[str, Any]) -> Any:
        runtime_id = self._model_runtime_id(model_id, settings)
        cached = self._clone_models.get(runtime_id)
        if cached is not None:
            return cached
        self.release_voice_design()
        model = self._resolve_model_loader().from_pretrained(model_id, **self._model_kwargs(settings))
        self._clone_models[runtime_id] = model
        return model

    @staticmethod
    def _model_runtime_id(model_id: str, settings: dict[str, Any]) -> str:
        runtime_settings = {
            "revision": settings.get("modelRevision"),
            "device": settings.get("device", "auto"),
            "dtype": settings.get("dtype", "auto"),
            "cpuOffload": bool(settings.get("cpuOffload", False)),
        }
        fingerprint = hashlib.sha256(
            json.dumps(runtime_settings, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()[:16]
        return f"{model_id}@{fingerprint}"

    def _resolve_model_loader(self) -> Any:
        if self._model_loader is not None:
            return self._model_loader
        try:
            from qwen_tts import Qwen3TTSModel
        except ImportError as exc:
            raise RuntimeError("Qwen3-TTS ist nicht installiert. Installiere das optionale Paket 'qwen-tts'.") from exc
        # Transformers meldet hier lediglich, dass es intern EOS als Padding
        # verwendet. Das ist für Qwen3-TTS korrekt, aber kein Laufzeitfehler.
        logging.getLogger("transformers.generation.utils").setLevel(logging.ERROR)
        return Qwen3TTSModel

    def _automatic_batch_size(
        self,
        settings: dict[str, Any], payloads: list[dict[str, Any]]
    ) -> tuple[int, str]:
        requested_device = str(settings.get("device", "auto"))
        if requested_device == "cpu":
            return 1, "cpu"
        try:
            import torch

            if not torch.cuda.is_available():
                return 1, "cpu"
            total_gib = float(torch.cuda.get_device_properties(0).total_memory) / (1024 ** 3)
            if total_gib < 8:
                batch_size = 1
            elif total_gib < 16:
                batch_size = 2
            elif total_gib < 24:
                batch_size = 3
            else:
                batch_size = MAX_AUTOMATIC_BATCH_SIZE
            if bool(settings.get("cpuOffload", False)):
                batch_size = min(batch_size, 2)
            longest_text = max((len(str(payload.get("text", ""))) for payload in payloads), default=0)
            if longest_text > 240:
                batch_size = 1
            elif longest_text > 140:
                batch_size = min(batch_size, 2)
            model_id = str(settings.get("voiceCloneModel", ""))
            runtime_id = self._model_runtime_id(model_id, settings)
            batch_size = min(batch_size, self._automatic_batch_limits.get(runtime_id, MAX_AUTOMATIC_BATCH_SIZE))
            return max(1, min(MAX_AUTOMATIC_BATCH_SIZE, batch_size)), "cuda"
        except Exception:
            return 1, "cpu"

    @staticmethod
    def _clear_cuda_cache() -> None:
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    @staticmethod
    def _model_kwargs(settings: dict[str, Any]) -> dict[str, Any]:
        device = str(settings.get("device", "auto"))
        dtype = str(settings.get("dtype", "auto"))
        if device not in {"auto", "cuda", "cpu"}:
            raise RuntimeError(f"Das konfigurierte Qwen-Gerät '{device}' ist ungültig.")
        kwargs: dict[str, Any] = {"device_map": "cpu"}
        cuda_available = False
        try:
            import torch

            cuda_available = bool(torch.cuda.is_available())
            resolved_device = "cuda:0" if device in {"auto", "cuda"} and cuda_available else "cpu"
            resolved_dtype = dtype
            if dtype == "auto":
                supports_bfloat16 = bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)()) if cuda_available else False
                resolved_dtype = "bfloat16" if supports_bfloat16 else "float16" if resolved_device.startswith("cuda") else "float32"
            kwargs = {"device_map": resolved_device}
            kwargs["dtype"] = getattr(torch, resolved_dtype)
        except ImportError as exc:
            if dtype != "auto":
                raise RuntimeError(f"Der konfigurierte Qwen-dtype '{dtype}' ist nicht verfügbar.") from exc
        if device == "cuda" and not cuda_available:
            raise RuntimeError(
                "CUDA / GPU wurde ausgewählt, aber torch.cuda.is_available() ist False. "
                "Prüfe den NVIDIA-Treiber und ob in der von AniVox verwendeten Python-Umgebung "
                "eine CUDA-fähige PyTorch-Version installiert ist."
            )
        if bool(settings.get("cpuOffload", False)):
            if cuda_available and device != "cpu":
                kwargs["device_map"] = "auto"
                kwargs["max_memory"] = {0: "3500MiB", "cpu": "10GiB"}
        if settings.get("modelRevision"):
            kwargs["revision"] = str(settings["modelRevision"])
        return kwargs

    @staticmethod
    def _first_audio(wavs: Any) -> np.ndarray:
        if not isinstance(wavs, (list, tuple)) or not wavs:
            raise RuntimeError("Qwen3-TTS hat keine Audiodaten erzeugt.")
        return np.asarray(wavs[0], dtype=np.float32).reshape(-1)

    @staticmethod
    def _apply_gain(audio: np.ndarray, volume: str) -> np.ndarray:
        gains = {"whisper": 0.55, "soft": 0.75, "normal": 1.0, "loud": 1.12, "shout": 1.2}
        return np.clip(audio * gains.get(volume, 1.0), -1.0, 1.0)

    @staticmethod
    def _reference_speed(value: object) -> float:
        try:
            speed = float(value)
        except (TypeError, ValueError):
            speed = 1.0
        return round(max(0.8, min(1.6, speed)), 2)

    @staticmethod
    def _voice_design_instruction(voice_description: str, reference_speed: float) -> str:
        if reference_speed >= 1.1:
            tempo_instruction = "Speak slightly faster than normal."
        elif reference_speed > 1.02:
            tempo_instruction = "Speak a little faster than normal."
        elif reference_speed <= 0.9:
            tempo_instruction = "Speak slightly slower than normal."
        elif reference_speed < 0.98:
            tempo_instruction = "Speak a little slower than normal."
        else:
            tempo_instruction = "Speak at a natural, normal pace."
        return f"{voice_description} {tempo_instruction}"

    @staticmethod
    def cache_key(payload: dict[str, Any]) -> str:
        qwen_settings = dict(payload.get("qwen") or {})
        relevant = {
            "schemaVersion": 4,
            "seriesId": payload.get("seriesId"),
            "text": payload.get("text"),
            # A neutral Qwen voice may render a line whose real speaker is
            # unknown. Known speakers retain their existing cache identity.
            "speakerId": payload.get("qwenVoiceId") or payload.get("speakerId"),
            "voiceProfile": (payload.get("character") or {}).get("voiceProfile"),
            "voiceProfileVersion": 1,
            "qwenModel": payload.get("qwen", {}).get("voiceCloneModel"),
            "qwenRevision": payload.get("qwen", {}).get("modelRevision"),
            "qwenSettings": qwen_settings,
            "fallbackVoiceId": payload.get("fallbackVoiceId"),
            "supertonicVoiceId": payload.get("supertonicVoiceId"),
            "speed": payload.get("speed"),
            "referenceSpeed": payload.get("referenceSpeed"),
            "performance": payload.get("performance"),
            "language": payload.get("language"),
            # Retained as a payload discriminator; generated Qwen clone audio
            # is no longer stretched to fit this subtitle window.
            "availableDurationMs": payload.get("availableDurationMs"),
        }
        return hashlib.sha256(json.dumps(relevant, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()

    @staticmethod
    def _qwen_voice_id(payload: dict[str, Any]) -> str:
        voice_id = payload.get("qwenVoiceId") or payload.get("speakerId")
        if not voice_id:
            raise RuntimeError("Qwen-Voice-ID fehlt.")
        return str(voice_id)

    @staticmethod
    def supertonic_cache_key(payload: dict[str, Any]) -> str:
        # Supertonic is an independent pipeline. Its cache identity must not
        # change when an unrelated Qwen model/device setting changes.
        relevant = {
            "schemaVersion": 1,
            "engine": "supertonic-3",
            "text": payload.get("text"),
            "voiceId": payload.get("supertonicVoiceId"),
            "speed": payload.get("speed"),
            "language": payload.get("language"),
        }
        return hashlib.sha256(json.dumps(relevant, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()

    def _cache_lock_for(self, cache_key: str) -> threading.Lock:
        return self._cache_locks[int(cache_key[:8], 16) % len(self._cache_locks)]

    def _reference_path(self, series_id: str, character_id: str) -> Path:
        safe_series = safe_id(series_id)
        safe_character = safe_id(character_id)
        return self.reference_root / safe_series / "characters" / safe_character / "reference.wav"

    @staticmethod
    def _write_json(path: Path, value: dict[str, Any]) -> None:
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)

    @staticmethod
    def _write_wav_atomic(path: Path, audio: np.ndarray, sample_rate: int) -> None:
        temporary = path.with_suffix(path.suffix + ".tmp")
        sf.write(temporary, audio, sample_rate, format="WAV", subtype="PCM_16")
        temporary.replace(path)

    @staticmethod
    def _write_bytes_atomic(path: Path, value: bytes) -> None:
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_bytes(value)
        temporary.replace(path)

    @staticmethod
    def _read_json(path: Path) -> dict[str, Any]:
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
            return value if isinstance(value, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    @staticmethod
    def _render_result(
        payload: dict[str, Any], cache_key: str, engine: str, duration_ms: int, sample_rate: int,
        generation_ms: int, from_cache: bool
    ) -> dict[str, Any]:
        available = max(1, int(payload.get("availableDurationMs", 1)))
        warning = None
        if duration_ms > available * 1.25:
            warning = f"Audio ist {duration_ms - available} ms länger als das Untertitelfenster."
        return {
            "cacheKey": cache_key,
            "engine": engine,
            "voiceId": str(payload.get("qwenVoiceId") or payload.get("speakerId") or payload["fallbackVoiceId"]),
            "speakerId": payload.get("speakerId"),
            "sampleRate": sample_rate,
            "durationMs": duration_ms,
            "generationMs": generation_ms,
            "fromCache": from_cache,
            "timingWarning": warning,
        }


def safe_id(value: str) -> str:
    normalized = "".join(char.lower() if char.isalnum() or char in "-_" else "-" for char in value).strip("-")
    return normalized or hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def wav_file_duration(path: Path) -> tuple[int, int]:
    with wave.open(str(path), "rb") as wav_file:
        return int(wav_file.getnframes() * 1000 / wav_file.getframerate()), wav_file.getframerate()
