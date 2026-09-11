<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();

const activity = computed(() => {
  if (store.testingCharacterVoiceId) {
    const character = store.episodeCharacters.find((entry) => entry.characterId === store.testingCharacterVoiceId);
    return { active: true, label: 'Teststimme wird erzeugt', detail: character?.canonicalName ?? 'Charakterstimme wird vorbereitet' };
  }

  switch (store.episodePreparation.state) {
    case 'queued':
      return { active: true, label: 'Analyse vorgemerkt', detail: store.episodePreparation.message };
    case 'analyzing':
      return { active: true, label: 'Warte auf KI-Analyse', detail: store.episodePreparation.message };
    case 'preparing-voices':
      return { active: true, label: 'Stimmen werden vorbereitet', detail: store.episodePreparation.message };
    case 'rendering':
      return { active: true, label: 'TTS wird vorgeladen', detail: `${store.episodePreparation.message} Die Live-Wiedergabe läuft unabhängig davon.` };
    case 'error':
      return { active: false, error: true, label: 'Aktion braucht Aufmerksamkeit', detail: store.episodePreparation.message };
    case 'ready':
      return { active: false, label: 'Folge vorbereitet', detail: store.episodePreparation.message };
    default:
      if (store.activeQueueItemId) {
        return { active: true, label: 'Warteschlange wird verarbeitet', detail: 'Eine gespeicherte Folge wird vorbereitet.' };
      }
      if (store.running && !store.paused) {
        return { active: false, label: 'Wiedergabe aktiv', detail: 'AniVox wartet auf den nächsten Untertitel.' };
      }
      return { active: false, label: 'Bereit', detail: 'Wähle eine Folge oder starte AniVox.' };
  }
});
</script>

<template>
  <aside class="activity-indicator" :class="{ active: activity.active, error: activity.error }" role="status" aria-live="polite">
    <span class="activity-icon" aria-hidden="true"><i></i><i></i><i></i></span>
    <div>
      <strong>{{ activity.label }}</strong>
      <small>{{ activity.detail }}</small>
    </div>
  </aside>
</template>
