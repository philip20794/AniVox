import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SettingsStore } from '../src/main/settingsStore';
import { createDefaultSettings } from '../src/shared/models/profile';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

describe('SettingsStore profile persistence', () => {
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
});

