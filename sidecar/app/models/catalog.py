from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

ModelKind = Literal["piper", "vad", "speaker", "voice-classifier"]


@dataclass(frozen=True)
class ModelFile:
    relative_path: str
    url: str
    sha256: str | None = None


@dataclass(frozen=True)
class ModelDefinition:
    id: str
    name: str
    kind: ModelKind
    license: str
    files: tuple[ModelFile, ...]

    def primary_path(self, root: Path) -> Path:
        return root / self.files[0].relative_path


PIPER_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE"

CATALOG: tuple[ModelDefinition, ...] = (
    ModelDefinition(
        id="vad-silero-onnx",
        name="Silero VAD ONNX",
        kind="vad",
        license="MIT",
        files=(
            ModelFile(
                "vad/silero_vad.onnx",
                "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx",
            ),
        ),
    ),
    ModelDefinition(
        id="de_DE-thorsten-medium",
        name="Piper Thorsten medium",
        kind="piper",
        license="MIT",
        files=(
            ModelFile(
                "piper/de_DE-thorsten-medium.onnx",
                f"{PIPER_BASE}/thorsten/medium/de_DE-thorsten-medium.onnx",
            ),
            ModelFile(
                "piper/de_DE-thorsten-medium.onnx.json",
                f"{PIPER_BASE}/thorsten/medium/de_DE-thorsten-medium.onnx.json",
            ),
        ),
    ),
    ModelDefinition(
        id="de_DE-karlsson-low",
        name="Piper Karlsson low",
        kind="piper",
        license="MIT",
        files=(
            ModelFile(
                "piper/de_DE-karlsson-low.onnx",
                f"{PIPER_BASE}/karlsson/low/de_DE-karlsson-low.onnx",
            ),
            ModelFile(
                "piper/de_DE-karlsson-low.onnx.json",
                f"{PIPER_BASE}/karlsson/low/de_DE-karlsson-low.onnx.json",
            ),
        ),
    ),
    ModelDefinition(
        id="de_DE-ramona-low",
        name="Piper Ramona low",
        kind="piper",
        license="MIT",
        files=(
            ModelFile(
                "piper/de_DE-ramona-low.onnx",
                f"{PIPER_BASE}/ramona/low/de_DE-ramona-low.onnx",
            ),
            ModelFile(
                "piper/de_DE-ramona-low.onnx.json",
                f"{PIPER_BASE}/ramona/low/de_DE-ramona-low.onnx.json",
            ),
        ),
    ),
    ModelDefinition(
        id="de_DE-kerstin-low",
        name="Piper Kerstin low",
        kind="piper",
        license="MIT",
        files=(
            ModelFile(
                "piper/de_DE-kerstin-low.onnx",
                f"{PIPER_BASE}/kerstin/low/de_DE-kerstin-low.onnx",
            ),
            ModelFile(
                "piper/de_DE-kerstin-low.onnx.json",
                f"{PIPER_BASE}/kerstin/low/de_DE-kerstin-low.onnx.json",
            ),
        ),
    ),
    ModelDefinition(
        id="de_DE-eva_k-x_low",
        name="Piper Eva K x_low",
        kind="piper",
        license="MIT",
        files=(
            ModelFile(
                "piper/de_DE-eva_k-x_low.onnx",
                f"{PIPER_BASE}/eva_k/x_low/de_DE-eva_k-x_low.onnx",
            ),
            ModelFile(
                "piper/de_DE-eva_k-x_low.onnx.json",
                f"{PIPER_BASE}/eva_k/x_low/de_DE-eva_k-x_low.onnx.json",
            ),
        ),
    ),
    ModelDefinition(
        id="voice-classifier-syntropic-200k",
        name="VoiceClass ONNX syntropicsignal-ai",
        kind="voice-classifier",
        license="MIT",
        files=(
            ModelFile(
                "voice-classifier/gender_classifier_200k.onnx",
                "https://huggingface.co/syntropicsignal-ai/gender-voice-classifier/resolve/main/gender_classifier_200k.onnx",
            ),
        ),
    ),
    ModelDefinition(
        id="speaker-3dspeaker-campplus-en",
        name="sherpa-onnx 3D-Speaker CAM++ EN 16k",
        kind="speaker",
        license="Model-specific; see sherpa-onnx release and 3D-Speaker license",
        files=(
            ModelFile(
                "sherpa/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx",
                "357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b",
            ),
        ),
    ),
)


def by_id(model_id: str) -> ModelDefinition | None:
    return next((model for model in CATALOG if model.id == model_id), None)
