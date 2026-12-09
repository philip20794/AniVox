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
    E --> G[Charakterwissen und serienweites Voice Casting]
    F --> H[Validierung und versionierter Analyse-Cache]
    G --> H
    H --> J[Referenzdesign und akustische Stimmprüfung]
    J --> I[Qwen / Supertonic Preload]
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

Widersprüchliche Prompts vermeiden (z. B. männliche Zielstimme nicht ausschließlich durch stark helle, leichte, hoch klingende Begriffe beschreiben). Strukturierte Merkmale einschließlich gender, apparentAge und pitch in eine konkrete, konsistente englische Qwen-Designanweisung übersetzen, statt sie lediglich zu speichern. Stimmen unterscheidbar gestalten, ohne künstliche Überzeichnung. Qwen-Referenz und Supertonic-Preset separat abbilden. Vorhandene Stimmen bleiben stabil; neue Erkenntnisse erzeugen einen Verbesserungsvorschlag, keine automatische Änderung eines gesperrten oder bereits verwendeten Voice-Assets. Bewusste Freigabe und gezielte Cache-Invalidierung.

### 5.1 Serienweites Voice Casting

Neue Stimmen gemeinsam mit den bereits vergebenen Stimmen einer Serie entwerfen. Charakterwissen, Alter, Rolle, Persönlichkeit und Sprachmuster begrenzen sinnvolle Designvarianten. Besonders ähnliche Figuren (z. B. mehrere junge erwachsene Männer) über passende Kombinationen aus Tonhöhe, Gewicht, Resonanz, Textur, Artikulation und natürlichem Grundtempo abgrenzen. Wiederkehrende Hauptfiguren und häufig gemeinsam auftretende Sprecher priorisieren; freigegebene Stimmen als feste Anker behandeln. Keine bloßen Synonymvarianten desselben generischen Prompts und keine unpassende Stimme nur zur Maximierung des Abstands.

Kompakten Casting-Kontext aus IDs und qualitativen Profilmerkmalen relevanter Stimmen bereitstellen; keine vollständige Registry oder Audiodaten zusätzlich an die Analyse-API senden. Konflikte zunächst lokal anhand der strukturierten Profile erkennen; nur bei Bedarf begrenzten Design-Review mit konkreten Kontrastmerkmalen anfragen. Neue Figuren möglichst gemeinsam entwerfen, bestehende nicht pro Episode neu casten. Designentscheidungen sind keine Fakten über Originalsprecher.

### 5.2 Akustische Prüfung und Kandidatenauswahl

Unterschiedliche Beschreibungen garantieren keine unterschiedlichen Audios. Neue Qwen-Referenzen vor Freigabe und Rendering abhängiger Dialoge lokal prüfen. Zuerst vorhandene sherpa-onnx-/ONNX-Speaker-Embedding-Infrastruktur auf Eignung für synthetische deutsche Stimmen untersuchen; ECAPA-TDNN oder andere lokale Modelle nur bei belegtem Bedarf und nach Prüfung von Lizenz, Offline-Verfügbarkeit, Windows-Kompatibilität, Laufzeit und Modellgröße evaluieren. Keine externe Inferenz oder Übertragung von Audiodaten. Die Prüfung verarbeitet ausschließlich erzeugte TTS-Audios, nicht den Originalton und nicht den Live-Speaker-Cluster.

Referenzen mit vergleichbarem neutralem deutschem Text erzeugen, ausreichend Sprachanteil und technische Audioqualität prüfen, für Embeddings einheitlich vorverarbeiten und normalisierte Vektoren z. B. per Kosinusähnlichkeit vergleichen. Gleiche Figuren über unterschiedliche Texte und Sprechweisen sowie verschiedene Figuren mit ähnlichem Geschlecht/Alter in die Kalibrierung aufnehmen. Auch tatsächliche Clone-Ausgaben stichprobenartig prüfen, da die Referenz allein keine unterscheidbare Dialogstimme garantiert. Ergänzende akustische Merkmale wie robuste Grundtonstatistik können als Diagnose dienen, sind aber kein alleiniger Nachweis der Sprecheridentität. Ähnlichkeitsscores sind keine Wahrscheinlichkeiten und kein Ersatz für Hörproben; Schwellen anhand gelabelter Hörvergleiche und tatsächlicher Synthese ermitteln und versionieren, keine universellen Grenzwerte annehmen.

