from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path
from typing import Any

import websockets
from websockets.server import WebSocketServerProtocol

from sidecar.app.audio.pipeline import AudioPipeline
from sidecar.app.audio.vad import VoiceActivityDetector
from sidecar.app.models.model_manager import ModelManager
from sidecar.app.protocol import envelope
from sidecar.app.speaker.embedding import SpeakerEmbeddingExtractor
from sidecar.app.speaker.online_clusterer import OnlineSpeakerClusterer
from sidecar.app.tts.piper_service import PiperTtsService
from sidecar.app.voice_class.classifier import VoiceClassClassifier


class SidecarServer:
    def __init__(self, data_root: Path) -> None:
        self.data_root = data_root
        self.model_root = data_root / "models"
        self.model_manager = ModelManager(self.model_root)
        self.tts = PiperTtsService(self.model_manager)
        self.clients: set[WebSocketServerProtocol] = set()
        self.embedding_extractor = SpeakerEmbeddingExtractor(
            self.model_manager.path_for("speaker-3dspeaker-campplus-en")
        )
        self.voice_classifier = VoiceClassClassifier(
            self.model_manager.path_for("voice-classifier-syntropic-200k")
        )
        self.vad = VoiceActivityDetector(self.model_manager.path_for("vad-silero-onnx"))
        self.audio_pipeline = AudioPipeline(
            self.embedding_extractor,
            self.voice_classifier,
            self.vad,
            OnlineSpeakerClusterer(),
            self.broadcast_from_pipeline,
        )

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
            },
        }

    async def handler(self, websocket: WebSocketServerProtocol) -> None:
        self.clients.add(websocket)
        await websocket.send(json.dumps(envelope("ready", self.ready_payload())))
        try:
            async for raw in websocket:
                await self.handle_message(websocket, json.loads(raw))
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
                result = await asyncio.to_thread(
                    self.tts.synthesize,
                    str(payload["text"]),
                    str(payload["voiceId"]),
                    float(payload.get("speed", 1.15)),
                )
                result["requestId"] = str(message_id or "")
                await websocket.send(json.dumps(envelope("tts.audio", result, message_id)))
            elif message_type == "tts.stop":
                await websocket.send(json.dumps(envelope("tts.stopped", {}, message_id)))
            elif message_type == "speaker.reset":
                speaker_id = payload.get("speakerId")
                self.audio_pipeline.reset_speaker(str(speaker_id) if speaker_id else None)
                await websocket.send(json.dumps(envelope("speaker.detected", {"speakerId": "unknown", "startedAtMs": 0}, message_id)))
            elif message_type == "audio.chunk":
                self.audio_pipeline.handle_chunk(payload)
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
        self.audio_pipeline.embedding_extractor = self.embedding_extractor
        self.audio_pipeline.voice_classifier = self.voice_classifier
        self.audio_pipeline.vad = self.vad

    async def serve(self, host: str, port: int) -> int:
        self.loop = asyncio.get_running_loop()
        async with websockets.serve(self.handler, host, port) as server:
            actual_port = int(server.sockets[0].getsockname()[1])
            print(
                "ANIVOX_SIDECAR_READY "
                + json.dumps({"port": actual_port, "modelRoot": str(self.model_root)}),
                flush=True,
            )
            await asyncio.Future()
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
