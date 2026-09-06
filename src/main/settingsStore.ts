import { app } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AnimeProfile, AppSettings, SpeakerCluster } from '../shared/models/profile';
import { createDefaultSettings, defaultTtsSettings } from '../shared/models/profile';
import type { TtsVoice } from '../shared/models/voice';

const settingsFileName = 'settings.json';

function defaultVoices(): TtsVoice[] {
  return [
    {
      id: 'de_DE-thorsten-medium',
      name: 'Thorsten',
      locale: 'de-DE',
      quality: 'medium',
      installed: false,
      voiceClass: 'male',
      license: 'MIT'
    },
    {
      id: 'de_DE-karlsson-low',
      name: 'Karlsson',
      locale: 'de-DE',
      quality: 'low',
      installed: false,
      voiceClass: 'male',
      license: 'MIT'
    },
    {
      id: 'de_DE-ramona-low',
      name: 'Ramona',
      locale: 'de-DE',
      quality: 'low',
      installed: false,
      voiceClass: 'female',
      license: 'MIT'
    },
    {
      id: 'de_DE-kerstin-low',
      name: 'Kerstin',
      locale: 'de-DE',
      quality: 'low',
      installed: false,
      voiceClass: 'female',
      license: 'MIT'
    },
    {
      id: 'de_DE-eva_k-x_low',
      name: 'Eva K',
      locale: 'de-DE',
      quality: 'x_low',
      installed: false,
      voiceClass: 'female',
      license: 'MIT'
    }
  ];
}

export class SettingsStore {
  private readonly settingsPath: string;

  constructor(userDataPath = app.getPath('userData')) {
    this.settingsPath = path.join(userDataPath, settingsFileName);
  }

  get path(): string {
    return this.settingsPath;
  }

  async load(): Promise<AppSettings> {
    try {
      const raw = await readFile(this.settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return this.migrate(parsed);
    } catch {
      const settings = this.migrate(createDefaultSettings());
      await this.save(settings);
      return settings;
    }
  }

  async save(settings: AppSettings): Promise<AppSettings> {
    await mkdir(path.dirname(this.settingsPath), { recursive: true });
    const next = this.migrate(settings);
    const tmp = `${this.settingsPath}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
    await rename(tmp, this.settingsPath);
    return next;
  }

  private migrate(settings: Partial<AppSettings>): AppSettings {
    const defaults = createDefaultSettings();
    const profiles = this.migrateProfiles(settings.profiles ?? defaults.profiles);
    const activeProfileId = profiles.some((profile) => profile.id === settings.activeProfileId)
      ? settings.activeProfileId ?? profiles[0]?.id ?? defaults.activeProfileId
      : profiles[0]?.id ?? defaults.activeProfileId;

    return {
      activeProfileId,
      profiles,
      voices: this.mergeVoices(settings.voices ?? []),
      overlay: {
        ...defaults.overlay,
        ...settings.overlay
      },
      hotkeys: {
        ...defaults.hotkeys,
        ...settings.hotkeys
      },
      setup: {
        ...defaults.setup,
        ...settings.setup
      },
      dataDir: settings.dataDir
    };
  }

  private migrateProfiles(profiles: readonly Partial<AnimeProfile>[]): AnimeProfile[] {
    const fallback = createDefaultSettings().profiles[0];
    if (!fallback) {
      throw new Error('Default profile missing');
    }

    const source = profiles.length > 0 ? profiles : [fallback];
    return source.map((profile) => ({
      ...fallback,
      ...profile,
      captureRegion: {
        ...fallback.captureRegion,
        ...profile.captureRegion
      },
      speakers: (profile.speakers ?? []).map((speaker) => this.migrateSpeaker(speaker)),
      ocrSettings: {
        ...fallback.ocrSettings,
        ...profile.ocrSettings
      },
      ttsSettings: {
        ...defaultTtsSettings,
        ...profile.ttsSettings
      },
      speakerSettings: {
        ...fallback.speakerSettings,
        ...profile.speakerSettings
      },
      updatedAt: profile.updatedAt ?? new Date().toISOString()
    }));
  }

  private migrateSpeaker(speaker: SpeakerCluster): SpeakerCluster {
    return {
      ...speaker,
      voiceClass: speaker.voiceClass ?? 'unknown',
      voiceClassConfidence: speaker.voiceClassConfidence ?? 0,
      assignedTtsVoiceId: speaker.assignedTtsVoiceId || defaultTtsSettings.defaultVoiceId,
      manuallyLockedVoiceClass: speaker.manuallyLockedVoiceClass ?? false,
      manuallyLockedTtsVoice: speaker.manuallyLockedTtsVoice ?? false
    };
  }

  private mergeVoices(existing: readonly TtsVoice[]): TtsVoice[] {
    const existingById = new Map(existing.map((voice) => [voice.id, voice]));
    return defaultVoices().map((voice) => ({
      ...voice,
      ...existingById.get(voice.id)
    }));
  }
}
