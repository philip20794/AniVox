<script setup lang="ts">
import { computed } from 'vue';
import ControlBar from '../components/ControlBar.vue';
import DebugPanel from '../components/DebugPanel.vue';
import ProfilePanel from '../components/ProfilePanel.vue';
import SetupWizard from '../components/SetupWizard.vue';
import SourceSelector from '../components/SourceSelector.vue';
import SpeakerPanel from '../components/SpeakerPanel.vue';
import StatusPanel from '../components/StatusPanel.vue';
import SubtitlePanel from '../components/SubtitlePanel.vue';
import VoicesPanel from '../components/VoicesPanel.vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const showSetup = computed(() => !store.settings.setup.completed);
</script>

<template>
  <main class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark">AV</span>
        <div>
          <h1>AniVox</h1>
          <p>Lokales Untertitel-Vorlesen</p>
        </div>
      </div>
      <StatusPanel />
      <ProfilePanel />
      <SourceSelector />
    </aside>

    <section class="workspace">
      <ControlBar />
      <SetupWizard v-if="showSetup" />
      <div class="grid">
        <SubtitlePanel />
        <SpeakerPanel />
        <VoicesPanel />
        <DebugPanel />
      </div>
    </section>
  </main>
</template>
