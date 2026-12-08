<script setup lang="ts">
import { useAppStore } from '../stores/appStore';
import type { EpisodePipelineStatus, EpisodeQueueItem, EpisodeQueueStatus } from '@shared/models/episodeQueue';

const store = useAppStore();

const statusLabels: Record<EpisodeQueueStatus, string> = {
  waiting: 'Wartet',
  processing: 'Aktiv',
  ready: 'Fertig',
  error: 'Fehler'
};

function episodeLabel(item: EpisodeQueueItem): string {
  if (item.episodeNumber && item.episodeTitle) return `Folge ${item.episodeNumber} · ${item.episodeTitle}`;
  if (item.episodeNumber) return `Folge ${item.episodeNumber}`;
  return item.episodeTitle ?? item.episodeId;
}

function pipelineLabel(status: EpisodePipelineStatus): string {
  switch (status.state) {
    case 'not_started': return 'Wartet';
    case 'in_progress': return 'Wird gerade verarbeitet';
    case 'partial': return 'Pausiert';
    case 'completed': return 'Fertig';
    case 'failed': return 'Fehler';
    case 'disabled': return 'Aus';
  }
}

function pipelinePercent(status: EpisodePipelineStatus): number {
  if (status.state === 'completed') return 100;
  if (status.totalUnits <= 0) return 0;
  return Math.min(100, Math.round(100 * status.completedUnits / status.totalUnits));
}

function pipelineDetail(status: EpisodePipelineStatus): string {
  const duration = formatPipelineDuration(status);
  const detail = status.state === 'failed'
    ? status.error ?? 'Verarbeitung fehlgeschlagen'
    : status.totalUnits <= 0
      ? pipelineLabel(status)
      : `${status.completedUnits} von ${status.totalUnits}`;
  return duration ? `${detail} · ${duration}` : detail;
}

