<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const liveStatusLabel = computed(() => ({
  idle: 'Wartet',
  generating: 'Wird erzeugt',
  ready: 'Bereit',
  playing: 'Spricht',
  error: 'Fehler'
})[store.liveTts.status]);

const systemReady = computed(() => store.sidecarConnected && store.runtimeStatus.ttsReady);
</script>

<template>
  <section class="panel playback-card">
    <header class="panel-heading">
      <div><p class="eyebrow">Sprachausgabe</p><h2>Aktuelle Stimme</h2></div>
      <span class="state-pill" :class="{ ready: store.liveTts.status === 'playing' || store.liveTts.status === 'ready' }">
        {{ liveStatusLabel }}
      </span>
    </header>

    <div class="spoken-text" :data-state="store.liveTts.status">
      <p>{{ store.liveTts.text || 'Sobald ein Dialog beginnt, erscheint hier die vorgelesene Zeile.' }}</p>
    </div>

    <dl class="playback-facts">
      <div><dt>Charakter</dt><dd>{{ store.liveTts.speakerName || '–' }}</dd></div>
      <div><dt>Stimme</dt><dd>{{ store.liveTts.voiceId ?? '–' }}</dd></div>
      <div><dt>Modell</dt><dd>{{ store.liveTts.model ?? '–' }}</dd></div>
    </dl>

    <div class="compact-health" :class="{ ready: systemReady }">
      <span class="status-dot" :class="{ online: systemReady }"></span>
      <span>{{ systemReady ? 'Sprachausgabe bereit' : 'Sprachausgabe noch nicht bereit' }}</span>
    </div>
    <p v-if="store.liveTts.error || store.lastError || store.runtimeStatus.lastError" class="error">
      {{ store.liveTts.error ?? store.lastError ?? store.runtimeStatus.lastError }}
    </p>
    <div v-if="store.episodePreparation.quotaConfirmationRequired" class="quota-warning">
      <p class="error">{{ store.episodePreparation.message }}</p>
      <div class="button-row">
        <button type="button" @click="store.cancelLowQuotaAnalysis">Abbrechen</button>
        <button type="button" class="primary" @click="store.confirmLowQuotaAnalysis">Trotzdem analysieren</button>
      </div>
    </div>
  </section>
</template>
