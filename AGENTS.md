# AGENTS.md

## Project

AniVox is a local Windows 10/11 x64 desktop app that reads German anime subtitles aloud and assigns stable German TTS voices to detected original speakers.

All core processing must remain local. No paid APIs, cloud AI, telemetry, analytics, or external inference services.

## Stack

- Electron + Vue 3 + TypeScript + Vite + Pinia
- Python sidecar
- Piper for local German TTS
- sherpa-onnx / ONNX for VAD, speaker embeddings and voice analysis
- Tesseract.js as OCR fallback
- Chromium extension for Crunchyroll integration

## Current architecture

### Crunchyroll path — preferred

```text
Crunchyroll
-> browser extension
-> detect playback metadata + de-DE ASS URL
-> send playback info/currentTime to AniVox
-> parse ASS
-> select active cue
-> filter non-dialogue events
-> speaker analysis
-> TTS
```

For Crunchyroll, OCR and screen capture are not required.

Do not bypass DRM, decrypt protected media, or download protected video/audio streams. Reading subtitle metadata exposed by normal playback responses is part of the intended design.

### OCR fallback

```text
window/screen
-> capture region
-> change detection
-> preprocessing
-> OCR
-> stabilizer
-> duplicate detection
-> normalization
-> speaker/TTS pipeline
```

Keep OCR functional for non-Crunchyroll sources.

## Audio and speaker pipeline

System audio loopback is the default source. Do not require a Brave/Chrome PID in the normal workflow.

```text
Windows default output
-> WASAPI loopback
-> 16 kHz mono float32
-> ring buffer
-> VAD
-> speech segment
-> speaker embedding
-> online clustering
-> VoiceClass
-> stable TTS voice
```

```ts
type VoiceClass = 'male' | 'female' | 'unknown';
```

`VoiceClass` is only an acoustic class, not a reliable determination of a person's actual gender.

### Self-TTS exclusion

AniVox's own TTS is present in system loopback. Audio overlapping AniVox TTS playback must not:

- create speaker clusters
- update speaker centroids
- contribute to VoiceClass classification

Capture may continue while TTS plays.

For ASS subtitles, prefer clean original-audio windows around cue start for speaker matching.

## Speaker behavior

- Same original speaker should resolve to the same cluster later.
- Speaker-to-TTS assignment must remain stable within a profile.
- Manual user overrides always win.
- If speaker detection is too uncertain or slow, use the default voice instead of delaying playback excessively.
- Never use fake/simulated speaker IDs in production.

## ASS handling

Parse at least: start, end, style, name, text.

- Never speak ASS override tags.
- Convert `\\N` to a natural separator.
- Do not speak every event blindly; ASS can contain signs, labels, titles, names, opening/ending text, etc.
- Style filtering must be configurable and generic, not episode-specific.

Known dialogue-like examples: `Default`, `Internal`, `Top`, `Overlap`, `Flashback`, `Narrator`, `Flashback - Internal`.

Known likely non-dialogue examples: `OP_Schild`, `OP_Schild2`, `OP_Titel + Nächste Folge`, `Namen_G`, `Namen_K`, `Steckbrief`, `Opening`, `Ending`.

Treat these as hints, not universal rules.

## TTS

Use local Piper voices discovered from installed model metadata. Do not assume a model exists because a display name exists.

Keep per-speaker voice assignment stable. Favor low latency over unnecessary preprocessing.

## UI rules

UI language: German.

In Crunchyroll mode show at least:

- browser connection
- episode ID when known
- subtitle language/format
- loaded cue count
- player time
- current cue
- current speaker
- current TTS voice

Video/capture controls should be hidden, disabled, or clearly marked unnecessary in Crunchyroll mode.

OCR mode keeps capture controls.

## Runtime diagnostics

Diagnostics must reveal the earliest failing stage. Do not report a subsystem merely as `ready` when its runtime stream is inactive.

Keep useful state for:

- subtitle source / browser connection / current cue
- audio source / capture active / RMS / peak / ring buffer / VAD
- embedding created / speaker ID / similarity / VoiceClass / self-TTS exclusion
- TTS text / voice / generation time / playback state / subtitle-to-audio latency

## Persistence

Profiles are local only. They may store source settings, OCR/TTS settings, speaker clusters/centroids, names and manual overrides.

Do not upload profiles or audio data.

## Electron security

Keep:

```ts
nodeIntegration: false
contextIsolation: true
```

Use a narrow typed preload bridge. Only send structured-clone-safe plain data over IPC.

Do not send DOM objects, MediaStreams, Electron-native objects, Vue proxies, functions, or Error instances directly through IPC.

## Browser extension

Location: `browser-extension/`

Targets Chromium browsers, especially Brave and Chrome.

If page `fetch`/XHR interception is required, ensure it runs in the page MAIN world. Observe playback responses without mutating them; use `response.clone()` when inspecting fetch responses.

Communication with AniVox must remain local.

## Coding rules

- Preserve working architecture unless there is a clear technical reason to change it.
- Fix the earliest failing stage instead of changing downstream code blindly.
- Prefer small focused modules.
- Keep TypeScript strict; avoid `any` without a documented reason.
- Reuse existing helpers/types before adding duplicates.
- Keep Windows-specific code behind clear interfaces.
- Do not leave production TODOs, fake implementations, placeholder buttons, or simulated core data.
- Do not introduce dependencies for trivial functionality.

## Agent workflow

Before changing an existing working tree:

1. `git status --short`
2. inspect `git diff`
3. inspect recently modified/relevant files
4. check for partial refactors, TODOs, broken imports or unfinished runtime wiring
5. continue the existing implementation rather than restarting

Previous sessions may stop because of usage/token limits. Never assume the last task completed cleanly.

Do not repeatedly reread the whole repository. Prefer targeted `rg`, `git diff`, focused files and focused tests.

## Validation order

During development prefer:

```text
focused test
-> typecheck
-> relevant tests
-> build:main / build:renderer when needed
-> full installer build only at a coherent milestone
```

Do not rebuild the PyInstaller sidecar unless sidecar changes require it.

Typical commands:

```powershell
npm run typecheck
npm run test
npm run lint
npm run build:main
npm run build:renderer
npm run build
.\sidecar\.venv\Scripts\python.exe -m pytest sidecar/tests
node --check browser-extension\content.js
git diff --check
```

Before a full Windows build, old processes may lock packaged files:

```powershell
taskkill /F /IM AniVox.exe
taskkill /F /IM anivox-sidecar.exe
```

Ignore "process not found" when nothing is running.

## Current live-test target

A successful Crunchyroll run should reach:

```text
Browser connected: yes
Subtitle: de-DE / ASS
Cues loaded: > 0
Player time: synchronized
Current cue: correct
Audio capture: active
Audio buffer: > 0
RMS/Peak: > 0 while anime audio plays
VAD: speech during dialogue
Speaker: stable speaker_x instead of always unknown
VoiceClass: classified or unknown at low confidence
TTS voice: stable per speaker
Own TTS: excluded from speaker learning
```

If this fails, diagnose the first line in that chain that is wrong.

## Non-goals

Do not add:

- DRM bypass/decryption
- protected media downloading
- cloud AI or paid APIs
- telemetry/analytics
- default persistence of full anime audio
- silent user-data uploads

## Final response after substantial work

Keep it short and concrete:

- what was already present
- what changed
- tests/checks passed
- whether the real runtime path is connected
- remaining concrete blocker
- exact next live-test steps