function formatPipelineDuration(status: EpisodePipelineStatus): string | null {
  const storedMs = Math.max(0, status.elapsedMs || 0);
  const activeMs = status.state === 'in_progress' && status.startedAt
    ? Math.max(0, Date.now() - Date.parse(status.startedAt))
    : 0;
  const totalSeconds = Math.floor((storedMs + activeMs) / 1_000);
  if (totalSeconds < 1) return null;
  if (totalSeconds < 60) return `${totalSeconds} Sek.`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} Min.`;
  return `${Math.floor(totalMinutes / 60)} Std. ${totalMinutes % 60} Min.`;
}

function subtitleTracks(item: EpisodeQueueItem) {
  return item.subtitleTracks?.length
    ? item.subtitleTracks
    : item.subtitleLanguage
      ? [{ language: item.subtitleLanguage, format: item.subtitleFormat ?? 'ass', cueCount: item.totalSubtitles, namedCueCount: 0, primary: true }]
      : [];
}

function languageLabel(language: string): string {
  return language.trim().replace(/_/g, '-').toUpperCase();
}

async function remove(item: EpisodeQueueItem): Promise<void> {
  if (!window.confirm(`${item.animeName} – ${episodeLabel(item)} wirklich löschen?\n\nDie Untertiteldatei und die vorbereiteten Episodendaten werden entfernt.`)) return;
  await store.deleteQueuedEpisode(item.id);
}

async function regenerateAudio(item: EpisodeQueueItem): Promise<void> {
  if (!item.analysisHash || item.status === 'processing') return;
  if (!window.confirm(`${item.animeName} – ${episodeLabel(item)}: Vorbereitete Audiodateien neu erzeugen?\n\nUntertitel und KI-Analyse bleiben erhalten.`)) return;
  await store.regenerateQueuedEpisodeAudio(item.id);
}
</script>

<template>
  <section v-if="store.episodeQueuePanelOpen" class="episode-queue-panel">
    <div class="episode-list-toolbar">
      <p class="muted">Alle Schritte werden lokal gespeichert und nach einem Neustart fortgesetzt.</p>
      <button type="button" class="quiet-action" @click="store.refreshEpisodeQueue">Aktualisieren</button>
    </div>

    <div v-if="store.activeEpisodeQueueItems.length === 0" class="panel empty-state">
      <span aria-hidden="true">▤</span>
      <h2>Noch keine Folge gespeichert</h2>
      <p class="muted">Öffne eine Folge im Browser, damit AniVox sie hier vorbereiten kann.</p>
    </div>

    <div v-else class="episode-queue-list compact-episode-list">
      <article v-for="item in store.activeEpisodeQueueItems" :key="item.id" class="episode-card">
        <header class="episode-card-header">
          <div class="episode-title">
            <span class="episode-number">{{ item.episodeNumber ?? '–' }}</span>
            <div><strong>{{ episodeLabel(item) }}</strong><small>{{ item.animeName }}</small></div>
          </div>
          <span class="queue-status" :data-status="item.status">
            <span v-if="item.status === 'ready'" aria-hidden="true">✓</span>{{ statusLabels[item.status] }}
          </span>
        </header>

        <div class="asset-flags" aria-label="Vorhandene Daten">
          <span class="asset-flag complete"><i aria-hidden="true">✓</i> Untertitel</span>
          <span
            v-for="track in subtitleTracks(item)"
            :key="`${track.language}-${track.primary}`"
            class="subtitle-track-chip"
            :class="{ named: track.namedCueCount > 0, primary: track.primary }"
            :title="track.namedCueCount > 0 ? `${track.namedCueCount} ASS-Zeilen mit Sprechernamen` : 'Keine Sprechernamen in dieser ASS-Spur'"
          >
            {{ languageLabel(track.language) }}<i v-if="track.namedCueCount > 0" aria-label="Sprechernamen gefunden">✓</i>
          </span>
          <span class="asset-flag" :class="{ complete: Boolean(item.analysisHash) }">
            <i aria-hidden="true">{{ item.analysisHash ? '✓' : '·' }}</i> KI-Daten
          </span>
        </div>

        <div class="pipeline-strip">
          <div class="pipeline-step" :data-state="item.pipelines.analysis.state">
            <div class="pipeline-heading">
              <span class="phase-index">1</span>
              <span><strong>KI-Analyse</strong><small>{{ pipelineDetail(item.pipelines.analysis) }}</small></span>
              <i v-if="item.pipelines.analysis.state === 'completed'" class="phase-check" aria-label="Fertig">✓</i>
              <span v-else-if="item.pipelines.analysis.state === 'in_progress'" class="phase-live"><i></i> Aktiv</span>
              <span v-else-if="item.pipelines.analysis.state === 'partial'" class="phase-paused">Ⅱ Pausiert</span>
              <b v-else>{{ pipelinePercent(item.pipelines.analysis) }} %</b>
            </div>
            <progress :value="pipelinePercent(item.pipelines.analysis)" max="100"></progress>
          </div>
          <div class="pipeline-step" :data-state="item.pipelines.qwen.state">
            <div class="pipeline-heading">
              <span class="phase-index">2</span>
              <span><strong>Qwen HQ</strong><small>{{ pipelineDetail(item.pipelines.qwen) }}</small></span>
              <i v-if="item.pipelines.qwen.state === 'completed'" class="phase-check" aria-label="Fertig">✓</i>
              <span v-else-if="item.pipelines.qwen.state === 'in_progress'" class="phase-live"><i></i> Aktiv</span>
              <span v-else-if="item.pipelines.qwen.state === 'partial'" class="phase-paused">Ⅱ Pausiert</span>
              <b v-else>{{ pipelinePercent(item.pipelines.qwen) }} %</b>
            </div>
            <progress :value="pipelinePercent(item.pipelines.qwen)" max="100"></progress>
          </div>
          <div class="pipeline-step" :data-state="item.pipelines.supertonic.state">
            <div class="pipeline-heading">
              <span class="phase-index">3</span>
              <span><strong>Supertonic</strong><small>{{ pipelineDetail(item.pipelines.supertonic) }}</small></span>
              <i v-if="item.pipelines.supertonic.state === 'completed'" class="phase-check" aria-label="Fertig">✓</i>
              <span v-else-if="item.pipelines.supertonic.state === 'in_progress'" class="phase-live"><i></i> Aktiv</span>
              <span v-else-if="item.pipelines.supertonic.state === 'partial'" class="phase-paused">Ⅱ Pausiert</span>
              <b v-else>{{ pipelinePercent(item.pipelines.supertonic) }} %</b>
            </div>
            <progress :value="pipelinePercent(item.pipelines.supertonic)" max="100"></progress>
          </div>
        </div>

        <p v-if="item.error" class="error episode-error">{{ item.error }}</p>
        <footer class="episode-card-footer">
          <span>{{ item.processedSubtitles }} / {{ item.totalSubtitles }} Dialogzeilen · {{ Math.round(item.progress) }} % gesamt</span>
          <div class="button-row queue-actions">
            <button v-if="item.status === 'error'" type="button" @click="store.retryQueuedEpisode(item.id)">Erneut versuchen</button>
            <button v-if="item.analysisHash" type="button" :disabled="item.status === 'processing'" @click="regenerateAudio(item)">Audio neu erzeugen</button>
            <button class="danger quiet-danger" type="button" @click="remove(item)">Löschen</button>
          </div>
        </footer>
      </article>
    </div>
  </section>
</template>
