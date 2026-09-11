<script setup lang="ts">
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
</script>

<template>
  <section v-if="store.effectiveSubtitleSource !== 'crunchyroll'" class="panel settings-group capture-settings">
    <header class="panel-heading">
      <div><p class="eyebrow">OCR-Fallback</p><h2>Untertitelbereich</h2></div>
    </header>
    <p class="muted">Nur nötig, wenn Untertitel nicht direkt über die Browser-Verbindung verfügbar sind.</p>
    <div class="toolbar-actions">
      <button type="button" @click="store.editRegion">Bereich auswählen</button>
      <button class="quiet-action" type="button" @click="store.toggleFrame">Rahmen ein-/ausblenden</button>
    </div>
  </section>
</template>
