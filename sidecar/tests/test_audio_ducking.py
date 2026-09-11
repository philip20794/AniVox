from __future__ import annotations

from dataclasses import dataclass

import pytest

from sidecar.app.audio.ducking import AudioDuckingController


@dataclass
class FakeSession:
    key: str
    volume: float
    process_name: str | None = "brave.exe"

    def get_volume(self) -> float:
        return self.volume

    def set_volume(self, value: float) -> None:
        self.volume = value


class FakeBackend:
    def __init__(self, sessions: list[FakeSession]) -> None:
        self.active_sessions = sessions

    def sessions(self) -> list[FakeSession]:
        return list(self.active_sessions)


def test_ducks_each_other_session_and_restores_exact_original_volume() -> None:
    browser = FakeSession("browser", 0.8)
    controller = AudioDuckingController(FakeBackend([browser]), start_worker=False)
    controller.configure(True, 30)
    controller.playback_started("tts-1")
    controller.tick(now=0.0)
    controller.tick(now=0.18)
    assert browser.volume == pytest.approx(0.24)

    controller.stop(now=0.18)
    controller.tick(now=0.43)
    assert browser.volume == pytest.approx(0.8)
    controller.close()


def test_leaves_anivox_session_and_master_volume_out_of_ducking() -> None:
    anivox = FakeSession("anivox", 0.9, "AniVox.exe")
    other = FakeSession("other", 0.6)
    controller = AudioDuckingController(FakeBackend([anivox, other]), start_worker=False)
    controller.configure(True, 30)
    controller.playback_started("tts-1")
    controller.tick(now=0.0)
    controller.tick(now=0.18)
    assert anivox.volume == pytest.approx(0.9)
    assert other.volume == pytest.approx(0.18)
    controller.close()


def test_ducks_sessions_created_while_speaking_and_avoids_a_gap_between_sentences() -> None:
    first = FakeSession("first", 1.0)
    backend = FakeBackend([first])
    controller = AudioDuckingController(backend, start_worker=False)
    controller.configure(True, 30)
    controller.playback_started("tts-1")
    controller.tick(now=0.0)
    controller.tick(now=0.18)
    assert first.volume == pytest.approx(0.3)

    second = FakeSession("second", 0.5)
    backend.active_sessions.append(second)
    controller.tick(now=0.36)
    assert second.volume == pytest.approx(0.15)

    controller.playback_ended("tts-1")
    controller.playback_started("tts-2")
    controller.tick(now=0.54)
    assert first.volume == pytest.approx(0.3)
    assert second.volume == pytest.approx(0.15)
    controller.close()
