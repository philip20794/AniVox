import { app } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AnimeProfile, AppSettings, SpeakerCluster, TtsSettings } from '../shared/models/profile';
import {
  createDefaultSettings,
  defaultAudioDuckingSettings,
  defaultSubtitleSourceSettings,
  defaultTtsSettings,
  normalizeAudioDuckingVolumePercent,
  normalizeTtsTimingOffsetMs
} from '../shared/models/profile';
import type { SubtitleSourceSettings } from '../shared/models/subtitle';
import type { TtsVoice } from '../shared/models/voice';
import { animeSeriesId } from '../shared/utils/animeProfile';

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
  private operation: Promise<unknown> = Promise.resolve();

  constructor(userDataPath = app.getPath('userData')) {
    this.settingsPath = path.join(userDataPath, settingsFileName);
  }

  get path(): string {
    return this.settingsPath;
  }

  async load(): Promise<AppSettings> {
    return this.exclusive(() => this.loadUnsafe());
  }

  async save(settings: AppSettings): Promise<AppSettings> {
    return this.exclusive(() => this.saveUnsafe(settings));
  }

  async ensureAnimeProfile(seriesName: string, requestedSeriesId?: string): Promise<AppSettings> {
    return this.exclusive(async () => {
      const settings = await this.loadUnsafe();
      const normalizedName = seriesName.trim() || 'Unbekannte Serie';
      const seriesId = requestedSeriesId?.trim() || animeSeriesId(normalizedName);
      const active = settings.profiles.find((profile) => profile.id === settings.activeProfileId)
        ?? settings.profiles[0];
      let profile = settings.profiles.find((candidate) => candidate.seriesId === seriesId);

      if (!profile) {
        const unassigned = settings.profiles.find((candidate) => !candidate.seriesId && !candidate.seriesName?.trim());
        if (unassigned) {
          profile = {
            ...unassigned,
            name: unassigned.name === 'Default' ? normalizedName : unassigned.name,
            seriesId,
            seriesName: normalizedName,
            updatedAt: new Date().toISOString()
          };
        } else {
          const created = createDefaultSettings().profiles[0];
          if (!created) throw new Error('Default profile missing');
          profile = {
            ...created,
            name: normalizedName,
            seriesId,
            seriesName: normalizedName,
            captureRegion: { ...(active?.captureRegion ?? created.captureRegion) },
            videoSource: active?.videoSource,
            audioSource: active?.audioSource,
            subtitleSource: active ? structuredClone(active.subtitleSource) : created.subtitleSource,
            ocrSettings: { ...(active?.ocrSettings ?? created.ocrSettings) },
            ttsSettings: { ...(active?.ttsSettings ?? created.ttsSettings) },
            speakerSettings: { ...(active?.speakerSettings ?? created.speakerSettings) },
            speakers: [],
            updatedAt: new Date().toISOString()
          };
        }
      } else if (profile.seriesName !== normalizedName) {
        profile = { ...profile, seriesName: normalizedName, updatedAt: new Date().toISOString() };
      }

      const profiles = settings.profiles.some((candidate) => candidate.id === profile.id)
        ? settings.profiles.map((candidate) => candidate.id === profile.id ? profile : candidate)
        : [...settings.profiles, profile];
      return this.saveUnsafe({ ...settings, activeProfileId: profile.id, profiles });
    });
  }

  async reconcileAnimeProfiles(anime: readonly { seriesId: string; seriesName: string }[]): Promise<AppSettings> {
    return this.exclusive(async () => {
      const settings = await this.loadUnsafe();
      const profiles = [...settings.profiles];
      const template = profiles.find((profile) => profile.id === settings.activeProfileId) ?? profiles[0];
      for (const identity of anime) {
        const seriesId = identity.seriesId.trim();
        const seriesName = identity.seriesName.trim();
        if (!seriesId || !seriesName) continue;
        const existingIndex = profiles.findIndex((profile) => profile.seriesId === seriesId);
        if (existingIndex >= 0) {
          const existing = profiles[existingIndex]!;
          if (!existing.seriesName?.trim()) {
            profiles[existingIndex] = { ...existing, seriesName, updatedAt: new Date().toISOString() };
          }
          continue;
        }
        const unassignedIndex = profiles.findIndex((profile) => !profile.seriesId && !profile.seriesName?.trim());
        if (unassignedIndex >= 0) {
          const unassigned = profiles[unassignedIndex]!;
          profiles[unassignedIndex] = {
            ...unassigned,
            name: unassigned.name === 'Default' ? seriesName : unassigned.name,
            seriesId,
            seriesName,
            updatedAt: new Date().toISOString()
          };
          continue;
        }
        const created = createDefaultSettings().profiles[0]!;
        profiles.push({
          ...created,
          name: seriesName,
          seriesId,
          seriesName,
          captureRegion: { ...(template?.captureRegion ?? created.captureRegion) },
          videoSource: template?.videoSource,
          audioSource: template?.audioSource,
          subtitleSource: template ? structuredClone(template.subtitleSource) : created.subtitleSource,
          ocrSettings: { ...(template?.ocrSettings ?? created.ocrSettings) },
          ttsSettings: { ...(template?.ttsSettings ?? created.ttsSettings) },
          speakerSettings: { ...(template?.speakerSettings ?? created.speakerSettings) },
          speakers: [],
          updatedAt: new Date().toISOString()
        });
      }
      return this.saveUnsafe({ ...settings, profiles });
    });
  }

  async deleteAnimeProfile(profileId: string): Promise<AppSettings> {
    return this.exclusive(async () => {
      const settings = await this.loadUnsafe();
      const remaining = settings.profiles.filter((profile) => profile.id !== profileId);
      const profiles = remaining.length > 0 ? remaining : [createDefaultSettings().profiles[0]!];
      const activeProfileId = settings.activeProfileId === profileId
        ? profiles[0]!.id
        : settings.activeProfileId;
      return this.saveUnsafe({ ...settings, profiles, activeProfileId });
    });
  }

  async selectAnimeProfile(profileId: string): Promise<AppSettings> {
    return this.exclusive(async () => {
      const settings = await this.loadUnsafe();
      if (!settings.profiles.some((profile) => profile.id === profileId)) return settings;
      return this.saveUnsafe({ ...settings, activeProfileId: profileId });
    });
  }

  private async loadUnsafe(): Promise<AppSettings> {
    try {
      const raw = await readFile(this.settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      return this.migrate(parsed);
    } catch {
      const settings = this.migrate(createDefaultSettings());
      await this.saveUnsafe(settings);
      return settings;
    }
  }

  private async saveUnsafe(settings: AppSettings): Promise<AppSettings> {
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
    const rawActiveProfile = (settings.profiles ?? []).find((profile) => profile.id === activeProfileId)
      ?? settings.profiles?.[0];
    const legacyProfileOffset = (
      rawActiveProfile?.ttsSettings as (Partial<TtsSettings> & { timingOffsetMs?: unknown }) | undefined
    )?.timingOffsetMs;

    return {
      activeProfileId,
      profiles,
      voices: this.mergeVoices(settings.voices ?? []),
      ttsTimingOffsetMs: normalizeTtsTimingOffsetMs(settings.ttsTimingOffsetMs ?? legacyProfileOffset),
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
      audioDucking: {
        ...defaultAudioDuckingSettings,
        ...settings.audioDucking,
        volumePercent: normalizeAudioDuckingVolumePercent(settings.audioDucking?.volumePercent)
      },
      episodePreparation: {
        ...defaults.episodePreparation,
        ...settings.episodePreparation,
        qwen: {
          enabled: settings.episodePreparation?.qwen?.enabled ?? defaults.episodePreparation.qwen.enabled,
          voiceDesignModel: settings.episodePreparation?.qwen?.voiceDesignModel ?? defaults.episodePreparation.qwen.voiceDesignModel,
          // Das einzige unterstützte Clone-Modell ist der HQ-Pfad.
          voiceCloneModel: defaults.episodePreparation.qwen.voiceCloneModel,
          modelRevision: settings.episodePreparation?.qwen?.modelRevision ?? defaults.episodePreparation.qwen.modelRevision,
          device: settings.episodePreparation?.qwen?.device ?? defaults.episodePreparation.qwen.device,
          dtype: settings.episodePreparation?.qwen?.dtype ?? defaults.episodePreparation.qwen.dtype,
          cpuOffload: settings.episodePreparation?.qwen?.cpuOffload ?? defaults.episodePreparation.qwen.cpuOffload
        }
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
    return source.map((profile) => {
      const seriesName = profile.seriesName?.trim();
      const inferredSeriesName = seriesName || (profile.name && profile.name !== 'Default' ? profile.name.trim() : undefined);
      return {
      ...fallback,
      ...profile,
      ...(inferredSeriesName ? { seriesId: profile.seriesId?.trim() || animeSeriesId(inferredSeriesName) } : {}),
      ...(inferredSeriesName ? { seriesName: inferredSeriesName } : {}),
      audioSource: profile.audioSource || fallback.audioSource,
      captureRegion: {
        ...fallback.captureRegion,
        ...profile.captureRegion
      },
      speakers: (profile.speakers ?? []).map((speaker) => this.migrateSpeaker(speaker)),
      subtitleSource: this.migrateSubtitleSource(profile.subtitleSource),
      ocrSettings: {
        ...fallback.ocrSettings,
        ...profile.ocrSettings
      },
      ttsSettings: {
        speed: profile.ttsSettings?.speed ?? defaultTtsSettings.speed,
        autoSpeed: profile.ttsSettings?.autoSpeed ?? defaultTtsSettings.autoSpeed,
        queueMode: profile.ttsSettings?.queueMode ?? defaultTtsSettings.queueMode,
        defaultVoiceId: profile.ttsSettings?.defaultVoiceId ?? defaultTtsSettings.defaultVoiceId,
        maleVoicePool: profile.ttsSettings?.maleVoicePool ?? defaultTtsSettings.maleVoicePool,
        femaleVoicePool: profile.ttsSettings?.femaleVoicePool ?? defaultTtsSettings.femaleVoicePool
      },
      speakerSettings: {
        ...fallback.speakerSettings,
        ...profile.speakerSettings
      },
      updatedAt: profile.updatedAt ?? new Date().toISOString()
    };
    });
  }

  private migrateSubtitleSource(settings: Partial<SubtitleSourceSettings> | undefined): SubtitleSourceSettings {
    const savedSpokenPatterns = settings?.crunchyrollStyleFilter?.spokenStylePatterns
      ?? defaultSubtitleSourceSettings.crunchyrollStyleFilter.spokenStylePatterns;

    return {
      mode: settings?.mode ?? defaultSubtitleSourceSettings.mode,
      crunchyrollStyleFilter: {
        // Older profiles used the exact style names "Top" and "Bottom".
        // Crunchyroll sends variants such as TopCenter and BottomCenter.
        spokenStylePatterns: savedSpokenPatterns.map((pattern) => {
          if (pattern === 'Top') return 'Top*';
          if (pattern === 'Bottom') return 'Bottom*';
          return pattern;
        }),
        ignoredStylePatterns:
          [
            ...(settings?.crunchyrollStyleFilter?.ignoredStylePatterns ??
              defaultSubtitleSourceSettings.crunchyrollStyleFilter.ignoredStylePatterns)
          ]
      }
    };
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

  private async exclusive<T>(task: () => Promise<T>): Promise<T> {
    const running = this.operation.then(task, task);
    this.operation = running.then(() => undefined, () => undefined);
    return running;
  }
}
