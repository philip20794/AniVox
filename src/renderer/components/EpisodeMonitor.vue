<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useAppStore } from '../stores/appStore';
import type { TtsPreloadStatus } from '@shared/models/episodePreparation';
import { animeSeriesId } from '@shared/utils/animeProfile';

const store = useAppStore();

const connection = computed(() => {
  if (!store.browserBridge.connected) {
    return { state: 'offline', label: 'Nicht verbunden', detail: 'Warte auf Crunchyroll im Browser' };
  }
  if (store.browserBridge.cues.length === 0) {
    return { state: 'waiting', label: 'Untertitel werden geladen', detail: 'Browser ist verbunden' };
  }
  if (store.browserBridge.currentCueIndex < 0) {
    return { state: 'waiting', label: 'Untertitel bereit', detail: `${store.browserBridge.cues.length} Zeilen geladen · warte auf Wiedergabe` };
  }
  return {
    state: 'synced',
    label: 'Untertitel synchronisiert',
    detail: `Zeile ${store.browserBridge.currentCueIndex + 1} von ${store.browserBridge.cues.length} · ${formatDuration(playerTimeMs.value)}`
  };
});

const playerTimeMs = computed(() => Math.max(0, Math.round((store.browserBridge.playerState?.currentTime ?? 0) * 1000)));
const totalDurationMs = computed(() => store.episodePreparation.totalDurationMs);
const bufferedUntilMs = computed(() => store.episodePreparation.preparedThroughMs);
const bufferedAheadMs = computed(() => Math.max(0, bufferedUntilMs.value - playerTimeMs.value));
const completionPercent = computed(() => store.episodePreparation.renderableLines > 0
  ? Math.round(100 * store.episodePreparation.renderedLines / store.episodePreparation.renderableLines)
  : Math.round(store.episodePreparation.progress));
const qwenCompletionPercent = computed(() => preloadPercent(store.episodePreparation.qwenPreload));
const supertonicCompletionPercent = computed(() => preloadPercent(store.episodePreparation.supertonicPreload));
const tokenUsage = computed(() => store.openAiTokenUsage);
const subtitleTrackLabel = computed(() => {
  const tracks = store.browserBridge.subtitleTracks;
  if (tracks.length === 0) return store.browserBridge.playbackInfo?.subtitleLanguage?.toUpperCase() ?? '–';
  return tracks.map((track) => track.language.toUpperCase()).join(', ');
});
const namedSubtitleTrackCount = computed(() =>
  store.browserBridge.subtitleTracks.filter((track) => track.namedCueCount > 0).length
);
const nowMs = ref(Date.now());
let clockTimer: number | undefined;
const analysisActive = computed(() => store.episodePreparation.state === 'analyzing');
const analysisQueued = computed(() => store.episodePreparation.state === 'queued');
const waitingForPreloadWorker = computed(() =>
  store.episodePreparation.qwenPreload.state === 'waiting-preload' ||
  store.episodePreparation.supertonicPreload.state === 'waiting-preload'
);
const analysisStageLabel = computed(() => {
  if (store.episodePreparation.analysisStage === 'speaker-assignment') return 'Sprecherzuordnung';
  return 'Figuren- und Stimmenanalyse';
});
const analysisElapsed = computed(() => {
  const startedAt = store.episodePreparation.analysisStartedAtMs;
  if (!startedAt) return '00:00';
  return formatDuration(Math.max(0, nowMs.value - startedAt));
});
const episodeName = computed(() => {
  const playback = store.browserBridge.connected && (
    !store.browserBridge.playbackInfo?.seriesName ||
    store.activeProfile.seriesId === animeSeriesId(store.browserBridge.playbackInfo.seriesName)
  ) ? store.browserBridge.playbackInfo : undefined;
  const title = store.episodePreparation.animeTitle ?? playback?.seriesName ?? 'Keine Folge verbunden';
  const number = playback?.episodeNumber ?? (playback?.episodeTitle ? null : store.episodePreparation.episodeLabel);
  const episodeTitle = playback?.episodeTitle ?? null;
  return [title, number ? `Folge ${number}` : null, episodeTitle].filter(Boolean).join(' · ');
});
const fullyPrepared = computed(() =>
  store.episodePreparation.state === 'ready' &&
  totalDurationMs.value > 0 &&
  bufferedUntilMs.value >= totalDurationMs.value
);
const bufferLabel = computed(() => {
  if (!store.settings.episodePreparation.enabled) return 'Episodenvorbereitung ist aus';
  if (fullyPrepared.value) return 'Komplett vorbereitet';
  if (store.episodePreparation.state === 'queued') return 'Analyse ist vorgemerkt';
  if (store.episodePreparation.state === 'analyzing') return 'Analyse läuft – Audiopuffer folgt';
  if (bufferedAheadMs.value === 0) return 'Aktuelle Stelle wird vorbereitet';
  return `${formatDuration(bufferedAheadMs.value)} voraus gepuffert`;
});
const bufferDetail = computed(() => {
  if (fullyPrepared.value) return `${formatDuration(totalDurationMs.value)} vollständig verfügbar`;
  if (store.episodePreparation.renderableLines > 0) {
    return `${store.episodePreparation.renderedLines} / ${store.episodePreparation.renderableLines} Sprachzeilen · ${completionPercent.value} % gesamt`;
  }
  return totalDurationMs.value > 0 ? `Folgenlänge ${formatDuration(totalDurationMs.value)}` : 'Folgenlänge wird ermittelt';
});

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function preloadPercent(status: TtsPreloadStatus): number {
  return status.totalLines > 0 ? Math.round(100 * status.completedLines / status.totalLines) : 0;
}

