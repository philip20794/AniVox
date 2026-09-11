<script setup lang="ts">
import { computed } from 'vue';
import type { SubtitleSourceMode } from '@shared/models/subtitle';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const profile = computed(() => store.activeProfile);
const selectedAudioSourceId = computed(() => profile.value.audioSource ?? 'system-loopback');
const systemAudioSources = computed(() => store.audioSources.filter((source) => source.type === 'system-loopback'));
const processAudioSources = computed(() => store.audioSources.filter((source) => source.type === 'process-loopback'));

function onVideoSourceChange(event: Event): void {
  void store.setVideoSource((event.target as HTMLSelectElement).value);
}

function onAudioSourceChange(event: Event): void {
  void store.setAudioSource((event.target as HTMLSelectElement).value || 'system-loopback');
}

function onSubtitleSourceChange(event: Event): void {
  const mode = (event.target as HTMLSelectElement).value as SubtitleSourceMode;
  void store.setSubtitleSourceMode(mode);
}

function onSpokenStylesChange(event: Event): void {
  void store.updateCrunchyrollStyleFilter({
    spokenStylePatterns: parsePatterns((event.target as HTMLTextAreaElement).value)
  });
}

function onIgnoredStylesChange(event: Event): void {
  void store.updateCrunchyrollStyleFilter({
    ignoredStylePatterns: parsePatterns((event.target as HTMLTextAreaElement).value)
  });
}

function parsePatterns(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
</script>

<template>
  <section class="panel settings-group">
    <header class="panel-heading">
      <div><p class="eyebrow">Eingänge</p><h2>Audio & Untertitel</h2></div>
      <span class="state-pill">{{ store.effectiveSubtitleSource === 'crunchyroll' ? 'Crunchyroll ASS' : 'OCR' }}</span>
    </header>
    <label v-if="store.effectiveSubtitleSource !== 'crunchyroll'">
      Videoquelle
      <select :value="profile.videoSource" @change="onVideoSourceChange">
        <option value="">Automatisch</option>
        <option v-for="source in store.videoSources" :key="source.id" :value="source.id">
          {{ source.name }}
        </option>
      </select>
    </label>
    <p v-else class="source-note">Videoquelle und Capture-Bereich sind im Crunchyroll-/ASS-Modus nicht erforderlich.</p>
    <label>
      Audioquelle
      <select :value="selectedAudioSourceId" @change="onAudioSourceChange">
        <option v-for="source in systemAudioSources" :key="source.id" :value="source.id" :disabled="!source.available">
          {{ source.name }}
        </option>
        <optgroup v-if="processAudioSources.length > 0" label="Experimentell">
          <option v-for="source in processAudioSources" :key="source.id" :value="source.id" :disabled="!source.available">
            {{ source.name }}
          </option>
        </optgroup>
      </select>
    </label>
    <label>
      Untertitelquelle
      <select :value="profile.subtitleSource.mode" @change="onSubtitleSourceChange">
        <option value="auto">Automatisch</option>
        <option value="crunchyroll">Crunchyroll</option>
        <option value="ocr">OCR</option>
      </select>
    </label>
    <details class="inline-advanced-settings">
      <summary>ASS-Stylefilter</summary>
      <label>
        Dialog-Styles
        <textarea
          :value="profile.subtitleSource.crunchyrollStyleFilter.spokenStylePatterns.join(', ')"
          rows="3"
          @change="onSpokenStylesChange"
        ></textarea>
      </label>
      <label>
        Ignorierte Styles
        <textarea
          :value="profile.subtitleSource.crunchyrollStyleFilter.ignoredStylePatterns.join(', ')"
          rows="3"
          @change="onIgnoredStylesChange"
        ></textarea>
      </label>
    </details>
    <button type="button" class="quiet-action settings-refresh" @click="store.refreshSources">Quellen neu laden</button>
  </section>
</template>
