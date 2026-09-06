<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const profile = computed(() => store.activeProfile);

function onVideoSourceChange(event: Event): void {
  void store.setVideoSource((event.target as HTMLSelectElement).value);
}

function onAudioSourceChange(event: Event): void {
  void store.setAudioSource((event.target as HTMLSelectElement).value);
}
</script>

<template>
  <section class="panel">
    <h2>Quellen</h2>
    <label>
      Videoquelle
      <select :value="profile.videoSource" @change="onVideoSourceChange">
        <option value="">Automatisch</option>
        <option v-for="source in store.videoSources" :key="source.id" :value="source.id">
          {{ source.name }}
        </option>
      </select>
    </label>
    <label>
      Audioquelle
      <select :value="profile.audioSource" @change="onAudioSourceChange">
        <option value="">Nicht gewählt</option>
        <option v-for="source in store.audioSources" :key="source.id" :value="source.id" :disabled="!source.available">
          {{ source.name }}
        </option>
      </select>
    </label>
    <button type="button" @click="store.refreshSources">Quellen aktualisieren</button>
  </section>
</template>
