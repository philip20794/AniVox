<script setup lang="ts">
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
</script>

<template>
  <section class="panel wide">
    <h2>Debug</h2>
    <dl class="debug-grid">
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
        <dt>VAD aktiv</dt>
        <dd>{{ store.debug.vadActive ? 'ja' : 'nein' }}</dd>
      </div>
      <div>
        <dt>Audio Buffer</dt>
        <dd>{{ store.debug.audioBufferMs.toFixed(0) }} ms</dd>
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
        <dt>VoiceClass</dt>
        <dd>{{ store.debug.voiceClass }}</dd>
      </div>
      <div>
        <dt>VoiceClass Confidence</dt>
        <dd>{{ store.debug.voiceClassConfidence.toFixed(2) }}</dd>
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
  </section>
</template>

