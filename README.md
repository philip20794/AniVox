# AniVox

AniVox ist eine lokal laufende Windows-Desktop-App zum automatischen Vorlesen deutscher Anime-Untertitel. Für Crunchyroll übernimmt eine lokale Browser-Bridge deutsche ASS-Untertitel direkt aus der normalen Wiedergabe; für andere Quellen bleibt OCR verfügbar. Die Originaltonspur wird standardmäßig über Windows-System-Loopback analysiert, während eigene TTS-Wiedergabe anhand exakter Playback-Zeitfenster aus der Sprecheranalyse ausgeschlossen wird.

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
- Crunchyroll-Bridge über lokale Browser-Extension mit direktem ASS-Untertitelimport ohne OCR
- ASS-Parser mit Style-Filter, Tag-Bereinigung und Playerzeit-Synchronisation
- zweistufige OpenAI-Episodenanalyse pro neuem Untertitel-Hash über die Responses API und strikte Structured Outputs: zuerst Episode/Character Registry, danach Sprecher/Performance/Sprechgruppen
- serienweite Character Registry sowie vorgerenderter, inhaltsadressierter WAV-Cache
- optionale lokale Qwen-HQ-VoiceDesign-/VoiceClone-Vorbereitung mit sofortigem Supertonic-3- und anschließendem Piper-Fallback
- Python-Sidecar über WebSocket auf `127.0.0.1`
- Piper-TTS mit lazy Voice Loading und Cache
- WASAPI System Loopback der Windows-Standardausgabe über `loopback-capture`
- optionaler process-spezifischer Loopback als experimenteller Modus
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

Für die einmalige Episoden-Sprecheranalyse muss `OPENAI_API_KEY` in der Umgebung des AniVox-Prozesses gesetzt sein. Der Schlüssel wird weder in Settings noch im Renderer gespeichert oder geloggt. Erst der gespeicherte Schalter **AI verwenden** aktiviert OpenAI-Analyse und Qwen-Vorbereitung; standardmäßig ist er aus. Ohne Schlüssel läuft AniVox mit dem bisherigen lokalen Ablauf weiter. Qwen wird für die Entwicklung optional mit `.\sidecar\.venv\Scripts\python.exe -m pip install -r sidecar\requirements-qwen.txt` installiert.

AniVox zählt beide von der App selbst ausgeführten OpenAI-Analysephasen separat anhand der von der Responses API gelieferten Input-/Output-/Gesamttokens und addiert sie für Episode und Tageskontingent. Die Anzeige ist deshalb ausdrücklich **Lokal erfasst**, wird unter `data/openai-token-usage.json` gespeichert und wechselt um 00:00 UTC auf den neuen Tag. Tageslimit und Sicherheitsreserve sind einstellbar; unterhalb der Reserve wird keine neue Analysephase ohne ausdrückliche Bestätigung gesendet.

## Crunchyroll ohne OCR

AniVox startet lokal einen Browser-Bridge-WebSocket auf `127.0.0.1:17873`. Die Erweiterung unter [browser-extension](browser-extension) erkennt auf Crunchyroll die deutsche ASS-Untertitel-URL aus der normalen Playback-Antwort, meldet sie an AniVox und synchronisiert die aktuelle Playerzeit. AniVox lädt die signierte ASS-Datei nur im Arbeitsspeicher, parst die Cues und liest dialogartige Styles vor. OCR bleibt für andere Anbieter und lokale Videos als Fallback aktiv.

Installation in Brave:

```text
brave://extensions
Entwicklermodus
Entpackte Erweiterung laden
browser-extension/ auswählen
```

Die Bridge verändert keine Crunchyroll-Antworten und umgeht kein DRM.

## Tests und Build

```powershell
npm run typecheck
npm run lint
npm run test
npm run build
```

Der Installer wird hier erzeugt:

```text
dist-installer/AniVox-Setup-x64.exe
```

Der ungepackte Smoke-Test-Build liegt hier:

```text
dist-installer/win-unpacked/AniVox.exe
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
├── lokale Browser-Bridge für Crunchyroll-ASS
├── System-Audio-Capture (Standard) und optionaler Process-Capture
├── globale Hotkeys
├── Python-Sidecar-Verwaltung
└── persistente Einstellungen

Vue Renderer
├── Hauptoberfläche
├── ASS-Cue-Synchronisation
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
├── Self-TTS-Ausschluss anhand der Playback-Zeitfenster
├── Piper TTS
└── Modellverwaltung
```

## Bekannte Einschränkungen

- DRM-geschützte Inhalte können schwarzen Bildschirm liefern. AniVox umgeht DRM nicht.
- System- und Process-Loopback benötigen Windows 10/11 x64 und ein funktionierendes natives `loopback-capture`-Addon.
- Eigene TTS wird nicht gelernt; überlappende Sprachsegmente werden vollständig gesperrt und Cue-Fenster auf saubere Originalaudio-Bereiche begrenzt.
- Tesseract.js lädt das deutsche OCR-Sprachmodell beim ersten OCR-Lauf und cached es lokal.
- Anime-Hintergrundmusik, Effekte und gleichzeitig sprechende Figuren können VAD und Sprecherzuordnung verschlechtern.
- `VoiceClass` ist eine grobe akustische Klasse (`male`, `female`, `unknown`), keine Identitäts- oder Geschlechtsbestimmung.
- Die reale OCR-Qualität hängt stark von Untertitelkontrast, Schriftgröße, CaptureRegion und DPI-Skalierung ab.

## Troubleshooting

- **OCR bleibt leer:** Untertitelrahmen prüfen, Quelle aktualisieren, anderes OCR-Preset testen.
- **Schwarzes Capture-Bild:** wahrscheinlich DRM oder geschützte Wiedergabe. Anderen Player oder ungeschützte Quelle testen.
- **Keine TTS-Ausgabe:** im Setup mindestens eine Piper-Stimme herunterladen und als Default-Stimme setzen.
- **Systemaudio bleibt leer:** Windows-Standardausgabe prüfen, Anime-Ton abspielen und im Debug-Feld kontrollieren, ob Buffer, RMS und Peak steigen.
- **Falsche Sprecherstimme:** Sprecher in der UI öffnen, `VoiceClass` oder TTS-Stimme manuell sperren/korrigieren.
- **DPI-Probleme:** Overlay auf demselben Monitor wie die Videoquelle platzieren und nach Monitorwechsel den Bereich neu setzen.

## Datenschutz

AniVox nutzt keine Telemetrie, Analytics oder externen Fehlerreporter. Nur lokal geparste Untertitelzeilen, Episodenmetadaten und die Serien-Character-Registry werden für die zwei gecachten Analysephasen an OpenAI gesendet; die rohe ASS-Datei, Audio, ASS-Header, Fonts und Attachments bleiben lokal. Der API-Schlüssel bleibt im Main-Prozess. Systemaudio wird nicht dauerhaft gespeichert; nur vorgerenderte TTS-WAV-Dateien werden lokal gecacht.

### Eigene KI-API

In der lokalen `.env` im AniVox-Benutzerverzeichnis (`%APPDATA%\AniVox\.env`; alternativ im Arbeitsverzeichnis) `KI_API_KEY` und `KI_API_BASE_URL` setzen und die Anwendung neu starten. Die Datei ist von Git ausgeschlossen. Unter „Episodenvorbereitung → KI-Analyse“ kann anschließend „Eigene KI-API“ gewählt werden. Der Endpunkt muss das OpenAI Responses API einschließlich JSON-Schema-Ausgabe unterstützen; verwendet wird `ki-api-chat`. `OPENAI_API_KEY` bleibt für OpenAI unverändert.
