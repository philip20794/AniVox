<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import MainView from './views/MainView.vue';
import OverlayView from './views/OverlayView.vue';
import { useAppStore } from './stores/appStore';

const store = useAppStore();
const params = new URLSearchParams(window.location.search);
const windowTarget = computed(() => params.get('window') ?? 'main');
const overlayClass = 'overlay-window';

function applyWindowClass(): void {
  const isOverlay = windowTarget.value === 'overlay';
  document.documentElement.classList.toggle(overlayClass, isOverlay);
  document.body.classList.toggle(overlayClass, isOverlay);
}

onMounted(() => {
  applyWindowClass();
  if (windowTarget.value !== 'overlay') {
    void store.initialize();
  }
});

onBeforeUnmount(() => {
  document.documentElement.classList.remove(overlayClass);
  document.body.classList.remove(overlayClass);
});
</script>

<template>
  <OverlayView v-if="windowTarget === 'overlay'" />
  <MainView v-else />
</template>
