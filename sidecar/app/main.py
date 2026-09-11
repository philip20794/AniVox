from __future__ import annotations

import argparse
import asyncio
from contextlib import suppress
import json
import os
import time
from pathlib import Path
from typing import Any

import websockets
from websockets.server import WebSocketServerProtocol

from sidecar.app.audio.pipeline import AudioPipeline
from sidecar.app.audio.ducking import AudioDuckingController
from sidecar.app.audio.vad import VoiceActivityDetector
from sidecar.app.models.model_manager import ModelManager
from sidecar.app.protocol import envelope
from sidecar.app.speaker.embedding import SpeakerEmbeddingExtractor
from sidecar.app.speaker.online_clusterer import OnlineSpeakerClusterer
from sidecar.app.tts.piper_service import PiperTtsService
from sidecar.app.tts.qwen_service import QwenTtsService
from sidecar.app.tts.supertonic_service import SupertonicTtsService
from sidecar.app.voice_class.classifier import VoiceClassClassifier

BACKGROUND_MESSAGE_TYPES = {
    "model.download",
    "tts.synthesize",
    "qwen.prepare-voice",
    "qwen.release-voice-design",
    "tts.prerender",
    "tts.prerender-batch",
    # This is deliberately background work. A slow cache render must never
    # stop the WebSocket receive loop from accepting an immediate subtitle.
    "tts.prerender-supertonic",
}


