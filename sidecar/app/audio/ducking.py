"""Windows per-session audio ducking for AniVox speech playback.

Only application session volumes are touched. The endpoint/master volume is
never queried or changed. The controller intentionally degrades to a no-op
when pycaw is unavailable (for example on non-Windows development machines).
"""

from __future__ import annotations

import atexit
import threading
import time
from dataclasses import dataclass
from typing import Protocol


DUCK_FADE_SECONDS = 0.18
RESTORE_FADE_SECONDS = 0.25
SESSION_SCAN_SECONDS = 0.05
RESTORE_GRACE_SECONDS = 0.12
ANIVOX_PROCESS_NAMES = {"anivox.exe", "electron.exe"}


class SessionVolume(Protocol):
    @property
    def key(self) -> str: ...

    @property
    def process_name(self) -> str | None: ...

    def get_volume(self) -> float: ...

    def set_volume(self, value: float) -> None: ...


class SessionBackend(Protocol):
    def sessions(self) -> list[SessionVolume]: ...


class PycawSession:
    def __init__(self, session: object) -> None:
        self._session = session
        self._volume = getattr(session, "SimpleAudioVolume")
        control = getattr(session, "_ctl", None)
        identifier = str(
            getattr(session, "InstanceIdentifier", "") or getattr(session, "Identifier", "") or ""
        )
        if control is not None:
            try:
                identifier = identifier or str(control.GetSessionInstanceIdentifier())
            except Exception:
                identifier = ""
        self._key = identifier or f"{getattr(session, 'ProcessId', 0)}:{id(session)}"

    @property
    def key(self) -> str:
        return self._key

    @property
    def process_name(self) -> str | None:
        process = getattr(self._session, "Process", None)
        if process is None:
            return None
        try:
            return str(process.name())
        except Exception:
            return None

    def get_volume(self) -> float:
        return float(self._volume.GetMasterVolume())

    def set_volume(self, value: float) -> None:
        self._volume.SetMasterVolume(max(0.0, min(1.0, value)), None)


class PycawSessionBackend:
    def __init__(self) -> None:
        self._audio_utilities = None
        self.error: str | None = None
        try:
            from pycaw.pycaw import AudioUtilities

            self._audio_utilities = AudioUtilities
        except Exception as exc:
            self.error = f"Windows-Audio-Ducking ist nicht verfügbar: {exc}"

    @property
    def available(self) -> bool:
        return self._audio_utilities is not None

    def sessions(self) -> list[SessionVolume]:
        if self._audio_utilities is None:
            return []
        result: list[SessionVolume] = []
        for session in self._audio_utilities.GetAllSessions():
            if getattr(session, "SimpleAudioVolume", None) is not None:
                result.append(PycawSession(session))
        return result


@dataclass
class StoredSession:
    original_volume: float


