<script setup lang="ts">
import { computed } from 'vue';
import type { SpeakerCluster } from '@shared/models/profile';
import type { VoiceClass } from '@shared/models/voice';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const speakers = computed(() => store.activeProfile.speakers);

function updateName(speaker: SpeakerCluster, event: Event): void {
  void store.updateSpeaker(speaker.id, {
    name: (event.target as HTMLInputElement).value
  });
}

function updateVoiceClass(speaker: SpeakerCluster, event: Event): void {
  void store.updateSpeaker(speaker.id, {
    voiceClass: (event.target as HTMLSelectElement).value as VoiceClass,
    manuallyLockedVoiceClass: true
  });
}

function updateTtsVoice(speaker: SpeakerCluster, event: Event): void {
  void store.updateSpeaker(speaker.id, {
    assignedTtsVoiceId: (event.target as HTMLSelectElement).value,
    manuallyLockedTtsVoice: true
  });
}

function testSpeakerVoice(speaker: SpeakerCluster): void {
  const voice = store.settings.voices.find((candidate) => candidate.id === speaker.assignedTtsVoiceId) ?? store.settings.voices[0];
  if (voice) {
    void store.testVoice(voice);
  }
}
</script>

<template>
  <section class="panel wide">
    <h2>Sprecher</h2>
    <div v-if="speakers.length === 0" class="empty">Noch keine Sprecher erkannt.</div>
    <article v-for="speaker in speakers" :key="speaker.id" class="speaker-row">
      <div class="speaker-title">
        <strong>{{ speaker.name || speaker.id.replace('speaker-', 'Sprecher ') }}</strong>
        <span>Confidence: {{ speaker.voiceClassConfidence.toFixed(2) }}</span>
      </div>
      <label>
        Name
        <input :value="speaker.name ?? ''" placeholder="Name vergeben" @change="updateName(speaker, $event)" />
      </label>
      <label>
        VoiceClass
        <select :value="speaker.voiceClass" @change="updateVoiceClass(speaker, $event)">
          <option value="male">male</option>
          <option value="female">female</option>
          <option value="unknown">unknown</option>
        </select>
      </label>
      <label>
        TTS-Stimme
        <select :value="speaker.assignedTtsVoiceId" @change="updateTtsVoice(speaker, $event)">
          <option v-for="voice in store.settings.voices" :key="voice.id" :value="voice.id">
            {{ voice.name }} {{ voice.installed ? '' : '(nicht installiert)' }}
          </option>
        </select>
      </label>
      <div class="row-actions">
        <button type="button" @click="testSpeakerVoice(speaker)">Stimme testen</button>
        <button type="button" class="danger" @click="store.resetSpeaker(speaker.id)">Speaker zurücksetzen</button>
      </div>
    </article>
  </section>
</template>
