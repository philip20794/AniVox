<script setup lang="ts">
import { ref } from 'vue';
import ToggleSwitch from './ToggleSwitch.vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const installing = ref(false);
const message = ref('');

async function savePreparationEnabled(enabled: boolean): Promise<void> {
  await store.updateEpisodePreparationSettings({ enabled });
}

async function saveReasoning(event: Event): Promise<void> {
  const openAiReasoning = (event.target as HTMLSelectElement).value as typeof store.settings.episodePreparation.openAiReasoning;
  await store.updateEpisodePreparationSettings({ openAiReasoning });
}

async function saveOpenAiModel(event: Event): Promise<void> {
  const openAiModel = (event.target as HTMLInputElement).value.trim() || 'gpt-5.6-luna';
  await store.updateEpisodePreparationSettings({ openAiModel });
}

async function saveTokenNumber(key: 'dailyTokenLimit' | 'openAiSafetyReserve', event: Event): Promise<void> {
  const value = Math.max(0, Math.floor(Number((event.target as HTMLInputElement).value) || 0));
  await store.updateEpisodePreparationSettings({ [key]: value });
}

async function saveQwen(patch: Partial<typeof store.settings.episodePreparation.qwen>): Promise<void> {
  await store.updateEpisodePreparationSettings({
    qwen: { ...store.settings.episodePreparation.qwen, ...patch }
  });
}

async function saveAudioDucking(patch: Partial<typeof store.settings.audioDucking>): Promise<void> {
  await store.updateAudioDuckingSettings({ ...store.settings.audioDucking, ...patch });
}

async function saveTtsTimingOffset(value: string): Promise<void> {
  await store.updateTtsTimingOffsetMs(Number(value));
}

async function install(): Promise<void> {
  installing.value = true;
  message.value = store.settings.episodePreparation.qwen.device === 'cuda'
    ? 'CUDA-PyTorch und Qwen werden installiert. Der Download kann einige Minuten dauern …'
    : 'Installation läuft. Das kann wegen PyTorch einige Minuten dauern …';
  try { message.value = await store.installQwen(); }
  catch (error) { message.value = error instanceof Error ? error.message : String(error); }
  finally { installing.value = false; }
}
</script>

