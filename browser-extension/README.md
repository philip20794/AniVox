# AniVox Crunchyroll Bridge

Diese Manifest-V3-Erweiterung verbindet Crunchyroll im Browser lokal mit der AniVox Desktop-App. Sie beobachtet Fetch- und XHR-Antworten, bevorzugt deutsche ASS-Untertitel-URLs aus der Playback-Antwort und verwendet nur dann einen anderssprachigen ASS-Track, wenn kein deutscher vorhanden ist. Playerzeit-Updates werden an `ws://127.0.0.1:17873` gesendet.

Zusätzlich liest sie den sichtbaren Serientitel sowie Episodennummer und -titel aus dem normalen Crunchyroll-Seiten-DOM. Diese Metadaten haben Vorrang vor unvollstÃ¤ndigen Playback-Antworten und werden bei nachtrÃ¤glichem Laden der Seite aktualisiert.

Die Erweiterung verändert keine Crunchyroll-Antworten und implementiert keine DRM-Umgehung. Die Kommunikation zwischen Browser und AniVox bleibt lokal; AniVox lädt nur die von Crunchyroll bereitgestellte signierte ASS-Datei.

## Installation in Brave

1. AniVox starten.
2. `brave://extensions` öffnen.
3. Entwicklermodus aktivieren.
4. `Entpackte Erweiterung laden` wählen.
5. Den Ordner `browser-extension/` aus diesem Repository auswählen.
6. Crunchyroll-Seite neu laden und die Episode starten.

## Installation in Chrome

1. AniVox starten.
2. `chrome://extensions` öffnen.
3. Entwicklermodus aktivieren.
4. `Entpackte Erweiterung laden` wählen.
5. Den Ordner `browser-extension/` aus diesem Repository auswählen.
6. Crunchyroll-Seite neu laden und die Episode starten.

## Verhalten

- Bei `document_start` werden `fetch` und `XMLHttpRequest` im Main-World-Kontext beobachtet.
- Deutsche ASS-Tracks werden bevorzugt; ohne deutschen Track wird der erste andere verfügbare ASS-Track an AniVox gemeldet.
- Das beste sichtbare `HTMLVideoElement` wird gesucht.
- Während der Wiedergabe wird alle 150 ms ein PlayerState gesendet.
- Zusätzlich werden `play`, `pause`, `seeking`, `seeked`, `ratechange` und `loadedmetadata` gesendet.
