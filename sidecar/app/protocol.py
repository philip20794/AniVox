from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Literal

PROTOCOL_VERSION = 1


def envelope(message_type: str, payload: dict[str, Any], message_id: str | None = None) -> dict[str, Any]:
    result: dict[str, Any] = {
        "version": PROTOCOL_VERSION,
        "type": message_type,
        "payload": payload,
    }
    if message_id:
        result["id"] = message_id
    return result


@dataclass(frozen=True)
class ModelStatusItem:
    id: str
    name: str
    kind: Literal["piper", "vad", "speaker", "voice-classifier"]
    installed: bool
    downloading: bool
    bytesDownloaded: int | None = None
    bytesTotal: int | None = None
    license: str | None = None
    path: str | None = None

    def to_json(self) -> dict[str, Any]:
        return {key: value for key, value in asdict(self).items() if value is not None}

