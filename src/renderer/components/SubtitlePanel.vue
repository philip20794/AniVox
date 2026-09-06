<script setup lang="ts">
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
</script>

<template>
  <section class="panel subtitle-panel">
    <h2>Erkannter Untertitel</h2>
    <div class="subtitle-block">
      <span>OCR roh</span>
      <p>"{{ store.rawSubtitle || 'Noch kein Untertitel erkannt.' }}"</p>
    </div>
    <div class="subtitle-block">
      <span>Bereinigt</span>
      <p>"{{ store.normalizedSubtitle || 'Noch kein bereinigter Text.' }}"</p>
    </div>
    <div class="confidence">
      <span>OCR Confidence</span>
      <strong>{{ Math.round(store.ocrConfidence * 100) }} %</strong>
    </div>
    <img v-if="store.debugImageDataUrl" class="debug-image" :src="store.debugImageDataUrl" alt="OCR Debug-Vorschau" />
    <ol class="history">
      <li v-for="subtitle in store.detectedSubtitles" :key="`${subtitle.acceptedAt}-${subtitle.normalizedText}`">
        <span>{{ new Date(subtitle.acceptedAt).toLocaleTimeString('de-DE') }}</span>
        {{ subtitle.normalizedText }}
      </li>
    </ol>
  </section>
</template>

