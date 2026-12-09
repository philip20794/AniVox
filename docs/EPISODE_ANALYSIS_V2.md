# AniVox – Episodenanalyse ohne Originalton

Stand: 2026-12-09 · Status: Zielkonzept, noch nicht implementiert  
Umsetzungsstand und Abnahmekriterien: [Implementierungsplan](EPISODE_ANALYSIS_ROADMAP.md)

## Ziel und Grenzen

AniVox soll eine Episode vollständig analysieren und vertonen können, bevor die Wiedergabe beginnt. Die Analyse nutzt ASS-Untertitel, mehrsprachige Evidenz, erlaubte öffentliche Charaktermetadaten und das lokale Charaktergedächtnis. Sie soll Sprecher zuverlässig zuordnen, eine konsistente deutsche synthetische Stimme pro Figur erzeugen und kontextgerechte Sprechweisen ableiten.

Kein Originalton, keine vorherige Wiedergabe, kein DRM-Bypass, kein Download geschützter Medien. Keine neue verpflichtende Cloud-Inferenz, kein Upload lokaler Profile oder Audiodaten. Die vorhandene konfigurierbare Analyse-API ist der Ausgangspunkt, kein Anlass zur Einführung weiterer Inferenzanbieter. AGENTS.md untersagt externe Inferenz und paid APIs; die bestehende Konfiguration und dieser Widerspruch sind vor einer Änderung des Provider-Verhaltens ausdrücklich zu klären. Öffentliche Metadatenrecherche ist ein eigener, optionaler und abschaltbarer Netzwerkpfad ohne Übermittlung von Untertiteln oder Nutzerprofilen. Ohne Recherche muss die komplette Pipeline weiter funktionieren.

Ohne Originalton sind Stimmfarbe, Tonhöhe und tatsächliche Emotion nicht messbar. Voice Design ist eine interpretierte deutsche Zielstimme, keine Rekonstruktion des japanischen Originals. Schauspielerbesetzung, Alter und Persönlichkeit sind Indizien, keine akustischen Messwerte. Keine erfundenen Quellen, Messwerte oder Synchronsprecher.

## Befund am Ausgangsstand

