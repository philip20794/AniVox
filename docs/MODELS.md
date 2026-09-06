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

## VAD

Quelle: `snakers4/silero-vad`  
Lizenz: MIT  
Datei: `src/silero_vad/data/silero_vad.onnx`  
Lokaler Zielordner: `data/models/vad/`

Der Sidecar lädt dieses Modell mit `sherpa_onnx.VadModel`. Wenn das Modell fehlt oder nicht geladen werden kann, läuft ein einfacher Energie-VAD als defensiver Fallback. Dieser Fallback ist weniger robust bei Musik und Soundeffekten.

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

