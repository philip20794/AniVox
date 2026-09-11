<script setup lang="ts">
import { computed, ref } from 'vue';
import ActivityIndicator from '../components/ActivityIndicator.vue';
import ControlBar from '../components/ControlBar.vue';
import DebugPanel from '../components/DebugPanel.vue';
import EpisodeMonitor from '../components/EpisodeMonitor.vue';
import EpisodeQueuePanel from '../components/EpisodeQueuePanel.vue';
import ProfilePanel from '../components/ProfilePanel.vue';
import SettingsPanel from '../components/SettingsPanel.vue';
import SetupWizard from '../components/SetupWizard.vue';
import SourceSelector from '../components/SourceSelector.vue';
import SpeakerPanel from '../components/SpeakerPanel.vue';
import StatusPanel from '../components/StatusPanel.vue';
import SubtitlePanel from '../components/SubtitlePanel.vue';
import VoicesPanel from '../components/VoicesPanel.vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const showSetup = computed(() => !store.settings.setup.completed);
type WorkspaceSection = 'overview' | 'episodes' | 'characters' | 'settings' | 'debug';
const activeSection = ref<WorkspaceSection>('overview');

const sectionTitles: Record<WorkspaceSection, { title: string; subtitle: string }> = {
  overview: { title: 'Übersicht', subtitle: 'Aktuelle Wiedergabe und Vorbereitung' },
  episodes: { title: 'Folgen', subtitle: 'Vorbereitung auf einen Blick' },
  characters: { title: 'Stimmen & Charaktere', subtitle: 'Sprecher und dauerhafte Charakterstimmen' },
  settings: { title: 'Einstellungen', subtitle: 'Profile, Quellen, KI, Audio und lokale Komponenten' },
  debug: { title: 'Diagnose', subtitle: 'Technische Details für die Fehlersuche' }
};

function selectSection(section: WorkspaceSection): void {
  activeSection.value = section;
  store.settingsPanelOpen = section === 'settings';
  store.episodeQueuePanelOpen = section === 'episodes';
}
</script>

<template>
  <main class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">A</span>
        <div><h1>AniVox</h1><p>Anime mit eigenen Stimmen</p></div>
      </div>
      <nav class="main-nav" aria-label="Hauptnavigation">
        <button :class="{ active: activeSection === 'overview' }" type="button" @click="selectSection('overview')"><span>◈</span> Übersicht</button>
        <button :class="{ active: activeSection === 'episodes' }" type="button" @click="selectSection('episodes')"><span>▤</span> Folgen</button>
        <button :class="{ active: activeSection === 'characters' }" type="button" @click="selectSection('characters')"><span>♪</span> Stimmen</button>
        <button :class="{ active: activeSection === 'settings' }" type="button" @click="selectSection('settings')"><span>⚙</span> Einstellungen</button>
        <button class="nav-muted" :class="{ active: activeSection === 'debug' }" type="button" @click="selectSection('debug')"><span>⋯</span> Diagnose</button>
      </nav>
      <div class="sidebar-runtime">
        <span class="status-dot" :class="{ online: store.running && !store.paused }"></span>
        <div>
          <strong>{{ store.running ? (store.paused ? 'Pausiert' : 'Aktiv') : 'Bereit' }}</strong>
          <small>{{ store.browserBridge.connected ? 'Browser verbunden' : 'Warte auf Browser' }}</small>
        </div>
      </div>
    </aside>

    <section class="workspace">
      <ActivityIndicator />
      <header class="workspace-heading">
        <div><p>{{ sectionTitles[activeSection].subtitle }}</p><h2>{{ sectionTitles[activeSection].title }}</h2></div>
        <span v-if="store.episodePreparation.animeTitle" class="episode-chip">
          {{ store.episodePreparation.animeTitle }}
          <template v-if="store.episodePreparation.episodeLabel">· {{ store.episodePreparation.episodeLabel }}</template>
        </span>
      </header>

      <template v-if="activeSection === 'overview'">
        <SetupWizard v-if="showSetup" />
        <EpisodeMonitor />
        <div class="dashboard-grid">
          <SubtitlePanel />
          <StatusPanel class="status-panel" />
        </div>
      </template>
      <EpisodeQueuePanel v-else-if="activeSection === 'episodes'" />
      <div v-else-if="activeSection === 'characters'" class="content-grid">
        <SpeakerPanel />
        <VoicesPanel v-if="!store.settings.episodePreparation.enabled" />
      </div>
      <div v-else-if="activeSection === 'settings'" class="settings-workspace">
        <SettingsPanel />
        <ProfilePanel />
        <SourceSelector />
        <ControlBar />
      </div>
      <DebugPanel v-else-if="activeSection === 'debug'" />
    </section>
  </main>
</template>
