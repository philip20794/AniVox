<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const profile = computed(() => store.activeProfile);
const models = computed(() => store.modelStatus);
const platform = window.anivox.platform;
const versions = window.anivox.versions;
const firstVoice = computed(() => store.settings.voices[0]);
const selectedAudio = computed(
  () => store.audioSources.find((source) => source.id === (profile.value.audioSource ?? 'system-loopback'))?.name ?? 'System Loopback'
);

function completeSetup(): void {
  store.settings.setup.completed = true;
  store.settings.setup.currentStep = 6;
  void store.saveSettings();
}
</script>

<template>
  <section class="setup">
    <header>
      <h2>Setup-Assistent</h2>
      <button type="button" @click="completeSetup">Setup abschließen</button>
    </header>
    <div class="setup-steps">
      <article>
        <span>1</span>
        <strong>System prüfen</strong>
        <p>Windows: {{ platform === 'win32' ? 'bereit' : 'nicht Zielplattform' }}</p>
        <p>Electron {{ versions.electron }} / Node {{ versions.node }}</p>
      </article>
      <article>
        <span>2</span>
        <strong>Modelle</strong>
        <p>OCR Deutsch wird von Tesseract.js beim ersten OCR-Lauf lokal gecacht.</p>
        <div v-for="model in models" :key="model.id" class="model-row">
          <p>{{ model.name }}: {{ model.installed ? 'installiert' : model.downloading ? 'Download läuft' : 'fehlt' }}</p>
          <button type="button" :disabled="model.installed || model.downloading" @click="store.downloadModel(model.id)">
            Herunterladen
          </button>
        </div>
      </article>
      <article>
        <span>3</span>
        <strong>Anime-Fenster</strong>
        <p v-if="store.effectiveSubtitleSource === 'crunchyroll'">Im Crunchyroll-/ASS-Modus nicht erforderlich.</p>
        <p v-else>{{ store.videoSources.find((source) => source.id === profile.videoSource)?.name ?? 'Quelle auswählen' }}</p>
      </article>
      <article>
        <span>4</span>
        <strong>Untertitelbereich</strong>
        <p v-if="store.effectiveSubtitleSource === 'crunchyroll'">Im Crunchyroll-/ASS-Modus nicht erforderlich.</p>
        <button v-else type="button" @click="store.editRegion">Bereich markieren</button>
      </article>
      <article>
        <span>5</span>
        <strong>Audioquelle</strong>
        <p>{{ selectedAudio }}</p>
      </article>
      <article>
        <span>6</span>
        <strong>TTS-Stimmen</strong>
        <button type="button" :disabled="!firstVoice?.installed" @click="firstVoice && store.testVoice(firstVoice)">
          Default-Stimme testen
        </button>
      </article>
    </div>
  </section>
</template>