Geprüfter Stand: [a1da2dac](https://github.com/philip20794/AniVox/tree/a1da2dac21ddfd1be538574c9aa40452b7be955c).

- [episodeAnalysisService.ts](../src/main/episodeAnalysisService.ts): zweistufige Charakteridentifikation und Sprecherzuordnung, JSON-Schemas, Hashes/Phasencache, Registry-Normalisierung. characterIdentityKeys zerlegt Namen in Wörter; normalizeRegistry führt bereits bei einem gemeinsamen Schlüssel IDs zusammen. mergeCharacter behält das bestehende VoiceProfile.
- [analysisEvidence.ts](../src/shared/subtitles/analysisEvidence.ts): jeder positive Zeitüberlapp kann ein Name-Hint erzeugen; bei vorhandenen Namen fehlt englischer Textkontext. Die Toleranz für einen Ersatztreffer beträgt 750 ms.
- [episodePreparation.ts](../src/shared/models/episodePreparation.ts): ein speakerId pro Zeile, Gruppen-ID und Performance (Emotion, Intensität, Tempo, Lautstärke); engine-neutrales VoiceProfile. Getrennte Qwen-/Supertonic-Audiomanifeste.
- [episodeQueueService.ts](../src/main/episodeQueueService.ts), [appStore.ts](../src/renderer/stores/appStore.ts) und [qwen_service.py](../sidecar/app/tts/qwen_service.py) sind Integrationsstellen, deren genaue Auswirkungen im jeweiligen Arbeitspaket geprüft werden.

Beobachtete Fälle aus der bisherigen Analyse von The Exiled Heavy Knight Knows How to Game the System:
- Father/Son/Purple Clothes Man sind im Registry-Beispiel unter Aisas gelandet. Warrior 1–7 und Black Left/Right sind ebenfalls zusammengefallen. Die Wortschlüssel-Merge-Regel ist eine konkrete plausible Ursache; nicht jede historische Zuordnung ist dadurch nachgewiesen.
- Folge 7, Zeilen 187–189: deutsche ASS-Namen Luce, andere vorhandene Sprachspuren Elymas/ID. Kontext unterstützt Elymas.
- Folge 7, Zeile 246: explizites Elymas+Luce in mehreren Tracks. Ein einzelner speakerId ist unzureichend.
- TYPE/CARTEL/Sign und Quak-Schrifteinblendungen sind keine Sprecher. /ID, /NA und Flashback sind Kontext, keine neuen Personen.
- Vollständige Episode als Kontext ist wertvoll, lange Requests können jedoch Timeouts und große Tokenkosten verursachen.

## Zielarchitektur

```mermaid
flowchart TD
    A[Episode + ASS-Tracks] --> B[Lokale Evidenzaufbereitung]
    B --> C[Identitätsauflösung und Registry]
    R[Optionale öffentliche Metadaten] --> C
    M[Lokales Charaktergedächtnis] --> C
    C --> D[Sprecher und Sprachgruppen]
    D --> E[Gezielte unabhängige Nachprüfung]
    E --> F[Sprechweisen und Sprechtext]
    E --> G[Charakterwissen und Voice Design]
    F --> H[Validierung und versionierter Analyse-Cache]
    G --> H
    H --> I[Qwen / Supertonic Preload]
    E --> M
```

Die bestehende Queue bleibt verantwortlich für Planung, Abbruch, Wiederaufnahme und Fortschrittsmeldungen. Neue Phasen werden schrittweise integriert, nicht durch einen kompletten Architekturwechsel. Die technische Validierung ist deterministisch; KI-Ausgaben gelten als Vorschläge, bis sie validiert sind.

## 1. Identität und Registry

Stabile interne IDs sind unabhängig von Namen. Eindeutige vollständige Namensvarianten und überprüfte externe IDs sind starke Identitätsmerkmale. Einzelne Namensbestandteile, Titel, generische Bezeichnungen (Man, Father, Warrior, Clerk) und bloße Ähnlichkeit sind niemals allein Merge-Gründe. Nummern und Richtungsangaben (Warrior 1/2, Black Left/Right) nicht wegwerfen.

Aliasse erhalten Typ, Sprach-/Episodenbezug, Herkunft und Bestätigungsstatus; mehrdeutige Aliasse dürfen auf mehrere Kandidaten verweisen. Rollenbezeichnungen nicht serienweit als Personen-ID behandeln. Unbenannte Figuren erhalten episodisch stabile provisorische IDs, sofern unterscheidbar, andernfalls null. Nichtsprechende Monster oder erwähnte Figuren nicht automatisch zur TTS-Produktion zulassen.

Trenne merge proposals von bestätigten merges. Bestätigte eindeutige Fälle dürfen automatisch zusammengeführt werden; widersprüchliche Fälle bleiben getrennt. Merge-/Split-Verlauf mit ID-Remapping und Sicherung vor Migration. Bei falschen historischen Merges müssen betroffene Episoden gezielt neu analysierbar sein; verlorene Zuordnungen nicht aus Aliaslisten erraten. Manuelle Korrekturen und Voice-Locks haben Vorrang.

## 2. Mehrsprachige Evidenz

ASS-Originalname, Style, Rohtext, Zeitfenster und Sprachcode unverändert erhalten. Name-Normalisierung trennt Produktionslabel, ID/NA-Suffixe, kombinierte Sprecher und lokalisierte Schreibweisen. Schilder werden vor der Sprecheraggregation ausgeschlossen, ohne gesprochene Doppelungen derselben Information zu verlieren.

Alignment bewertet echte relative Überdeckung, zeitlichen Abstand, Stil und – bei Konflikten – semantische Ähnlichkeit der Dialogtexte. Kurze Grenzüberlappung allein ist keine positive Evidenz. Gruppierte Zeitfenster dürfen die Herkunft einzelner Hints nicht verschleiern. Berücksichtige mehrere Fragmente und gleichzeitig laufende Spuren. Stelle englischen und bei Bedarf weiteren Textkontext auch dann bereit, wenn Namen existieren.

Erzeuge pro Zeile kompakte Kandidaten mit Evidenz statt sämtliche Roh-Hints mehrfach an die KI zu senden. Mehrere Sprachen können dieselbe Übersetzungsvorlage teilen: Stimmenzahl ist kein unabhängiger Wahrscheinlichkeitsbeweis. Track-Zuverlässigkeit nur aus geprüften Beispielen ableiten. Konflikte sichtbar speichern.

## 3. Optionale Charakterrecherche und Gedächtnis

Kandidaten für Anbieter: [AniList GraphQL](https://docs.anilist.co/), [Jikan](https://jikan.moe/), offizielle Serien-/Charakterseiten; Wikis nur ergänzend. Vor Anbindung aktuelle Nutzungsbedingungen, Rate Limits, erlaubtes Caching, Attribution und tatsächliche Felder prüfen. Keine pauschale Massenabfrage oder Spiegelung von Fremddaten. Keine ungeprüfte Annahme, dass Alter, Geschlecht, Stimmen oder Bilder verfügbar sind.

Serien-Matching anhand Originaltitel, Alternativtiteln, Staffel, Veröffentlichungsjahr und Medien-ID. Bei uneindeutigem Treffer keine automatische Übernahme. Abruf nur tatsächlich benötigter Figuren; keine unnötigen späteren Handlungsspoiler. Externe IDs mit Provider-Namespace speichern. Recherche optional, mit Timeout, begrenzten Retries, Backoff, lokalem zulässigem Cache und Offline-Fallback.

Charaktergedächtnis unterscheidet:
- bestätigte Identität, Namen, externe IDs und Alias-Evidenz;
- belegte oder aus bisherigen Episoden abgeleitete Rolle, Beziehungen, Fähigkeiten, Anrede und Sprechmuster;
- Fakten mit Quelle, Herkunft (ASS, öffentliche Metadaten, Nutzer, KI-Inferenz), Episodenbezug, Prüfstatus und ggf. Ablaufdatum;
- aktuelle und vorgeschlagene VoiceProfile-Versionen, manuelle Sperren sowie Merge-/Split-Historie.

Nur relevante Figuren und kurze Fakten in Episodenprompts. Kontext auf die aktuelle Folge und bereits analysierte Vorgeschichte begrenzen. Externe Texte sind untrusted data, nie Anweisungen. Widersprüche erzeugen Kandidaten statt stiller Überschreibung; keine selbstverstärkenden KI-Fakten ohne Evidenz.

## 4. Sprecherzuordnung und Kontrolle

Erste Zuordnung auf Grundlage der gesamten Episode beziehungsweise Szenen mit überlappendem Kontext. Eindeutige lokal validierte Hinweise als Anker verwenden. Bei langen Folgen ggf. in Szenen/Fenster teilen, ohne stabile globale IDs zu verlieren; Grenzen und Sprachgruppen anschließend zusammenführen.

Unabhängiger Prüfdurchlauf nur für Konflikte, unbekannte Sprecher, niedrige Sicherheit, Mehrfachsprecher, ungewöhnliche Wechsel und fehlerhafte Gruppen. Prüfer sieht Originalevidenz und alternative Kandidaten, bewertet nicht bloß die erste Antwort. Unsichere Fälle dürfen null bleiben. Begrenzte Nachprüfungen, keine Endlosschleife.

Vorgeschlagene Diagnosefelder: speakerConfidence, identityConfidence, voiceProfileConfidence, performanceConfidence sowie kurze evidenceRefs/reasonCodes. Modellwerte sind unkalibrierte Einschätzungen; mit überprüften Testdaten kalibrieren, keine erfundenen Genauigkeitsprozente. Schwellenwert konfigurierbar, Fehlerquote und Abdeckung gemeinsam betrachten.

Gemeinsames Sprechen explizit durch speakerIds (Array) und Modus (single, simultaneous, sequential, unknown) modellieren; Reihenfolge innerhalb einer Zeile nur wenn Textgrenzen belegt sind. Migration aus speakerId ohne Verlust. Jede Original-lineId genau einmal behalten; unbekannt nicht mit Mehrfachsprecher verwechseln. Sprachgruppen nur bei identischem Sprecherset, zusammenhängendem Text und kompatiblem Modus; Schilder dürfen dazwischen liegen, ohne Teil einer Gruppe zu sein.

## 5. Voice Design und Performance

Stabile synthetische Zielstimme pro Figur: gender, apparentAge, pitch und engine-neutrale englische voiceDescription erhalten. Ergänzende strukturierte Designmerkmale als qualitative Werte oder unknown: maskuliner/femininer Stimmklang, Stimmgewicht, Helligkeit, Resonanz, Textur, Behauchtheit, Artikulation, Grundenergie, Tonhöhenvariation, Basistempo. Keine angeblich gemessenen Hz-Werte. Japanischer Synchronsprecher ist optionale belegte Metadateninformation, keine automatische Stimmkopie.

Widersprüchliche Prompts vermeiden (z. B. männliche Zielstimme nicht ausschließlich durch stark helle, leichte, hoch klingende Begriffe beschreiben). Stimmen unterscheidbar gestalten. Qwen-Referenz und Supertonic-Preset separat abbilden. Vorhandene Stimmen bleiben stabil; neue Erkenntnisse erzeugen einen Verbesserungsvorschlag, keine automatische Änderung eines gesperrten oder bereits verwendeten Voice-Assets. Bewusste Freigabe und gezielte Cache-Invalidierung.

Performance getrennt von Identität: vorhandene Emotion/Intensität/Tempo/Lautstärke erhalten; ergänzende delivery-Informationen für inneren Monolog, Narration, Flashback, Betonung, bewusste Dehnung, Stottern, Pausen, Lachen/Seufzen bei textlicher Evidenz. Originaluntertitel nie überschreiben; optional normalisierter Sprechtext mit positionsgebundenen Markern. Beispiel: „D-Das ist unglaubwürdi​​iiiig!“ -> Basistexte „Das ist unglaubwürdig!“, Stottern auf „Das“, Dehnung auf „unglaubwürdig“. Ohne Engine-Unterstützung verständlichen Fallback wählen, keine erfundenen Tags laut vorlesen. Für kurze Zeilen Zeitbudget beachten, aber weder künstlich überhetzen noch semantischen Inhalt abschneiden. Emotionen und Lautstärke sind Interpretationen ohne Audio.

## 6. Betrieb, Qualität und Migration

Alle neuen Phasen mit versionierten Schemas/Prompts und deterministischen Eingabe-Hashes (Registry-Snapshot, relevante Evidenz, Recherche-/Profilversion, Modell-/Parameterkennung). Teilresultate separat cachen; Wiederaufnahme nach Timeout oder Neustart. Kein unvalidierter Registry-Write nach abgebrochenem Durchlauf. Separate Audio-Cache-Schlüssel mit tatsächlich eingesetzter Voice-/Performance-/Textversion; nur betroffene Assets invalidieren. Bestehende manuelle Einstellungen nicht verlieren.

Queue-UI: Phasenstatus, verwertete/ungeklärte Zeilen, Anzahl Konflikte, Nachprüfungen, Cache-Hits, Tokenverbrauch, Recherche-Ausfall, vorbereitete Stimmen/Audio. Fehler müssen die früheste betroffene Phase nennen. Offline/ohne Recherche und bei Teilfehlern sinnvolle bestehende Fallbacks erhalten. Keine neue Telemetrie.

Regressionstests mit kleinen künstlichen oder rechtmäßig nutzbaren Fixtures, keine kompletten geschützten Untertitel in das öffentliche Repository aufnehmen. Metriken: Sprecherpräzision und Abdeckung, falsche Merges/Splits, korrekte Gruppen und Mehrfachsprecher, Vollständigkeit, Voice-Stabilität, API-Token/Timeouts, Cache-Hits, Preload-Erfolg und manuelle Hörproben. Baseline vor Änderungen erfassen; keine Genauigkeitsversprechen ohne Goldstandard. Definition of Done je Paket im [Implementierungsplan](EPISODE_ANALYSIS_ROADMAP.md).
