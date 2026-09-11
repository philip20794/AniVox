<script setup lang="ts">
import { computed } from 'vue';
import type { SpeakerCluster, SpeakerSettings } from '@shared/models/profile';
import type { VoiceClass } from '@shared/models/voice';
import type { CharacterAnalysis } from '@shared/models/episodePreparation';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const speakers = computed(() => store.activeProfile.speakers);
const speakerSettings = computed(() => store.activeProfile.speakerSettings);
const usesAiCharacters = computed(() => store.settings.episodePreparation.enabled);
const characters = computed(() => {
  const referencedIds = new Set(
    (store.episodeAnalysisDebug?.analysis?.lines ?? [])
      .map((line) => line.speakerId)
      .filter((speakerId): speakerId is string => Boolean(speakerId))
  );
  return store.episodeCharacters.filter((character) => referencedIds.has(character.characterId));
});

type SpeakerSettingKey = keyof Pick<
  SpeakerSettings,
  'cueSpeakerWindowBeforeMs' | 'cueSpeakerWindowAfterMs' | 'cueSpeakerWindowMinimumMs'
>;

function updateSpeakerSetting(key: SpeakerSettingKey, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) {
    return;
  }

  const patch: Partial<SpeakerSettings> = {
    [key]: Math.max(0, Math.round(value))
  };
  void store.updateSpeakerSettings(patch);
}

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

function updateCharacterName(character: CharacterAnalysis, event: Event): void {
  const value = (event.target as HTMLInputElement).value.trim();
  void store.updateEpisodeCharacter(character.characterId, { canonicalName: value || null });
}

function updateVoiceDescription(character: CharacterAnalysis, event: Event): void {
  void store.updateEpisodeCharacter(character.characterId, {
    voiceDescription: (event.target as HTMLTextAreaElement).value.trim()
  });
}

function updateCurrentCueSpeaker(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  void store.updateCurrentCueSpeaker(value || null);
}
</script>

<template>
  <section class="panel wide">
    <h2>{{ usesAiCharacters ? 'Charakterstimmen' : 'Lokale Sprechererkennung' }}</h2>
    <template v-if="!usesAiCharacters">
      <div class="speaker-settings">
      <label>
        ASS-Fenster vor Cue
        <input
          type="number"
          min="0"
          step="50"
          :value="speakerSettings.cueSpeakerWindowBeforeMs"
          @change="updateSpeakerSetting('cueSpeakerWindowBeforeMs', $event)"
        />
      </label>
      <label>
        ASS-Fenster nach Cue
        <input
          type="number"
          min="0"
          step="50"
          :value="speakerSettings.cueSpeakerWindowAfterMs"
          @change="updateSpeakerSetting('cueSpeakerWindowAfterMs', $event)"
        />
      </label>
      <label>
        Minimum Audio
        <input
          type="number"
          min="50"
          step="50"
          :value="speakerSettings.cueSpeakerWindowMinimumMs"
          @change="updateSpeakerSetting('cueSpeakerWindowMinimumMs', $event)"
        />
      </label>
      </div>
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
    </template>
    <template v-else>
      <p class="muted">Hier erscheinen nur Charaktere, denen in der aktuellen Folge tatsächlich Dialog zugeordnet wurde.</p>
      <label v-if="store.browserBridge.currentCueIndex >= 0">
      Sprecher des aktuellen Untertitels
      <select :value="store.currentPreparedSpeakerId ?? ''" @change="updateCurrentCueSpeaker">
        <option value="">Unbekannt / Fallback</option>
        <option v-for="character in characters" :key="character.characterId" :value="character.characterId">
          {{ character.canonicalName ?? character.characterId }}
        </option>
      </select>
      </label>
      <div v-if="characters.length === 0" class="empty">Noch keine verwendeten Episodencharaktere analysiert.</div>
      <article v-for="character in characters" :key="character.characterId" class="speaker-row">
      <div class="speaker-title">
        <strong>{{ character.canonicalName ?? character.characterId }}</strong>
        <span>{{ character.voiceProfile.gender }} · {{ character.voiceProfile.apparentAge }} · {{ character.voiceProfile.pitch }}</span>
      </div>
      <label>
        Charaktername
        <input :value="character.canonicalName ?? ''" placeholder="Unbekannt" @change="updateCharacterName(character, $event)" />
      </label>
      <label>
        Permanente Stimmenbeschreibung (alle TTS-Engines)
        <textarea :value="character.voiceProfile.voiceDescription" @change="updateVoiceDescription(character, $event)" />
      </label>
      <div class="speaker-title">
        <small>ID: {{ character.characterId }}</small>
        <button
          type="button"
          :disabled="!store.sidecarConnected || store.testingCharacterVoiceId !== null"
          @click="store.testEpisodeCharacterVoice(character.characterId)"
        >
          {{ store.testingCharacterVoiceId === character.characterId ? 'Stimme wird erzeugt …' : 'Charakterstimme testen' }}
        </button>
      </div>
      </article>
    </template>
  </section>
</template>
