<script setup lang="ts">
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
</script>

<template>
  <div class="toolbar">
    <button class="primary" type="button" :disabled="store.running && !store.paused" @click="store.start">Start</button>
    <button type="button" :disabled="!store.running || store.paused" @click="store.pause">Pause</button>
    <button type="button" :disabled="!store.running" @click="store.stop">Stop</button>
    <button type="button" @click="store.editRegion">Untertitelbereich festlegen</button>
    <button type="button" @click="store.toggleFrame">Rahmen anzeigen/verbergen</button>
    <button type="button" @click="store.stopTts">Aktuelle TTS stoppen</button>
  </div>
</template>

