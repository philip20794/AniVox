<script setup lang="ts">
import { ref } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const newProfileName = ref('');

function createProfile(): void {
  void store.createProfile(newProfileName.value);
  newProfileName.value = '';
}

function renameActive(event: Event): void {
  void store.renameProfile(store.activeProfile.id, (event.target as HTMLInputElement).value);
}

function selectProfile(event: Event): void {
  void store.selectProfile((event.target as HTMLSelectElement).value);
}
</script>

<template>
  <section class="panel">
    <h2>Profile</h2>
    <label>
      Aktives Profil
      <select :value="store.settings.activeProfileId" @change="selectProfile">
        <option v-for="profile in store.settings.profiles" :key="profile.id" :value="profile.id">
          {{ profile.name }}
        </option>
      </select>
    </label>
    <label>
      Profilname
      <input :value="store.activeProfile.name" @change="renameActive" />
    </label>
    <div class="profile-create">
      <input v-model="newProfileName" placeholder="Neues Anime-Profil" @keydown.enter="createProfile" />
      <button type="button" @click="createProfile">Neu</button>
    </div>
    <button
      type="button"
      class="danger"
      :disabled="store.settings.profiles.length <= 1"
      @click="store.deleteProfile(store.activeProfile.id)"
    >
      Profil löschen
    </button>
  </section>
</template>
