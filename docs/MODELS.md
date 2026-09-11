# AniVox Modellquellen

AniVox verarbeitet OCR, Audioanalyse, Sprechererkennung, VoiceClass und TTS lokal. Die App lädt Modelle nur auf ausdrückliche Benutzeraktion im Setup-Assistenten herunter. Danach arbeitet die Verarbeitung offline mit den Dateien im Electron-`userData`-Verzeichnis unter `data/models/`.

## Piper TTS

Quelle: `rhasspy/piper-voices` auf Hugging Face  
Lizenz laut Model Repository: MIT  
Lokaler Zielordner: `data/models/piper/`

Installierbare deutsche Stimmen:

| ID | Datei | Quelle |
| --- | --- | --- |
| `de_DE-thorsten-medium` | `de_DE-thorsten-medium.onnx` + `.json` | `de/de_DE/thorsten/medium` |
| `de_DE-karlsson-low` | `de_DE-karlsson-low.onnx` + `.json` | `de/de_DE/karlsson/low` |
| `de_DE-ramona-low` | `de_DE-ramona-low.onnx` + `.json` | `de/de_DE/ramona/low` |
| `de_DE-kerstin-low` | `de_DE-kerstin-low.onnx` + `.json` | `de/de_DE/kerstin/low` |
| `de_DE-eva_k-x_low` | `de_DE-eva_k-x_low.onnx` + `.json` | `de/de_DE/eva_k/x_low` |

Für diese Hugging-Face-Dateien wurde im sichtbaren Katalog keine separate Prüfsummendatei gefunden. AniVox lädt direkt von den Repository-Resolve-URLs.

## Qwen3-TTS (optional, lokal)

Die Episodenvorbereitung verwendet `Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign`, um pro neuem Charakter einmalig eine neutrale deutsche Referenz zu erzeugen. Für alle Dialogzeilen wird anschließend `Qwen/Qwen3-TTS-12Hz-1.7B-Base` mit einem wiederverwendeten Voice-Clone-Prompt verwendet. Qwen ist ausschließlich der HQ-Vorladepfad.

## Supertonic 3 (lokaler Echtzeit-Fallback)

Supertonic 3 läuft lokal über ONNX Runtime, unterstützt Deutsch und wird einmal pro Sidecar-Prozess geladen. Die zehn festen Styles `F1`–`F5` und `M1`–`M5` werden anhand des analysierten Geschlechts, Alters, Pitchs und weiterer Stimmattribute deterministisch Charakteren zugeordnet. Fehlt beim Cue-Start fertiges Qwen-HQ-Audio, wird Supertonic ohne Warten auf die Qwen-Queue verwendet. Nur wenn Supertonic nicht verfügbar ist oder fehlschlägt, folgt Piper.

Installation für die Entwicklung:

```powershell
.\sidecar\.venv\Scripts\python.exe -m pip install -r sidecar\requirements-qwen.txt
```

Ein installierter AniVox-Build kann eine separate Qwen-fähige Python-Umgebung verwenden, wenn `ANIVOX_QWEN_PYTHON` auf deren `python.exe` zeigt. Ohne diese optionale Laufzeit verwendet der kompakte, mitgelieferte Sidecar weiterhin Piper.

Auf einer GTX 1050 Ti mit 4 GB VRAM ist VoiceDesign voraussichtlich nicht vollständig auf der GPU ausführbar; dafür `CPU` und `float32` wählen oder Qwen deaktivieren. Ein Lade-/VRAM-Fehler beendet AniVox nicht, sondern aktiviert den Piper-Fallback. Referenzen liegen unter `data/series/<series-id>/characters/<character-id>/`, fertige WAVs unter `data/tts-cache/`.

## VAD

Quelle: `snakers4/silero-vad`  
Lizenz: MIT  
Datei: `src/silero_vad/data/silero_vad.onnx`  
Lokaler Zielordner: `data/models/vad/`

Der Sidecar lädt dieses Modell mit `sherpa_onnx.VadModel`. Ohne erfolgreich geladenes VAD-, Speaker- und VoiceClass-Modell verarbeitet AniVox zwar den Audio-Ringbuffer und zeigt Metriken an, erzeugt aber keine Sprecher-Cluster für die TTS-Zuordnung.

## Speaker Embeddings

Quelle: `k2-fsa/sherpa-onnx`, Release `speaker-recongition-models`  
Lizenz: sherpa-onnx-Code Apache-2.0; Modelllizenz separat laut jeweiligem Modell prüfen  
Datei: `3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx`  
Lokaler Zielordner: `data/models/sherpa/`

Verwendete Prüfsumme aus `checksum.txt`:

```text
357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b
```

## VoiceClass

Quelle: `syntropicsignal-ai/gender-voice-classifier` auf Hugging Face  
Lizenz laut Model Card: MIT  
Datei: `gender_classifier_200k.onnx`  
Lokaler Zielordner: `data/models/voice-classifier/`

Inputformat laut Model Card:

```text
16 kHz mono, 3 Sekunden Audio, 40 MFCC-Koeffizienten, Shape (1, 40, T)
```

Die App nennt diese akustische Klassifikation intern und in der UI `VoiceClass`. Sie ist keine Aussage über Identität oder tatsächliches Geschlecht einer Person. Anime-Stimmen, Kinderstimmen, stark verfremdete Stimmen, Musik und Effekte können Fehlklassifikationen verursachen. Manuelle Benutzerzuordnung hat immer Vorrang.