class SidecarServer:
    def __init__(self, data_root: Path) -> None:
        self.data_root = data_root
        self.model_root = data_root / "models"
        self.model_manager = ModelManager(self.model_root)
        self.tts = PiperTtsService(self.model_manager)
        self.supertonic_tts = SupertonicTtsService(self.data_root, self.tts)
        self.qwen_tts = QwenTtsService(self.data_root, self.tts, supertonic=self.supertonic_tts)
        self.clients: set[WebSocketServerProtocol] = set()
        self.background_tasks: set[asyncio.Task[None]] = set()
        self.qwen_lock = asyncio.Lock()
        self.embedding_extractor = SpeakerEmbeddingExtractor(
            self.model_manager.path_for("speaker-3dspeaker-campplus-en")
        )
        self.voice_classifier = VoiceClassClassifier(
            self.model_manager.path_for("voice-classifier-syntropic-200k")
        )
        self.vad = VoiceActivityDetector(self.model_manager.path_for("vad-silero-onnx"))
        self.window_vad = VoiceActivityDetector(self.model_manager.path_for("vad-silero-onnx"))
        self.audio_pipeline = AudioPipeline(
            self.embedding_extractor,
            self.voice_classifier,
            self.vad,
            OnlineSpeakerClusterer(),
            self.broadcast_from_pipeline,
            window_vad=self.window_vad,
        )
        self.audio_ducking = AudioDuckingController()
        self.audio_queue: asyncio.Queue[tuple[WebSocketServerProtocol, str | None, dict[str, Any]]] | None = None

    def ready_payload(self) -> dict[str, Any]:
        piper_available = any(item.kind == "piper" and item.installed for item in self.model_manager.all_status())
        return {
            "status": "ready",
            "pid": os.getpid(),
            "modelRoot": str(self.model_root),
            "capabilities": {
                "vad": self.vad.available,
                "speakerRecognition": self.embedding_extractor.available,
                "voiceClass": self.voice_classifier.available,
                "piper": piper_available,
                "supertonic": self.supertonic_tts.available,
                "qwen": self.qwen_tts.available,
                "audioDucking": self.audio_ducking.available,
            },
            "audioDuckingError": self.audio_ducking.error,
        }

    async def handler(self, websocket: WebSocketServerProtocol) -> None:
        self.clients.add(websocket)
        await websocket.send(json.dumps(envelope("ready", self.ready_payload())))
        try:
            async for raw in websocket:
                message = json.loads(raw)
                if str(message.get("type", "")) in BACKGROUND_MESSAGE_TYPES:
                    task = asyncio.create_task(self.handle_message(websocket, message))
                    self.background_tasks.add(task)
                    task.add_done_callback(self.background_tasks.discard)
                else:
                    await self.handle_message(websocket, message)
        finally:
            self.clients.discard(websocket)

    async def handle_message(self, websocket: WebSocketServerProtocol, message: dict[str, Any]) -> None:
        message_type = str(message.get("type", ""))
        message_id = message.get("id")
        payload = message.get("payload") or {}

        try:
            if message_type == "ping":
                await websocket.send(json.dumps(envelope("pong", {}, message_id)))
            elif message_type == "model.status":
                await websocket.send(json.dumps(envelope("model.status", self.model_status_payload(), message_id)))
            elif message_type == "model.download":
                model_id = str(payload["modelId"])
                await asyncio.to_thread(self.model_manager.download, model_id, self.emit_model_progress)
                self.reload_models()
                await websocket.send(json.dumps(envelope("model.status", self.model_status_payload(), message_id)))
            elif message_type == "tts.synthesize":
                if str(payload.get("engine", "piper")) == "supertonic":
                    # Deliberately does not acquire qwen_lock: real-time fallback
                    # must stay runnable while HQ generation is in progress.
                    if str(payload.get("priority", "")) == "realtime":
                        timeout_seconds = max(0.1, min(5.0, float(payload.get("realtimeTimeoutMs", 1000)) / 1000.0))
                        try:
                            result = await asyncio.wait_for(
                                asyncio.to_thread(self.supertonic_tts.synthesize, payload), timeout=timeout_seconds
                            )
                        except asyncio.TimeoutError:
                            result = await asyncio.to_thread(
                                self.tts.synthesize,
                                str(payload["text"]),
                                str(payload["voiceId"]),
                                float(payload.get("speed", 1.15)),
                            )
                            result["engine"] = "piper"
                            result["fallbackReason"] = "Supertonic 3 hat nicht rechtzeitig Audio geliefert."
                    else:
                        result = await asyncio.to_thread(self.supertonic_tts.synthesize, payload)
                else:
                    result = await asyncio.to_thread(
                        self.tts.synthesize,
                        str(payload["text"]),
                        str(payload["voiceId"]),
                        float(payload.get("speed", 1.15)),
                    )
                    result["engine"] = "piper"
                result["requestId"] = str(message_id or "")
                await websocket.send(json.dumps(envelope("tts.audio", result, message_id)))
            elif message_type == "qwen.prepare-voice":
                try:
                    async with self.qwen_lock:
                        result = await asyncio.to_thread(self.qwen_tts.prepare_voice, payload)
                except Exception as exc:
                    result = {
                        "characterId": str((payload.get("character") or {}).get("characterId", "unknown")),
                        "prepared": False,
                        "fromCache": False,
                        "generationMs": 0,
                        "error": str(exc),
                    }
                await websocket.send(json.dumps(envelope("qwen.voice-prepared", result, message_id)))
            elif message_type == "qwen.release-voice-design":
                async with self.qwen_lock:
                    result = await asyncio.to_thread(self.qwen_tts.release_voice_design)
                await websocket.send(json.dumps(envelope("qwen.voice-design-released", result, message_id)))
            elif message_type == "tts.prerender":
                async with self.qwen_lock:
                    result = await asyncio.to_thread(self.qwen_tts.prerender, payload)
                await websocket.send(json.dumps(envelope("tts.prepared", result, message_id)))
            elif message_type == "tts.prerender-batch":
                async with self.qwen_lock:
                    result = await asyncio.to_thread(self.qwen_tts.prerender_batch, list(payload.get("items") or []))
                await websocket.send(json.dumps(envelope("tts.prepared-batch", result, message_id)))
            elif message_type == "tts.prerender-supertonic":
                result = await asyncio.to_thread(self.qwen_tts.prerender_supertonic, payload)
                await websocket.send(json.dumps(envelope("tts.prepared-supertonic", result, message_id)))
            elif message_type == "tts.stop":
                self.audio_pipeline.record_tts_playback_stopped(int(payload.get("stoppedAtMs", 0)) or int(time.time() * 1000))
                self.audio_ducking.stop()
                await websocket.send(json.dumps(envelope("tts.stopped", {}, message_id)))
            elif message_type == "audio.ducking-config":
                self.audio_ducking.configure(
                    bool(payload.get("enabled", False)),
                    float(payload.get("volumePercent", 30)),
                )
            elif message_type == "ttsPlaybackStarted":
                self.audio_pipeline.record_tts_playback_started(
                    int(payload["startedAtMs"]),
                    str(payload.get("requestId")) if payload.get("requestId") else None,
                )
                self.audio_ducking.playback_started(str(payload.get("requestId")) if payload.get("requestId") else None)
            elif message_type == "ttsPlaybackEnded":
                self.audio_pipeline.record_tts_playback_ended(
                    int(payload["endedAtMs"]),
                    str(payload.get("requestId")) if payload.get("requestId") else None,
                    int(payload["startedAtMs"]) if payload.get("startedAtMs") is not None else None,
                )
                self.audio_ducking.playback_ended(str(payload.get("requestId")) if payload.get("requestId") else None)
            elif message_type == "speaker.reset":
                speaker_id = payload.get("speakerId")
                self.audio_pipeline.reset_speaker(str(speaker_id) if speaker_id else None)
                await websocket.send(json.dumps(envelope("speaker.detected", {"speakerId": "unknown", "startedAtMs": 0}, message_id)))
            elif message_type == "speaker.identify-window":
                target_ms = int(payload["targetMs"])
                result = self.audio_pipeline.identify_window(
                    target_ms,
                    int(payload.get("windowBeforeMs", 700)),
                    int(payload.get("windowAfterMs", 500)),
                    int(payload.get("minimumSamplesMs", 300)),
                )
                if result is None:
                    await websocket.send(
                        json.dumps(envelope("speaker.identified", {"speakerId": "unknown", "startedAtMs": target_ms}, message_id))
                    )
                else:
                    await websocket.send(json.dumps(envelope("speaker.identified", result["speaker"], message_id)))
                    await websocket.send(json.dumps(envelope("voice-class.result", result["voiceClass"])))
            elif message_type == "audio.chunk":
                self.enqueue_audio_chunk(websocket, str(message_id) if message_id else None, payload)
            else:
                await websocket.send(
                    json.dumps(
                        envelope(
                            "error",
                            {"message": f"Unbekannter Nachrichtentyp: {message_type}", "recoverable": True},
                            message_id,
                        )
                    )
                )
        except Exception as exc:
            if websocket in self.clients:
                with suppress(Exception):
                    await websocket.send(
                        json.dumps(
                            envelope(
                                "error",
                                {"message": str(exc), "code": exc.__class__.__name__, "recoverable": True},
                                message_id,
                            )
                        )
                    )

    def model_status_payload(self) -> dict[str, Any]:
        return {"models": [item.to_json() for item in self.model_manager.all_status()]}

    def enqueue_audio_chunk(
        self, websocket: WebSocketServerProtocol, message_id: str | None, payload: dict[str, Any]
    ) -> None:
        if self.audio_queue is None:
            raise RuntimeError("Audio-Worker ist noch nicht gestartet.")
        if self.audio_queue.full():
            self.audio_queue.get_nowait()
            self.audio_queue.task_done()
        self.audio_queue.put_nowait((websocket, message_id, payload))

    async def audio_worker(self) -> None:
        if self.audio_queue is None:
            return
        while True:
            websocket, message_id, payload = await self.audio_queue.get()
            try:
                await asyncio.to_thread(self.audio_pipeline.handle_chunk, payload)
            except Exception as exc:
                if websocket in self.clients:
                    await websocket.send(json.dumps(envelope(
                        "error",
                        {"message": str(exc), "code": exc.__class__.__name__, "recoverable": True},
                        message_id,
                    )))
            finally:
                self.audio_queue.task_done()

    def emit_model_progress(self, _items: object) -> None:
        asyncio.run_coroutine_threadsafe(self.broadcast(envelope("model.progress", self.model_status_payload())), self.loop)

    def broadcast_from_pipeline(self, message: dict[str, object]) -> None:
        asyncio.run_coroutine_threadsafe(
            self.broadcast(envelope(str(message["type"]), message["payload"] if isinstance(message["payload"], dict) else {})),
            self.loop,
        )

    async def broadcast(self, message: dict[str, Any]) -> None:
        if not self.clients:
            return
        raw = json.dumps(message)
        await asyncio.gather(*(client.send(raw) for client in list(self.clients)), return_exceptions=True)

    def reload_models(self) -> None:
        self.embedding_extractor = SpeakerEmbeddingExtractor(
            self.model_manager.path_for("speaker-3dspeaker-campplus-en")
        )
        self.voice_classifier = VoiceClassClassifier(
            self.model_manager.path_for("voice-classifier-syntropic-200k")
        )
        self.vad = VoiceActivityDetector(self.model_manager.path_for("vad-silero-onnx"))
        self.window_vad = VoiceActivityDetector(self.model_manager.path_for("vad-silero-onnx"))
        self.audio_pipeline.embedding_extractor = self.embedding_extractor
        self.audio_pipeline.voice_classifier = self.voice_classifier
        self.audio_pipeline.vad = self.vad
        self.audio_pipeline.window_vad = self.window_vad

    async def serve(self, host: str, port: int) -> int:
        self.loop = asyncio.get_running_loop()
        self.audio_queue = asyncio.Queue(maxsize=512)
        worker = asyncio.create_task(self.audio_worker())
        try:
            async with websockets.serve(self.handler, host, port, ping_interval=30, ping_timeout=None) as server:
                actual_port = int(server.sockets[0].getsockname()[1])
                print(
                    "ANIVOX_SIDECAR_READY "
                    + json.dumps({"port": actual_port, "modelRoot": str(self.model_root)}),
                    flush=True,
                )
                await asyncio.Future()
        finally:
            worker.cancel()
            with suppress(asyncio.CancelledError):
                await worker
            self.audio_ducking.close()
        return actual_port


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--data-root", type=Path, default=Path("data"))
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    server = SidecarServer(args.data_root)
    asyncio.run(server.serve(args.host, args.port))


if __name__ == "__main__":
    main()