<template>
  <section v-if="store.settingsPanelOpen" class="settings-panel panel wide settings-group">
    <header class="panel-heading">
      <div><p class="eyebrow">Automatisierung</p><h2>Episodenvorbereitung</h2></div>
      <span class="state-pill" :class="{ ready: store.settings.episodePreparation.enabled }">
        {{ store.settings.episodePreparation.enabled ? 'Aktiv' : 'Aus' }}
      </span>
    </header>
    <ToggleSwitch
      :checked="store.settings.episodePreparation.enabled"
      label="KI-Episodenanalyse verwenden"
      description="Erkennt Charaktere, ordnet Sprecher zu und bereitet Stimmen vor."
      @change="savePreparationEnabled"
    />

    <div class="settings-grid">
      <div class="settings-card">
        <h3>KI-Analyse</h3>
        <label>KI-Anbieter
          <select :value="store.settings.episodePreparation.aiProvider" @change="store.updateEpisodePreparationSettings({ aiProvider: ($event.target as HTMLSelectElement).value as 'openai' | 'ki-api' })">
            <option value="openai">OpenAI Luna</option>
            <option value="ki-api">Eigene KI-API</option>
          </select>
        </label>
        <label>OpenAI-Modell
          <input :value="store.settings.episodePreparation.openAiModel" @change="saveOpenAiModel" />
        </label>
        <label>Reasoning-Aufwand
          <select :value="store.settings.episodePreparation.openAiReasoning" @change="saveReasoning">
            <option value="none">Keines (am schnellsten)</option>
            <option value="low">Niedrig (schneller)</option>
            <option value="medium">Mittel (ausgewogen)</option>
            <option value="high">Hoch (gründlicher)</option>
            <option value="xhigh">Sehr hoch</option>
            <option value="max">Maximal</option>
          </select>
        </label>
        <div class="settings-form-grid compact">
          <label>Tägliches Token-Limit
            <input :value="store.settings.episodePreparation.dailyTokenLimit" type="number" min="0" step="10000" @change="saveTokenNumber('dailyTokenLimit', $event)" />
          </label>
          <label>Sicherheitsreserve
            <input :value="store.settings.episodePreparation.openAiSafetyReserve" type="number" min="0" step="10000" @change="saveTokenNumber('openAiSafetyReserve', $event)" />
          </label>
        </div>
      </div>

      <div class="settings-card">
        <h3>Audio während der Sprachausgabe</h3>
        <p v-if="store.audioDuckingAvailable === false" class="status-warn">
          Nicht verfügbar: {{ store.audioDuckingError ?? 'Die Windows-Audio-Komponente fehlt.' }}
        </p>
        <ToggleSwitch
          :checked="store.settings.audioDucking.enabled"
          :disabled="store.audioDuckingAvailable === false"
          label="Andere Programme absenken"
          description="AniVox und die Windows-Master-Lautstärke bleiben unverändert."
          @change="saveAudioDucking({ enabled: $event })"
        />
        <label>Lautstärke anderer Programme: {{ store.settings.audioDucking.volumePercent }} %
          <input
            :value="store.settings.audioDucking.volumePercent"
            type="range"
            :disabled="store.audioDuckingAvailable === false"
            min="0"
            max="100"
            step="1"
            @input="saveAudioDucking({ volumePercent: Number(($event.target as HTMLInputElement).value) })"
          />
        </label>
      </div>

      <div class="settings-card">
        <h3>Sprachausgabe-Timing</h3>
        <label>Audio-Start: {{ store.settings.ttsTimingOffsetMs > 0 ? '+' : '' }}{{ store.settings.ttsTimingOffsetMs }} ms
          <input :value="store.settings.ttsTimingOffsetMs" type="range" min="-500" max="500" step="10" @input="saveTtsTimingOffset(($event.target as HTMLInputElement).value)" />
        </label>
        <p class="muted">Negative Werte starten Qwen- und Supertonic-Audio früher, positive Werte später. Standard: −150 ms.</p>
      </div>

      <div class="settings-card">
        <h3>Qwen3-TTS</h3>
        <p class="muted">
          Batchgröße: automatisch ·
          {{ store.qwenAutomaticBatchSize
            ? `${store.qwenAutomaticBatchSize} gleichzeitig (${store.qwenBatchDevice === 'cuda' ? 'GPU' : 'CPU'})`
            : 'wird beim ersten HQ-Batch ermittelt' }}
        </p>
        <p>Status: <strong :class="store.qwenAvailable ? 'status-good' : 'status-warn'">{{ store.qwenAvailable ? 'installiert und aktiv' : 'nicht installiert – Supertonic-Fallback aktiv' }}</strong></p>
        <ToggleSwitch
          :checked="store.settings.episodePreparation.qwen.enabled"
          label="Qwen HQ vorladen"
          description="Fehlt fertiges HQ-Audio, übernimmt Supertonic 3 automatisch."
          @change="saveQwen({ enabled: $event })"
        />
        <button type="button" class="primary" :disabled="installing" @click="install">
          {{ installing ? 'Installation läuft …' : store.qwenAvailable ? 'Qwen reparieren / aktualisieren' : 'Qwen installieren' }}
        </button>
        <p v-if="message" class="settings-message">{{ message }}</p>
      </div>

      <details class="settings-card advanced-settings">
        <summary>Erweiterte Qwen-Einstellungen</summary>
        <label>VoiceDesign-Modell
          <input :value="store.settings.episodePreparation.qwen.voiceDesignModel" @change="saveQwen({ voiceDesignModel: ($event.target as HTMLInputElement).value })" />
        </label>
        <label>VoiceClone-Modell
          <input :value="store.settings.episodePreparation.qwen.voiceCloneModel" @change="saveQwen({ voiceCloneModel: ($event.target as HTMLInputElement).value })" />
        </label>
        <label>Modellrevision (optional)
          <input :value="store.settings.episodePreparation.qwen.modelRevision ?? ''" placeholder="Commit oder Tag" @change="saveQwen({ modelRevision: ($event.target as HTMLInputElement).value.trim() || null })" />
        </label>
        <div class="settings-form-grid compact">
          <label>Gerät
            <select :value="store.settings.episodePreparation.qwen.device" @change="saveQwen({ device: ($event.target as HTMLSelectElement).value as typeof store.settings.episodePreparation.qwen.device })">
              <option value="auto">Automatisch</option><option value="cuda">CUDA / GPU</option><option value="cpu">CPU</option>
            </select>
          </label>
          <label>Datentyp
            <select :value="store.settings.episodePreparation.qwen.dtype" @change="saveQwen({ dtype: ($event.target as HTMLSelectElement).value as typeof store.settings.episodePreparation.qwen.dtype })">
              <option value="auto">Automatisch</option><option value="float16">float16</option><option value="float32">float32</option><option value="bfloat16">bfloat16</option>
            </select>
          </label>
        </div>
        <ToggleSwitch
          :checked="store.settings.episodePreparation.qwen.cpuOffload"
          label="CPU-Offload"
          description="Entlastet den GPU-Speicher und verwendet zusätzlich die CPU."
          @change="saveQwen({ cpuOffload: $event })"
        />
      </details>
    </div>
  </section>
</template>
