import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SettingsStore } from '../src/main/settingsStore';
import { createDefaultSettings } from '../src/shared/models/profile';
import { evaluateSubtitleCueStyle } from '../src/shared/subtitles/styleFilter';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('SettingsStore profile persistence', () => {
  it('creates, reuses and automatically selects one persistent profile per anime', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-anime-profiles-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);

    const onePiece = await store.ensureAnimeProfile('One Piece', 'one-piece');
    expect(onePiece.profiles).toHaveLength(1);
    expect(onePiece.profiles[0]).toMatchObject({ name: 'One Piece', seriesId: 'one-piece', seriesName: 'One Piece' });

    const frieren = await store.ensureAnimeProfile('Frieren', 'frieren');
    expect(frieren.profiles).toHaveLength(2);
    expect(frieren.profiles.find((profile) => profile.id === frieren.activeProfileId)).toMatchObject({ seriesId: 'frieren' });

    const selectedAgain = await store.ensureAnimeProfile('One Piece', 'one-piece');
    expect(selectedAgain.profiles).toHaveLength(2);
    expect(selectedAgain.profiles.find((profile) => profile.id === selectedAgain.activeProfileId)).toMatchObject({ seriesId: 'one-piece' });
  });

  it('removes a profile and leaves a clean unassigned profile when the last anime is deleted', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-delete-profile-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = await store.ensureAnimeProfile('One Piece', 'one-piece');
    const deleted = await store.deleteAnimeProfile(settings.activeProfileId);
    expect(deleted.profiles).toHaveLength(1);
    expect(deleted.profiles[0]?.seriesId).toBeUndefined();
    expect(deleted.activeProfileId).toBe(deleted.profiles[0]?.id);
  });

  it('returns the remaining active profile immediately after deleting an active anime profile', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-delete-active-profile-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const onePiece = await store.ensureAnimeProfile('One Piece', 'one-piece');
    const frieren = await store.ensureAnimeProfile('Frieren', 'frieren');

    const deleted = await store.deleteAnimeProfile(frieren.activeProfileId);

    expect(deleted.profiles.map((profile) => profile.id)).not.toContain(frieren.activeProfileId);
    expect(deleted.activeProfileId).toBe(onePiece.activeProfileId);
    expect(deleted.profiles.find((profile) => profile.id === onePiece.activeProfileId)).toMatchObject({
      seriesId: 'one-piece'
    });
  });

  it('migrates already queued anime without changing the selected profile', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-reconcile-profiles-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const initial = await store.ensureAnimeProfile('One Piece', 'one-piece');
    const reconciled = await store.reconcileAnimeProfiles([
      { seriesId: 'one-piece', seriesName: 'One Piece' },
      { seriesId: 'frieren', seriesName: 'Frieren' }
    ]);
    expect(reconciled.profiles.map((profile) => profile.seriesId)).toEqual(['one-piece', 'frieren']);
    expect(reconciled.activeProfileId).toBe(initial.activeProfileId);
  });

  it('persists a manual profile selection when no episode overrides it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-select-profile-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const onePiece = await store.ensureAnimeProfile('One Piece', 'one-piece');
    const onePieceId = onePiece.activeProfileId;
    await store.ensureAnimeProfile('Frieren', 'frieren');

    const selected = await store.selectAnimeProfile(onePieceId);
    expect(selected.activeProfileId).toBe(onePieceId);
    expect((await store.load()).activeProfileId).toBe(onePieceId);
  });

  it('keeps the AI toggle off by default and persists its token policy', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-ai-settings-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = createDefaultSettings();
    expect(settings.episodePreparation.enabled).toBe(false);
    expect(settings.episodePreparation.openAiReasoning).toBe('medium');
    settings.episodePreparation.enabled = true;
    settings.episodePreparation.openAiReasoning = 'high';
    settings.episodePreparation.dailyTokenLimit = 2_500_000;
    settings.episodePreparation.openAiSafetyReserve = 125_000;
    await store.save(settings);
    const loaded = await store.load();
    expect(loaded.episodePreparation.enabled).toBe(true);
    expect(loaded.episodePreparation.openAiReasoning).toBe('high');
    expect(loaded.episodePreparation.dailyTokenLimit).toBe(2_500_000);
    expect(loaded.episodePreparation.openAiSafetyReserve).toBe(125_000);
  });

  it('persists and clamps the subtitle speech timing offset', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-tts-offset-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = createDefaultSettings();

    expect(settings.ttsTimingOffsetMs).toBe(-150);
    settings.ttsTimingOffsetMs = 425;
    await store.save(settings);
    expect((await store.load()).ttsTimingOffsetMs).toBe(425);

    settings.ttsTimingOffsetMs = 2_000;
    await store.save(settings);
    expect((await store.load()).ttsTimingOffsetMs).toBe(500);
  });

  it('migrates the former profile timing offset into the global setting', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-tts-offset-migration-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const legacy = structuredClone(createDefaultSettings()) as unknown as Record<string, unknown>;
    delete legacy.ttsTimingOffsetMs;
    const profiles = legacy.profiles as Array<{ ttsSettings: Record<string, unknown> }>;
    profiles[0]!.ttsSettings.timingOffsetMs = 275;
    await writeFile(store.path, JSON.stringify(legacy), 'utf8');

    const loaded = await store.load();
    expect(loaded.ttsTimingOffsetMs).toBe(275);
    expect(loaded.profiles[0]?.ttsSettings).not.toHaveProperty('timingOffsetMs');
  });

  it('persists audio ducking and clamps its target session volume', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-audio-ducking-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = createDefaultSettings();
    expect(settings.audioDucking).toEqual({ enabled: false, volumePercent: 30 });

    settings.audioDucking = { enabled: true, volumePercent: 65 };
    await store.save(settings);
    expect((await store.load()).audioDucking).toEqual({ enabled: true, volumePercent: 65 });

    settings.audioDucking.volumePercent = 250;
    await store.save(settings);
    expect((await store.load()).audioDucking.volumePercent).toBe(100);
  });

  it('persists speaker names, voiceClass and assigned TTS voice', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-settings-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = createDefaultSettings();
    const profile = settings.profiles[0];
    if (!profile) {
      throw new Error('Default profile missing');
    }

    profile.speakers.push({
      id: 'speaker-1',
      name: 'Emilia',
      centroid: [1, 0, 0],
      sampleCount: 4,
      voiceClass: 'female',
      voiceClassConfidence: 0.86,
      assignedTtsVoiceId: 'de_DE-ramona-low',
      manuallyLockedVoiceClass: true,
      manuallyLockedTtsVoice: true
    });

    await store.save(settings);
    const loaded = await store.load();
    const loadedProfile = loaded.profiles[0];
    expect(loadedProfile?.speakers[0]?.name).toBe('Emilia');
    expect(loadedProfile?.speakers[0]?.voiceClass).toBe('female');
    expect(loadedProfile?.speakers[0]?.assignedTtsVoiceId).toBe('de_DE-ramona-low');
    expect(loadedProfile?.speakers[0]?.manuallyLockedTtsVoice).toBe(true);
  });

  it('migrates legacy Top and Bottom subtitle styles to cover Crunchyroll alignment variants', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'anivox-style-settings-'));
    tempDirs.push(dir);
    const store = new SettingsStore(dir);
    const settings = createDefaultSettings();
    const profile = settings.profiles[0];
    if (!profile) throw new Error('Default profile missing');
    profile.subtitleSource.crunchyrollStyleFilter.spokenStylePatterns = ['Top', 'Bottom'];
    await store.save(settings);

    const loaded = await store.load();
    const filter = loaded.profiles[0]?.subtitleSource.crunchyrollStyleFilter;
    expect(filter?.spokenStylePatterns).toEqual(['Top*', 'Bottom*']);
    expect(evaluateSubtitleCueStyle({ startMs: 0, endMs: 1000, style: 'BottomCenter', text: 'Hallo' }, filter).spoken).toBe(true);
  });
});