Neue Referenzen mit aktiven Stimmen derselben Serie und gegebenenfalls anderen Kandidaten des aktuellen Castings vergleichen. Bei Konflikten zuerst ID-/Asset-Zuordnung und Beschreibung prüfen, dann gezielt alternative passende Designmerkmale bzw. eine neue Synthese versuchen. Standardmäßig einen Kandidaten erzeugen; weitere nur bei Konflikten, expliziter Nutzerwahl oder priorisierten Figuren innerhalb eines dokumentierten Generierungs-/Zeitbudgets. Kandidaten nach Audioqualität, Charakterpassung (Designvorgabe und Hörprobe, soweit verfügbar) und Abstand zur ähnlichsten relevanten Stimme auswählen, nicht ausschließlich nach maximalem Embedding-Abstand. Embeddings messen keine Charakterpassung. Bei ausgeschöpftem Budget bestgeeigneten verwendbaren Kandidaten mit sichtbarem Konfliktstatus anbieten, keine Endlosschleife und keinen blockierten Preload. Bei nicht verfügbarer Prüfung ausdrücklich ungeprüft statt bestanden melden; bestehender TTS-Fallback bleibt nutzbar.

### 5.3 Stabilität, Engines und Bedienung

Aktive und vorgeschlagene Referenzen getrennt speichern. Eine freigegebene Referenz wird nicht durch einen Testkandidaten überschrieben; bei neuen, noch ungenutzten Stimmen darf ein geeigneter Kandidat automatisch gewählt werden. Bereits verwendete oder manuell gesperrte Stimmen ausschließlich nach ausdrücklicher Freigabe ersetzen. Serienweite Bestandsprüfung auf Wunsch, Anzeige ähnlichster Stimmen und Prüfstatus, vergleichbare Hörproben und gezielte Neugenerierung anbieten. Freigabe atomar durchführen und Clone-Prompt-Cache sowie abhängige Audio-Manifeste/Assets anhand der tatsächlich gewählten Referenzversion bzw. ihres Hashes invalidieren; andere Figuren unverändert lassen. Kandidaten und Embeddings bei Abbruch/Neustart wiederverwenden, wenn gültig; temporäre Audios und ungenutzte Kandidaten begrenzt aufbewahren. Embeddings anhand Audiohash, Modell-/Vorverarbeitungsversion cachen; keine erneute Berechnung pro Dialogzeile. Bestehende Modelle und lokale CPU-Inferenz bevorzugen, GPU-/RAM-Bedarf messen und Voice Design, Embedding und Cloning ressourcenschonend takten.

Supertonic besitzt eine begrenzte Menge tatsächlich verfügbarer Presets. Diese engine-spezifisch anhand realer Hörproben und Profile zuordnen, möglichst unterschiedliche passende Presets für gemeinsam auftretende Figuren wählen und bei erschöpfter Auswahl Wiederverwendung sichtbar machen. Kein künstlicher Pitch-Shift oder Tempo-Trick als Ersatz für eigenständige Stimmen, keine frei generierbaren Presets versprechen. Voice-Casting- und Prüfstatus pro Engine speichern; ein Wechsel der Engine verändert nicht die Charakter-ID. Manuelle Overrides haben in jeder Engine Vorrang.

### 5.4 Situationsgerechte Performance

Performance getrennt von Identität: vorhandene Emotion/Intensität/Tempo/Lautstärke erhalten; ergänzende delivery-Informationen für inneren Monolog, Narration, Flashback, Betonung, bewusste Dehnung, Stottern, Pausen, Lachen/Seufzen bei textlicher Evidenz. Originaluntertitel nie überschreiben; optional normalisierter Sprechtext mit positionsgebundenen Markern. Beispiel: „D-Das ist unglaubwürdi​​iiiig!“ -> Basistexte „Das ist unglaubwürdig!“, Stottern auf „Das“, Dehnung auf „unglaubwürdig“. Ohne Engine-Unterstützung verständlichen Fallback wählen, keine erfundenen Tags laut vorlesen. Für kurze Zeilen Zeitbudget beachten, aber weder künstlich überhetzen noch semantischen Inhalt abschneiden. Emotionen und Lautstärke sind Interpretationen ohne Audio.