class AudioDuckingController:
    """Fades non-AniVox Windows audio sessions down while TTS is audible."""

    def __init__(self, backend: SessionBackend | None = None, *, start_worker: bool = True) -> None:
        self._backend = backend or PycawSessionBackend()
        self._enabled = False
        self._volume_percent = 30
        self._active_playbacks: set[str] = set()
        self._restore_after: float | None = None
        self._stored: dict[str, StoredSession] = {}
        self._lock = threading.RLock()
        self._wake = threading.Event()
        self._closed = False
        self._last_tick = time.monotonic()
        self._worker: threading.Thread | None = None
        if start_worker:
            self._worker = threading.Thread(target=self._run, name="anivox-audio-ducking", daemon=True)
            self._worker.start()
        atexit.register(self.close)

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", True))

    @property
    def error(self) -> str | None:
        value = getattr(self._backend, "error", None)
        return str(value) if value else None

    def configure(self, enabled: bool, volume_percent: int | float) -> None:
        with self._lock:
            self._enabled = bool(enabled)
            self._volume_percent = max(0, min(100, int(round(float(volume_percent)))))
            if not self._enabled:
                self._active_playbacks.clear()
                self._restore_after = time.monotonic()
        self._wake.set()

    def playback_started(self, request_id: str | None) -> None:
        with self._lock:
            self._active_playbacks.add(request_id or "default")
            self._restore_after = None
        self._wake.set()

    def playback_ended(self, request_id: str | None) -> None:
        with self._lock:
            self._active_playbacks.discard(request_id or "default")
            if not self._active_playbacks:
                self._restore_after = time.monotonic() + RESTORE_GRACE_SECONDS
        self._wake.set()

    def stop(self, now: float | None = None) -> None:
        with self._lock:
            self._active_playbacks.clear()
            self._restore_after = time.monotonic() if now is None else now
        self._wake.set()

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._active_playbacks.clear()
            self._restore_after = time.monotonic()
        self._wake.set()
        worker = self._worker
        if worker and worker is not threading.current_thread():
            worker.join(timeout=1.0)
        self.restore_immediately()

    def tick(self, now: float | None = None) -> None:
        """Advance fades once. Public to make volume behavior deterministic in tests."""
        current_time = time.monotonic() if now is None else now
        with self._lock:
            elapsed = max(0.001, current_time - self._last_tick)
            self._last_tick = current_time
            speaking = self._enabled and bool(self._active_playbacks)
            if not speaking and self._restore_after is not None and current_time < self._restore_after:
                return
            should_duck = speaking
            target_factor = self._volume_percent / 100.0
            stored = dict(self._stored)

        try:
            sessions = self._backend.sessions()
        except Exception:
            return
        by_key = {session.key: session for session in sessions if not self._is_anivox_session(session)}

        if should_duck:
            for key, session in by_key.items():
                if key not in stored:
                    try:
                        stored[key] = StoredSession(original_volume=session.get_volume())
                    except Exception:
                        continue

        duration = DUCK_FADE_SECONDS if should_duck else RESTORE_FADE_SECONDS
        for key, saved in list(stored.items()):
            session = by_key.get(key)
            if session is None:
                # A closed session has no volume left to restore.
                stored.pop(key, None)
                continue
            target = saved.original_volume * target_factor if should_duck else saved.original_volume
            try:
                current = session.get_volume()
                maximum_step = max(0.001, abs(saved.original_volume - saved.original_volume * target_factor) * elapsed / duration)
                next_volume = current + max(-maximum_step, min(maximum_step, target - current))
                if abs(target - current) > 0.0005:
                    session.set_volume(next_volume)
                if not should_duck and abs(target - next_volume) <= 0.0005:
                    session.set_volume(saved.original_volume)
                    stored.pop(key, None)
            except Exception:
                continue

        with self._lock:
            self._stored = stored
            if not should_duck and not stored:
                self._restore_after = None

    def restore_immediately(self) -> None:
        with self._lock:
            stored = dict(self._stored)
            self._stored.clear()
            self._restore_after = None
        if not stored:
            return
        try:
            sessions = {session.key: session for session in self._backend.sessions()}
        except Exception:
            return
        for key, saved in stored.items():
            session = sessions.get(key)
            if session is None:
                continue
            try:
                session.set_volume(saved.original_volume)
            except Exception:
                continue

    def _run(self) -> None:
        # pycaw's COM calls run exclusively on this worker thread.
        try:
            import comtypes
            comtypes.CoInitialize()
        except Exception:
            pass
        try:
            while True:
                self.tick()
                with self._lock:
                    if self._closed:
                        return
                self._wake.wait(SESSION_SCAN_SECONDS)
                self._wake.clear()
        finally:
            self.restore_immediately()
            try:
                import comtypes
                comtypes.CoUninitialize()
            except Exception:
                pass

    @staticmethod
    def _is_anivox_session(session: SessionVolume) -> bool:
        name = session.process_name
        return bool(name and name.lower() in ANIVOX_PROCESS_NAMES)
