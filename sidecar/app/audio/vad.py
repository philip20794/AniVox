from __future__ import annotations

from pathlib import Path

import numpy as np


class VoiceActivityDetector:
    def __init__(self, model_path: Path | None, sample_rate: int = 16_000) -> None:
        self.model_path = model_path
        self.sample_rate = sample_rate
        self.model = None
        self.energy_threshold = 0.012

        if model_path and model_path.exists():
            try:
                import sherpa_onnx

                config = sherpa_onnx.VadModelConfig()
                config.sample_rate = sample_rate
                config.num_threads = 1
                config.provider = "cpu"
                config.silero_vad.model = str(model_path)
                config.silero_vad.threshold = 0.45
                config.silero_vad.min_silence_duration = 0.22
                config.silero_vad.min_speech_duration = 0.25
                config.silero_vad.window_size = 512
                self.model = sherpa_onnx.VadModel.create(config)
            except Exception:
                self.model = None

    @property
    def available(self) -> bool:
        return self.model is not None

    def is_speech(self, frame: np.ndarray) -> bool:
        if self.model is not None:
            padded = frame.astype(np.float32, copy=False)
            if padded.size < 512:
                padded = np.pad(padded, (0, 512 - padded.size)).astype(np.float32, copy=False)
            return bool(self.model.is_speech(padded[:512]))

        rms = float(np.sqrt(np.mean(frame * frame))) if frame.size else 0.0
        return rms >= self.energy_threshold

