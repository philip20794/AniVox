from __future__ import annotations

from pathlib import Path

import numpy as np


class SpeakerEmbeddingExtractor:
    def __init__(self, model_path: Path | None) -> None:
        self.model_path = model_path
        self.extractor = None
        if model_path and model_path.exists():
            try:
                import sherpa_onnx

                config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(model_path), num_threads=1, debug=False)
                self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)
            except Exception:
                self.extractor = None

    @property
    def available(self) -> bool:
        return self.extractor is not None

    def extract(self, samples: np.ndarray, sample_rate: int = 16_000) -> np.ndarray:
        if self.extractor is not None:
            stream = self.extractor.create_stream()
            stream.accept_waveform(sample_rate, samples.astype(np.float32, copy=False))
            stream.input_finished()
            embedding = self.extractor.compute(stream)
            return normalize(np.asarray(embedding, dtype=np.float32))

        return self._fallback_embedding(samples)

    def _fallback_embedding(self, samples: np.ndarray) -> np.ndarray:
        if samples.size == 0:
            return np.zeros(16, dtype=np.float32)
        chunks = np.array_split(samples, 16)
        features = np.array(
            [
                float(np.sqrt(np.mean(chunk * chunk)) if chunk.size else 0.0)
                for chunk in chunks
            ],
            dtype=np.float32,
        )
        return normalize(features)


def normalize(vector: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vector))
    if norm <= 0:
        return vector
    return (vector / norm).astype(np.float32, copy=False)

