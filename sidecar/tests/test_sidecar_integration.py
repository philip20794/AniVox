from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Iterator

import pytest
import websockets


@pytest.fixture()
def sidecar_process() -> Iterator[tuple[subprocess.Popen[str], int]]:
    data_root = Path(tempfile.mkdtemp(prefix="anivox-sidecar-test-"))
    process = subprocess.Popen(
        [
            sys.executable,
            str(Path(__file__).resolve().parents[1] / "entrypoint.py"),
            "--host",
            "127.0.0.1",
            "--port",
            "0",
            "--data-root",
            str(data_root),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={**os.environ, "PYTHONUNBUFFERED": "1"},
    )

    assert process.stdout is not None
    port: int | None = None
    deadline = time.time() + 15
    while time.time() < deadline:
        line = process.stdout.readline()
        if line.startswith("ANIVOX_SIDECAR_READY "):
            payload = json.loads(line.removeprefix("ANIVOX_SIDECAR_READY "))
            port = int(payload["port"])
            break

    if port is None:
        stderr = process.stderr.read() if process.stderr else ""
        process.kill()
        pytest.fail(f"Sidecar did not start: {stderr}")

    yield process, port
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()


def test_sidecar_ping_and_model_status(sidecar_process: tuple[subprocess.Popen[str], int]) -> None:
    _process, port = sidecar_process

    async def scenario() -> None:
        async with websockets.connect(f"ws://127.0.0.1:{port}") as socket:
            ready = json.loads(await socket.recv())
            assert ready["type"] == "ready"

            await socket.send(json.dumps({"version": 1, "id": "ping-1", "type": "ping", "payload": {}}))
            pong = json.loads(await socket.recv())
            assert pong["type"] == "pong"

            await socket.send(json.dumps({"version": 1, "id": "models-1", "type": "model.status", "payload": {}}))
            status = json.loads(await socket.recv())
            assert status["type"] == "model.status"
            assert any(item["kind"] == "piper" for item in status["payload"]["models"])

    asyncio.run(scenario())


def test_tts_reports_missing_voice_without_model(sidecar_process: tuple[subprocess.Popen[str], int]) -> None:
    _process, port = sidecar_process

    async def scenario() -> None:
        async with websockets.connect(f"ws://127.0.0.1:{port}") as socket:
            await socket.recv()
            await socket.send(
                json.dumps(
                    {
                        "version": 1,
                        "id": "tts-1",
                        "type": "tts.synthesize",
                        "payload": {
                            "text": "Dies ist ein deutscher Testsatz.",
                            "voiceId": "de_DE-thorsten-medium",
                            "speed": 1.15,
                            "queueMode": "interrupt",
                        },
                    }
                )
            )
            response = json.loads(await socket.recv())
            assert response["type"] == "error"
            assert "Piper-Stimme fehlt" in response["payload"]["message"]

    asyncio.run(scenario())


def test_speaker_identify_window_reports_unknown_without_models(sidecar_process: tuple[subprocess.Popen[str], int]) -> None:
    _process, port = sidecar_process

    async def scenario() -> None:
        async with websockets.connect(f"ws://127.0.0.1:{port}") as socket:
            await socket.recv()
            await socket.send(
                json.dumps(
                    {
                        "version": 1,
                        "id": "speaker-window-1",
                        "type": "speaker.identify-window",
                        "payload": {
                            "targetMs": 1000,
                            "windowBeforeMs": 120,
                            "windowAfterMs": 700,
                            "minimumSamplesMs": 300,
                        },
                    }
                )
            )
            response = json.loads(await socket.recv())
            assert response["type"] == "speaker.identified"
            assert response["payload"]["speakerId"] == "unknown"

    asyncio.run(scenario())
