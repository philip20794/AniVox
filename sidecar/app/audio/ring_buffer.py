from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class AudioWindow:
    samples: np.ndarray
    start_ms: int
    sample_rate: int


class AudioRingBuffer:
    def __init__(self, sample_rate: int = 16_000, capacity_seconds: int = 15) -> None:
        self.sample_rate = sample_rate
        self.capacity = sample_rate * capacity_seconds
        self.samples = np.zeros(self.capacity, dtype=np.float32)
        self.write_index = 0
        self.total_written = 0
        self.start_time_ms = 0

    def append(self, samples: np.ndarray, started_at_ms: int) -> None:
        data = samples.astype(np.float32, copy=False)
        if data.size == 0:
            return

        if self.total_written == 0:
            self.start_time_ms = started_at_ms

        if data.size >= self.capacity:
            self.samples[:] = data[-self.capacity :]
            self.write_index = 0
            self.total_written += data.size
            self.start_time_ms = started_at_ms + int((data.size - self.capacity) * 1000 / self.sample_rate)
            return

        end = self.write_index + data.size
        if end <= self.capacity:
            self.samples[self.write_index : end] = data
        else:
            first = self.capacity - self.write_index
            self.samples[self.write_index :] = data[:first]
            self.samples[: end % self.capacity] = data[first:]

        self.write_index = end % self.capacity
        self.total_written += data.size
        written_duration_ms = int(min(self.total_written, self.capacity) * 1000 / self.sample_rate)
        latest_end_ms = started_at_ms + int(data.size * 1000 / self.sample_rate)
        self.start_time_ms = latest_end_ms - written_duration_ms

    def latest(self, duration_ms: int) -> AudioWindow:
        count = min(self.capacity, int(duration_ms * self.sample_rate / 1000), self.total_written)
        if count <= 0:
            return AudioWindow(np.zeros(0, dtype=np.float32), self.start_time_ms, self.sample_rate)

        start = (self.write_index - count) % self.capacity
        if start < self.write_index:
            data = self.samples[start : self.write_index].copy()
        else:
            data = np.concatenate((self.samples[start:], self.samples[: self.write_index])).astype(np.float32, copy=False)

        start_ms = self.start_time_ms + int((min(self.total_written, self.capacity) - count) * 1000 / self.sample_rate)
        return AudioWindow(data, start_ms, self.sample_rate)

    def window(self, start_ms: int, end_ms: int) -> AudioWindow:
        if end_ms <= start_ms or self.total_written <= 0:
            return AudioWindow(np.zeros(0, dtype=np.float32), start_ms, self.sample_rate)

        available_samples = min(self.total_written, self.capacity)
        buffer_start_ms = self.start_time_ms
        buffer_end_ms = buffer_start_ms + int(available_samples * 1000 / self.sample_rate)
        clamped_start_ms = max(start_ms, buffer_start_ms)
        clamped_end_ms = min(end_ms, buffer_end_ms)
        if clamped_end_ms <= clamped_start_ms:
            return AudioWindow(np.zeros(0, dtype=np.float32), clamped_start_ms, self.sample_rate)

        start_offset = int((clamped_start_ms - buffer_start_ms) * self.sample_rate / 1000)
        end_offset = int((clamped_end_ms - buffer_start_ms) * self.sample_rate / 1000)
        count = max(0, end_offset - start_offset)
        if count <= 0:
            return AudioWindow(np.zeros(0, dtype=np.float32), clamped_start_ms, self.sample_rate)

        buffer_order_start = (self.write_index - available_samples) % self.capacity
        start = (buffer_order_start + start_offset) % self.capacity
        end = start + count
        if end <= self.capacity:
            data = self.samples[start:end].copy()
        else:
            first = self.capacity - start
            data = np.concatenate((self.samples[start:], self.samples[: end % self.capacity])).astype(np.float32, copy=False)

        return AudioWindow(data, clamped_start_ms, self.sample_rate)

    def duration_ms(self) -> int:
        return int(min(self.total_written, self.capacity) * 1000 / self.sample_rate)