function preloadState(status: TtsPreloadStatus): string {
  switch (status.state) {
    case 'waiting-analysis': return 'wartet auf KI-Analyse';
    case 'waiting-preload': return 'wartet auf lokalen Preload-Worker';
    case 'running': return 'läuft';
    case 'complete': return 'fertig';
    case 'cancelled': return 'abgebrochen';
    case 'error': return status.error ?? 'Fehler';
    default: return 'nicht aktiv';
  }
}

onMounted(() => {
  clockTimer = window.setInterval(() => { nowMs.value = Date.now(); }, 250);
});

onBeforeUnmount(() => {
  if (clockTimer !== undefined) window.clearInterval(clockTimer);
});
</script>

<template>
  <section class="episode-monitor" aria-label="Folgenstatus">
    <div class="monitor-episode">
      <span class="monitor-label">Aktuelle Folge</span>
      <strong>{{ episodeName }}</strong>
      <small>ASS gespeichert: {{ subtitleTrackLabel }}</small>
      <small :class="{ 'subtitle-names-found': namedSubtitleTrackCount > 0 }">
        {{ namedSubtitleTrackCount > 0 ? `✓ Sprechernamen in ${namedSubtitleTrackCount} Spur${namedSubtitleTrackCount === 1 ? '' : 'en'} gefunden` : '– Keine ASS-Sprechernamen gefunden' }}
      </small>
    </div>
    <div class="monitor-status" :data-state="connection.state">
      <span class="monitor-dot"></span>
      <div><span class="monitor-label">Verbindung</span><strong>{{ connection.label }}</strong><small>{{ connection.detail }}</small></div>
    </div>
    <div v-if="analysisActive" class="analysis-waiting" role="status" aria-live="polite">
      <span class="analysis-spinner" aria-hidden="true"></span>
      <div>
        <span class="monitor-label">Episodenanalyse</span>
        <strong>Warte auf KI-Analyse · {{ analysisStageLabel }}</strong>
        <small>{{ store.episodePreparation.message }} · {{ analysisElapsed }}</small>
        <small>Qwen HQ und Supertonic 3 starten erst nach der vollständigen Sprecheranalyse.</small>
      </div>
    </div>
    <div v-else-if="analysisQueued" class="analysis-waiting" role="status" aria-live="polite">
      <span class="analysis-spinner" aria-hidden="true"></span>
      <div>
        <span class="monitor-label">Episodenanalyse</span>
        <strong>{{ waitingForPreloadWorker ? 'KI-Analyse fertig · wartet auf lokalen Preload-Worker' : 'Wartet auf freien Analyse-Worker' }}</strong>
        <small>{{ store.episodePreparation.message }}</small>
        <small v-if="!waitingForPreloadWorker">Eine bereits laufende Analyse einer anderen Folge wird im Hintergrund nicht abgebrochen.</small>
        <small v-else>Qwen und Supertonic der vorherigen Folge dürfen weiterlaufen; diese Folge hat ihre eigene gespeicherte Analyse.</small>
        <button v-if="!waitingForPreloadWorker" type="button" @click="store.cancelRunningAnalysisAndStartCurrentEpisode()">
          Laufende Analyse abbrechen und diese Folge jetzt starten
        </button>
      </div>
    </div>
    <div class="monitor-buffer" :class="{ complete: fullyPrepared }">
      <span class="monitor-label">Audiopuffer</span>
      <strong>{{ bufferLabel }}</strong>
      <small>{{ bufferDetail }}</small>
      <progress v-if="totalDurationMs > 0" :value="completionPercent" max="100"></progress>
      <small v-if="store.settings.episodePreparation.qwen.enabled">
        Qwen HQ: {{ store.episodePreparation.qwenPreload.completedLines }} / {{ store.episodePreparation.qwenPreload.totalLines }} verarbeitet
        · {{ preloadState(store.episodePreparation.qwenPreload) }}
        · Batch automatisch: {{ store.qwenAutomaticBatchSize ?? 'wird ermittelt' }}
      </small>
      <progress v-if="store.episodePreparation.qwenPreload.totalLines > 0" :value="qwenCompletionPercent" max="100"></progress>
      <small v-if="store.supertonicAvailable">
        Supertonic 3: {{ store.episodePreparation.supertonicPreload.completedLines }} / {{ store.episodePreparation.supertonicPreload.totalLines }} verarbeitet
        · {{ preloadState(store.episodePreparation.supertonicPreload) }}
      </small>
      <progress v-if="store.episodePreparation.supertonicPreload.totalLines > 0" :value="supertonicCompletionPercent" max="100"></progress>
    </div>
    <div class="monitor-tokens">
      <span class="monitor-label">OpenAI-Tokenbudget · lokal erfasst</span>
      <template v-if="tokenUsage">
        <strong>{{ tokenUsage.remainingTokens.toLocaleString('de-DE') }} frei</strong>
        <small>{{ tokenUsage.totalTokens.toLocaleString('de-DE') }} / {{ tokenUsage.dailyLimit.toLocaleString('de-DE') }} Tokens heute · Reset {{ tokenUsage.resetAtLocal }}</small>
        <progress :value="tokenUsage.percentageUsed" max="100"></progress>
      </template>
      <small v-else>Tokenstand wird geladen …</small>
    </div>
  </section>
</template>

<style scoped>
.analysis-waiting {
  display: flex;
  gap: 0.7rem;
  align-items: flex-start;
  padding: 0.7rem;
  border: 1px solid color-mix(in srgb, #81a7ff 48%, transparent);
  border-radius: 0.55rem;
  background: color-mix(in srgb, #81a7ff 9%, transparent);
}

.analysis-waiting > div { display: grid; gap: 0.15rem; min-width: 0; }
.analysis-waiting small { opacity: 0.78; }
.analysis-waiting button {
  justify-self: start;
  margin-top: 0.35rem;
}

.analysis-spinner {
  width: 1rem;
  height: 1rem;
  margin-top: 0.18rem;
  flex: 0 0 auto;
  border: 2px solid color-mix(in srgb, currentColor 24%, transparent);
  border-top-color: #9abbff;
  border-radius: 50%;
  animation: analysis-spin 0.8s linear infinite;
}

.monitor-tokens { display: grid; gap: 0.25rem; min-width: 0; }
.monitor-tokens progress { width: 100%; }
.subtitle-names-found { color: #70d8b5; }

@keyframes analysis-spin { to { transform: rotate(360deg); } }
</style>
