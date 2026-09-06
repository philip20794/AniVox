# AniVox

AniVox ist eine lokal laufende Windows-Desktop-App zum automatischen Vorlesen deutscher Anime-Untertitel. Sie überwacht einen frei positionierbaren Bildschirmbereich, erkennt dort Untertitel per OCR, normalisiert den Text, verhindert Duplikate und liest ihn mit lokalen deutschen Piper-Stimmen vor. Die Originaltonspur kann process-spezifisch per WASAPI Loopback analysiert werden, damit die eigene deutsche TTS-Ausgabe nicht wieder in die Sprecheranalyse gerät.

## Status

Umgesetzt:

- Electron Main Process mit `nodeIntegration: false` und `contextIsolation: true`
- typisierte Preload-Bridge
- Vue 3, TypeScript, Vite und Pinia
- dunkle deutsche UI mit Status, Quellenwahl, Profilen, Setup, Sprecherverwaltung, Stimmenverwaltung und Debug-Anzeige
- transparentes Overlay-Fenster mit Bearbeitungsmodus, Drag/Resize-Handles und Klickdurchreichen im gesperrten Zustand
- lokale JSON-Persistenz im Electron-`userData`-Verzeichnis
- DPI-bewusste Umrechnung von CaptureRegion-DIP-Koordinaten auf Capture-Pixel
- Desktop-Capture über Electron `desktopCapturer`
- OCR-Pipeline mit Change Detection, Debounce, Bildvorverarbeitung, Tesseract.js, Stabilisierung, Textnormalisierung und Duplikaterkennung
- Python-Sidecar über WebSocket auf `127.0.0.1`
- Piper-TTS mit lazy Voice Loading und Cache
- Process-spezifischer WASAPI Loopback über `loopback-capture`
- Systemaudio-Fallback
- Audio-Konvertierung auf 16 kHz mono Float32
- Ringbuffer, VAD, Speaker-Embedding-Pfad, Online-Clustering, VoiceClass und automatische Stimmenzuweisung
- PyInstaller-Sidecar-EXE
- NSIS-Windows-Installer
- Unit- und Integrationstests

## Installation für Entwicklung

Voraussetzungen:

- Windows 10/11 x64
- Node.js 22
- Python 3.12

Die Dependencies sind in diesem Arbeitsordner bereits installiert. Frisch aufsetzen:

```powershell
npm install
python -m venv sidecar\.venv
.\sidecar\.venv\Scripts\python.exe -m pip install --upgrade pip
.\sidecar\.venv\Scripts\python.exe -m pip install -r sidecar\requirements.txt
```

## Start

```powershell
npm run dev
```

Der Befehl startet Vite, baut Main/Preload im Watch-Modus und öffnet Electron. Der Sidecar wird vom Electron Main Process automatisch gestartet.

## Tests und Build

```powershell
npm run typecheck
npm run lint
npm run test
npm run build
```

Der Installer wird hier erzeugt:

```text
dist-installer/AnimeVoice-Setup-x64.exe
```

Der ungepackte Smoke-Test-Build liegt hier:

```text
dist-installer/win-unpacked/AnimeVoice.exe
```

## Modellinstallation

Beim ersten Start zeigt der Setup-Assistent fehlende Modelle. Installiere mindestens:

- eine Piper-Stimme, z. B. `de_DE-thorsten-medium`
- `vad-silero-onnx`
- `speaker-3dspeaker-campplus-en`
- `voice-classifier-syntropic-200k`

Nach dem Download arbeitet die Verarbeitung offline. Details stehen in [docs/MODELS.md](docs/MODELS.md).

## Architektur

```text
Electron Main Process
├── Fensterverwaltung
├── Overlay
├── Bildschirmquellen
├── Process-/System-Audio-Capture
├── globale Hotkeys
├── Python-Sidecar-Verwaltung
└── persistente Einstellungen

Vue Renderer
├── Hauptoberfläche
├── OCR-Pipeline
├── Sprecherverwaltung
├── Stimmenverwaltung
├── Profile
└── Debug-Anzeige

Python Sidecar
├── Audio-Ringbuffer
├── Resampling auf 16 kHz mono
├── VAD
├── Speaker Embeddings
├── Online Speaker Clustering
├── VoiceClass-Erkennung
├── Piper TTS
└── Modellverwaltung
```

## Bekannte Einschränkungen

- DRM-geschützte Inhalte können schwarzen Bildschirm liefern. AniVox umgeht DRM nicht.
- Process-Loopback benötigt Windows 10 2004 oder neuer und ein funktionierendes natives `loopback-capture`-Addon.
- Systemaudio-Fallback kann die eigene TTS-Ausgabe wieder in die Sprecheranalyse mischen.
- Tesseract.js lädt das deutsche OCR-Sprachmodell beim ersten OCR-Lauf und cached es lokal.
- Anime-Hintergrundmusik, Effekte und gleichzeitig sprechende Figuren können VAD und Sprecherzuordnung verschlechtern.
- `VoiceClass` ist eine grobe akustische Klasse (`male`, `female`, `unknown`), keine Identitäts- oder Geschlechtsbestimmung.
- Die reale OCR-Qualität hängt stark von Untertitelkontrast, Schriftgröße, CaptureRegion und DPI-Skalierung ab.

## Troubleshooting

- **OCR bleibt leer:** Untertitelrahmen prüfen, Quelle aktualisieren, anderes OCR-Preset testen.
- **Schwarzes Capture-Bild:** wahrscheinlich DRM oder geschützte Wiedergabe. Anderen Player oder ungeschützte Quelle testen.
- **Keine TTS-Ausgabe:** im Setup mindestens eine Piper-Stimme herunterladen und als Default-Stimme setzen.
- **Process-Audio fehlt:** Prozess mit sichtbarem Playerfenster wählen; sonst Systemaudio-Fallback testen.
- **Falsche Sprecherstimme:** Sprecher in der UI öffnen, `VoiceClass` oder TTS-Stimme manuell sperren/korrigieren.
- **DPI-Probleme:** Overlay auf demselben Monitor wie die Videoquelle platzieren und nach Monitorwechsel den Bereich neu setzen.

## Datenschutz

AniVox nutzt keine Telemetrie, keine Analytics, keine Cloud-KI und keine externen Fehlerreporter. Audio wird standardmäßig nicht dauerhaft gespeichert. Modell-Downloads erfolgen nur auf Benutzeraktion.