### 5.5 Deutsche Sprechtext- und Zahlennormalisierung

Der angezeigte ASS-Originaltext bleibt unverändert. Vor der Synthese erhält jede Sprechzeile bzw. Sprachgruppe einen separaten, natürlich aussprechbaren deutschen Sprechtext. Zahlenwerte, Einheiten, Namen und Aussageinhalt dürfen dabei weder geändert noch ergänzt werden. Ziel ist eine zuverlässige Aussprache unabhängig davon, ob Qwen, Supertonic oder ein bestehender Fallback verwendet wird.

**Konkreter Ausgangsbefund:** `src/shared/utils/ttsTextNormalizer.ts` besitzt bereits einen lokalen Zahlenkonverter, der unter anderem einzelne Ziffernfolgen, Dezimalkommas, Ordnungszahlen, Prozent und Euro verarbeitet. Er erkennt deutsche Tausendergruppen wie `200.000` jedoch nicht als zusammenhängenden Zahlenwert; die Kardinalfunktion unterstützt Millionen und höhere Größenordnungen nicht korrekt. Die pauschale Eins-/Ein- und Ordinalbehandlung kann grammatisch falsche Ausgaben erzeugen. Vor der Änderung reproduzierbare Regressionen für diese Fälle erfassen und alle Aufrufpfade prüfen.

**Lokale Normalisierung zuerst:** Vor Einzelzahlen vollständige numerische Ausdrücke erkennen und strukturiert klassifizieren. Deutsche Tausenderpunkte und gruppierende Leerzeichen, Dezimalkomma mit führenden/nachgestellten Nullen, Vorzeichen, große Ganzzahlen (Millionen, Milliarden und weitere unterstützte Skalen), Bereiche, Brüche, Prozent, Währungen, Maßeinheiten, Uhrzeiten, Datums-/Jahresangaben, Ordinalzahlen und RPG-Ausdrücke (Level, Rang, Erfahrungspunkte, Werte) kontextgerecht aussprechen. Zahlen ohne Präzisionsverlust aus Ziffernketten bzw. exakter Arithmetik konvertieren. Mehrdeutige Gruppierungen, fremdsprachige Formate, Versionsnummern, Kennungen, Eigennamen und Ziffernfolgen nicht blind umdeuten. Satzzeichen, ASS-Bereinigung und angrenzende Wörter berücksichtigen; grammatische Flexion (ein/eine/einen, erster/erste/erstes/ersten usw.) nur aus belegbarem Kontext ableiten. Unbekannte Formate konservativ erhalten oder als ungeklärt markieren. Keine frei erfundenen Umrechnungen, Rundungen oder Einheiten.

**KI nur für Kontextfälle:** Die ohnehin vorhandene Episodenanalyse bei Bedarf um kompakte, positionsgebundene Aussprachevorschläge für tatsächlich mehrdeutige Ausdrücke erweitern (z. B. `1.5` als Dezimalzahl oder Version, `1.` als Ordinalzahl oder Satzende, Jahreszahl gegenüber Kennung). Kein zusätzlicher KI-Aufruf für eindeutige Zahlen und keine freie Neufassung des Dialogs. Vorschläge lokal gegen Originalspanne, erkannte Zahlenwerte, Einheit, Reihenfolge und zulässige Lesarten validieren; unbekannte oder nicht validierbare Vorschläge verwerfen, Originaldaten und deterministischen Fallback erhalten. Keine neue externe Inferenz oder Pflicht-API. Auch offline und im OCR-/Live-Fallback muss die lokale Normalisierung funktionieren.

**Verarbeitung und Cache:** Gemeinsame, idempotente Normalisierung an der TTS-Grenze für Preload, Live-Wiedergabe, OCR und bestehende Fallbacks; vorhandene Helfer und Tests wiederverwenden, doppelte Normalisierung vermeiden. Kontextanalyse und Performance-Marker mit stabilen Originalspannen verbinden und nach Expansion auf den finalen Sprechtext abbilden, damit z. B. Betonung einer Zahl nicht verloren geht. Anzeige, Sprecherzuordnung, lineId und Originaluntertitel bleiben erhalten. Den tatsächlich an die Engine gesendeten Sprechtext und die Normalisierungsversion für Diagnose und Audio-Cache verwenden; nur betroffene Audios neu rendern, keine Änderung der Charakterstimme. Zeitbudget mit expandiertem Text prüfen, keine Zahl verkürzen oder abschneiden.

