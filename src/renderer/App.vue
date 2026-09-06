<script setup lang="ts">
import { computed, onMounted } from 'vue';
import MainView from './views/MainView.vue';
import OverlayView from './views/OverlayView.vue';
import { useAppStore } from './stores/appStore';

const store = useAppStore();
const params = new URLSearchParams(window.location.search);
const windowTarget = computed(() => params.get('window') ?? 'main');

onMounted(() => {
  if (windowTarget.value !== 'overlay') {
    void store.initialize();
  }
});
</script>

<template>
  <OverlayView v-if="windowTarget === 'overlay'" />
  <MainView v-else />
</template>
