<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const ttsVoiceName = computed(() => {
  const id = store.debug.ttsVoiceId;
  return store.settings.voices.find((voice) => voice.id === id)?.name ?? id ?? '-';
});
const currentCue = computed(() => store.browserBridge.currentCue);
const aiAnalysis = computed(() => store.episodeAnalysisDebug);
const aiAnalysisText = computed(() => aiAnalysis.value?.rawResponseJson ?? 'Noch keine KI-Antwort für diese Episode.');
</script>

<template>
  <section class="panel wide">
    <header class="panel-heading">
      <div><p class="eyebrow">Fehlersuche</p><h2>Technische Diagnose</h2></div>
      <span class="state-pill">Nur bei Bedarf</span>
    </header>
    <dl class="debug-grid">
      <div>
        <dt>Capture</dt>
        <dd>{{ store.debug.captureActive ? 'aktiv' : 'inaktiv' }}</dd>
      </div>
      <div>
        <dt>OCR</dt>
        <dd>{{ store.debug.ocrActive ? 'aktiv' : 'inaktiv' }}</dd>
      </div>
      <div>
        <dt>FPS Capture</dt>
        <dd>{{ store.debug.captureFps.toFixed(1) }}</dd>
      </div>
      <div>
        <dt>OCR-Durchläufe/s</dt>
        <dd>{{ store.debug.ocrRunsPerSecond.toFixed(1) }}</dd>
      </div>
      <div>
        <dt>OCR-Latenz</dt>
        <dd>{{ store.debug.ocrLatencyMs.toFixed(0) }} ms</dd>
      </div>
      <div>
        <dt>Change Score</dt>
        <dd>{{ store.debug.changeScore.toFixed(3) }}</dd>
      </div>
      <div>
        <dt>Duplikat erkannt</dt>
        <dd>{{ store.debug.duplicateDetected ? 'ja' : 'nein' }}</dd>
      </div>
      <div>
        <dt>Audio Capture</dt>
        <dd>{{ store.debug.audioCaptureActive ? 'aktiv' : 'inaktiv' }}</dd>
      </div>
      <div>
        <dt>Audioquelle</dt>
        <dd>{{ store.debug.audioSourceName }}</dd>
      </div>
      <div>
        <dt>Input Sample Rate</dt>
        <dd>{{ store.debug.audioInputSampleRate ? `${store.debug.audioInputSampleRate} Hz` : '-' }}</dd>
      </div>
      <div>
        <dt>Input-Kanäle</dt>
        <dd>{{ store.debug.audioInputChannels || '-' }}</dd>
      </div>
      <div>
        <dt>Input Samples/s</dt>
        <dd>{{ store.debug.audioInputSamplesPerSecond.toFixed(0) }}</dd>
      </div>
      <div>
        <dt>RMS</dt>
        <dd>{{ store.debug.audioRms.toFixed(4) }}</dd>
      </div>
      <div>
        <dt>Peak</dt>
        <dd>{{ store.debug.audioPeak.toFixed(4) }}</dd>
      </div>
      <div>
        <dt>VAD aktiv</dt>
        <dd>{{ store.debug.vadActive ? 'Sprache' : 'keine Sprache' }}</dd>
      </div>
      <div>
        <dt>VAD-Chunks</dt>
        <dd>{{ store.debug.vadChunksProcessed }} · Rest {{ store.debug.vadPendingSamples }}</dd>
      </div>
      <div>
        <dt>VAD-Rohentscheidung</dt>
        <dd>{{ store.debug.vadLastDecision === undefined ? '-' : store.debug.vadLastDecision ? 'Sprache' : 'keine Sprache' }}</dd>
      </div>
      <div>
        <dt>VAD-Chunk RMS/Peak</dt>
        <dd>{{ store.debug.vadLastChunkRms.toFixed(5) }} / {{ store.debug.vadLastChunkPeak.toFixed(5) }}</dd>
      </div>
      <div>
        <dt>VAD-Schwellwert</dt>
        <dd>{{ store.debug.vadThreshold === undefined ? '-' : store.debug.vadThreshold.toFixed(2) }}</dd>
      </div>
      <div>
        <dt>VAD-Wahrscheinlichkeit</dt>
        <dd>{{ store.debug.vadLastProbability === undefined ? 'nicht vom sherpa-API geliefert' : store.debug.vadLastProbability.toFixed(3) }}</dd>
      </div>
      <div>
        <dt>VAD-Fehler</dt>
        <dd>{{ store.debug.vadLastError ?? '-' }}</dd>
      </div>
      <div>
        <dt>Nach Resampling</dt>
        <dd>{{ store.debug.postResampleSampleRate }} Hz · RMS {{ store.debug.postResampleRms.toFixed(5) }} · Peak {{ store.debug.postResamplePeak.toFixed(5) }}</dd>
      </div>
      <div>
        <dt>Audio Buffer</dt>
        <dd>{{ store.debug.audioBufferMs.toFixed(0) }} ms</dd>
      </div>
      <div>
        <dt>Letztes Speech Segment</dt>
        <dd>
          {{
            store.debug.lastSpeechSegmentStartedAtMs !== undefined && store.debug.lastSpeechSegmentEndedAtMs !== undefined
              ? `${(store.debug.lastSpeechSegmentEndedAtMs - store.debug.lastSpeechSegmentStartedAtMs).toFixed(0)} ms`
              : '-'
          }}
        </dd>
      </div>
      <div>
        <dt>Speech ausgeschlossen</dt>
        <dd>{{ store.debug.lastSpeechSegmentExcluded ? 'ja (eigene TTS)' : 'nein' }}</dd>
      </div>
      <div>
        <dt>Embedding erstellt</dt>
        <dd>{{ store.debug.embeddingCreated ? 'ja' : 'nein' }}</dd>
      </div>
      <div>
        <dt>Embedding-Dimension</dt>
        <dd>{{ store.debug.embeddingDimension || '-' }}</dd>
      </div>
      <div>
        <dt>aktueller Speaker</dt>
        <dd>{{ store.currentSpeaker }}</dd>
      </div>
      <div>
        <dt>Speaker Similarity</dt>
        <dd>{{ store.debug.currentSpeakerSimilarity.toFixed(2) }}</dd>
      </div>
      <div>
        <dt>Self-TTS exclusion</dt>
        <dd>{{ store.debug.selfTtsExclusionActive ? 'aktiv' : 'inaktiv' }}</dd>
      </div>
      <div>
        <dt>VoiceClass</dt>
        <dd>{{ store.debug.voiceClass }}</dd>
      </div>
      <div>
        <dt>VoiceClass Confidence</dt>
        <dd>{{ store.debug.voiceClassConfidence.toFixed(2) }}</dd>
      </div>
      <div>
        <dt>TTS Text</dt>
        <dd>{{ store.debug.ttsText || '-' }}</dd>
      </div>
      <div>
        <dt>TTS Stimme</dt>
        <dd>{{ ttsVoiceName }}</dd>
      </div>
      <div>
        <dt>TTS Status</dt>
        <dd>{{ store.debug.ttsPlaybackStatus }}</dd>
      </div>
      <div>
        <dt>ASS Style</dt>
        <dd>{{ currentCue?.style ?? '-' }}</dd>
      </div>
      <div>
        <dt>ASS Originaltext</dt>
        <dd>{{ currentCue?.originalText ?? '-' }}</dd>
      </div>
      <div>
        <dt>ASS bereinigt</dt>
        <dd>{{ currentCue?.cleanedText ?? '-' }}</dd>
      </div>
      <div>
        <dt>ASS gesprochen</dt>
        <dd>{{ currentCue ? (currentCue.spoken ? 'ja' : 'nein') : '-' }}</dd>
      </div>
      <div>
        <dt>TTS Generierung</dt>
        <dd>{{ store.debug.ttsGenerationMs.toFixed(0) }} ms</dd>
      </div>
      <div>
        <dt>TTS Queue</dt>
        <dd>{{ store.debug.ttsQueueLength }}</dd>
      </div>
      <div>
        <dt>Untertitel → Audio</dt>
        <dd>{{ store.debug.totalLatencyMs.toFixed(0) }} ms</dd>
      </div>
    </dl>
    <details class="tts-diagnostic">
      <summary>TTS-Diagnose zum Kopieren</summary>
      <p>Nach einer fehlenden oder fehlerhaften Sprachausgabe den Bericht kopieren und vollständig weitergeben.</p>
      <div class="button-row">
        <button type="button" @click="store.copyTtsDiagnostics">Diagnose kopieren</button>
        <button type="button" @click="store.clearTtsDiagnostics">Leeren</button>
      </div>
      <p v-if="store.ttsDiagnosticCopyStatus" class="muted">{{ store.ttsDiagnosticCopyStatus }}</p>
      <textarea
        class="tts-diagnostic-output"
        :value="store.ttsDiagnosticReport"
        readonly
        spellcheck="false"
        aria-label="TTS-Diagnose"
      ></textarea>
    </details>
    <details v-if="store.subtitleDebugRows.length > 0" class="diagnostic-section">
      <summary>Untertitel- und ASS-Details</summary>
      <table class="debug-table">
      <thead>
        <tr>
          <th>Style</th>
          <th>Originaltext</th>
          <th>Bereinigt</th>
          <th>gesprochen</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in store.subtitleDebugRows" :key="row.key">
          <td>{{ row.style }}</td>
          <td>{{ row.originalText }}</td>
          <td>{{ row.cleanedText }}</td>
          <td>{{ row.spoken ? 'ja' : 'nein' }}</td>
        </tr>
      </tbody>
      </table>
    </details>
    <details class="ai-analysis-debug" :open="Boolean(aiAnalysis)">
      <summary>KI-Antwort der Episodenanalyse</summary>
      <div v-if="aiAnalysis" class="ai-analysis-meta">
        <span>{{ aiAnalysis.fromCache ? 'aus Analyse-Cache' : 'frische KI-Antwort' }}</span>
        <span>{{ new Date(aiAnalysis.receivedAt).toLocaleString('de-DE') }}</span>
        <span>Hash: {{ aiAnalysis.analysisHash }}</span>
      </div>
      <pre>{{ aiAnalysisText }}</pre>
    </details>
  </section>
</template>
