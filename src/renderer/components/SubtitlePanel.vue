<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const recentSubtitles = computed(() => store.detectedSubtitles.slice(-4).reverse());

function speakerName(speakerId: string | undefined): string {
  if (!speakerId) return 'Unbekannter Sprecher';
  return store.episodeCharacters.find((character) => character.characterId === speakerId)?.canonicalName ?? speakerId;
}

function formatCueTime(milliseconds: number | undefined): string {
  if (milliseconds === undefined || !Number.isFinite(milliseconds)) return '--:--';
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
}
</script>

<template>
  <section class="panel subtitle-panel compact-subtitle-panel">
    <header class="panel-heading">
      <div><p class="eyebrow">Live</p><h2>Untertitel</h2></div>
      <span class="subtitle-time">{{ formatCueTime(store.browserBridge.currentCue?.startMs) }}</span>
    </header>
    <div class="current-subtitle">
      <span>{{ store.currentSpeaker || 'Unbekannter Sprecher' }}</span>
      <p>{{ store.normalizedSubtitle || 'Noch kein Untertitel erkannt.' }}</p>
    </div>
    <div v-if="recentSubtitles.length > 0" class="recent-subtitles">
      <p class="eyebrow">Zuletzt erkannt</p>
      <ol>
        <li v-for="subtitle in recentSubtitles" :key="`${subtitle.acceptedAt}-${subtitle.normalizedText}`">
          <span>{{ speakerName(subtitle.speakerId) }}</span>
          <p>{{ subtitle.normalizedText }}</p>
        </li>
      </ol>
    </div>
  </section>
</template>
