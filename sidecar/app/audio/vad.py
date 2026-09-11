from __future__ import annotations

from pathlib import Path

import numpy as np


class VoiceActivityDetector:
    def __init__(self, model_path: Path | None, sample_rate: int = 16_000) -> None:
        self.model_path = model_path
        self.sample_rate = sample_rate
        # The bundled/current Silero VAD model used by sherpa-onnx expects
        # 576 samples per call at 16 kHz. Passing 512 causes sherpa-onnx to
        # abort the whole sidecar process instead of raising an exception.
        self.window_size = 576
        self.model_window_size = 512
        self.model = None
        self.threshold = 0.45
        self.min_silence_duration = 0.22
        self.min_speech_duration = 0.25
        self.energy_threshold = 0.012

        if model_path and model_path.exists():
            try:
                import sherpa_onnx

                config = sherpa_onnx.VadModelConfig()
                config.sample_rate = sample_rate
                config.num_threads = 1
                config.provider = "cpu"
                config.silero_vad.model = str(model_path)
                config.silero_vad.threshold = self.threshold
                config.silero_vad.min_silence_duration = self.min_silence_duration
                config.silero_vad.min_speech_duration = self.min_speech_duration
                config.silero_vad.window_size = self.model_window_size
                self.model = sherpa_onnx.VadModel.create(config)
            except Exception:
                self.model = None

    @property
    def available(self) -> bool:
        return self.model is not None

    def is_speech(self, frame: np.ndarray) -> bool:
        if self.model is not None:
            padded = frame.astype(np.float32, copy=False)
            if padded.size < self.window_size:
                padded = np.pad(padded, (0, self.window_size - padded.size)).astype(np.float32, copy=False)
            return bool(self.model.is_speech(padded[: self.window_size]))

        rms = float(np.sqrt(np.mean(frame * frame))) if frame.size else 0.0
        return rms >= self.energy_threshold
