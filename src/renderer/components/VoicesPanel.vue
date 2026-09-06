<script setup lang="ts">
import type { TtsVoice, VoiceClass } from '@shared/models/voice';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();

function updateVoiceClass(voice: TtsVoice, event: Event): void {
  void store.updateVoicePool(voice.id, (event.target as HTMLSelectElement).value as VoiceClass);
}
</script>

<template>
  <section class="panel">
    <h2>Stimmen</h2>
    <article v-for="voice in store.settings.voices" :key="voice.id" class="voice-row">
      <div>
        <strong>{{ voice.name }}</strong>
        <span>{{ voice.locale }} / {{ voice.quality }} / {{ voice.installed ? 'installiert' : 'fehlt' }}</span>
      </div>
      <label>
        VoiceClass-Pool
        <select :value="voice.voiceClass" @change="updateVoiceClass(voice, $event)">
          <option value="male">male</option>
          <option value="female">female</option>
          <option value="unknown">unknown</option>
        </select>
      </label>
      <button type="button" :disabled="!voice.installed" @click="store.testVoice(voice)">Test</button>
    </article>
  </section>
</template>
