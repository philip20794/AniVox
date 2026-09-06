from __future__ import annotations

from pathlib import Path

import librosa
import numpy as np


class VoiceClassClassifier:
    def __init__(self, model_path: Path | None, decision_threshold: float = 0.7) -> None:
        self.model_path = model_path
        self.decision_threshold = decision_threshold
        self.session = None
        if model_path and model_path.exists():
            try:
                import onnxruntime as ort

                self.session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
            except Exception:
                self.session = None

    @property
    def available(self) -> bool:
        return self.session is not None

    def classify(self, samples: np.ndarray, sample_rate: int = 16_000) -> dict[str, object]:
        if samples.size < sample_rate // 2:
            return {"voiceClass": "unknown", "confidence": 0.0, "probabilities": {"male": 0.5, "female": 0.5}}

        if self.session is not None:
            audio = pad_or_trim(samples, sample_rate * 3)
            mfcc = librosa.feature.mfcc(y=audio, sr=sample_rate, n_mfcc=40, n_fft=512, hop_length=160, n_mels=80)
            mfcc = (mfcc - mfcc.mean(axis=1, keepdims=True)) / (mfcc.std(axis=1, keepdims=True) + 1e-8)
            mfcc = mfcc[np.newaxis, :, :].astype(np.float32)
            logits = self.session.run(["logits"], {"mfcc": mfcc})[0]
            logit = float(logits[0, 0])
            prob_female = 1.0 / (1.0 + float(np.exp(-logit)))
            prob_male = 1.0 - prob_female
            predicted = "female" if prob_female >= prob_male else "male"
            confidence = max(prob_female, prob_male)
            voice_class = predicted if confidence >= self.decision_threshold else "unknown"
            return {
                "voiceClass": voice_class,
                "confidence": confidence,
                "probabilities": {"male": prob_male, "female": prob_female},
            }

        return self._f0_fallback(samples, sample_rate)

    def _f0_fallback(self, samples: np.ndarray, sample_rate: int) -> dict[str, object]:
        try:
            f0, _, _ = librosa.pyin(samples, fmin=70, fmax=400, sr=sample_rate, frame_length=1024)
            valid = f0[~np.isnan(f0)]
            if valid.size < 3:
                raise ValueError("Zu wenig F0-Werte.")
            median_f0 = float(np.median(valid))
            if median_f0 < 145:
                return {"voiceClass": "male", "confidence": 0.55, "probabilities": {"male": 0.55, "female": 0.45}}
            if median_f0 > 190:
                return {"voiceClass": "female", "confidence": 0.55, "probabilities": {"male": 0.45, "female": 0.55}}
        except Exception:
            pass
        return {"voiceClass": "unknown", "confidence": 0.0, "probabilities": {"male": 0.5, "female": 0.5}}


def pad_or_trim(samples: np.ndarray, target_samples: int) -> np.ndarray:
    data = samples.astype(np.float32, copy=False)
    if data.size >= target_samples:
        return data[:target_samples]
    return np.pad(data, (0, target_samples - data.size)).astype(np.float32, copy=False)

