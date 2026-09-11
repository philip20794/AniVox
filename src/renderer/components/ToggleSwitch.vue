<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  checked: boolean;
  disabled?: boolean;
  label: string;
  description?: string;
}>();

const emit = defineEmits<{
  change: [value: boolean];
}>();

const stateLabel = computed(() => props.checked ? 'An' : 'Aus');
</script>

<template>
  <button
    class="toggle-switch"
    :class="{ enabled: checked }"
    type="button"
    role="switch"
    :aria-checked="checked"
    :disabled="disabled"
    @click="emit('change', !checked)"
  >
    <span class="toggle-track" aria-hidden="true"><i></i></span>
    <span class="toggle-copy">
      <strong>{{ label }}</strong>
      <small v-if="description">{{ description }}</small>
    </span>
    <span class="toggle-state">{{ stateLabel }}</span>
  </button>
</template>
