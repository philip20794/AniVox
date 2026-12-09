# AniVox – Implementierungsplan und Fortschritt

Stand: 2026-12-09 · Konzept: [Episodenanalyse ohne Originalton](EPISODE_ANALYSIS_V2.md)  
Ausgangscommit: a1da2dac21ddfd1be538574c9aa40452b7be955c

## Fortschritt (verbindlicher Tracker)

**Implementierung: 1 von 6 Paketen abgeschlossen (17 %).** Prozentwert = abgeschlossene Pakete / 6, gerundet, kein Aufwandsschätzer.

| Paket | Umfang | Status | Abhängigkeit | Abschlussbeleg |
| --- | --- | --- | --- | --- |
| AP1 | Sichere Charakteridentität und Migration | Abgeschlossen | – | [AP1-Abnahme](#ap1-abnahme-und-wiederherstellung), 144 Node-Tests |
| AP2 | Mehrsprachige Evidenz und Sprecheranalyse | Offen | AP1 | – |
| AP3 | Externe Charakterrecherche und Gedächtnis | Offen | AP1 | – |
| AP4 | Mehrstufige KI-Kontrolle und Mehrfachsprecher | Offen | AP2, AP3-Schnittstelle | – |
| AP5 | Stimmprofile, Voice Casting, Performance und TTS-Integration | Offen | AP3, AP4 | – |
| AP6 | End-to-End-Preload, Qualität und Rollout | Offen | AP1–AP5 | – |

Statuswerte: Offen / In Arbeit / Blockiert / In Abnahme / Abgeschlossen. AP3 kann nach AP1 parallel zu AP2 umgesetzt werden. AP4 muss bei deaktivierter Recherche funktionieren.

## Arbeitsweise für Codex und weitere Implementierungssitzungen

1. Vor jedem Paket AGENTS.md, git status, aktuellen diff, Tracker und relevante Dateien lesen. Vorhandene lokale Arbeit schützen.
2. Paket auf In Arbeit setzen; konkrete Unteraufgaben des Pakets abarbeiten. Fokus auf einen durchgängigen, testbaren Stand statt lose Stubs.
3. Checkbox erst abhaken, wenn die Änderung umgesetzt und überprüft ist. Teilfortschritt mit Datum, Tests, offenen Risiken und Commit/PR im Log dokumentieren. Unklare technische Entscheidungen ausdrücklich festhalten.
4. Bei Blockade Status und Grund notieren; kein falsches Abhaken. Nach Unterbrechung zuerst den letzten Stand prüfen, dann fortsetzen.
5. Paket erst als Abgeschlossen markieren, wenn alle Abnahmekriterien und relevanten Tests erfüllt sind. Dann Tabellenstatus und Gesamtfortschritt aktualisieren; Link/Commit und Testergebnis als Beleg hinterlegen.
6. Diese Datei ist die maßgebliche Fortschrittsübersicht. Änderungen an Architekturentscheidungen zusätzlich im Konzept dokumentieren. Keine Implementierung als fertig melden, nur weil ein Prompt oder Schema existiert.

## AP1 – Sichere Charakteridentität und Migration

**Ziel:** Registry-Verschmutzung an der Quelle verhindern, alte Daten kontrolliert reparieren und IDs stabil halten.

- [x] Baseline der derzeitigen Merge-Logik und Fixtures für problematische Namen erfassen.
- [x] Wortbestandteil-Merges in characterIdentityKeys/normalizeRegistry ersetzen; sichere vollständige Namensvarianten, generische Rollen, nummerierte Nebenfiguren und sprachliche Aliasse unterscheiden.
- [x] Evidenzbasierte Alias-/Identitätsdaten, provisorische Figuren und nichtsprechende Entitäten modellieren; bestätigte und vorgeschlagene Merges trennen.
- [x] Versionsmigration mit Sicherung, nachvollziehbarem Remapping und manuellen Merge-/Split-/Korrekturmöglichkeiten implementieren. Unauflösbare historische Vermischungen zur erneuten Analyse markieren.
- [x] Registry-, Analyse- und Audio-Cache-Beziehungen bei Korrekturen berücksichtigen; manuelle Stimmen und unbetroffene Assets erhalten.
- [x] Tests, Dokumentation und Abnahme durchführen.

**Einstieg:** src/main/episodeAnalysisService.ts (normalizeRegistry, mergeRegistry, mergeCharacter, characterIdentityKeys), src/shared/models/episodePreparation.ts, tests/episodePreparation.test.ts, Persistenz-/Registry-UI.

**Abnahme:** Warrior 1/2, Black Left/Right und Father/Son bleiben getrennt; bestätigte Ruche/Luce- oder Elymas/Lord-Elymas-Varianten bleiben stabil; generische Aliasse lösen keinen globalen Merge aus. Migration ist wiederholbar, verlustarme Sicherung und Wiederherstellung sind getestet. Keine stillen Voice-Änderungen.

### AP1-Abnahme und Wiederherstellung

- Registry v4 verwendet eindeutige vollständige Namensschlüssel und bestätigte Aliasse. Rollen sind vom Serienabgleich ausgeschlossen. Unterscheidbare nummerierte Rollen behalten ihre ID innerhalb derselben Folge. ASS-Namensbelege bleiben mit Sprache, Folge und Zeilenreferenzen gespeichert. Figuren ohne belegte Sprechrolle bleiben als unbestätigt gekennzeichnet.
- Unter **Charakterstimmen** lassen sich Aliasse bestätigen oder verwerfen, Figuren mit expliziter Wahl der Zielstimme zusammenführen, am aktuellen Untertitel abspalten und Zeilen neu zuordnen. Das lokale Registry-Protokoll bewahrt die Quell-ID samt alter Stimme. Vorhandene Stimmprofile werden beim automatischen Abgleich beibehalten. Bei einer Abspaltung startet die neue Figur mit einer Kopie der Ausgangsbeschreibung, die sich separat ändern lässt.
- Beim ersten Laden sichert die App v1–v3 bytegenau in `data/series/<Serien-ID>/characters.pre-v4.json`. Verdächtige Alt-Aliasse werden zur Prüfung markiert. Zuordnungen ohne erhaltene Hinweise lassen sich aus der Registry allein nicht rekonstruieren. Betroffene gespeicherte Folgen erscheinen unter **Charakterstimmen** mit **Erneut analysieren**. Die App behält die bisherige Analyse und Audiodaten auf der Festplatte und übernimmt unveränderte Audioeinträge in die neue Analyse.
- Zur Wiederherstellung der reinen Migration AniVox schließen, die aktuelle `characters.json` separat sichern und `characters.pre-v4.json` als `characters.json` zurückkopieren. Beim nächsten Laden wird erneut migriert. Für ein Zurücksetzen nach späteren manuellen Änderungen ist eine zusammengehörige Sicherung von Registry, Folgenanalysen und Queue nötig. Unterbrochene Korrekturen setzt die App anhand von `characters.pending.json` fort.

## AP2 – Mehrsprachige Evidenz und Sprecheranalyse

**Ziel:** Robustere Zuordnung ohne Originalton und kompaktere KI-Prompts.

- [ ] ASS-Namen/Style/Suffixe, Produktionslabels, kombinierte Namen und Roh-Evidenz sauber unterscheiden.
- [ ] Alignment mit relativer Zeitüberdeckung und Grenzfallbehandlung implementieren; Fragmente und überlappende Ereignisse getrennt erhalten.
- [ ] Bei widersprüchlichen Namen mehrsprachigen Textkontext beifügen, auch wenn bereits Name-Hints existieren.
- [ ] Pro Zeile kompakte Kandidaten, Konflikte, Evidenzreferenzen und nachvollziehbare Rankingmerkmale erzeugen; korrelierte Tracks nicht als unabhängige Beweise behandeln.
- [ ] Sprecherprompt mit stabilem Szenen-/Episodenkontext und Sprachgruppenlogik anpassen, Schema/Cache-Versionen aktualisieren.
- [ ] Regressionen, Tokenvolumen und Timeout-Verhalten gegen Baseline prüfen.

**Einstieg:** src/shared/subtitles/analysisEvidence.ts, assParser.ts, styleFilter.ts, episodePreparation.ts, episodeAnalysisService.ts, tests/subtitleAnalysisEvidence.test.ts.

**Abnahme:** Grenzüberlappungen führen nicht zu falschem Sprecherwechsel; TYPE/CARTEL/Sign bleiben stumm; gesprochene Systemmeldungen bleiben erhalten. Konfliktfall wie Folge 7/187–189 wird anhand vollständiger Evidenz als Elymas aufgelöst oder bei fehlenden Belegen ausdrücklich als unsicher markiert. Alle Original-IDs bleiben erhalten; Gruppenkonsistenz automatisiert geprüft.

## AP3 – Öffentliche Charakterrecherche und dauerhaftes Gedächtnis

**Ziel:** Tatsächlich auftretende Charaktere mit verifizierbaren Informationen anreichern, offline funktionsfähig bleiben.

- [ ] Provider-Felder, Nutzungsbedingungen und zulässiges Caching von AniList/Jikan/offiziellen Quellen prüfen; Providerentscheidung dokumentieren.
- [ ] Optionalen Recherche-Service mit eindeutigem Serien-/Staffel-Matching und externen Figuren-IDs implementieren; keine neuen Pflichtanbieter für KI-Inferenz.
- [ ] Quellen-/Provenienzschema, Cache-Policy, Timeout/Rate-Limit/Backoff, Abbruch, Schalter und Offline-Fallback implementieren.
- [ ] Charaktergedächtnis für bisherige Episoden (Rolle, Beziehungen, Fähigkeiten, Anreden, Sprachmuster) mit Evidenzstatus, Konflikten, manuellen Korrekturen und Spoilergrenzen erweitern.
- [ ] Relevante Fakten kompakt in Charakter- und Sprecheranalyse einspeisen; externe Texte nur als Daten behandeln. Keine ungeprüften Namen automatisch mergen.
- [ ] UI/Diagnostik für Herkunft und Recherchefehler sowie Tests mit gemockten Provider-Antworten ergänzen.

**Einstieg:** neue fokussierte Main-Process-Module für Metadaten und Memory; episodeAnalysisService.ts, episodePreparation.ts, settingsStore.ts, IPC und Registry-UI nach Prüfung.

**Abnahme:** Titel-/Staffelmehrdeutigkeit bleibt ungelöst statt falsches Matching; 429, Timeout, leere Antwort, deaktivierte Recherche und Offlinebetrieb blockieren Preload nicht. Fakten sind nachvollziehbar und episode-spezifisch; kein Upload von Untertiteln oder Profilen an Rechercheanbieter. Aktuelle Providerregeln sind dokumentiert. Externe Synchronsprecherangaben führen nicht zu erfundenen akustischen Messwerten.

## AP4 – Mehrstufige KI-Kontrolle und Mehrfachsprecher

**Ziel:** Unsichere Zuordnungen gezielt nachprüfen und gleichzeitig gesprochene Zeilen korrekt modellieren.

- [ ] Diagnosefelder für Sicherheit und Evidenz/Reason-Codes sowie deterministische Konfliktregeln ergänzen; Modellwerte als unkalibriert kennzeichnen.
- [ ] Unabhängigen Review-Pass mit Alternativkandidaten, begrenztem Kontext und maximalen Nachprüfungen implementieren; bei Uneindeutigkeit null zulassen.
- [ ] Pipeline-Phasen, Caches, Quota, Abbruch, Zeitouts und Wiederaufnahme so erweitern, dass ein fehlgeschlagener Review nicht alle gültigen Teilergebnisse verwirft.
- [ ] speakerIds und Sprechmodus implementieren, Legacy-speakerId kompatibel migrieren; Sprachgruppen/Validierung und sämtliche Consumer prüfen.
- [ ] Gleichzeitige/sequenzielle Sprecher bis zur Audio-Ausgabe korrekt durchreichen: gemeinsames Audio zeitlich abstimmen und mischen, nur bei belegten Textgrenzen aufteilen; eindeutigen Fallback für unbekannte Sprecher bereitstellen.
- [ ] Bewertungs-/Konfliktansicht und Regressionstests integrieren.

**Einstieg:** episodeAnalysisService.ts, episodePreparation.ts, episodeQueueService.ts, appStore.ts, preparedAudioIndex.ts, IPC-/Manifest-Modelle und Playback-/TTS-Integrationsstellen.

**Abnahme:** Elymas+Luce bleibt als zwei Figuren in einer Originalzeile erhalten, beide Stimmen werden im passenden Modus hörbar; keine zusätzlichen erfundenen IDs. Konflikte gelangen begrenzt in Review, nicht jede Zeile wird erneut angefragt. Alte Analysen laden fehlerfrei. Jede lineId genau einmal, keine Gruppe mit inkompatiblen Sprechern. Unsichere Ergebnisse werden nicht als sichere Fakten gespeichert.

## AP5 – Voice Design, Performance und TTS

**Ziel:** Passende, unterscheidbare und dauerhaft stabile deutsche Stimmen mit situationsgerechter Darstellung.

- [ ] Qualitative Voice-Design-Felder (Gewicht, Resonanz, Stimmklang, Textur, Helligkeit, Artikulation, Behauchtheit, Dynamik, Grundtempo) und unknown-Werte ergänzen.
- [ ] VoiceDescription aus Charakterwissen und Designziel ableiten; strukturierte Merkmale einschließlich gender, apparentAge und pitch tatsächlich in konsistente englische Qwen-Designanweisungen übersetzen. Permanente Stimme und temporäre Emotion trennen. Keine als gemessen ausgegebenen Werte.
- [ ] Serienweites Voice Casting mit kompaktem Kontext vorhandener Profile implementieren. Neue Figuren gemeinsam und charaktergerecht kontrastieren; häufig gemeinsam auftretende Figuren priorisieren. Lokale Profilkonflikte erkennen, begrenzten KI-Review nur bei Bedarf auslösen; keine Neubesetzung pro Episode.
- [ ] Lokale akustische Ähnlichkeitsprüfung synthetischer Referenzen implementieren: vorhandene sherpa-onnx-/ONNX-Infrastruktur zuerst evaluieren, alternative Modelle (z. B. ECAPA-TDNN) nur bei Bedarf. Lizenz, Offlinebetrieb, Ressourcenbedarf, Vorverarbeitung, Audioqualität und versionierte, empirisch kalibrierte Vergleichsschwellen dokumentieren. Keine Audiodaten an externe Dienste senden.
- [ ] Qwen-Kandidaten vor Freigabe und Dialogrendering mit aktiven Serienreferenzen vergleichen. Bei Konflikten Zuordnung/Design prüfen und begrenzt alternative Kandidaten erzeugen. Nach Charakterpassung, Audioqualität und akustischer Unterscheidbarkeit auswählen; bei Budgetende verwendbaren Kandidaten mit sichtbarem Konfliktstatus anbieten. Fehlende Prüfung als ungeprüft kennzeichnen und Preload nicht blockieren.
- [ ] Embeddings anhand Audiohash, Modell-/Vorverarbeitungsversion cachen; Kandidaten wiederaufnehmbar und getrennt von aktiven Referenzen speichern. Laufzeit-, Speicher- und Generierungsbudgets festlegen; keine Prüfung pro Dialogzeile. Bestehende Modelle und CPU bevorzugen, GPU-/RAM-Nutzung mit Qwen abstimmen.
- [ ] Serienweite Bestandsprüfung auf Wunsch, Anzeige ähnlichster Stimmen, vergleichbare Hörproben und gezielte Neugenerierung anbieten. Gesperrte oder bereits verwendete Stimmen nur nach ausdrücklicher Freigabe ersetzen.
- [ ] Supertonic-Presetzuordnung separat anhand tatsächlich vorhandener Presets verbessern, bei erschöpfter Auswahl Mehrfachverwendung sichtbar machen. Engine-spezifische Prüfstatus und manuelle Overrides erhalten.
- [ ] Profilversionen, Verbesserungsvorschläge, Voice-Lock/Freigabe und manuelle Overrides implementieren. Freigabe atomar; Clone-Prompt-Cache und abhängige Audio-Assets anhand tatsächlich gewählter Referenzversion/Audiohash gezielt invalidieren. Unbeteiligte Stimmen unverändert lassen.
- [ ] Separaten Sprechtext plus Betonung, Dehnung, Stottern, Pausen, inneren Monolog, Flashback/Narration und optionale vokale Ereignisse modellieren. Originaltext bleibt unverändert.
- [ ] Bestehenden lokalen `src/shared/utils/ttsTextNormalizer.ts` und seine Consumer prüfen; Ausgangsfehler für `200.000 Gold`, Millionen/Milliarden, Flexion und Satzgrenzen mit Tests reproduzieren. Vollständige numerische Ausdrücke vor Einzelzahlen erkennen; deutsche Tausendergruppen, Dezimalzahlen, große Zahlen ohne Präzisionsverlust, Bereiche, Brüche, Vorzeichen, Prozent, Währungen, Einheiten, Uhrzeiten, Datum/Jahr, Ordnungszahlen und RPG-Werte korrekt in gesprochenes Deutsch umwandeln.
- [ ] Mehrdeutige Schreibweisen, Kennungen, Versionsnummern und Namen konservativ behandeln. Nur bei Bedarf kompakte kontextbezogene Aussprachevorschläge aus vorhandener Episodenanalyse übernehmen; Vorschläge positionsgebunden lokal auf Zahlenwert, Einheit, Reihenfolge und zulässige Lesart validieren. Keine zusätzlichen KI-Aufrufe für eindeutige Zahlen und keine freie Dialogumschreibung; unverifizierbare Vorschläge verwerfen.
- [ ] Gemeinsamen idempotenten Normalisierungspfad für Preload, Live-TTS, OCR und Fallbacks verdrahten; tatsächliche Engine-Eingabe und Originaltext getrennt halten. Performance-Marker auf expandierten Sprechtext abbilden, Zeitbudget neu bewerten, Normalisierungsversion und finalen Sprechtext bei Diagnose/Audio-Cache berücksichtigen. Nur abhängige Audios erneuern, Stimmen unverändert lassen. Offlinebetrieb ohne Kontext-KI sicherstellen.
- [ ] Qwen- und Supertonic-Fähigkeiten tatsächlich testen; engine-spezifische Umsetzung mit verständlichem Fallback statt erfundener Tags. Tempo-/Lautstärkeanweisungen dürfen Voice-Identität nicht ändern.
- [ ] Regressionstests für ähnliche/unähnliche Stimmen, unveränderte IDs, begrenzte Kandidatengenerierung, Prüfausfall, Locks, Freigabe, Cache-Invalidierung und Presetknappheit ergänzen; reale Referenz- und Clone-Hörproben durchführen.

**Einstieg:** episodePreparation.ts, episodeAnalysisService.ts, src/shared/tts/, src/shared/utils/ttsTextNormalizer.ts, appStore.ts, sidecar/app/tts/qwen_service.py, supertonic_service.py, entsprechende TS-/Python-Tests.

**Abnahme:** Bereits verwendete Stimme bleibt über Episoden stabil, auch bei Angst, Flüstern und Schreien. Neue Stimmen werden vor Dialogrendering auf Ähnlichkeit geprüft, Konflikte lösen begrenzte Kandidatengenerierung aus oder bleiben sichtbar; fehlende Prüfung gilt nicht als bestanden. Gleichgeschlechtliche Stimmen werden in realen Hörproben verglichen, einschließlich Clone-Ausgaben. Gesperrte und bereits verwendete Stimmen bleiben bis zur Freigabe unverändert. Freigegebene Änderung rendert nur abhängige Assets neu, auch bei identischer VoiceDescription und neuem Referenz-Audio. Embedding-Cache, Abbruch, Wiederaufnahme und Offline-Fallback sind getestet. Supertonic-Presetknappheit bleibt sichtbar. Dehnungen/Stottern werden nicht buchstabiert oder als Tags gesprochen. `200.000 Gold` wird als `zweihunderttausend Gold` an die Engine übergeben und in realen Hörproben korrekt ausgesprochen; alle Pflichtbeispiele in Konzept §5.5 sind als lokale Regressionstests abgedeckt. Keine veränderten Zahlenwerte, beschädigten Kennungen oder Überschreibung der Originaluntertitel. Preload, Live-/OCR-Pfade, Offline-Fallback, Performance-Marker und gezielte Cache-Invalidierung sind geprüft; beide Engines bleiben nutzbar. Hörproben und nicht unterstützte Merkmale dokumentieren.

## AP6 – End-to-End-Preload, Qualitätsmessung und Rollout

**Ziel:** Autonome, wiederaufnehmbare Pipeline im realen Windows-/Crunchyroll-Untertitelworkflow.

- [ ] Alle Phasen in vorhandener Queue verdrahten; Serienrecherche, Identität, Sprecher, Review, Performance, Sprechtextnormalisierung, Voice Casting, Referenzdesign, akustische Stimmprüfung, Validierung und Audio-Rendering mit Status anzeigen.
- [ ] Hash-/Schema-/Prompt-Versionierung, Migrations- und Cache-Invalidierungstests über alle Phasen abschließen. Registry- und Asset-Updates atomar/unter Serien-Synchronisierung durchführen.
- [ ] Diagnose für Konflikte, unbekannte Sprecher, Tokenverbrauch, Retries/Timeouts, Cache-Hits, Fortschritt pro Engine und früheste Fehlerstelle fertigstellen.
- [ ] Kleine geprüfte Gold-Fixtures für benannte und unbenannte Sprecher, gemischte Tracks, Fragmente, Rollenbezeichnungen, Mehrfachsprecher und Performance aufbauen. Keine kompletten geschützten Untertitel committen.
- [ ] Baseline/Neu-Messung: Präzision + Abdeckung, falsche Merges/Splits, Sprachgruppen, Vollständigkeit, Voice-Stabilität, Tokenverbrauch, Timeouts und Cache-/Preload-Erfolg vergleichen; Ziele anhand gemessener Baseline festlegen und dokumentieren.
- [ ] Voice-Diversity-Baseline und Neu-Messung getrennt je Engine: mindestens fünf ähnliche männliche und fünf ähnliche weibliche synthetische Zielstimmen, soweit bei Supertonic verfügbar; gleiche Figuren über unterschiedliche Texte und Performance vergleichen. Blindhörproben mit identischem und unterschiedlichem Text, Verwechslungen, Charakterpassung, Natürlichkeit, engste paarweise Embedding-Abstände, Fehlalarme/übersehene Konflikte, ungelöste Konflikte und Neugenerierungsquote dokumentieren. Kalibrierungs- und Abnahmebeispiele trennen; Schwellen und konkrete Qualitätsziele aus Baseline vor finaler Abnahme ableiten. Zusätzliche Zeit, RAM/VRAM, Speicher und API-Token erfassen; Wiederverwendung des Caches prüfen.
- [ ] Zahlenaussprache im End-to-End-Test je verfügbarer Engine und im lokalen Live-/OCR-Fallback prüfen: Pflichtbeispiele aus Konzept §5.5, tatsächlich gesendeter Sprechtext, Werte-/Einheitentreue, Mehrdeutigkeits-Fallback, korrekte Performance-Marker, unveränderte Anzeige und selektive Neuberechnung alter Audios. Reale Hörproben und verbleibende Aussprachegrenzen dokumentieren; kein zusätzlicher KI-Aufruf für eindeutige Zahlen.
- [ ] Realen Preload mehrerer Episoden ohne Wiedergabe/Originalton, Abbruch und Wiederanlauf, Offline-Fallback und Wiedergabe vorbereiteter Audios testen. Rückkehr zur vorherigen Analyseversion ermöglichen.
- [ ] Release-/Migrationshinweise, Nutzeroptionen, verbleibende Grenzen und finale Abnahme dokumentieren.

**Einstieg:** episodeQueueService.ts, episodeAnalysisService.ts, appStore.ts, Queue-/Analyse-UI, Tests und README/AGENTS bei ausdrücklicher Richtlinienentscheidung.

**Abnahme:** Eine Folge lässt sich ohne laufenden Player vollständig analysieren und vertonen. Abgebrochene Arbeit setzt bei gültigem Zwischenstand fort. Qwen-/Supertonic-Pfade und bisherige OCR-/Fallback-Workflows bleiben funktionsfähig. Gold-Fixtures und reale Hörproben liefern dokumentierte Ergebnisse; Voice-Diversity-Ziele anhand der Baseline sind nachweisbar geprüft, einschließlich Stabilität derselben Figur, natürlicher Charakterpassung, Verwechslungen verschiedener Figuren und Ressourcenbedarf. Abweichungen und Engine-Grenzen offen dokumentieren; keine ungeprüften Erfolgsquoten.

## Validierung

Je nach Paket zunächst fokussierte Vitest-/Pytest-Tests, dann:

```powershell
npm run typecheck
npm run test:node
npm run lint
git diff --check
```

Bei Sidecar-Änderungen zusätzlich npm run test:python. Bei Integration npm run build:main und npm run build:renderer. Vollständigen Windows-Build nur an einem kohärenten Meilenstein nach AGENTS.md. Tests, die nicht ausführbar sind, ausdrücklich mit Grund notieren; nicht als bestanden zählen.

## Fortschrittslog

| Datum | Paket | Änderung / Ergebnis | Beleg / Nächster Schritt |
| --- | --- | --- | --- |
| 2026-12-09 | Planung | Ausgangscode gezielt gelesen, Zielkonzept und sechs Arbeitspakete definiert. Keine Laufzeittests und keine Softwareänderungen. | AP1 beginnen: Baseline und Merge-Regressionen. |
| 2026-12-09 | AP1 | Baseline: Registry v3 verwendete ganze Namen und Namensbestandteile ab vier Zeichen gemeinsam als Schlüssel. Damit kollidierten `Warrior 1/2` über `warrior` und `Black Left/Right` über `black`. Rollenaliasse konnten `Father` und `Son` mit `Aisas` verbinden. Die Merge-Regel behielt jeweils die erste Stimme. | Synthetische Fixtures in `tests/episodePreparation.test.ts`; 32 bestehende Episodentests mit der neuen Implementierung vor Ergänzung der AP1-Tests bestanden. |
| 2026-12-09 | AP1 | Registry v4, Migration und Wiederherstellung, manuelle Identitätskorrekturen samt Queue-/Audio-Abgleich und gezielte Neuanalyse abgenommen. | Commit `Implement episode analysis AP1 character identity`. Typecheck, 144 Node-Tests, Lint (0 Fehler, 398 Vue-Warnungen), Main- und Renderer-Build sowie Diff-Prüfung bestanden. Abnahme mit lokalen Fixtures und gemockten KI-Antworten. |

| 2026-12-09 | Planung AP5/AP6 | Serienweites Voice Casting, lokale akustische Prüfung, begrenzte Kandidatenauswahl, Bestandsprüfung und Voice-Diversity-Abnahme ergänzt. Keine Softwareänderungen oder Laufzeittests; Paketstatus unverändert. | Konzept §5–6; Modellwahl und Schwellen anhand Baseline evaluieren. |

| 2026-12-09 | Planung AP5/AP6 | Deutsche Sprechtext- und Zahlennormalisierung ergänzt; vorhandenen lokalen Zahlenkonverter und konkrete Tausendergruppen-/Größenordnungsprobleme im Quellcode identifiziert. Keine Softwareänderungen oder Laufzeittests; Paketstatus unverändert. | Konzept §5.5; Regressionen und gemeinsame TTS-Aufrufpfade in AP5 prüfen. |

## Offene Entscheidungen vor Umsetzung

- Recherche-Provider und zulässige Persistenz nach aktueller Dokumentation auswählen; keine feste Anbieterabdeckung voraussetzen.
- AGENTS.md und vorhandene konfigurierbare Analyse-API widersprechen sich bezüglich externer Inferenz. Keine neue Cloud-Pflicht oder Provideränderung ohne ausdrückliche Richtlinienklärung.
- Review-Schwellenwerte, Tokenbudgets und konkrete Genauigkeitsziele anhand einer überprüften Baseline bestimmen.
- Multi-Speaker-Mischung, Wortmarker und Performance-Unterstützung je TTS-Engine praktisch überprüfen.
- Eignung vorhandener Speaker-Embedding-Modelle für deutsche TTS-Referenzen und Clone-Ausgaben, Lizenz und Ressourcenbedarf prüfen; Modell-/Vorverarbeitungsversion, Ähnlichkeitsschwellen, Kandidatenbudget und konkrete Voice-Diversity-Ziele empirisch festlegen. Supertonic-Presetgrenzen separat dokumentieren.
