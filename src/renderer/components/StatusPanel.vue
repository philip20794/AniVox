<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const profile = computed(() => store.activeProfile);
const selectedVideo = computed(() => store.videoSources.find((source) => source.id === profile.value.videoSource)?.name ?? 'nicht gewählt');
const selectedAudio = computed(() => store.audioSources.find((source) => source.id === profile.value.audioSource)?.name ?? 'nicht gewählt');
</script>

<template>
  <section class="panel">
    <h2>Status</h2>
    <dl class="status-list">
      <div>
        <dt>Status</dt>
        <dd>{{ store.running ? (store.paused ? 'Pausiert' : 'Aktiv') : 'Pausiert' }}</dd>
      </div>
      <div>
        <dt>Videoquelle</dt>
        <dd>{{ selectedVideo }}</dd>
      </div>
      <div>
        <dt>Audioquelle</dt>
        <dd>{{ selectedAudio }}</dd>
      </div>
      <div>
        <dt>OCR</dt>
        <dd>{{ store.runtimeStatus.ocrReady ? 'bereit' : 'nicht bereit' }}</dd>
      </div>
      <div>
        <dt>Audioanalyse</dt>
        <dd>{{ store.runtimeStatus.audioReady ? 'bereit' : 'nicht bereit' }}</dd>
      </div>
      <div>
        <dt>TTS</dt>
        <dd>{{ store.runtimeStatus.ttsReady ? 'bereit' : 'nicht bereit' }}</dd>
      </div>
      <div>
        <dt>Aktueller Sprecher</dt>
        <dd>{{ store.currentSpeaker }}</dd>
      </div>
      <div>
        <dt>Aktuelle Stimme</dt>
        <dd>{{ store.currentVoice }}</dd>
      </div>
    </dl>
    <p v-if="store.lastError || store.runtimeStatus.lastError" class="error">
      {{ store.lastError ?? store.runtimeStatus.lastError }}
    </p>
  </section>
</template>

