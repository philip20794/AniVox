import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EpisodeAnalysisService } from '../src/main/episodeAnalysisService';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function exists(filePath: string): Promise<boolean> {
  return access(filePath).then(() => true, () => false);
}

describe('anime profile data cleanup', () => {
  it('deletes all series data and only unreferenced shared TTS cache files', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-series-delete-'));
    temporaryPaths.push(root);
    const dataRoot = path.join(root, 'data');
    const deletedEpisodes = path.join(dataRoot, 'series', 'one-piece', 'episodes');
    const keptEpisodes = path.join(dataRoot, 'series', 'frieren', 'episodes');
    const cache = path.join(dataRoot, 'tts-cache');
    const uniqueKey = 'a'.repeat(64);
    const sharedKey = 'b'.repeat(64);
    const orphanKey = 'c'.repeat(64);
    await Promise.all([mkdir(deletedEpisodes, { recursive: true }), mkdir(keptEpisodes, { recursive: true }), mkdir(cache, { recursive: true })]);
    await writeFile(path.join(deletedEpisodes, '1.audio.json'), JSON.stringify({ lines: [{ audio: { cacheKey: uniqueKey } }, { audio: { cacheKey: sharedKey } }] }));
    await writeFile(path.join(keptEpisodes, '1.audio.json'), JSON.stringify({ lines: [{ audio: { cacheKey: sharedKey } }] }));
    for (const key of [uniqueKey, sharedKey]) {
      await writeFile(path.join(cache, `${key}.wav`), 'audio');
      await writeFile(path.join(cache, `${key}.json`), '{}');
    }
    await writeFile(path.join(cache, `${orphanKey}.wav`), 'audio');
    await writeFile(path.join(cache, `${orphanKey}.json`), JSON.stringify({ seriesId: 'one-piece' }));

    await new EpisodeAnalysisService(root, null).deleteSeriesData('one-piece');

    expect(await exists(path.join(dataRoot, 'series', 'one-piece'))).toBe(false);
    expect(await exists(path.join(cache, `${uniqueKey}.wav`))).toBe(false);
    expect(await exists(path.join(cache, `${orphanKey}.wav`))).toBe(false);
    expect(await exists(path.join(cache, `${sharedKey}.wav`))).toBe(true);
  });
});
