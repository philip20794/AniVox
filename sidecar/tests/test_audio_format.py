from __future__ import annotations

import base64

import numpy as np

from sidecar.app.audio.format import decode_float32_base64, to_16k_mono
from sidecar.app.audio.ring_buffer import AudioRingBuffer
from sidecar.app.tts.piper_service import sanitize_piper_text


def test_float32_base64_decode_roundtrip() -> None:
    samples = np.array([0.0, 0.5, -0.5], dtype=np.float32)
    encoded = base64.b64encode(samples.tobytes()).decode("ascii")
    decoded = decode_float32_base64(encoded)
    np.testing.assert_allclose(decoded, samples)


def test_stereo_48k_resamples_to_16k_mono() -> None:
    sample_rate = 48_000
    t = np.arange(sample_rate, dtype=np.float32) / sample_rate
    left = np.sin(2 * np.pi * 440 * t)
    right = np.sin(2 * np.pi * 440 * t)
    interleaved = np.column_stack((left, right)).ravel().astype(np.float32)
    converted = to_16k_mono(interleaved, sample_rate, 2)
    assert 15_990 <= converted.size <= 16_010
    assert converted.dtype == np.float32


def test_ring_buffer_keeps_latest_window() -> None:
    ring = AudioRingBuffer(sample_rate=10, capacity_seconds=2)
    ring.append(np.arange(15, dtype=np.float32), 1000)
    ring.append(np.arange(15, 30, dtype=np.float32), 2500)
    latest = ring.latest(1000)
    assert latest.samples.size == 10
    np.testing.assert_allclose(latest.samples, np.arange(20, 30, dtype=np.float32))
    assert ring.duration_ms() == 2000


def test_ring_buffer_reads_timestamp_window_across_wraparound() -> None:
    ring = AudioRingBuffer(sample_rate=10, capacity_seconds=2)
    ring.append(np.arange(15, dtype=np.float32), 1000)
    ring.append(np.arange(15, 30, dtype=np.float32), 2500)

    window = ring.window(3000, 3900)

    assert window.start_ms == 3000
    np.testing.assert_allclose(window.samples, np.arange(20, 29, dtype=np.float32))


def test_piper_text_removes_unsupported_combining_marks() -> None:
    assert sanitize_piper_text("Zorro̧ spricht über Käse") == "Zorro spricht über Käse"
