from __future__ import annotations

import base64

import numpy as np
from scipy.signal import resample_poly


def decode_float32_base64(payload: str) -> np.ndarray:
    raw = base64.b64decode(payload)
    return np.frombuffer(raw, dtype=np.float32).copy()


def to_16k_mono(samples: np.ndarray, sample_rate: int, channels: int) -> np.ndarray:
    if channels > 1:
        usable = samples[: (samples.size // channels) * channels]
        samples = usable.reshape((-1, channels)).mean(axis=1)

    samples = samples.astype(np.float32, copy=False)
    if sample_rate == 16_000:
        return samples

    gcd = np.gcd(sample_rate, 16_000)
    up = 16_000 // gcd
    down = sample_rate // gcd
    return resample_poly(samples, up, down).astype(np.float32, copy=False)


def wav_to_base64(wav_bytes: bytes) -> str:
    return base64.b64encode(wav_bytes).decode("ascii")

