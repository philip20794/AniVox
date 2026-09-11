<script setup lang="ts">
import { ref } from 'vue';
import { useAppStore } from '../stores/appStore';

const store = useAppStore();
const newProfileName = ref('');
const deleting = ref(false);
const deletionMessage = ref('');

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

function episodeCount(seriesId: string | undefined): number {
  return seriesId ? store.episodeQueueItems.filter((item) => item.seriesId === seriesId).length : 0;
}

async function deleteActive(): Promise<void> {
  const profile = store.activeProfile;
  if (!window.confirm(
    `Anime-Profil „${profile.name}“ vollständig löschen?\n\nAlle Sprecher, Stimmenzuordnungen, Einstellungen, vorbereiteten Folgen und Cache-Daten dieses Anime werden entfernt.`
  )) return;
  deleting.value = true;
  deletionMessage.value = `„${profile.name}“ wird gelöscht …`;
  try {
    await store.deleteProfile(profile.id);
    deletionMessage.value = `„${profile.name}“ wurde gelöscht.`;
  } catch (error) {
    deletionMessage.value = `Löschen fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <section class="panel settings-group">
    <header class="panel-heading">
      <div><p class="eyebrow">Verwaltung</p><h2>Anime-Profile</h2></div>
      <span class="state-pill">{{ store.settings.profiles.length }} Profile</span>
    </header>
    <p class="muted">AniVox wechselt automatisch zum Anime der geöffneten Folge. Hier verwaltest du die gespeicherten Profile.</p>
    <div class="anime-profile-list compact-profile-list">
      <button
        v-for="profile in store.settings.profiles"
        :key="profile.id"
        type="button"
        class="anime-profile-entry"
        :class="{ active: profile.id === store.settings.activeProfileId }"
        @click="store.selectProfile(profile.id)"
      >
        <span class="profile-selection" aria-hidden="true">{{ profile.id === store.settings.activeProfileId ? '✓' : '' }}</span>
        <span class="profile-copy">
          <strong>{{ profile.name }}</strong>
          <small>{{ profile.seriesName ?? 'Noch keinem Anime zugeordnet' }} · {{ episodeCount(profile.seriesId) }} Folgen</small>
        </span>
      </button>
    </div>
    <div class="settings-form-grid">
      <label>Aktives Profil
        <select :value="store.settings.activeProfileId" @change="selectProfile">
          <option v-for="profile in store.settings.profiles" :key="profile.id" :value="profile.id">{{ profile.name }}</option>
        </select>
      </label>
      <label>Profilname<input :value="store.activeProfile.name" @change="renameActive" /></label>
      <label>Erkannter Anime<input :value="store.activeProfile.seriesName ?? 'Noch nicht erkannt'" readonly /></label>
    </div>
    <div class="profile-create">
      <input v-model="newProfileName" placeholder="Neues Anime-Profil" @keydown.enter="createProfile" />
      <button type="button" @click="createProfile">Profil anlegen</button>
    </div>
    <div class="destructive-row">
      <span class="muted">Löscht auch vorbereitete Folgen und lokale Cache-Daten dieses Profils.</span>
      <button type="button" class="danger" :disabled="deleting" @click="deleteActive">
        {{ deleting ? 'Profil wird gelöscht …' : 'Aktives Profil löschen' }}
      </button>
    </div>
    <p v-if="deletionMessage" class="profile-action-message" :class="{ error: deletionMessage.startsWith('Löschen fehlgeschlagen') }">
      {{ deletionMessage }}
    </p>
  </section>
</template>
