<script setup lang="ts">
import { computed, ref } from 'vue';
import type { SpeakerCluster, SpeakerSettings } from '@shared/models/profile';
import type { VoiceClass } from '@shared/models/voice';
import type { CharacterAnalysis } from '@shared/models/episodePreparation';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const speakers = computed(() => store.activeProfile.speakers);
const speakerSettings = computed(() => store.activeProfile.speakerSettings);
const usesAiCharacters = computed(() => store.settings.episodePreparation.enabled);
const registry = computed(() => store.characterRegistry?.seriesId === store.activeProfile.seriesId
  ? store.characterRegistry : null);
const characters = computed(() => registry.value?.characters ?? store.episodeCharacters);
const currentEpisodeId = computed(() => {
  const seriesId = store.activeProfile.seriesId;
  return seriesId ? store.activeEpisodeBySeries[seriesId] : undefined;
});
const selectableSpeakers = computed(() => characters.value.filter((character) =>
  character.identity?.speaking !== 'non-speaking'
  && (character.identity?.kind !== 'provisional' || !character.identity.episodeId || character.identity.episodeId === currentEpisodeId.value)
));
const reviewEpisodes = computed(() => store.episodeQueueItems.filter((item) =>
  item.seriesId === registry.value?.seriesId && registry.value.legacyReview?.episodeIds.includes(item.episodeId)
));
const splitName = ref('');

function characterLabel(id: string): string {
  return characters.value.find((character) => character.characterId === id)?.canonicalName ?? id;
}

function formValue(event: Event, field: string): string {
  return String(new FormData(event.currentTarget as HTMLFormElement).get(field) ?? '').trim();
}

function mergeCharacters(fromId: string, toId: string): void {
  if (toId && window.confirm(`${characterLabel(fromId)} mit ${characterLabel(toId)} zusammenführen? Die Stimme von ${characterLabel(toId)} wird für beide verwendet.`)) {
    void store.editCharacterIdentity({ kind: 'merge', fromId, toId });
  }
}

function confirmAlias(characterId: string, event: Event): void {
  const name = formValue(event, 'alias');
  if (name) void store.editCharacterIdentity({ kind: 'confirm-alias', characterId, name });
}