Beispielhafte Soll-Ausgaben:

| Untertitel | Sprechtext |
| --- | --- |
| 200.000 Gold | zweihunderttausend Gold |
| 1.500.000 Gold | eine Million fünfhunderttausend Gold |
| 3,50 Gold | drei Komma fünf null Gold |
| Level 42 | Level zweiundvierzig |
| 25 % | fünfundzwanzig Prozent |
| 3. Platz | dritter Platz |
| auf dem 3. Platz | auf dem dritten Platz |
| 2,5 kg | zwei Komma fünf Kilogramm |
| 1/3 der Bevölkerung | ein Drittel der Bevölkerung |
| 08:30 Uhr | acht Uhr dreißig |
| −15 °C | minus fünfzehn Grad Celsius |
| 2.000–3.000 Gold | zweitausend bis dreitausend Gold |

Die Beispiele sind Pflichtfälle für lokale Texttests; zusätzlich Satzgrenzen, ungültige Gruppierungen, exakte große Zahlen, Mehrdeutigkeiten, Kennungen, Null und Flexion testen. Reale Qwen-/Supertonic-Hörproben und Prüfungen der tatsächlich übergebenen Engine-Eingabe dokumentieren, da korrekter Text allein keine korrekte Audioaussprache garantiert.

## 6. Betrieb, Qualität und Migration

Alle neuen Phasen mit versionierten Schemas/Prompts und deterministischen Eingabe-Hashes (Registry-Snapshot, relevante Evidenz, Recherche-/Profilversion, Modell-/Parameterkennung). Teilresultate separat cachen; Wiederaufnahme nach Timeout oder Neustart. Kein unvalidierter Registry-Write nach abgebrochenem Durchlauf. Separate Audio-Cache-Schlüssel mit tatsächlich eingesetzter Voice-/Performance-/Textversion; nur betroffene Assets invalidieren. Bestehende manuelle Einstellungen nicht verlieren.

Queue-UI: Phasenstatus, verwertete/ungeklärte Zeilen, Anzahl Konflikte, Nachprüfungen, Cache-Hits, Tokenverbrauch, Recherche-Ausfall, vorbereitete Stimmen/Audio. Fehler müssen die früheste betroffene Phase nennen. Offline/ohne Recherche und bei Teilfehlern sinnvolle bestehende Fallbacks erhalten. Keine neue Telemetrie.

Regressionstests mit kleinen künstlichen oder rechtmäßig nutzbaren Fixtures, keine kompletten geschützten Untertitel in das öffentliche Repository aufnehmen. Metriken: Sprecherpräzision und Abdeckung, falsche Merges/Splits, korrekte Gruppen und Mehrfachsprecher, Vollständigkeit, Voice-Stabilität, Voice Diversity (Verwechslungen in Blindhörproben, engste paarweise Embedding-Abstände, ungelöste Ähnlichkeitskonflikte, Neugenerierungsquote und zusätzlicher Ressourcenbedarf getrennt je Engine), API-Token/Timeouts, Cache-Hits, Preload-Erfolg, Zahlenaussprache (korrekte Werte, Einheiten, Flexion, Mehrdeutigkeits-Fallback und reale Audioaussprache) und manuelle Hörproben. Baseline vor Änderungen erfassen; für Voice Diversity mindestens fünf ähnliche männliche und fünf ähnliche weibliche synthetische Zielstimmen sowie Wiederholungen derselben Figur mit abweichenden Texten und Sprechweisen vergleichen. Blindhörproben mit identischem Text und unterschiedlichen Texten durchführen, Charakterpassung, Natürlichkeit und Wiedererkennbarkeit dokumentieren. Kalibrierungs- und Abnahmebeispiele trennen; Fehlalarme und übersehene Konflikte ausweisen. Ziele auf Basis der Messungen vor finaler Abnahme festlegen; keine Genauigkeitsversprechen ohne Goldstandard. Definition of Done je Paket im [Implementierungsplan](EPISODE_ANALYSIS_ROADMAP.md).
