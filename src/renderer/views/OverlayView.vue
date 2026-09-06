<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { CaptureRegion } from '@shared/models/profile';
import type { OverlayState } from '@shared/ipc/channels';

type DragMode = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface DragState {
  mode: DragMode;
  startX: number;
  startY: number;
  initial: CaptureRegion;
}

const overlayState = ref<OverlayState>();
const drag = ref<DragState>();
const visibleFrame = computed(() => overlayState.value?.editMode || overlayState.value?.keepFrameVisible);

onMounted(async () => {
  overlayState.value = await window.anivox.invoke('overlay:get-state');
  window.anivox.on('overlay:state', (state) => {
    overlayState.value = state;
  });
});

function startDrag(event: PointerEvent, mode: DragMode): void {
  if (!overlayState.value?.editMode) {
    return;
  }

  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  drag.value = {
    mode,
    startX: event.screenX,
    startY: event.screenY,
    initial: { ...overlayState.value.region }
  };
}

function moveDrag(event: PointerEvent): void {
  if (!drag.value || !overlayState.value) {
    return;
  }

  const dx = event.screenX - drag.value.startX;
  const dy = event.screenY - drag.value.startY;
  const next = resizeRegion(drag.value.initial, drag.value.mode, dx, dy);
  overlayState.value = {
    ...overlayState.value,
    region: next
  };
  void window.anivox.invoke('overlay:update-region', next);
}

function endDrag(event: PointerEvent): void {
  if (drag.value) {
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
  }
  drag.value = undefined;
}

function lockRegion(): void {
  void window.anivox.invoke('overlay:set-edit-mode', false);
}

function resizeRegion(region: CaptureRegion, mode: DragMode, dx: number, dy: number): CaptureRegion {
  const minWidth = 180;
  const minHeight = 80;
  const next = { ...region };

  if (mode === 'move') {
    next.x += dx;
    next.y += dy;
    return next;
  }

  if (mode.includes('e')) {
    next.width = Math.max(minWidth, region.width + dx);
  }
  if (mode.includes('s')) {
    next.height = Math.max(minHeight, region.height + dy);
  }
  if (mode.includes('w')) {
    const width = Math.max(minWidth, region.width - dx);
    next.x = region.x + (region.width - width);
    next.width = width;
  }
  if (mode.includes('n')) {
    const height = Math.max(minHeight, region.height - dy);
    next.y = region.y + (region.height - height);
    next.height = height;
  }

  return next;
}
</script>

<template>
  <div
    class="overlay-root"
    :class="{ 'is-editing': overlayState?.editMode, 'is-hidden-frame': !visibleFrame }"
    @pointermove="moveDrag"
    @pointerup="endDrag"
    @pointercancel="endDrag"
  >
    <div class="overlay-move" @pointerdown="(event) => startDrag(event, 'move')">
      <span v-if="overlayState?.editMode">Untertitelbereich</span>
    </div>
    <button class="overlay-lock" type="button" v-if="overlayState?.editMode" @click="lockRegion">
      Sperren
    </button>
    <template v-if="overlayState?.editMode">
      <span class="handle n" @pointerdown="(event) => startDrag(event, 'n')" />
      <span class="handle s" @pointerdown="(event) => startDrag(event, 's')" />
      <span class="handle e" @pointerdown="(event) => startDrag(event, 'e')" />
      <span class="handle w" @pointerdown="(event) => startDrag(event, 'w')" />
      <span class="handle ne" @pointerdown="(event) => startDrag(event, 'ne')" />
      <span class="handle nw" @pointerdown="(event) => startDrag(event, 'nw')" />
      <span class="handle se" @pointerdown="(event) => startDrag(event, 'se')" />
      <span class="handle sw" @pointerdown="(event) => startDrag(event, 'sw')" />
    </template>
  </div>
</template>