async function splitCurrentSpeaker(): Promise<void> {
  const id = store.currentPreparedSpeakerId;
  if (!id || !splitName.value.trim()) return;
  await store.splitCurrentCueCharacter(id, splitName.value.trim());
  splitName.value = '';
}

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
      <div v-if="reviewEpisodes.length">
        <p>Frühere Zusammenführungen können diese Folgen betreffen. Prüfe die Zuordnungen oder starte die Charakteranalyse erneut.</p>
        <button
          v-for="item in reviewEpisodes"
          :key="item.id"
          type="button"
          :disabled="!item.analysis && item.pipelines.analysis.state !== 'failed'"
          @click="store.reanalyzeCharacterIdentity(item.id)"
        >
          Folge {{ item.episodeNumber ?? item.episodeTitle ?? item.episodeId }} erneut analysieren
        </button>
      </div>
      <ul v-if="registry?.mergeProposals?.length">
        <li
          v-for="proposal in registry.mergeProposals"
          :key="proposal.fromId + ':' + proposal.toId"
        >
          {{ characterLabel(proposal.fromId) }} könnte zu {{ characterLabel(proposal.toId) }} gehören ({{ proposal.name }}).
          <button
            type="button"
            @click="mergeCharacters(proposal.fromId, proposal.toId)"
          >
            Zusammenführen
          </button>
        </li>
      </ul>
      <label v-if="store.browserBridge.currentCueIndex >= 0">
        Sprecher des aktuellen Untertitels
        <select
          :value="store.currentPreparedSpeakerId ?? ''"
          @change="updateCurrentCueSpeaker"
        >
          <option value="">Unbekannt / Fallback</option>
          <option
            v-for="character in selectableSpeakers"
            :key="character.characterId"
            :value="character.characterId"
          >
            {{ character.canonicalName ?? character.characterId }}
          </option>
        </select>
      </label>
      <form
        v-if="store.currentPreparedSpeakerId"
        @submit.prevent="splitCurrentSpeaker"
      >
        <label>
          Neue Figur für den aktuellen Untertitel
          <input
            v-model="splitName"
            required
          >
        </label>
        <button type="submit">
          Figur abspalten
        </button>
      </form>
      <div
        v-if="characters.length === 0"
        class="empty"
      >
        Noch keine Figuren analysiert.
      </div>
      <article
        v-for="character in characters"
        :key="character.characterId"
        class="speaker-row"
      >
        <div class="speaker-title">
          <strong>{{ character.canonicalName ?? character.characterId }}</strong>
          <span>{{ character.voiceProfile.gender }} · {{ character.voiceProfile.apparentAge }} · {{ character.voiceProfile.pitch }}</span>
        </div>
        <label>
          Charaktername
          <input
            :value="character.canonicalName ?? ''"
            placeholder="Unbekannt"
            @change="updateCharacterName(character, $event)"
          >
        </label>
        <p v-if="registry?.legacyReview?.characterIds.includes(character.characterId)">
          Die historische Identität dieser Figur ist mehrdeutig.
        </p>
        <p v-if="character.identity?.kind === 'provisional'">
          Provisorische Figur {{ character.identity.episodeId ? '· Folge ' + character.identity.episodeId : 'aus Altbestand' }}
        </p>
        <p v-if="character.identity?.speaking === 'unverified'">
          Sprechrolle offen
        </p>
        <p v-else-if="character.identity?.speaking === 'non-speaking'">
          Nichtsprechend
        </p>
        <details>
          <summary>Identität bearbeiten</summary>
          <ul v-if="character.identity?.aliases.length">
            <li
              v-for="(alias, index) in character.identity.aliases"
              :key="index"
            >
              {{ alias.name }} · {{ { confirmed: 'bestätigt', proposed: 'vorgeschlagen', rejected: 'verworfen' }[alias.status] }}
              {{ alias.language ? '· ' + alias.language : '' }}
              {{ alias.episodeId ? '· Folge ' + alias.episodeId : '' }}
              <button
                v-if="!character.identity.aliases.some((entry) => entry.name === alias.name && entry.status === 'rejected')"
                type="button"
                @click="store.editCharacterIdentity({ kind: 'reject-alias', characterId: character.characterId, name: alias.name })"
              >
                Alias verwerfen
              </button>
            </li>
          </ul>
          <form @submit.prevent="confirmAlias(character.characterId, $event)">
            <label>Alias <input
              name="alias"
              required
            ></label>
            <button type="submit">
              Alias bestätigen
            </button>
          </form>
          <form
            v-if="characters.length > 1"
            @submit.prevent="mergeCharacters(character.characterId, formValue($event, 'target'))"
          >
            <label>
              Zielfigur und Stimme beibehalten
              <select
                name="target"
                required
              >
                <option value="">Figur auswählen</option>
                <option
                  v-for="target in characters.filter((entry) => entry.characterId !== character.characterId
                    && entry.identity?.speaking !== 'non-speaking')"
                  :key="target.characterId"
                  :value="target.characterId"
                >
                  {{ target.canonicalName ?? target.characterId }}
                </option>
              </select>
            </label>
            <button type="submit">
              Zusammenführen
            </button>
          </form>
          <button
            type="button"
            @click="store.editCharacterIdentity({
              kind: 'set-speaking', characterId: character.characterId,
              speaking: character.identity?.speaking === 'non-speaking' ? 'speaking' : 'non-speaking'
            })"
          >
            {{ character.identity?.speaking === 'non-speaking' ? 'Als sprechend markieren' : 'Als nichtsprechend markieren' }}
          </button>
        </details>
        <label>
          Permanente Stimmenbeschreibung (alle TTS-Engines)
          <textarea
            :value="character.voiceProfile.voiceDescription"
            @change="updateVoiceDescription(character, $event)"
          />
        </label>
        <div class="speaker-title">
          <small>ID: {{ character.characterId }}</small>
          <button
            type="button"
            :disabled="!store.sidecarConnected || store.testingCharacterVoiceId !== null || character.identity?.speaking === 'non-speaking'"
            @click="store.testEpisodeCharacterVoice(character.characterId)"
          >
            {{ store.testingCharacterVoiceId === character.characterId ? 'Stimme wird erzeugt …' : 'Charakterstimme testen' }}
          </button>
        </div>
      </article>
    </template>
  </section>
</template>
