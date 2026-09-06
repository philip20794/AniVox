from __future__ import annotations

import hashlib
import urllib.request
from pathlib import Path
from typing import Callable

from sidecar.app.models.catalog import CATALOG, ModelDefinition, by_id
from sidecar.app.protocol import ModelStatusItem

ProgressCallback = Callable[[list[ModelStatusItem]], None]


class ModelManager:
    def __init__(self, model_root: Path) -> None:
        self.model_root = model_root
        self.model_root.mkdir(parents=True, exist_ok=True)
        self._progress: dict[str, tuple[int, int | None]] = {}

    def all_status(self) -> list[ModelStatusItem]:
        return [self.status_for(model) for model in CATALOG]

    def status_for(self, model: ModelDefinition) -> ModelStatusItem:
        installed = all((self.model_root / item.relative_path).exists() for item in model.files)
        progress = self._progress.get(model.id)
        return ModelStatusItem(
            id=model.id,
            name=model.name,
            kind=model.kind,
            installed=installed,
            downloading=progress is not None,
            bytesDownloaded=progress[0] if progress else None,
            bytesTotal=progress[1] if progress else None,
            license=model.license,
            path=str(model.primary_path(self.model_root)) if installed else None,
        )

    def piper_voice_paths(self, voice_id: str) -> tuple[Path, Path] | None:
        model = by_id(voice_id)
        if not model or model.kind != "piper":
            return None

        model_path = self.model_root / model.files[0].relative_path
        config_path = self.model_root / model.files[1].relative_path
        if model_path.exists() and config_path.exists():
            return model_path, config_path
        return None

    def path_for(self, model_id: str) -> Path | None:
        model = by_id(model_id)
        if not model:
            return None
        path = model.primary_path(self.model_root)
        return path if path.exists() else None

    def download(self, model_id: str, progress: ProgressCallback | None = None) -> ModelStatusItem:
        model = by_id(model_id)
        if not model:
            raise ValueError(f"Unbekanntes Modell: {model_id}")

        total_downloaded = 0
        total_bytes = self._estimate_total_size(model)
        self._progress[model.id] = (0, total_bytes)
        self._emit(progress)

        try:
            for file_def in model.files:
                target = self.model_root / file_def.relative_path
                target.parent.mkdir(parents=True, exist_ok=True)
                tmp = target.with_suffix(target.suffix + ".download")

                request = urllib.request.Request(file_def.url, headers={"User-Agent": "AniVox/0.1"})
                with urllib.request.urlopen(request, timeout=60) as response, tmp.open("wb") as output:
                    while True:
                        chunk = response.read(1024 * 512)
                        if not chunk:
                            break
                        output.write(chunk)
                        total_downloaded += len(chunk)
                        self._progress[model.id] = (total_downloaded, total_bytes)
                        self._emit(progress)

                if file_def.sha256:
                    self._verify_sha256(tmp, file_def.sha256)
                tmp.replace(target)
        finally:
            self._progress.pop(model.id, None)
            self._emit(progress)

        return self.status_for(model)

    def _estimate_total_size(self, model: ModelDefinition) -> int | None:
        total = 0
        for file_def in model.files:
            try:
                request = urllib.request.Request(file_def.url, method="HEAD", headers={"User-Agent": "AniVox/0.1"})
                with urllib.request.urlopen(request, timeout=20) as response:
                    total += int(response.headers.get("Content-Length", "0"))
            except Exception:
                return None
        return total if total > 0 else None

    def _verify_sha256(self, path: Path, expected: str) -> None:
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        actual = digest.hexdigest()
        if actual.lower() != expected.lower():
            raise ValueError(f"Prüfsumme für {path.name} falsch: {actual}")

    def _emit(self, progress: ProgressCallback | None) -> None:
        if progress:
            progress(self.all_status())

